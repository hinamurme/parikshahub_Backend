const prisma = require("../../../config/database");
const storage = require("../../../config/storage");
const { notFound, conflict, forbidden } = require("../../../utils/AppError");
const { pageArgs } = require("../../../utils/validation");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const qrToken = require("./qrToken");

const NORMAL_PRIORITY = 0;
const REGENERATION_PRIORITY = 10; // re-issued cards jump the queue

// Retires every older version: queued work is superseded, issued cards are invalidated.
async function retireVersions(tx, admitCardId, reason) {
  await tx.admitCardVersion.updateMany({
    where: { admitCardId, status: { in: ["QUEUED", "GENERATING", "FAILED"] } },
    data: { status: "SUPERSEDED", lockedBy: null, lockedUntil: null },
  });
  await tx.admitCardVersion.updateMany({
    where: { admitCardId, status: "GENERATED" },
    data: { status: "INVALIDATED", invalidatedAt: new Date(), invalidationReason: reason },
  });
}

async function queueVersion(tx, card, details, priority, reason) {
  const version = card.currentVersion + 1;
  await retireVersions(tx, card.id, reason);
  await tx.admitCard.update({ where: { id: card.id }, data: { currentVersion: version, status: "ACTIVE" } });
  const created = await tx.admitCardVersion.create({ data: { admitCardId: card.id, version, details, priority } });
  await publish(tx, EVENTS.ADMIT_CARD_GENERATION_REQUESTED, {
    admitCardId: card.id,
    version,
    applicationId: card.applicationId,
    rollNumber: card.rollNumber,
    priority,
  });
  return created;
}

// allocation.completed -> queue a new card version (re-allocation = high priority).
async function requestCard(tx, payload) {
  const card = await tx.admitCard.upsert({
    where: { examId_applicationId: { examId: payload.examId, applicationId: payload.applicationId } },
    create: { examId: payload.examId, applicationId: payload.applicationId, candidateId: payload.candidateId, rollNumber: payload.rollNumber },
    update: { rollNumber: payload.rollNumber },
  });
  const details = {
    examName: payload.examName,
    rollNumber: payload.rollNumber,
    seatNumber: payload.seatNumber,
    isGroundFloor: payload.isGroundFloor,
    needsScribe: payload.needsScribe,
    candidate: payload.candidate,
    centre: payload.centre,
    shift: payload.shift,
    allocationVersion: payload.allocationVersion,
  };
  const priority = payload.isReallocation ? REGENERATION_PRIORITY : NORMAL_PRIORITY;
  return queueVersion(tx, card, details, priority, "Seat re-allocated");
}

// candidate.photo.updated -> re-issue only this candidate's active cards, ahead
// of any bulk run. Idempotent (same photo = no-op) and order-safe (an older
// photo event never replaces a newer photo).
async function onPhotoUpdated(tx, { candidateId, photoKey, uploadedAt }) {
  const cards = await tx.admitCard.findMany({ where: { candidateId, status: "ACTIVE" } });
  const reissued = [];
  for (const card of cards) {
    const latest = await tx.admitCardVersion.findUnique({ where: { admitCardId_version: { admitCardId: card.id, version: card.currentVersion } } });
    if (!latest) continue;
    const candidate = latest.details.candidate || {};
    if (candidate.photoKey === photoKey) continue;
    if (candidate.photoUploadedAt && new Date(candidate.photoUploadedAt) > new Date(uploadedAt)) continue;
    const details = { ...latest.details, candidate: { ...candidate, photoKey, photoUploadedAt: uploadedAt } };
    await queueVersion(tx, card, details, REGENERATION_PRIORITY, "Candidate photo updated");
    reissued.push(card.id);
  }
  return reissued;
}

async function invalidateCard(tx, admitCardId, reason) {
  const card = await tx.admitCard.findUnique({ where: { id: admitCardId } });
  await retireVersions(tx, admitCardId, reason);
  await tx.admitCard.update({ where: { id: admitCardId }, data: { status: "INVALIDATED" } });
  await publish(tx, EVENTS.ADMIT_CARD_INVALIDATED, {
    admitCardId,
    applicationId: card.applicationId,
    candidateId: card.candidateId,
    rollNumber: card.rollNumber,
    reason,
  });
}

// allocation.cancelled -> the issued card must no longer be accepted at the gate.
async function onAllocationCancelled(tx, { examId, applicationId, reason }) {
  const card = await tx.admitCard.findUnique({ where: { examId_applicationId: { examId, applicationId } } });
  if (card) await invalidateCard(tx, card.id, reason);
}

// ── staff actions ──

