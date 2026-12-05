const test = require("node:test");
const assert = require("node:assert/strict");
const { normalise, normaliseScore } = require("../../src/services/result-service/services/normalisation");
const { rank } = require("../../src/services/result-service/services/ranking");
const { selectCandidates } = require("../../src/services/department-service/services/selection");

test("normalisation maps each shift onto the overall mean and spread", () => {
  const entries = [
    { rollNumber: "A1", shiftId: "easy", rawScore: 80 },
    { rollNumber: "A2", shiftId: "easy", rawScore: 60 },
    { rollNumber: "B1", shiftId: "hard", rawScore: 50 },
    { rollNumber: "B2", shiftId: "hard", rawScore: 30 },
  ];
  const { shiftStats, globalStats, scored } = normalise(entries);
  assert.equal(shiftStats.easy.mean, 70);
  assert.equal(shiftStats.hard.mean, 40);
  assert.equal(globalStats.mean, 55);
  const byRoll = Object.fromEntries(scored.map((s) => [s.rollNumber, s.normalisedScore]));
  // top of each shift lands on the same normalised score
  assert.equal(byRoll.A1, byRoll.B1);
  assert.equal(byRoll.A2, byRoll.B2);
  // formula: globalMean + (raw - shiftMean) * globalSD / shiftSD
  // spec formula: (raw - shiftMean) / shiftSD * overallSD + overallMean, rounded to 2 decimals
  assert.equal(byRoll.A1, Math.round(((80 - 70) / 10 * globalStats.sd + 55) * 100) / 100);
  assert.equal(byRoll.A1, 73.03);
});

test("a shift with no spread only gets the mean shift", () => {
  assert.equal(normaliseScore(40, { mean: 40, sd: 0 }, { mean: 50, sd: 10 }), 50);
});

test("ranking applies the documented tie-break order", () => {
  const base = { normalisedScore: 70, rawScore: 70, wrongCount: 2, dateOfBirth: "2000-01-01", applicationSubmittedAt: "2026-01-01T00:00:00Z", category: "UR" };
  const ranked = rank([
    { ...base, rollNumber: "R6" },
    { ...base, rollNumber: "R5", applicationSubmittedAt: "2025-12-31T00:00:00Z" }, // earlier submission
    { ...base, rollNumber: "R4", dateOfBirth: "1999-01-01" }, // older
    { ...base, rollNumber: "R3", wrongCount: 1 }, // fewer wrong
    { ...base, rollNumber: "R2", rawScore: 10 }, // raw score is NOT a tie-break: same as R6 except roll number
    { ...base, rollNumber: "R1", normalisedScore: 71 }, // higher normalised
    { ...base, rollNumber: "R7" }, // identical to R6 -> roll number decides
  ]);
  assert.deepEqual(ranked.map((r) => r.rollNumber), ["R1", "R3", "R4", "R5", "R2", "R6", "R7"]);
  assert.deepEqual(ranked.map((r) => r.overallRank), [1, 2, 3, 4, 5, 6, 7]);
});

test("selection fills UR seats by overall merit, reserved seats by category merit, one post per candidate", () => {
  const ranks = [
    { rollNumber: "1", category: "OBC", overallRank: 1 },
    { rollNumber: "2", category: "UR", overallRank: 2 },
    { rollNumber: "3", category: "SC", overallRank: 3 },
    { rollNumber: "4", category: "OBC", overallRank: 4 },
    { rollNumber: "5", category: "SC", overallRank: 5 },
  ];
  const posts = [
    { id: "p1", code: "P1", priority: 1, vacancies: { UR: 2, OBC: 1 } },
    { id: "p2", code: "P2", priority: 2, vacancies: { SC: 1 } },
  ];
  const picked = selectCandidates(posts, ranks).map((s) => [s.postId, s.selectedAgainst, s.rollNumber]);
  assert.deepEqual(picked, [
    ["p1", "UR", "1"], // OBC topper takes an open seat on merit
    ["p1", "UR", "2"],
    ["p1", "OBC", "4"],
    ["p2", "SC", "3"],
  ]);
});
