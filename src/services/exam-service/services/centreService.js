const prisma = require("../../../config/database");
const { notFound, conflict, forbidden } = require("../../../utils/AppError");
const { cached, invalidate } = require("../../../utils/cache");
const { can } = require("../../../utils/permissions");
const { hasRole } = require("../../../middlewares/roleMiddleware");
const { ROLES } = require("../../../utils/roles");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const allocationService = require("./allocationService");

const DISTRICTS_CACHE = "exam:districts";

const listDistricts = () => cached(DISTRICTS_CACHE, 300, () => prisma.district.findMany({ orderBy: { code: "asc" } }));

async function createDistrict(data) {
  const district = await prisma.district.create({ data });
  await invalidate(DISTRICTS_CACHE);
  return district;
}

async function findDistrict(code) {
  const district = await prisma.district.findUnique({ where: { code } });
  if (!district) throw notFound(`District ${code}`);
  return district;
}

async function createCentre({ districtCode, ...data }) {
  const district = await findDistrict(districtCode);
  const centre = await prisma.examCentre.create({ data: { ...data, districtId: district.id } });
  await audit({ action: "CENTRE_CREATED", entityType: "ExamCentre", entityId: centre.id });
  return centre;
}

const listCentres = ({ districtCode, status }) =>
  prisma.examCentre.findMany({
    where: { status, district: districtCode ? { code: districtCode } : undefined },
    include: { district: true, capacities: true },
    orderBy: { code: "asc" },
  });

async function getCentre(centreId) {
  const centre = await prisma.examCentre.findUnique({ where: { id: centreId }, include: { district: true, capacities: true } });
  if (!centre) throw notFound("Centre");
  return centre;
}

// Capacity can be raised freely but never cut below the seats already given out.
async function setCapacity(centreId, { shiftId, totalSeats, groundFloorSeats }) {
  await getCentre(centreId);
  const existing = await prisma.centreCapacity.findUnique({ where: { centreId_shiftId: { centreId, shiftId } } });
  if (existing) {
    const highestSeat = await prisma.seatAllocation.aggregate({ where: { capacityId: existing.id }, _max: { seatNumber: true } });
    if ((highestSeat._max.seatNumber || 0) > totalSeats) {
      throw conflict(`Seats up to ${highestSeat._max.seatNumber} are already allocated; capacity cannot be lower`);
    }
  }
  return prisma.centreCapacity.upsert({
    where: { centreId_shiftId: { centreId, shiftId } },
    create: { centreId, shiftId, totalSeats, groundFloorSeats },
    update: { totalSeats, groundFloorSeats },
  });
}

// Cancels a centre: frees its seats, tells other services, then re-seats the
// affected candidates (preferences and submission order still apply).
async function cancelCentre(centreId, reason) {
  const centre = await getCentre(centreId);
  if (centre.status === "CANCELLED") throw conflict("Centre is already cancelled");

  const affected = await prisma.$transaction(async (tx) => {
    await tx.examCentre.update({ where: { id: centreId }, data: { status: "CANCELLED" } });
    const seats = await tx.seatAllocation.findMany({ where: { capacity: { centreId }, status: "ALLOCATED" } });
    for (const seat of seats) {
      await tx.seatAllocation.update({
        where: { id: seat.id },
        data: { status: "NEEDS_REALLOCATION", capacityId: null, seatNumber: null },
      });
      await publish(tx, EVENTS.ALLOCATION_CANCELLED, {
        examId: seat.examId,
        applicationId: seat.applicationId,
        candidateId: seat.candidateId,
        rollNumber: seat.rollNumber,
        reason: `Centre ${centre.code} cancelled: ${reason}`,
      });
    }
    await audit({ action: "CENTRE_CANCELLED", entityType: "ExamCentre", entityId: centreId, details: { reason, affected: seats.length } }, tx);
    return seats;
  });

  const examIds = [...new Set(affected.map((seat) => seat.examId))];
  const reallocations = [];
  for (const examId of examIds) reallocations.push(await allocationService.runAllocation(examId, { reallocationOnly: true }));
  return { centre: centre.code, affectedCandidates: affected.length, reallocations };
}

// Centre managers only see their own centre (scope = centre code).
async function getSeating(user, centreId, shiftId) {
  const centre = await getCentre(centreId);
  // Centre managers see only their own centre; exam controllers / admins all.
  if (hasRole(user, ROLES.CENTRE_MANAGER) && !can(user, "exam:manage") && user.scopes.CENTRE_MANAGER !== centre.code) {
    throw forbidden("You can only view your own centre");
  }
  const seats = await prisma.seatAllocation.findMany({
    where: { capacity: { centreId, shiftId }, status: "ALLOCATED" },
    orderBy: { seatNumber: "asc" },
    select: { rollNumber: true, seatNumber: true, needsScribe: true, needsGroundFloor: true, candidateSnapshot: true },
  });
  return seats.map(({ candidateSnapshot, ...seat }) => ({ ...seat, candidateName: candidateSnapshot.fullName }));
}

module.exports = { listDistricts, createDistrict, createCentre, listCentres, getCentre, setCapacity, cancelCentre, getSeating };
