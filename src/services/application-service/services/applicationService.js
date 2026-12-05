const { randomBytes } = require("node:crypto");
const prisma = require("../../../config/database");
const { notFound, conflict, unprocessable, forbidden } = require("../../../utils/AppError");
const { can } = require("../../../utils/permissions");
const { pageArgs } = require("../../../utils/validation");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");

const newApplicationNumber = () => `APP-${randomBytes(5).toString("hex").toUpperCase()}`;
const preferenceRows = (codes) => codes.map((districtCode, index) => ({ districtCode, preferenceOrder: index + 1 }));
const withPreferences = { preferences: { orderBy: { preferenceOrder: "asc" } } };

async function createApplication(candidateId, { examId, preferences, needsScribe, needsGroundFloor }) {
  const existing = await prisma.candidateApplication.findUnique({ where: { candidateId_examId: { candidateId, examId } } });
  if (existing) throw conflict("You have already applied for this exam", { applicationId: existing.id });

  const application = await prisma.candidateApplication.create({
    data: {
      candidateId,
      examId,
      applicationNumber: newApplicationNumber(),
      needsScribe,
      needsGroundFloor,
      preferences: { create: preferenceRows(preferences) },
    },
    include: withPreferences,
  });
  await audit({ action: "APPLICATION_CREATED", entityType: "Application", entityId: application.id });
  return application;
}

async function getOwnedDraft(candidateId, applicationId) {
  const application = await prisma.candidateApplication.findUnique({ where: { id: applicationId } });
  if (!application || application.candidateId !== candidateId) throw notFound("Application");
  if (application.status !== "DRAFT") throw conflict("Application has already been submitted");
  return application;
}

async function updatePreferences(candidateId, applicationId, preferences) {
  await getOwnedDraft(candidateId, applicationId);
  return prisma.$transaction(async (tx) => {
    await tx.candidatePreference.deleteMany({ where: { applicationId } });
    await tx.candidatePreference.createMany({ data: preferenceRows(preferences).map((row) => ({ ...row, applicationId })) });
    return tx.candidateApplication.findUnique({ where: { id: applicationId }, include: withPreferences });
  });
}

function missingRequirements(candidate, user) {
  const documentTypes = new Set(candidate.documents.map((d) => d.type));
  const missing = [];
  if (!user.phoneVerifiedAt) missing.push("verified mobile number");
  if (!candidate.photo) missing.push("photograph");
  if (!candidate.address) missing.push("address");
  if (!documentTypes.has("ID_PROOF")) missing.push("ID proof");
  if (candidate.category !== "UR" && !documentTypes.has("CATEGORY_CERTIFICATE")) missing.push("category certificate");
  if (candidate.isPwd && !documentTypes.has("DISABILITY_CERTIFICATE")) missing.push("disability certificate");
  return missing;
}

async function submitApplication(candidateId, applicationId) {
  const application = await getOwnedDraft(candidateId, applicationId);
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    include: { photo: true, address: true, documents: true, user: true },
  });
  const missing = missingRequirements(candidate, candidate.user);
  if (missing.length) throw unprocessable(`Complete your profile before submitting: ${missing.join(", ")}`, { missing });

  return prisma.$transaction(async (tx) => {
    const submittedAt = new Date();
    // Conditional update: a double-click can never submit (and emit) twice.
    const updated = await tx.candidateApplication.updateMany({
      where: { id: applicationId, status: "DRAFT" },
      data: { status: "SUBMITTED", submittedAt },
    });
    if (updated.count === 0) throw conflict("Application has already been submitted");

    const preferences = await tx.candidatePreference.findMany({ where: { applicationId }, orderBy: { preferenceOrder: "asc" } });
    await publish(tx, EVENTS.APPLICATION_SUBMITTED, {
      applicationId,
      applicationNumber: application.applicationNumber,
      candidateId,
      examId: application.examId,
      submittedAt: submittedAt.toISOString(),
      preferences: preferences.map((p) => p.districtCode),
      needsScribe: application.needsScribe,
      // Scribe candidates also need an accessible (ground-floor) seat.
      needsGroundFloor: application.needsGroundFloor || application.needsScribe,
      candidate: {
        fullName: candidate.fullName,
        fatherName: candidate.fatherName,
        dateOfBirth: candidate.dateOfBirth.toISOString().slice(0, 10),
        gender: candidate.gender,
        category: candidate.category,
        isPwd: candidate.isPwd,
        photoKey: candidate.photo.storageKey,
      },
    });
    await audit({ action: "APPLICATION_SUBMITTED", entityType: "Application", entityId: applicationId }, tx);
    return tx.candidateApplication.findUnique({ where: { id: applicationId }, include: withPreferences });
  });
}

async function getApplication(user, applicationId) {
  const application = await prisma.candidateApplication.findUnique({ where: { id: applicationId }, include: withPreferences });
  if (!application) throw notFound("Application");
  // Own application, or staff explicitly allowed to read applications.
  if (!can(user, "application:read") && application.candidateId !== user.candidateId) throw forbidden();
  return application;
}

const listMyApplications = (candidateId) =>
  prisma.candidateApplication.findMany({ where: { candidateId }, include: withPreferences, orderBy: { createdAt: "desc" } });

async function listApplications({ examId, status, ...page }) {
  const where = { examId, status };
  const [items, total] = await Promise.all([
    prisma.candidateApplication.findMany({ where, ...pageArgs(page), orderBy: { submittedAt: "asc" } }),
    prisma.candidateApplication.count({ where }),
  ]);
  return { items, total, ...page };
}

// Used by event consumers to move the status forward. Only moves from the
// listed states, so out-of-order or repeated events cannot move it backwards.
async function advanceStatus(tx, applicationId, status, fromStatuses) {
  const updated = await tx.candidateApplication.updateMany({
    where: { id: applicationId, status: { in: fromStatuses } },
    data: { status },
  });
  if (updated.count > 0) {
    await audit({ action: `STATUS_${status}`, entityType: "Application", entityId: applicationId }, tx);
  }
}

module.exports = {
  createApplication,
  updatePreferences,
  submitApplication,
  getApplication,
  listMyApplications,
  listApplications,
  advanceStatus,
};
