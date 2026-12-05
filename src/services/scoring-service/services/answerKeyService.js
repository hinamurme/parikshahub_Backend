const prisma = require("../../../config/database");
const { notFound, conflict, badRequest } = require("../../../utils/AppError");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");

// Re-scoring jumps ahead of routine scoring work.
const RESCORE_PRIORITY = 10;

async function enqueueScoringJob(tx, keyVersion, type) {
  const answerKey = await tx.answerKey.findUnique({ where: { id: keyVersion.answerKeyId } });
  return tx.scoringJob.create({
    data: {
      examId: answerKey.examId,
      shiftId: answerKey.shiftId,
      answerKeyVersionId: keyVersion.id,
      type,
      priority: type === "RESCORE" ? RESCORE_PRIORITY : 0,
    },
  });
}

// Each call creates a NEW numbered version; versions are never edited.
// Publishing a FINAL version supersedes the previous final and triggers
// (re-)scoring of every sheet of that shift.
async function createVersion({ examId, shiftId, questions, status, reason }, createdBy) {
  const numbers = questions.map((q) => q.questionNumber);
  if (new Set(numbers).size !== numbers.length) throw badRequest("Question numbers must be unique");

  return prisma.$transaction(async (tx) => {
    const answerKey = await tx.answerKey.upsert({
      where: { examId_shiftId: { examId, shiftId } },
      create: { examId, shiftId },
      update: {},
    });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${answerKey.id}))`;
    const latest = await tx.answerKeyVersion.findFirst({ where: { answerKeyId: answerKey.id }, orderBy: { version: "desc" } });
    const previousFinal = await tx.answerKeyVersion.findFirst({ where: { answerKeyId: answerKey.id, status: "FINAL" } });

    if (status === "FINAL" && previousFinal) {
      await tx.answerKeyVersion.update({ where: { id: previousFinal.id }, data: { status: "SUPERSEDED" } });
    }
    const keyVersion = await tx.answerKeyVersion.create({
      data: {
        answerKeyId: answerKey.id,
        version: (latest?.version || 0) + 1,
        status,
        reason,
        createdBy,
        publishedAt: status === "DRAFT" ? null : new Date(),
        questions: { create: questions },
      },
    });

    if (status !== "DRAFT") {
      await publish(tx, EVENTS.ANSWER_KEY_PUBLISHED, { examId, shiftId, answerKeyVersionId: keyVersion.id, version: keyVersion.version, status });
    }
    if (status === "FINAL") {
      await enqueueScoringJob(tx, keyVersion, previousFinal ? "RESCORE" : "INITIAL");
      if (previousFinal) {
        await publish(tx, EVENTS.ANSWER_KEY_REVISED, {
          examId,
          shiftId,
          answerKeyVersionId: keyVersion.id,
          version: keyVersion.version,
          previousVersionId: previousFinal.id,
          reason,
        });
      }
    }
    await audit({ action: `ANSWER_KEY_${status}`, entityType: "AnswerKeyVersion", entityId: keyVersion.id, details: { version: keyVersion.version } }, tx);
    return keyVersion;
  });
}

const listVersions = ({ examId, shiftId }, includeDrafts) =>
  prisma.answerKeyVersion.findMany({
    where: { answerKey: { examId, shiftId }, status: includeDrafts ? undefined : { not: "DRAFT" } },
    include: { answerKey: true },
    orderBy: [{ answerKeyId: "asc" }, { version: "asc" }],
  });

async function getVersion(versionId, includeDrafts) {
  const version = await prisma.answerKeyVersion.findUnique({
    where: { id: versionId },
    include: { answerKey: true, questions: { orderBy: { questionNumber: "asc" } } },
  });
  if (!version || (!includeDrafts && version.status === "DRAFT")) throw notFound("Answer key version");
  return version;
}

// Manual re-score of the current FINAL key for a shift.
async function requestRescore({ examId, shiftId }) {
  const current = await prisma.answerKeyVersion.findFirst({ where: { status: "FINAL", answerKey: { examId, shiftId } } });
  if (!current) throw conflict("No final answer key for this shift");
  return prisma.$transaction((tx) => enqueueScoringJob(tx, current, "RESCORE"));
}

module.exports = { createVersion, listVersions, getVersion, requestRescore, enqueueScoringJob };
