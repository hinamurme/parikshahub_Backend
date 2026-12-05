const prisma = require("../../../config/database");
const { notFound, conflict, badRequest } = require("../../../utils/AppError");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");

// Candidates object to a PROVISIONAL key; a fee payment is created by the
// payment service from objection.created.
async function fileObjection(candidateId, { answerKeyVersionId, questionNumber, claimedOptions, justification }) {
  const version = await prisma.answerKeyVersion.findUnique({ where: { id: answerKeyVersionId }, include: { questions: true } });
  if (!version) throw notFound("Answer key version");
  if (version.status !== "PROVISIONAL") throw conflict("Objections can only be raised against a provisional answer key");
  if (!version.questions.some((q) => q.questionNumber === questionNumber)) throw badRequest("No such question in this key");

  return prisma.$transaction(async (tx) => {
    const objection = await tx.answerKeyObjection.create({
      data: { candidateId, answerKeyVersionId, questionNumber, claimedOptions, justification },
    });
    await publish(tx, EVENTS.OBJECTION_CREATED, { objectionId: objection.id, candidateId, answerKeyVersionId, questionNumber });
    return objection;
  });
}

// payment.succeeded (objection fee) -> objection enters the review queue.
async function markPaid(tx, { purpose, referenceId }) {
  if (purpose !== "OBJECTION_FEE") return;
  await tx.answerKeyObjection.updateMany({ where: { id: referenceId, status: "PAYMENT_PENDING" }, data: { status: "SUBMITTED" } });
}

// A decision is recorded exactly once (ObjectionReview.objectionId is unique
// and the status must still be SUBMITTED); objection.decided triggers the
// fee refund for upheld objections in the payment service.
async function reviewObjection(objectionId, { decision, remarks }, reviewerId) {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.answerKeyObjection.updateMany({ where: { id: objectionId, status: "SUBMITTED" }, data: { status: decision } });
    if (updated.count === 0) {
      const exists = await tx.answerKeyObjection.findUnique({ where: { id: objectionId } });
      if (!exists) throw notFound("Objection");
      throw conflict(`Objection cannot be reviewed while ${exists.status}`);
    }
    const review = await tx.objectionReview.create({ data: { objectionId, reviewerId, decision, remarks } });
    const objection = await tx.answerKeyObjection.findUnique({ where: { id: objectionId } });
    await publish(tx, EVENTS.OBJECTION_DECIDED, {
      objectionId,
      candidateId: objection.candidateId,
      answerKeyVersionId: objection.answerKeyVersionId,
      questionNumber: objection.questionNumber,
      decision,
    });
    await audit({ action: `OBJECTION_${decision}`, entityType: "AnswerKeyObjection", entityId: objectionId }, tx);
    return review;
  });
}

const listMine = (candidateId) =>
  prisma.answerKeyObjection.findMany({ where: { candidateId }, include: { review: true }, orderBy: { createdAt: "desc" } });

const listObjections = ({ status, answerKeyVersionId }) =>
  prisma.answerKeyObjection.findMany({ where: { status, answerKeyVersionId }, include: { review: true }, orderBy: { createdAt: "asc" }, take: 500 });

module.exports = { fileObjection, markPaid, reviewObjection, listMine, listObjections };
