const prisma = require("../../../config/database");
const { notFound, conflict } = require("../../../utils/AppError");
const { pageArgs } = require("../../../utils/validation");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const { allocateSeats, orderCandidates } = require("./allocationEngine");

// ── allocation input (from events) ──────────────────────────────────────

// application.submitted -> the candidate becomes allocation input (awaiting fee).
async function registerApplication(tx, payload) {
  const allocation = await tx.seatAllocation.create({
    data: {
      examId: payload.examId,
      applicationId: payload.applicationId,
      candidateId: payload.candidateId,
      candidateSnapshot: { ...payload.candidate, applicationNumber: payload.applicationNumber },
      preferences: payload.preferences,
      submittedAt: new Date(payload.submittedAt),
      needsGroundFloor: payload.needsGroundFloor,
      needsScribe: payload.needsScribe,
    },
  });
  if (payload.needsScribe) await tx.scribeRequirement.create({ data: { allocationId: allocation.id } });
}

// payment.succeeded (application fee paid or waived) -> eligible for a seat.
async function markEligible(tx, { purpose, referenceId }) {
  if (purpose !== "APPLICATION_FEE") return;
  const allocation = await tx.seatAllocation.findFirst({ where: { applicationId: referenceId } });
  // Throwing makes the consumer retry: application.submitted may still be on its way.
  if (!allocation) throw new Error(`Application ${referenceId} not registered with exam-service yet`);
  await tx.seatAllocation.updateMany({ where: { id: allocation.id, status: "AWAITING_PAYMENT" }, data: { status: "ELIGIBLE" } });
}

// ── running an allocation ───────────────────────────────────────────────

async function loadSlots(tx, examId) {
  const capacities = await tx.centreCapacity.findMany({
    where: { shift: { examId }, centre: { status: "ACTIVE" } },
    include: {
      centre: { include: { district: true } },
      shift: { select: { code: true } },
      allocations: { where: { status: "ALLOCATED" }, select: { seatNumber: true } },
    },
  });
  return capacities.map((capacity) => ({
    capacityId: capacity.id,
    key: `${capacity.centre.code}:${capacity.shift.code}`,
    districtCode: capacity.centre.district.code,
    totalSeats: capacity.totalSeats,
    groundFloorSeats: capacity.groundFloorSeats,
    takenSeats: capacity.allocations.map((a) => a.seatNumber),
  }));
}

function seatDetails(capacity) {
  return {
    centre: {
      code: capacity.centre.code,
      name: capacity.centre.name,
      address: capacity.centre.address,
      district: capacity.centre.district.name,
    },
    shift: {
      id: capacity.shift.id,
      code: capacity.shift.code,
      startsAt: capacity.shift.startsAt.toISOString(),
      endsAt: capacity.shift.endsAt.toISOString(),
    },
  };
}

async function nextRollSequence(tx, examId) {
  return tx.seatAllocation.count({ where: { examId, rollNumber: { not: null } } });
}

