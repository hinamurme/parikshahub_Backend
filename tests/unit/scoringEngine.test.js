const test = require("node:test");
const assert = require("node:assert/strict");
const { scoreSheet } = require("../../src/services/scoring-service/services/scoringEngine");

const key = [
  { questionNumber: 1, correctOptions: ["A"], isDropped: false },
  { questionNumber: 2, correctOptions: ["B", "C"], isDropped: false }, // two accepted answers
  { questionNumber: 3, correctOptions: ["D"], isDropped: false },
  { questionNumber: 4, correctOptions: ["A"], isDropped: true }, // dropped
];

test("correct +1, wrong -0.25, blank 0", () => {
  const result = scoreSheet({ 1: "A", 2: "D", 3: "" , 4: "B" }, key);
  assert.deepEqual(result, { correctCount: 1, wrongCount: 1, blankCount: 1, droppedCount: 1, rawScore: 1 + -0.25 + 0 + 1 });
});

test("any of several correct options scores +1", () => {
  assert.equal(scoreSheet({ 2: "B" }, key).correctCount, 1);
  assert.equal(scoreSheet({ 2: "C" }, key).correctCount, 1);
});

test("a dropped question gives +1 to everyone, even when left blank", () => {
  const blank = scoreSheet({}, key);
  assert.equal(blank.droppedCount, 1);
  assert.equal(blank.rawScore, 1);
});

test("multiple marks on one question count as wrong", () => {
  const result = scoreSheet({ 1: "AB" }, key);
  assert.equal(result.wrongCount, 1);
  assert.equal(result.correctCount, 0);
});

test("scores are exact (no floating point drift)", () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ questionNumber: i + 1, correctOptions: ["A"], isDropped: false }));
  const responses = Object.fromEntries(many.map((q) => [q.questionNumber, "B"]));
  assert.equal(scoreSheet(responses, many).rawScore, -25);
});
