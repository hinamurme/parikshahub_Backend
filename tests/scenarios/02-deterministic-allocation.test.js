const { test, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, stopAll } = require("../helpers/testUtils");
const { createExam, createEligibleCandidates } = require("../helpers/fixtures");
const allocationService = require("../../src/services/exam-service/services/allocationService");

const CENTRES = [
  { code: "LKO-01", district: "LKO", seats: 12, groundFloor: 3 },
  { code: "LKO-02", district: "LKO", seats: 8, groundFloor: 2 },
  { code: "KNP-01", district: "KNP", seats: 10, groundFloor: 2 },
  { code: "VNS-01", district: "VNS", seats: 9, groundFloor: 2 },
  { code: "AGR-01", district: "AGR", seats: 7, groundFloor: 1 },
];

after(() => stopAll());
beforeEach(resetDatabase);

// Builds the exam from scratch (new database ids each time), allocates, and
// returns the outcome keyed by business identifiers only.
async function allocateFresh({ seed, reverseInsert = false }) {
  await resetDatabase();
  const { exam } = await createExam({ centres: reverseInsert ? [...CENTRES].reverse() : CENTRES, seed });
  await createEligibleCandidates(exam.id, 120, { groundFloorEvery: 9 });
  if (reverseInsert) {
    // same candidates, inserted in the opposite order
    const rows = await prisma.seatAllocation.findMany({ orderBy: { applicationId: "desc" } });
    await prisma.seatAllocation.deleteMany();
    for (const row of rows) await prisma.seatAllocation.create({ data: { ...row, id: undefined } });
  }
  const summary = await allocationService.runAllocation(exam.id);
  const seats = await prisma.seatAllocation.findMany({
    include: { capacity: { include: { centre: true, shift: true } } },
    orderBy: { applicationId: "asc" },
  });
  return {
    summary,
    outcome: seats.map((s) => [s.applicationId, s.status, s.rollNumber, s.capacity?.centre.code, s.capacity?.shift.code, s.seatNumber, s.preferenceMatched]),
  };
}

test("same input + same seed produce exactly the same allocation and roll numbers", async () => {
  const first = await allocateFresh({ seed: 2026 });
  const second = await allocateFresh({ seed: 2026, reverseInsert: true });
  assert.deepEqual(second.outcome, first.outcome);
  assert.equal(first.summary.allocated, 92); // 46 seats x 2 shifts
  assert.equal(first.summary.unallocated, 28);
});

test("the seed is recorded and changing it is the only way to change tie-breaks", async () => {
  const a = await allocateFresh({ seed: 1 });
  const b = await allocateFresh({ seed: 999 });
  assert.equal(a.summary.seed, 1);
  assert.equal(b.summary.seed, 999);
  assert.notDeepEqual(a.outcome, b.outcome);
});

test("preferences and submission order are respected", async () => {
  const { exam } = await createExam({ centres: CENTRES });
  await createEligibleCandidates(exam.id, 60);
  await allocationService.runAllocation(exam.id);
  const seats = await prisma.seatAllocation.findMany({ include: { capacity: { include: { centre: { include: { district: true } } } } } });
  for (const seat of seats.filter((s) => s.status === "ALLOCATED")) {
    if (seat.preferenceMatched > 0) {
      assert.equal(seat.capacity.centre.district.code, seat.preferences[seat.preferenceMatched - 1]);
    }
  }
  // With 92 seats for 60 candidates everyone should get one of their own three districts.
  assert.ok(seats.every((s) => s.status === "ALLOCATED"));
  assert.equal(new Set(seats.map((s) => s.rollNumber)).size, 60);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "allocation.completed" } }), 60);
});
