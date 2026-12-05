const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, startApi, api, staffToken, candidateToken, stopAll } = require("../helpers/testUtils");
const resultService = require("../../src/services/result-service/services/resultService");
const { ROLES } = require("../../src/utils/roles");

const EXAM = "90000000-0000-4000-8000-000000000001";
const officer = staffToken(ROLES.RESULT_OFFICER);

before(() => startApi());
after(() => stopAll());
beforeEach(resetDatabase);

async function seedResults() {
  const rows = [
    ["R1", "S1", 80, "UR"], ["R2", "S1", 60, "OBC"], ["R3", "S1", 70, "SC"],
    ["R4", "S2", 50, "UR"], ["R5", "S2", 30, "OBC"], ["R6", "S2", 40, "UR"],
  ];
  await prisma.result.createMany({
    data: rows.map(([rollNumber, shiftId, rawScore, category], i) => ({
      examId: EXAM, rollNumber, shiftId, rawScore, category,
      applicationId: `app-${i}`, candidateId: `cand-${rollNumber}`, candidateName: `Name ${rollNumber}`,
      dateOfBirth: new Date("2000-01-01"), applicationSubmittedAt: new Date("2026-10-01"),
      correctCount: 0, wrongCount: 0, scoredAt: new Date(),
      scoreId: `score-${rollNumber}`, answerKeyVersionId: `key-${shiftId}`, answerKeyStatus: "FINAL",
    })),
  });
  // The scoring service announced these as the current FINAL keys.
  await prisma.shiftKey.createMany({
    data: ["S1", "S2"].map((shiftId) => ({ examId: EXAM, shiftId, answerKeyVersionId: `key-${shiftId}`, version: 1, status: "FINAL" })),
  });
}

test("results stay hidden until the scheduled release time, then publish once", async () => {
  await seedResults();
  const created = await api("POST", `/api/results/exams/${EXAM}/revisions`, { token: officer, body: { reason: "Initial result" } });
  assert.equal(created.status, 201);
  const revision = created.body.data;
  assert.equal(revision.revisionNumber, 1);

  const candidate = candidateToken("cand-R4");
  const myResult = () => api("GET", `/api/results/me?examId=${EXAM}`, { token: candidate });
  assert.equal((await myResult()).body.data.published, false);

  const releaseAt = new Date(Date.now() + 1500).toISOString();
  assert.equal((await api("POST", `/api/results/revisions/${revision.id}/schedule`, { token: officer, body: { releaseAt } })).status, 200);
  assert.equal(await resultService.releaseDueRevisions(), 0, "not before releaseAt");
  assert.equal((await myResult()).body.data.published, false);

  await new Promise((resolve) => setTimeout(resolve, 1600));
  const [a, b] = await Promise.all([resultService.releaseDueRevisions(), resultService.releaseDueRevisions()]);
  assert.equal(a + b, 1, "released exactly once even with two schedulers");
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "result.published" } }), 1);

  const mine = (await myResult()).body.data;
  assert.equal(mine.published, true);
  // R4 tops shift S2 just as R1 tops S1 -> equal normalised scores, same wrong
  // answers and date of birth -> the final tie-break (roll number) puts R1 first.
  assert.equal(mine.overallRank, 2);
});

test("a revision is a new immutable numbered snapshot; publishing it supersedes the old one", async () => {
  await seedResults();
  const r1 = await resultService.createRevision(EXAM, "Initial result", "officer");
  await assert.rejects(resultService.createRevision(EXAM, "Nothing changed", "officer"), /Nothing changed since revision 1/);
  await resultService.scheduleRelease(r1.id, new Date());
  await resultService.releaseDueRevisions();
  const ranksV1 = await prisma.candidateRank.findMany({ where: { revisionId: r1.id }, orderBy: { overallRank: "asc" } });

  await prisma.result.update({ where: { examId_rollNumber: { examId: EXAM, rollNumber: "R6" } }, data: { rawScore: 55, scoredAt: new Date() } });
  const r2 = await resultService.createRevision(EXAM, "Re-scored after answer key revision", "officer");
  assert.equal(r2.revisionNumber, 2);
  await resultService.scheduleRelease(r2.id, new Date());
  await resultService.releaseDueRevisions();

  const statuses = Object.fromEntries((await prisma.resultRevision.findMany()).map((r) => [r.revisionNumber, r.status]));
  assert.deepEqual(statuses, { 1: "SUPERSEDED", 2: "PUBLISHED" });
  assert.deepEqual(await prisma.candidateRank.findMany({ where: { revisionId: r1.id }, orderBy: { overallRank: "asc" } }), ranksV1, "revision 1 untouched");
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "result.revised" } }), 1);
  await assert.rejects(resultService.scheduleRelease(r1.id, new Date()), /already superseded/);
});

test("shift statistics and normalisation parameters are stored with the revision", async () => {
  await seedResults();
  const revision = await resultService.createRevision(EXAM, "Initial result", "officer");
  const stored = await prisma.normalisationVersion.findUnique({ where: { id: revision.normalisationVersionId } });
  assert.equal(stored.shiftStats.S1.mean, 70);
  assert.equal(stored.shiftStats.S2.mean, 40);
  assert.equal(stored.globalStats.mean, 55);
  const merit = await prisma.meritList.findMany({ where: { revisionId: revision.id } });
  assert.deepEqual(merit.map((m) => m.category).sort(), ["ALL", "OBC", "SC", "UR"]);
});
