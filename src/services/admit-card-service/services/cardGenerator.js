const prisma = require("../../../config/database");
const storage = require("../../../config/storage");
const { sha256 } = require("../../../utils/crypto");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const { renderAdmitCard } = require("./pdfRenderer");
const qrToken = require("./qrToken");
const logger = require("../../../utils/logger");

async function loadPhoto(photoKey) {
  if (!photoKey) return null;
  try {
    return await storage.getObject(photoKey);
  } catch (error) {
    throw new Error(`Candidate photo unavailable: ${error.message}`); // retried with backoff
  }
}

// Worker job: generate one admit card version.
// Idempotent: the PDF key is fixed per (card, version), so a retry after a
// crash overwrites the same object, and the final status change only succeeds
// for the worker that still holds the lease.
async function generateCardVersion(job, { workerId }) {
  const card = await prisma.admitCard.findUnique({ where: { id: job.admitCardId } });
  if (job.version !== card.currentVersion) {
    await prisma.admitCardVersion.updateMany({
      where: { id: job.id, lockedBy: workerId },
      data: { status: "SUPERSEDED", lockedBy: null, lockedUntil: null },
    });
    return;
  }

  const token = qrToken.sign({ cardId: card.id, version: job.version, rollNumber: card.rollNumber });
  const pdf = await renderAdmitCard({ details: job.details, version: job.version, qrToken: token, photo: await loadPhoto(job.details.candidate.photoKey) });
  const logicalPdfKey = `admit-cards/${card.examId}/${card.rollNumber}/v${job.version}.pdf`;
  const pdfKey = await storage.putObject(logicalPdfKey, pdf, "application/pdf");

  await prisma.$transaction(async (tx) => {
    const done = await tx.admitCardVersion.updateMany({
      where: { id: job.id, lockedBy: workerId, status: "GENERATING" },
      data: { status: "GENERATED", pdfKey, pdfSha256: sha256(pdf), qrToken: token, generatedAt: new Date(), lockedBy: null, lockedUntil: null, lastError: null },
    });
    if (done.count === 0) {
      logger.warn("lost lease before completing admit card", { versionId: job.id });
      return;
    }
    await publish(tx, EVENTS.ADMIT_CARD_GENERATED, {
      admitCardId: card.id,
      version: job.version,
      examId: card.examId,
      applicationId: card.applicationId,
      candidateId: card.candidateId,
      rollNumber: card.rollNumber,
      examName: job.details.examName,
      centre: job.details.centre.name,
      shiftStartsAt: job.details.shift.startsAt,
    });
  });
}

module.exports = { generateCardVersion };
