// Invariant 6  - publish only when every mark is on its shift's CURRENT final key
//                (last year: a revised key reached two shifts but not the third).
// Scenario 12  - results go live at the announced minute for everyone at once
//                (clock is injectable), and lookups survive scoring being gone.
// Scenario 10/ - a corrected revision is a new numbered revision with a reason;
// invariant 7    the candidate can see why their marks changed.
// Scenario 18  - the merit list is deleted and rebuilt from history, identical.
const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, startApi, api, staffToken, candidateToken, stopAll } = require("../helpers/testUtils");
const resultService = require("../../src/services/result-service/services/resultService");
const clock = require("../../src/utils/clock");
const { ROLES } = require("../../src/utils/roles");

const EXAM = "91000000-0000-4000-8000-000000000001";
const officer = staffToken(ROLES.RESULT_OFFICER);

before(() => startApi());
after(() => stopAll());
beforeEach(resetDatabase);
afterEach(() => clock.set(null));

const ROWS = [
  ["R1", "S1", 80, "UR", 2], ["R2", "S1", 60, "OBC", 5], ["R3", "S1", 70, "SC", 1],
  ["R4", "S2", 50, "UR", 4], ["R5", "S2", 30, "OBC", 9], ["R6", "S2", 40, "UR", 3],
  ["R7", "S3", 90, "UR", 0], ["R8", "S3", 55, "EWS", 6], ["R9", "S3", 70, "ST", 2],
];

async function seed({ s3Key = "key-S3-v2" } = {}) {
  await prisma.result.createMany({
    data: ROWS.map(([rollNumber, shiftId, rawScore, category, wrongCount], i) => ({
      examId: EXAM, rollNumber, shiftId, rawScore, category, wrongCount, correctCount: 100,
      applicationId: `app-${i}`, candidateId: `cand-${rollNumber}`, candidateName: `Name ${rollNumber}`,
      dateOfBirth: new Date(`199${i}-01-01`), applicationSubmittedAt: new Date("2026-10-01"),
      scoredAt: new Date(), scoreId: `score-${rollNumber}-1`, answerKeyStatus: "FINAL",
      answerKeyVersionId: shiftId === "S3" ? s3Key : `key-${shiftId}-v2`,
    })),
  });
  // Scoring announced the revised (v2) FINAL key for all three shifts.
  await prisma.shiftKey.createMany({ data: ["S1", "S2", "S3"].map((s) => ({ examId: EXAM, shiftId: s, answerKeyVersionId: `key-${s}-v2`, version: 2, status: "FINAL" })) });
}

const lookup = (roll) => api("GET", `/api/results/me?examId=${EXAM}`, { token: candidateToken(`cand-${roll}`) });

