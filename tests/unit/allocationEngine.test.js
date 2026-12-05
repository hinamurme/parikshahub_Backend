const test = require("node:test");
const assert = require("node:assert/strict");
const { allocateSeats } = require("../../src/services/exam-service/services/allocationEngine");
const { seededHash } = require("../../src/utils/crypto");

const DISTRICTS = ["LKO", "KNP", "VNS"];
const slots = [
  { capacityId: "c1-s1", districtCode: "LKO", totalSeats: 5, groundFloorSeats: 2 },
  { capacityId: "c2-s1", districtCode: "LKO", totalSeats: 3, groundFloorSeats: 0 },
  { capacityId: "c3-s1", districtCode: "KNP", totalSeats: 4, groundFloorSeats: 1 },
  { capacityId: "c4-s1", districtCode: "VNS", totalSeats: 4, groundFloorSeats: 1 },
];

function candidates(count, seed = 1) {
  return Array.from({ length: count }, (_, i) => ({
    id: `id-${i}`,
    applicationId: `app-${String(i).padStart(3, "0")}`,
    submittedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(i / 2))).toISOString(),
    preferences: [...DISTRICTS].sort((a, b) => seededHash(seed + i, a) - seededHash(seed + i, b)),
    needsGroundFloor: i % 7 === 0,
  }));
}

const shuffle = (list, seed) => [...list].sort((a, b) => seededHash(seed, a.id) - seededHash(seed, b.id));
const sortById = (list) => [...list].sort((a, b) => a.id.localeCompare(b.id));

test("same input and seed give the same allocation, whatever the input order", () => {
  const input = candidates(14);
  const first = allocateSeats({ candidates: input, slots, seed: 99 });
  const second = allocateSeats({ candidates: shuffle(input, 5), slots: shuffle(slots.map((s) => ({ ...s, id: s.capacityId })), 3), seed: 99 });
  assert.deepEqual(sortById(first.assignments), sortById(second.assignments));
  assert.deepEqual(first.unallocated, second.unallocated);
});

test("a different seed may change tie-breaks but never violates capacity", () => {
  const input = candidates(16);
  for (const seed of [1, 2, 3, 4, 5]) {
    const { assignments } = allocateSeats({ candidates: input, slots, seed });
    for (const slot of slots) {
      const used = assignments.filter((a) => a.capacityId === slot.capacityId);
      assert.ok(used.length <= slot.totalSeats, `${slot.capacityId} over capacity with seed ${seed}`);
      assert.equal(new Set(used.map((a) => a.seatNumber)).size, used.length, "seat given twice");
      used.forEach((a) => assert.ok(a.seatNumber >= 1 && a.seatNumber <= slot.totalSeats));
    }
  }
});

test("every candidate gets exactly one seat while capacity lasts; the rest are reported", () => {
  const input = candidates(20); // 16 seats in total
  const { assignments, unallocated } = allocateSeats({ candidates: input, slots, seed: 7 });
  assert.equal(assignments.length, 16);
  assert.equal(unallocated.length, 4);
  assert.equal(new Set(assignments.map((a) => a.id)).size, assignments.length);
  assert.equal(new Set([...assignments.map((a) => a.id), ...unallocated.map((u) => u.id)]).size, 20);
});

test("earlier applicants get their first preference before later ones", () => {
  const input = Array.from({ length: 4 }, (_, i) => ({
    id: `x${i}`,
    applicationId: `x${i}`,
    submittedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    preferences: ["VNS", "KNP", "LKO"],
    needsGroundFloor: false,
  }));
  const tiny = [
    { capacityId: "v", districtCode: "VNS", totalSeats: 2, groundFloorSeats: 0 },
    { capacityId: "k", districtCode: "KNP", totalSeats: 2, groundFloorSeats: 0 },
  ];
  const byId = Object.fromEntries(allocateSeats({ candidates: input, slots: tiny, seed: 1 }).assignments.map((a) => [a.id, a]));
  assert.equal(byId.x0.preferenceMatched, 1);
  assert.equal(byId.x1.preferenceMatched, 1);
  assert.equal(byId.x2.preferenceMatched, 2);
  assert.equal(byId.x3.preferenceMatched, 2);
});

test("accessibility candidates get ground-floor seats even if they applied late", () => {
  const input = [
    { id: "early", applicationId: "a", submittedAt: "2026-01-01T00:00:00Z", preferences: ["LKO"], needsGroundFloor: false },
    { id: "late-pwd", applicationId: "b", submittedAt: "2026-01-02T00:00:00Z", preferences: ["LKO"], needsGroundFloor: true },
  ];
  const one = [{ capacityId: "g", districtCode: "LKO", totalSeats: 2, groundFloorSeats: 1 }];
  const byId = Object.fromEntries(allocateSeats({ candidates: input, slots: one, seed: 1 }).assignments.map((a) => [a.id, a]));
  assert.equal(byId["late-pwd"].isGroundFloor, true);
  assert.equal(byId["late-pwd"].seatNumber, 1);
  assert.equal(byId.early.isGroundFloor, false);
});

test("seats that are already taken are skipped", () => {
  const one = [{ capacityId: "t", districtCode: "LKO", totalSeats: 3, groundFloorSeats: 0, takenSeats: [1, 2] }];
  const { assignments, unallocated } = allocateSeats({ candidates: candidates(2).map((c) => ({ ...c, preferences: ["LKO"] })), slots: one, seed: 1 });
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].seatNumber, 3);
  assert.equal(unallocated.length, 1);
});
