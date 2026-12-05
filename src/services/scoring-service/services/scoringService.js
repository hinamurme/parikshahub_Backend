const prisma = require("../../../config/database");
const { extendLease } = require("../../../utils/jobQueue");
const { pageArgs } = require("../../../utils/validation");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const { SCORING_VERSION, scoreSheet } = require("./scoringEngine");
const { enqueueScoringJob } = require("./answerKeyService");

const CHUNK = 500;

// answer_sheet.uploaded -> keep the responses; score now if a final key exists.
async function receiveSheet(tx, payload) {
  const stored = await tx.sheetResponse.createMany({
    data: [{ answerSheetId: payload.answerSheetId, examId: payload.examId, shiftId: payload.shiftId, rollNumber: payload.rollNumber, responses: payload.responses }],
    skipDuplicates: true,
  });
  if (stored.count === 0) return; // same sheet delivered twice
  const finalKey = await tx.answerKeyVersion.findFirst({ where: { status: "FINAL", answerKey: { examId: payload.examId, shiftId: payload.shiftId } } });
  if (!finalKey) return; // scored when the final key is published
  const queued = await tx.scoringJob.findFirst({ where: { answerKeyVersionId: finalKey.id, status: "QUEUED" } });
  if (!queued) await enqueueScoringJob(tx, finalKey, "INITIAL");
}

// Sheets of the shift that have no score yet for this key + rules version.
const unscoredSheets = (job) =>
  prisma.sheetResponse.findMany({
    where: {
      examId: job.examId,
      shiftId: job.shiftId,
      scores: { none: { answerKeyVersionId: job.answerKeyVersionId, scoringVersion: SCORING_VERSION } },
    },
    take: CHUNK,
    orderBy: { answerSheetId: "asc" },
  });

async function scoreChunk(job, sheets, questions) {
  const rows = sheets.map((sheet) => ({
    answerSheetId: sheet.answerSheetId,
    rollNumber: sheet.rollNumber,
    examId: job.examId,
    shiftId: job.shiftId,
    answerKeyVersionId: job.answerKeyVersionId,
    scoringVersion: SCORING_VERSION,
    scoringJobId: job.id,
    ...scoreSheet(sheet.responses, questions),
  }));
  await prisma.$transaction([
    // unique (sheet, key version, scoring version): a retried chunk adds nothing twice
    prisma.score.createMany({ data: rows, skipDuplicates: true }),
    prisma.score.updateMany({
      where: { answerSheetId: { in: rows.map((r) => r.answerSheetId) }, answerKeyVersionId: { not: job.answerKeyVersionId } },
      data: { isCurrent: false },
    }),
  ]);
}

// Worker job. Crash-safe: work is chunked and every chunk is idempotent, so a
// re-claimed job simply continues with the sheets that are still unscored.
async function runScoringJob(job, { workerId, leaseSeconds }) {
  const keyVersion = await prisma.answerKeyVersion.findUnique({ where: { id: job.answerKeyVersionId }, include: { questions: true } });

  if (keyVersion.status === "FINAL") {
    for (let sheets = await unscoredSheets(job); sheets.length; sheets = await unscoredSheets(job)) {
      await scoreChunk(job, sheets, keyVersion.questions);
      await extendLease("scoring", job.id, workerId, leaseSeconds);
    }
  }
  await completeJob(job, keyVersion, workerId);
}

async function completeJob(job, keyVersion, workerId) {
  await prisma.$transaction(async (tx) => {
    const scores = await tx.score.findMany({ where: { scoringJobId: job.id } });
    const done = await tx.scoringJob.updateMany({
      where: { id: job.id, lockedBy: workerId, status: "RUNNING" },
      data: { status: "COMPLETED", completedAt: new Date(), sheetsScored: scores.length, lockedBy: null, lockedUntil: null },
    });
    if (done.count === 0 || scores.length === 0) return;
    await publish(tx, EVENTS.SCORING_COMPLETED, {
      jobId: job.id,
      type: job.type,
      examId: job.examId,
      shiftId: job.shiftId,
      answerKeyVersionId: keyVersion.id,
      answerKeyVersion: keyVersion.version,
      answerKeyStatus: keyVersion.status,
      scoringVersion: SCORING_VERSION,
      scores: scores.map((s) => ({
        scoreId: s.id,
        answerSheetId: s.answerSheetId,
        rollNumber: s.rollNumber,
        rawScore: Number(s.rawScore),
        correctCount: s.correctCount,
        wrongCount: s.wrongCount,
        scoredAt: s.createdAt.toISOString(),
      })),
    });
  });
}

async function listJobs({ examId, status, ...page }) {
  const where = { examId, status };
  const [items, total] = await Promise.all([
    prisma.scoringJob.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" } }),
    prisma.scoringJob.count({ where }),
  ]);
  return { items, total, ...page };
}

// Full scoring history of a sheet across key versions.
const scoreHistory = (answerSheetId) =>
  prisma.score.findMany({ where: { answerSheetId }, include: { keyVersion: { select: { version: true, status: true } } }, orderBy: { createdAt: "asc" } });

const listScores = ({ examId, shiftId, rollNumber }) =>
  prisma.score.findMany({ where: { examId, shiftId, rollNumber, isCurrent: true }, orderBy: { rollNumber: "asc" }, take: 1000 });

module.exports = { receiveSheet, runScoringJob, listJobs, scoreHistory, listScores };