test("a revision whose shift 3 marks still use the old key cannot be published", async () => {
  await seed({ s3Key: "key-S3-v1" }); // re-scoring of shift 3 never happened
  const r1 = await resultService.createRevision(EXAM, "Initial result", "officer");
  const res = await api("POST", `/api/results/revisions/${r1.id}/schedule`, { token: officer, body: { releaseAt: new Date().toISOString() } });
  assert.equal(res.status, 409);
  assert.match(res.body.error.message, /3 mark\(s\) were not scored with their shift's current final answer key/);
  const readiness = await api("GET", `/api/results/revisions/${r1.id}/readiness`, { token: officer });
  assert.equal(readiness.body.data.publishable, false);

  // Shift 3 is re-scored with v2 -> a new revision is publishable.
  await prisma.result.updateMany({ where: { examId: EXAM, shiftId: "S3" }, data: { answerKeyVersionId: "key-S3-v2", scoreId: "rescored" } });
  await assert.rejects(resultService.scheduleRelease(r1.id, new Date()), /changed or arrived after this revision was built/);
  const r2 = await resultService.createRevision(EXAM, "Shift 3 re-scored with the revised key", "officer");
  assert.deepEqual((await resultService.getReadiness(r2.id)).blockers, []);
});

test("results go live at the announced minute for everyone, even before the scheduler runs", async () => {
  await seed();
  const r1 = await resultService.createRevision(EXAM, "Initial result", "officer");
  clock.set("2027-04-01T10:00:00+05:30");
  const releaseAt = new Date("2027-04-01T12:00:00+05:30");
  await resultService.scheduleRelease(r1.id, releaseAt);

  clock.set("2027-04-01T11:59:59+05:30");
  assert.equal((await lookup("R1")).body.data.published, false);
  assert.equal(await resultService.releaseDueRevisions(), 0);

  clock.set(releaseAt);
  // Visible to every candidate at that instant; the scheduler has not run yet.
  const [a, b] = await Promise.all([lookup("R1"), lookup("R9")]);
  assert.equal(a.body.data.published, true);
  assert.equal(b.body.data.published, true);

  assert.equal(await resultService.releaseDueRevisions(), 1);
  const published = await prisma.resultRevision.findUnique({ where: { id: r1.id } });
  assert.equal(published.publishedAt.toISOString(), releaseAt.toISOString(), "published at the announced minute");
});

test("lookups keep working with every scoring / scanning record gone", async () => {
  await seed();
  const r1 = await resultService.createRevision(EXAM, "Initial result", "officer");
  await resultService.scheduleRelease(r1.id, new Date(Date.now() - 1000));
  await resultService.releaseDueRevisions();
  await prisma.$executeRawUnsafe('TRUNCATE "scoring"."Score", "scoring"."ScoringJob", "scanning"."AnswerSheet" CASCADE');
  const res = await lookup("R7");
  assert.equal(res.status, 200);
  assert.equal(res.body.data.overallRank, 1);
});

test("a corrected revision is numbered, explained, and the candidate sees why marks changed", async () => {
  await seed();
  const r1 = await resultService.createRevision(EXAM, "Initial result", "officer");
  await resultService.scheduleRelease(r1.id, new Date(Date.now() - 1000));
  await resultService.releaseDueRevisions();
  const before = (await lookup("R4")).body.data;

  await prisma.result.update({ where: { examId_rollNumber: { examId: EXAM, rollNumber: "R4" } }, data: { rawScore: 58, scoreId: "score-R4-2" } });
  const r2 = await resultService.createRevision(EXAM, "Objection on Q12 upheld; R4 re-evaluated", "officer");
  await resultService.scheduleRelease(r2.id, new Date(Date.now() - 1000));
  await resultService.releaseDueRevisions();

  const after = (await lookup("R4")).body.data;
  assert.equal(after.revisionNumber, 2);
  assert.equal(after.revisionReason, "Objection on Q12 upheld; R4 re-evaluated");
  assert.deepEqual(after.history.map((h) => [h.revisionNumber, h.reason, h.rawScore]), [
    [1, "Initial result", before.rawScore],
    [2, "Objection on Q12 upheld; R4 re-evaluated", 58],
  ]);
  assert.ok(after.answerKeyVersionId && after.scoreId && after.normalisationVersion, "every mark is traceable");
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "result.revised" } }), 1);
  const revised = await prisma.outboxEvent.findFirst({ where: { eventType: "result.revised" } });
  assert.equal(revised.payload.reason, "Objection on Q12 upheld; R4 re-evaluated");
});

test("a deleted merit list is rebuilt from history and matches the published one exactly", async () => {
  await seed();
  const r1 = await resultService.createRevision(EXAM, "Initial result", "officer");
  await resultService.scheduleRelease(r1.id, new Date(Date.now() - 1000));
  await resultService.releaseDueRevisions();
  const snapshot = async () => ({
    ranks: (await prisma.candidateRank.findMany({ where: { revisionId: r1.id }, orderBy: { overallRank: "asc" } })).map(({ id: _id, ...r }) => ({ ...r, rawScore: String(r.rawScore), normalisedScore: String(r.normalisedScore) })),
    merit: (await prisma.meritList.findMany({ where: { revisionId: r1.id }, orderBy: { category: "asc" } })).map(({ id: _id, ...m }) => ({ ...m, topScore: String(m.topScore), lowestScore: String(m.lowestScore) })),
  });
  const published = await snapshot();

  // Disaster: the merit list is deleted.
  await prisma.candidateRank.deleteMany({ where: { revisionId: r1.id } });
  await prisma.meritList.deleteMany({ where: { revisionId: r1.id } });
  // Meanwhile live marks moved on - the rebuild must NOT use them.
  await prisma.result.updateMany({ where: { examId: EXAM }, data: { rawScore: 1 } });

  const rebuilt = await api("POST", `/api/results/revisions/${r1.id}/rebuild`, { token: officer });
  assert.equal(rebuilt.status, 200);
  assert.equal(rebuilt.body.data.verifiedAgainstPublished, true);
  assert.deepEqual(await snapshot(), published);

  // Tampered history is detected instead of silently producing a different list.
  await prisma.revisionInput.update({ where: { revisionId_rollNumber: { revisionId: r1.id, rollNumber: "R2" } }, data: { rawScore: 99 } });
  assert.equal((await api("POST", `/api/results/revisions/${r1.id}/rebuild`, { token: officer })).status, 409);
});