// Allocates every ELIGIBLE candidate (or, with reallocationOnly, only those
// displaced by a centre cancellation). Seats already given are never moved.
// An advisory lock makes concurrent runs for the same exam queue up.
async function runAllocation(examId, { seed, reallocationOnly = false } = {}) {
  const exam = await prisma.exam.findUnique({ where: { id: examId } });
  if (!exam) throw notFound("Exam");
  const allocationSeed = seed ?? exam.allocationSeed;
  const statuses = reallocationOnly ? ["NEEDS_REALLOCATION"] : ["ELIGIBLE", "NEEDS_REALLOCATION", "UNALLOCATED"];

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${examId}))`;
      const candidates = await tx.seatAllocation.findMany({ where: { examId, status: { in: statuses } } });
      if (candidates.length === 0) return { examId, seed: allocationSeed, allocated: 0, unallocated: 0, byPreference: {} };

      const slots = await loadSlots(tx, examId);
      const { assignments, unallocated } = allocateSeats({ candidates, slots, seed: allocationSeed });
      await saveAssignments(tx, exam, candidates, assignments, allocationSeed);
      for (const { id, reason } of unallocated) {
        await tx.seatAllocation.update({ where: { id }, data: { status: "UNALLOCATED" } });
        await audit({ action: "ALLOCATION_FAILED", entityType: "SeatAllocation", entityId: id, details: { reason } }, tx);
      }
      if (!reallocationOnly) await tx.exam.update({ where: { id: examId }, data: { status: "ALLOCATED" } });

      const byPreference = assignments.reduce((acc, a) => ({ ...acc, [a.preferenceMatched]: (acc[a.preferenceMatched] || 0) + 1 }), {});
      await audit({ action: "ALLOCATION_RUN", entityType: "Exam", entityId: examId, details: { seed: allocationSeed, allocated: assignments.length, unallocated: unallocated.length } }, tx);
      return { examId, seed: allocationSeed, allocated: assignments.length, unallocated: unallocated.length, byPreference };
    },
    { timeout: 300000 },
  );
}

async function saveAssignments(tx, exam, candidates, assignments, seed) {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const assignmentById = new Map(assignments.map((a) => [a.id, a]));
  const capacities = await tx.centreCapacity.findMany({
    where: { id: { in: [...new Set(assignments.map((a) => a.capacityId))] } },
    include: { centre: { include: { district: true } }, shift: true },
  });
  const capacityById = new Map(capacities.map((c) => [c.id, c]));

  // Roll numbers follow the same deterministic order as the allocation.
  let sequence = await nextRollSequence(tx, exam.id);
  const ordered = orderCandidates(candidates.filter((c) => assignmentById.has(c.id)), seed);

  for (const candidate of ordered) {
    const assignment = assignmentById.get(candidate.id);
    const rollNumber = candidate.rollNumber || `${exam.code}${String(++sequence).padStart(6, "0")}`;
    const saved = await tx.seatAllocation.update({
      where: { id: candidate.id },
      data: {
        status: "ALLOCATED",
        capacityId: assignment.capacityId,
        seatNumber: assignment.seatNumber,
        preferenceMatched: assignment.preferenceMatched,
        rollNumber,
        allocationVersion: { increment: 1 },
        allocatedAt: new Date(),
      },
    });
    await publish(tx, EVENTS.ALLOCATION_COMPLETED, {
      examId: exam.id,
      examCode: exam.code,
      examName: exam.name,
      applicationId: saved.applicationId,
      candidateId: saved.candidateId,
      rollNumber,
      allocationVersion: saved.allocationVersion,
      isReallocation: byId.get(candidate.id).status === "NEEDS_REALLOCATION",
      seatNumber: assignment.seatNumber,
      isGroundFloor: assignment.isGroundFloor,
      needsScribe: saved.needsScribe,
      preferenceMatched: assignment.preferenceMatched,
      submittedAt: saved.submittedAt.toISOString(),
      candidate: saved.candidateSnapshot,
      ...seatDetails(capacityById.get(assignment.capacityId)),
    });
  }
}

// ── queries ─────────────────────────────────────────────────────────────

async function getSummary(examId) {
  const [byStatus, byCentre] = await Promise.all([
    prisma.seatAllocation.groupBy({ by: ["status"], where: { examId }, _count: true }),
    prisma.centreCapacity.findMany({
      where: { shift: { examId } },
      include: { centre: { select: { code: true, status: true } }, shift: { select: { code: true } }, _count: { select: { allocations: true } } },
    }),
  ]);
  return {
    byStatus: Object.fromEntries(byStatus.map((row) => [row.status, row._count])),
    centres: byCentre.map((c) => ({
      centre: c.centre.code,
      centreStatus: c.centre.status,
      shift: c.shift.code,
      capacity: c.totalSeats,
      allocated: c._count.allocations,
    })),
  };
}

async function listAllocations(examId, { status, ...page }) {
  const where = { examId, status };
  const [items, total] = await Promise.all([
    prisma.seatAllocation.findMany({ where, ...pageArgs(page), orderBy: [{ rollNumber: "asc" }, { submittedAt: "asc" }] }),
    prisma.seatAllocation.count({ where }),
  ]);
  return { items, total, ...page };
}

async function assertCanAllocate(examId) {
  const exam = await prisma.exam.findUnique({ where: { id: examId } });
  if (!exam) throw notFound("Exam");
  if (exam.status === "DRAFT") throw conflict("Open the exam before allocating seats");
}

module.exports = { registerApplication, markEligible, runAllocation, getSummary, listAllocations, assertCanAllocate };
