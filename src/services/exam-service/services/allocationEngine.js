const { seededHash } = require("../../../utils/crypto");

// Deterministic seat allocation (pure function, no I/O).
//
// Rules
//  1. Candidates are ordered by application submission time; ties are broken
//     by a seeded hash of the application id, then the id itself. The input
//     order therefore never matters: same input + same seed = same output.
//  2. Pass A seats candidates who need an accessible seat on ground-floor
//     seats first (seats 1..groundFloorSeats of a centre/shift).
//  3. Pass B seats everyone else, general seats first, then any ground-floor
//     seats left over.
//  4. Each candidate tries preference 1, 2, 3; only if all three districts are
//     full is the candidate placed in another district (preferenceMatched = 0).
//  5. Inside a district the centre/shift with the most free seats is chosen
//     (ties: seeded hash), which spreads candidates evenly.
//  6. A seat is only ever handed out from the free list, so no centre can be
//     filled beyond its capacity and no seat is given twice.
//
// candidates: [{ id, applicationId, submittedAt, preferences: [districtCode], needsGroundFloor }]
// slots:      [{ capacityId, key, districtCode, totalSeats, groundFloorSeats, takenSeats: number[] }]
//             key = stable business key ("<centreCode>:<shiftCode>"), so ordering
//             does not depend on database-generated ids.
// returns     { assignments: [{ id, capacityId, seatNumber, isGroundFloor, preferenceMatched }], unallocated: [{ id, reason }] }

function orderCandidates(candidates, seed) {
  return [...candidates].sort(
    (a, b) =>
      new Date(a.submittedAt) - new Date(b.submittedAt) ||
      seededHash(seed, a.applicationId) - seededHash(seed, b.applicationId) ||
      a.applicationId.localeCompare(b.applicationId),
  );
}

function buildSlots(slots, seed) {
  return slots
    .map((slot) => {
      const taken = new Set(slot.takenSeats || []);
      const free = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i).filter((n) => !taken.has(n));
      return {
        ...slot,
        key: slot.key || slot.capacityId,
        rank: seededHash(seed, slot.key || slot.capacityId),
        groundFree: free(1, slot.groundFloorSeats),
        generalFree: free(slot.groundFloorSeats + 1, slot.totalSeats),
      };
    })
    .sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key));
}

const freeCount = (slot, groundOnly) => (groundOnly ? slot.groundFree.length : slot.groundFree.length + slot.generalFree.length);

// Best slot in a district: most free seats of the needed kind, then seeded rank.
function bestSlot(slots, groundOnly) {
  let best = null;
  for (const slot of slots) {
    if (freeCount(slot, groundOnly) === 0) continue;
    if (!best || freeCount(slot, groundOnly) > freeCount(best, groundOnly)) best = slot;
  }
  return best;
}

function takeSeat(slot, groundOnly) {
  if (groundOnly) return { seatNumber: slot.groundFree.shift(), isGroundFloor: true };
  if (slot.generalFree.length) return { seatNumber: slot.generalFree.shift(), isGroundFloor: false };
  return { seatNumber: slot.groundFree.shift(), isGroundFloor: true };
}

function allocateSeats({ candidates, slots, seed }) {
  const prepared = buildSlots(slots, seed);
  const byDistrict = new Map();
  for (const slot of prepared) {
    if (!byDistrict.has(slot.districtCode)) byDistrict.set(slot.districtCode, []);
    byDistrict.get(slot.districtCode).push(slot);
  }
  // Fallback districts are tried in a seeded (but fixed) order.
  const fallbackDistricts = [...byDistrict.keys()].sort((a, b) => seededHash(seed, a) - seededHash(seed, b) || a.localeCompare(b));

  const assignments = [];
  const unallocated = [];

  const place = (candidate, groundOnly) => {
    const choices = [
      ...candidate.preferences.map((district, index) => ({ district, preferenceMatched: index + 1 })),
      ...fallbackDistricts.filter((d) => !candidate.preferences.includes(d)).map((district) => ({ district, preferenceMatched: 0 })),
    ];
    for (const { district, preferenceMatched } of choices) {
      const slot = bestSlot(byDistrict.get(district) || [], groundOnly);
      if (!slot) continue;
      assignments.push({ id: candidate.id, capacityId: slot.capacityId, preferenceMatched, ...takeSeat(slot, groundOnly) });
      return;
    }
    unallocated.push({ id: candidate.id, reason: groundOnly ? "NO_ACCESSIBLE_SEAT" : "NO_CAPACITY" });
  };

  const ordered = orderCandidates(candidates, seed);
  ordered.filter((c) => c.needsGroundFloor).forEach((c) => place(c, true)); // pass A
  ordered.filter((c) => !c.needsGroundFloor).forEach((c) => place(c, false)); // pass B

  return { assignments, unallocated };
}

module.exports = { allocateSeats, orderCandidates };
