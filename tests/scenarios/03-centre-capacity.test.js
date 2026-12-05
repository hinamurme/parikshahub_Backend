const { test, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, stopAll } = require("../helpers/testUtils");
const { createExam, createEligibleCandidates } = require("../helpers/fixtures");
const allocationService = require("../../src/services/exam-service/services/allocationService");
const centreService = require("../../src/services/exam-service/services/centreService");

const CENTRES = [
  { code: "LKO-01", district: "LKO", seats: 5, groundFloor: 2 },
  { code: "KNP-01", district: "KNP", seats: 3, groundFloor: 1 },
  { code: "VNS-01", district: "VNS", seats: 4, groundFloor: 1 },
];

after(() => stopAll());
beforeEach(resetDatabase);

async function assertWithinCapacity() {
  const capacities = await prisma.centreCapacity.findMany({ include: { allocations: true, centre: true } });
  for (const capacity of capacities) {
    const seats = capacity.allocations.map((a) => a.seatNumber);
    assert.ok(seats.length <= capacity.totalSeats, `${capacity.centre.code} has ${seats.length}/${capacity.totalSeats}`);
    assert.ok(seats.every((n) => n >= 1 && n <= capacity.totalSeats));
    assert.equal(new Set(seats).size, seats.length);
  }
}

test("more candidates than seats: centres fill to capacity, the rest are reported unallocated", async () => {
  const { exam } = await createExam({ centres: CENTRES, shifts: 2 }); // 24 seats
  await createEligibleCandidates(exam.id, 40, { groundFloorEvery: 6 });
  const summary = await allocationService.runAllocation(exam.id);
  assert.equal(summary.allocated, 24);
  assert.equal(summary.unallocated, 16);
  await assertWithinCapacity();
  const counts = await prisma.seatAllocation.groupBy({ by: ["status"], _count: true });
  assert.deepEqual(Object.fromEntries(counts.map((c) => [c.status, c._count])), { ALLOCATED: 24, UNALLOCATED: 16 });
});

test("concurrent allocation runs cannot overbook (advisory lock)", async () => {
  const { exam } = await createExam({ centres: CENTRES, shifts: 1 }); // 12 seats
  await createEligibleCandidates(exam.id, 30);
  const results = await Promise.all([1, 2, 3].map(() => allocationService.runAllocation(exam.id)));
  await assertWithinCapacity();
  assert.equal(results.reduce((sum, r) => sum + r.allocated, 0), 12);
  assert.equal(await prisma.seatAllocation.count({ where: { status: "ALLOCATED" } }), 12);
});

test("the database itself rejects a seat beyond capacity or a seat given twice", async () => {
  const { exam } = await createExam({ centres: CENTRES, shifts: 1 });
  await createEligibleCandidates(exam.id, 2);
  await allocationService.runAllocation(exam.id);
  const [a, b] = await prisma.seatAllocation.findMany({ include: { capacity: true }, orderBy: { rollNumber: "asc" } });

  await assert.rejects(
    prisma.seatAllocation.update({ where: { id: a.id }, data: { seatNumber: a.capacity.totalSeats + 1 } }),
    /exceeds centre capacity/,
  );
  await assert.rejects(
    prisma.seatAllocation.update({ where: { id: b.id }, data: { capacityId: a.capacityId, seatNumber: a.seatNumber } }),
    (error) => error.code === "P2002",
  );
});

test("capacity cannot be cut below seats already allocated", async () => {
  const { exam, shifts } = await createExam({ centres: [{ code: "LKO-01", district: "LKO", seats: 5 }], shifts: 1 });
  await createEligibleCandidates(exam.id, 5);
  await allocationService.runAllocation(exam.id);
  const centre = await prisma.examCentre.findFirst();
  await assert.rejects(centreService.setCapacity(centre.id, { shiftId: shifts[0].id, totalSeats: 3, groundFloorSeats: 0 }), /already allocated/);
});

test("cancelling a centre re-seats its candidates without exceeding any capacity", async () => {
  // 18 seats; cancelling LKO-01 (5 seats) leaves 13 - enough for 12 candidates.
  const { exam } = await createExam({ centres: [...CENTRES, { code: "LKO-02", district: "LKO", seats: 6, groundFloor: 2 }], shifts: 1 });
  await createEligibleCandidates(exam.id, 12);
  await allocationService.runAllocation(exam.id);
  const cancelled = await prisma.examCentre.findUnique({ where: { code: "LKO-01" } });
  const affected = await prisma.seatAllocation.findMany({ where: { capacity: { centreId: cancelled.id } } });
  assert.ok(affected.length > 0);
  const rollsBefore = Object.fromEntries(affected.map((a) => [a.id, a.rollNumber]));

  const result = await centreService.cancelCentre(cancelled.id, "Building declared unsafe");
  assert.equal(result.affectedCandidates, affected.length);
  await assertWithinCapacity();

  const moved = await prisma.seatAllocation.findMany({ where: { id: { in: affected.map((a) => a.id) } }, include: { capacity: true } });
  for (const seat of moved) {
    assert.equal(seat.status, "ALLOCATED");
    assert.notEqual(seat.capacity.centreId, cancelled.id);
    assert.equal(seat.rollNumber, rollsBefore[seat.id], "roll number is kept");
    assert.equal(seat.allocationVersion, 2);
  }
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "allocation.cancelled" } }), affected.length);
  const reissued = await prisma.outboxEvent.findMany({ where: { eventType: "allocation.completed", payload: { path: ["isReallocation"], equals: true } } });
  assert.equal(reissued.length, affected.length);
});

test("if remaining capacity is too small after a cancellation, the overflow is reported, never overbooked", async () => {
  const { exam } = await createExam({ centres: [...CENTRES, { code: "LKO-02", district: "LKO", seats: 6, groundFloor: 2 }], shifts: 1 });
  await createEligibleCandidates(exam.id, 18); // every seat taken
  await allocationService.runAllocation(exam.id);
  const cancelled = await prisma.examCentre.findUnique({ where: { code: "LKO-01" } });
  await centreService.cancelCentre(cancelled.id, "Flooding");
  await assertWithinCapacity();
  assert.equal(await prisma.seatAllocation.count({ where: { status: "ALLOCATED" } }), 13);
  assert.equal(await prisma.seatAllocation.count({ where: { status: "UNALLOCATED" } }), 5);
});
