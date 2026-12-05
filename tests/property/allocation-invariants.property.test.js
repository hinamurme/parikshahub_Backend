// Property-based test: invariants 2 and 3 under RANDOM action sequences.
//
// For each seed a random exam (centres, capacities, ground-floor seats,
// candidates with random preferences / accessibility needs) is built and a
// random sequence of actions is applied:
//   allocate | allocate twice concurrently | cancel a centre |
//   raise a capacity | new candidates become eligible
// After EVERY action the invariants are checked:
//   I2  no centre+shift has more candidates than seats; seats are unique and in range
//   I3  every candidate holds at most one seat (exactly one when seated);
//       accessibility needs are met; nobody sits in a cancelled centre
// Finally the whole sequence is replayed from scratch with the same seed and
// the outcome must be identical (I3: same data -> same result).
//
//   PROPERTY_RUNS=50 PROPERTY_SEED=123 npm run test:property
// A failing run prints its seed and action list so it can be replayed exactly.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { rng } = require("../helpers/random");
const { prisma, resetDatabase, stopAll } = require("../helpers/testUtils");
const { createExam, DISTRICTS } = require("../helpers/fixtures");
const allocationService = require("../../src/services/exam-service/services/allocationService");
const centreService = require("../../src/services/exam-service/services/centreService");

after(() => stopAll());

const RUNS = Number(process.env.PROPERTY_RUNS || 12);
const BASE_SEED = Number(process.env.PROPERTY_SEED || 20261205);

function scenarioFor(seed) {
  const r = rng(seed);
  const centres = Array.from({ length: r.int(2, 5) }, (_, i) => {
    const seats = r.int(2, 9);
    return { code: `C${i}-${seed % 1000}`, district: r.pick(DISTRICTS), seats, groundFloor: r.int(0, Math.min(3, seats)) };
  });
  const shifts = r.int(1, 2);
  const actions = Array.from({ length: r.int(4, 9) }, () =>
    r.pick(["allocate", "allocate", "concurrent", "cancel", "raise", "addCandidates", "addCandidates"]),
  );
  actions.unshift("addCandidates");
  return { r, centres, shifts, actions };
}

let candidateCounter = 0;
async function addCandidates(r, examId) {
  const count = r.int(1, 12);
  const rows = [];
  for (let k = 0; k < count; k++) {
    candidateCounter++;
    const n = String(candidateCounter).padStart(12, "0");
    const prefs = [...DISTRICTS].sort(() => r.next() - 0.5).slice(0, 3);
    const needsScribe = r.next() < 0.1;
    rows.push({
      examId,
      applicationId: `00000000-0000-4000-8000-${n}`,
      candidateId: `10000000-0000-4000-8000-${n}`,
      candidateSnapshot: { fullName: `P ${candidateCounter}`, dateOfBirth: "2000-01-01", gender: "MALE", category: "UR", isPwd: needsScribe, photoKey: null },
      preferences: prefs,
      submittedAt: new Date(Date.UTC(2026, 9, 1, 10, r.int(0, 30))), // collisions on purpose
      needsGroundFloor: needsScribe || r.next() < 0.15,
      needsScribe,
      status: "ELIGIBLE",
    });
  }
  await prisma.seatAllocation.createMany({ data: rows });
}

async function apply(action, r, examId) {
  switch (action) {
    case "allocate":
      return allocationService.runAllocation(examId).catch((e) => `rejected: ${e.message}`);
    case "concurrent":
      return Promise.allSettled([allocationService.runAllocation(examId), allocationService.runAllocation(examId)]);
    case "addCandidates":
      return addCandidates(r, examId);
    case "cancel": {
      const centres = await prisma.examCentre.findMany({ where: { status: "ACTIVE" }, orderBy: { code: "asc" } });
      if (centres.length <= 1) return "skip";
      return centreService.cancelCentre(r.pick(centres).id, "Random cancellation in property test").catch((e) => `rejected: ${e.message}`);
    }
    case "raise": {
      // Order by business keys only (ids are random per run, which would make the replay pick differently).
      const capacities = await prisma.centreCapacity.findMany({ include: { centre: true, shift: true }, orderBy: [{ centre: { code: "asc" } }, { shift: { code: "asc" } }] });
      const active = capacities.filter((c) => c.centre.status === "ACTIVE");
      if (!active.length) return "skip";
      const c = r.pick(active);
      return centreService.setCapacity(c.centreId, { shiftId: c.shiftId, totalSeats: c.totalSeats + r.int(1, 4), groundFloorSeats: c.groundFloorSeats }).catch((e) => `rejected: ${e.message}`);
    }
    default:
      throw new Error(action);
  }
}

async function checkInvariants(context) {
  const capacities = await prisma.centreCapacity.findMany({ include: { centre: true, allocations: { where: { status: "ALLOCATED" } } } });
  for (const capacity of capacities) {
    const seats = capacity.allocations.map((a) => a.seatNumber);
    assert.ok(seats.length <= capacity.totalSeats, `${context}: I2 ${capacity.centre.code} has ${seats.length}/${capacity.totalSeats}`);
    assert.equal(new Set(seats).size, seats.length, `${context}: I2 duplicate seat in ${capacity.centre.code}`);
    assert.ok(seats.every((n) => n >= 1 && n <= capacity.totalSeats), `${context}: I2 seat out of range`);
    if (capacity.centre.status === "CANCELLED") assert.equal(seats.length, 0, `${context}: candidate left in cancelled centre ${capacity.centre.code}`);
    for (const a of capacity.allocations) {
      if (a.needsGroundFloor || a.needsScribe) assert.ok(a.seatNumber <= capacity.groundFloorSeats, `${context}: accessibility need unmet for ${a.applicationId}`);
    }
  }
  const rows = await prisma.seatAllocation.findMany();
  const perApplication = new Map();
  for (const row of rows) perApplication.set(row.applicationId, (perApplication.get(row.applicationId) || 0) + 1);
  assert.ok([...perApplication.values()].every((n) => n === 1), `${context}: I3 a candidate holds more than one seat record`);
  for (const row of rows.filter((x) => x.status === "ALLOCATED")) assert.ok(row.capacityId && row.seatNumber && row.rollNumber, `${context}: I3 allocated without a seat`);
}

async function fingerprint() {
  const rows = await prisma.seatAllocation.findMany({ include: { capacity: { include: { centre: true, shift: true } } }, orderBy: { applicationId: "asc" } });
  return rows.map((r) => [r.applicationId, r.status, r.capacity?.centre.code ?? null, r.capacity?.shift.code ?? null, r.seatNumber, r.rollNumber]);
}

async function runSequence(seed) {
  await resetDatabase();
  candidateCounter = 0;
  const { r, centres, shifts, actions } = scenarioFor(seed);
  const { exam } = await createExam({ code: `P${seed % 100000}`, centres, shifts, seed: seed % 1000 });
  for (const [i, action] of actions.entries()) {
    await apply(action, r, exam.id);
    await checkInvariants(`seed=${seed} step=${i} action=${action} sequence=[${actions.join(",")}]`);
  }
  return { actions, result: await fingerprint() };
}

test(`allocation invariants hold under ${RUNS} random action sequences, and every sequence replays identically`, { timeout: 600000 }, async () => {
  for (let run = 0; run < RUNS; run++) {
    const seed = BASE_SEED + run;
    const first = await runSequence(seed);
    const replay = await runSequence(seed);
    assert.deepEqual(replay.result, first.result, `seed=${seed}: replay differs (sequence=[${first.actions.join(",")}])`);
  }
});