async function regenerate(admitCardId, reason) {
  return prisma.$transaction(async (tx) => {
    const card = await tx.admitCard.findUnique({ where: { id: admitCardId } });
    if (!card) throw notFound("Admit card");
    const latest = await tx.admitCardVersion.findUnique({ where: { admitCardId_version: { admitCardId, version: card.currentVersion } } });
    if (!latest) throw conflict("Card has no version to regenerate from");
    const created = await queueVersion(tx, card, latest.details, REGENERATION_PRIORITY, `Regenerated: ${reason}`);
    await audit({ action: "ADMIT_CARD_REGENERATED", entityType: "AdmitCard", entityId: admitCardId, details: { reason } }, tx);
    return created;
  });
}

async function invalidate(admitCardId, reason) {
  await prisma.$transaction(async (tx) => {
    const card = await tx.admitCard.findUnique({ where: { id: admitCardId } });
    if (!card) throw notFound("Admit card");
    await invalidateCard(tx, admitCardId, reason);
    await audit({ action: "ADMIT_CARD_INVALIDATED", entityType: "AdmitCard", entityId: admitCardId, details: { reason } }, tx);
  });
  return { invalidated: true };
}

// ── candidate & verification ──

const versionView = (card, version) => ({
  admitCardId: card.id,
  examId: card.examId,
  rollNumber: card.rollNumber,
  cardStatus: card.status,
  version: version?.version ?? null,
  generationStatus: version?.status ?? null,
  generatedAt: version?.generatedAt ?? null,
});

// Candidate status ("where is my admit card?"): state of the current version
// and, while it waits, how many jobs are ahead of it in the queue (same order
// the workers claim: priority first, then nextRunAt).
async function getMyCards(candidateId) {
  const cards = await prisma.admitCard.findMany({ where: { candidateId }, include: { versions: true } });
  return Promise.all(
    cards.map(async (card) => {
      const version = card.versions.find((v) => v.version === card.currentVersion);
      const view = versionView(card, version);
      if (version?.status === "QUEUED") {
        view.queuePosition =
          1 +
          (await prisma.admitCardVersion.count({
            where: {
              status: "QUEUED",
              OR: [{ priority: { gt: version.priority } }, { priority: version.priority, nextRunAt: { lt: version.nextRunAt } }],
            },
          }));
      }
      return view;
    }),
  );
}

async function getMyCardPdf(candidateId, admitCardId) {
  const card = await prisma.admitCard.findUnique({ where: { id: admitCardId } });
  if (!card) throw notFound("Admit card");
  if (card.candidateId !== candidateId) throw forbidden();
  const version = await prisma.admitCardVersion.findUnique({
    where: { admitCardId_version: { admitCardId, version: card.currentVersion } },
  });
  if (card.status !== "ACTIVE" || version?.status !== "GENERATED") throw conflict("Admit card is not available yet");
  return { buffer: await storage.getObject(version.pdfKey), fileName: `admit-card-${card.rollNumber}-v${version.version}.pdf` };
}

async function verify(token, verifiedBy) {
  const claims = qrToken.verify(token);
  let result = "INVALID_SIGNATURE";
  let version = null;
  if (claims) {
    version = await prisma.admitCardVersion.findUnique({
      where: { admitCardId_version: { admitCardId: claims.cardId, version: claims.version } },
      include: { admitCard: true },
    });
    if (!version) result = "NOT_FOUND";
    else if (version.status === "INVALIDATED" || version.admitCard.status === "INVALIDATED") result = "INVALIDATED";
    else if (version.version !== version.admitCard.currentVersion || version.status === "SUPERSEDED") result = "SUPERSEDED";
    else if (version.status !== "GENERATED") result = "NOT_GENERATED";
    else result = "VALID";
  }
  await prisma.qRVerification.create({
    data: { admitCardVersionId: version?.id, rollNumber: claims?.rollNumber, result, verifiedBy },
  });
  const valid = result === "VALID";
  return {
    valid,
    result,
    rollNumber: claims?.rollNumber,
    candidate: valid ? { name: version.details.candidate.fullName, centre: version.details.centre.code, shift: version.details.shift.code, seat: version.details.seatNumber } : undefined,
  };
}

async function listCards({ examId, status, ...page }) {
  const where = { examId, status };
  const [items, total] = await Promise.all([
    prisma.admitCard.findMany({ where, ...pageArgs(page), orderBy: { rollNumber: "asc" } }),
    prisma.admitCard.count({ where }),
  ]);
  return { items, total, ...page };
}

async function jobSummary() {
  const rows = await prisma.admitCardVersion.groupBy({ by: ["status"], _count: true });
  return Object.fromEntries(rows.map((row) => [row.status, row._count]));
}

async function retryFailed() {
  const { count } = await prisma.admitCardVersion.updateMany({
    where: { status: "FAILED" },
    data: { status: "QUEUED", attempts: 0, nextRunAt: new Date(), lastError: null },
  });
  return { requeued: count };
}

module.exports = {
  requestCard,
  onPhotoUpdated,
  onAllocationCancelled,
  regenerate,
  invalidate,
  getMyCards,
  getMyCardPdf,
  verify,
  listCards,
  jobSummary,
  retryFailed,
};
