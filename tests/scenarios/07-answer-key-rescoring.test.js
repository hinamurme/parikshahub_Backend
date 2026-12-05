const { test, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, stopAll } = require("../helpers/testUtils");
const answerKeyService = require("../../src/services/scoring-service/services/answerKeyService");
const scoringService = require("../../src/services/scoring-service/services/scoringService");
const { runOnce } = require("../../src/workers/workerRunner");
const { handler: runScoringJob } = require("../../src/workers/scoringWorker");
const { claimJob } = require("../../src/utils/jobQueue");

const EXAM = "60000000-0000-4000-8000-000000000001";
const SHIFT = "60000000-0000-4000-8000-000000000002";

after(() => stopAll());
beforeEach(resetDatabase);

// Five questions; sheets designed so the revision changes scores predictably.
const SHEETS = {
  "S-1": { 1: "A", 2: "B", 3: "C", 4: "D", 5: "A" },
  "S-2": { 1: "A", 2: "B", 3: "D", 4: "D", 5: "" },
  "S-3": { 1: "B", 2: "", 3: "C", 4: "A", 5: "B" },
  "S-4": { 1: "", 2: "", 3: "", 4: "", 5: "" },
};
const KEY_V1 = [
  { questionNumber: 1, correctOptions: ["A"] },
  { questionNumber: 2, correctOptions: ["B"] },
  { questionNumber: 3, correctOptions: ["C"] },
  { questionNumber: 4, correctOptions: ["D"] },
  { questionNumber: 5, correctOptions: ["A"] },
];
// Revision: Q3 accepts C or D, Q5 is dropped.
const KEY_V2 = [...KEY_V1.slice(0, 2), { questionNumber: 3, correctOptions: ["C", "D"] }, KEY_V1[3], { questionNumber: 5, correctOptions: [], isDropped: true }];

// v1: S-2 = 3 right, 1 wrong, 1 blank = 2.75; S-3 = 1 right, 3 wrong = 0.25
// v2: S-2 gains Q3 (D now accepted) and Q5 (dropped) = 5; S-3 = 1 right, 2 wrong, 1 dropped = 1.5
const EXPECTED_V1 = { "S-1": 5, "S-2": 2.75, "S-3": 0.25, "S-4": 0 };
const EXPECTED_V2 = { "S-1": 5, "S-2": 5, "S-3": 1.5, "S-4": 1 };

async function receiveSheets() {
  let n = 0;
  for (const [rollNumber, responses] of Object.entries(SHEETS)) {
    await prisma.$transaction((tx) =>
      scoringService.receiveSheet(tx, { answerSheetId: `70000000-0000-4000-8000-00000000000${++n}`, examId: EXAM, shiftId: SHIFT, rollNumber, responses }),
    );
  }
}

const publishKey = (questions, status = "FINAL", reason) =>
  answerKeyService.createVersion({ examId: EXAM, shiftId: SHIFT, questions, status, reason }, "evaluator-1");

async function runScoringWorker(workerId = "scoring-1") {
  while (await runOnce({ queue: "scoring", workerId, handler: runScoringJob }));
}

const currentScores = async () =>
  Object.fromEntries((await prisma.score.findMany({ where: { isCurrent: true } })).map((s) => [s.rollNumber, Number(s.rawScore)]));

test("publishing a revised key re-scores every sheet against the new version", async () => {
  await receiveSheets();
  const v1 = await publishKey(KEY_V1);
  await runScoringWorker();
  assert.deepEqual(await currentScores(), EXPECTED_V1);

  const v2 = await publishKey(KEY_V2, "FINAL", "Objections upheld on Q3 and Q5");
  assert.equal((await prisma.answerKeyVersion.findUnique({ where: { id: v1.id } })).status, "SUPERSEDED");
  const rescore = await prisma.scoringJob.findFirst({ where: { answerKeyVersionId: v2.id } });
  assert.equal(rescore.type, "RESCORE");
  assert.equal(rescore.priority, 10);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "answer_key.revised" } }), 1);

  await runScoringWorker();
  assert.deepEqual(await currentScores(), EXPECTED_V2);

  // History is kept: every sheet has one score per key version, exactly one current.
  const all = await prisma.score.findMany();
  assert.equal(all.length, 8);
  for (const rollNumber of Object.keys(SHEETS)) {
    const own = all.filter((s) => s.rollNumber === rollNumber);
    assert.deepEqual(own.map((s) => s.answerKeyVersionId).sort(), [v1.id, v2.id].sort());
    assert.equal(own.filter((s) => s.isCurrent).length, 1);
  }
  // Every score references its sheet, key version and scoring rules version.
  assert.ok(all.every((s) => s.answerSheetId && s.answerKeyVersionId && s.scoringVersion === 1));

  // Result service is told about the new scores (one event per job with scores).
  const completed = await prisma.outboxEvent.findMany({ where: { eventType: "scoring.completed" }, orderBy: { occurredAt: "asc" } });
  assert.equal(completed.length, 2);
  assert.equal(completed[1].payload.answerKeyVersionId, v2.id);
  assert.equal(completed[1].payload.scores.find((s) => s.rollNumber === "S-3").rawScore, 1.5);
});

test("re-running scoring for the same version adds nothing", async () => {
  await receiveSheets();
  await publishKey(KEY_V1);
  await runScoringWorker();
  await answerKeyService.requestRescore({ examId: EXAM, shiftId: SHIFT });
  await runScoringWorker();
  assert.equal(await prisma.score.count(), 4);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "scoring.completed" } }), 1);
});

test("a scoring worker that crashes mid-job is recovered without double scores", async () => {
  await receiveSheets();
  await publishKey(KEY_V1);
  const abandoned = await claimJob("scoring", "crashed-worker", 1);
  assert.ok(abandoned);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await runScoringWorker("healthy-worker");
  const job = await prisma.scoringJob.findUnique({ where: { id: abandoned.id } });
  assert.equal(job.status, "COMPLETED");
  assert.equal(job.attempts, 2);
  assert.equal(await prisma.score.count(), 4);
});

test("sheets arriving after the final key are scored incrementally", async () => {
  await publishKey(KEY_V1);
  await runScoringWorker();
  await receiveSheets();
  await runScoringWorker();
  assert.deepEqual(await currentScores(), EXPECTED_V1);
});

test("a superseded key's pending job does not overwrite newer scores", async () => {
  await receiveSheets();
  await publishKey(KEY_V1); // INITIAL job queued but not run yet
  await publishKey(KEY_V2, "FINAL", "Corrected before scoring");
  await runScoringWorker();
  assert.deepEqual(await currentScores(), EXPECTED_V2);
  assert.equal(await prisma.score.count(), 4);
});
