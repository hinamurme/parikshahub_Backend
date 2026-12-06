const prisma = require("../../../config/database");
const storage = require("../../../config/storage");
const { sha256 } = require("../../../utils/crypto");
const { notFound } = require("../../../utils/AppError");
const { maskPhone } = require("../../../utils/mask");
const { pageArgs } = require("../../../utils/validation");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const logger = require("../../../utils/logger");
const { AppError } = require("../../../utils/AppError");

const EXTENSIONS = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

// Storage keys are internal; clients only ever see metadata.
const fileMeta = ({ mimeType, sizeBytes, uploadedAt, fileName, type }) => ({ type, fileName, mimeType, sizeBytes, uploadedAt });

async function getProfile(candidateId) {
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    include: { address: true, photo: true, documents: true },
  });
  if (!candidate) throw notFound("Candidate");
  const { photo, documents, ...profile } = candidate;
  return { ...profile, photo: photo ? fileMeta(photo) : null, documents: documents.map(fileMeta) };
}

async function updateProfile(candidateId, data) {
  await prisma.candidate.update({ where: { id: candidateId }, data });
  await audit({ action: "PROFILE_UPDATED", entityType: "Candidate", entityId: candidateId, details: { fields: Object.keys(data) } });
  return getProfile(candidateId);
}

async function saveAddress(candidateId, address) {
  return prisma.candidateAddress.upsert({
    where: { candidateId },
    create: { candidateId, ...address },
    update: address,
  });
}

async function storeFile(candidateId, name, file) {
  const hash = sha256(file.buffer);
  const key = `candidates/${candidateId}/${name}-${hash.slice(0, 16)}.${EXTENSIONS[file.detectedMime]}`;
  let storageKey;
  try {
    storageKey = await storage.putObject(key, file.buffer, file.detectedMime);
  } catch (error) {
    logger.error("candidate file storage failed", {
      errorName: error.name,
      errorMessage: error.message,
      stack: error.stack,
      operation: "putObject",
      fileKind: name,
    });
    throw new AppError(503, "File storage is temporarily unavailable", "STORAGE_UNAVAILABLE");
  }
  return { storageKey, sha256: hash, mimeType: file.detectedMime, sizeBytes: file.size };
}

// The file goes to object storage first; the photo row and the
// candidate.photo.updated event then commit together (outbox), so an issued
// admit card can never silently keep an old photo.
async function uploadPhoto(candidateId, file) {
  const candidate = await prisma.candidate.findUnique({ where: { id: candidateId }, select: { id: true } });
  if (!candidate) throw notFound("Candidate");
  const stored = await storeFile(candidateId, "photo", file);
  const photo = await prisma.$transaction(async (tx) => {
    const previous = await tx.candidatePhoto.findUnique({ where: { candidateId } });
    const saved = await tx.candidatePhoto.upsert({
      where: { candidateId },
      create: { candidateId, ...stored },
      update: { ...stored, uploadedAt: new Date() },
    });
    if (previous && previous.storageKey !== saved.storageKey) {
      await publish(tx, EVENTS.CANDIDATE_PHOTO_UPDATED, {
        candidateId,
        photoKey: saved.storageKey,
        uploadedAt: saved.uploadedAt.toISOString(),
      });
    }
    await audit({ action: "PHOTO_UPLOADED", entityType: "Candidate", entityId: candidateId }, tx);
    return saved;
  });
  return fileMeta(photo);
}

async function uploadDocument(candidateId, type, file) {
  const stored = await storeFile(candidateId, type.toLowerCase(), file);
  const fileName = file.originalname.replace(/[^\w.-]/g, "_").slice(0, 100);
  const document = await prisma.candidateDocument.upsert({
    where: { candidateId_type: { candidateId, type } },
    create: { candidateId, type, fileName, ...stored },
    update: { fileName, ...stored, uploadedAt: new Date() },
  });
  await audit({ action: "DOCUMENT_UPLOADED", entityType: "Candidate", entityId: candidateId, details: { type } });
  return fileMeta(document);
}

async function getDocumentFile(candidateId, type) {
  const document = await prisma.candidateDocument.findUnique({ where: { candidateId_type: { candidateId, type } } });
  if (!document) throw notFound("Document");
  return { buffer: await storage.getObject(document.storageKey), mimeType: document.mimeType, fileName: document.fileName };
}

async function getHistory(candidateId) {
  const applications = await prisma.candidateApplication.findMany({ where: { candidateId }, select: { id: true } });
  return prisma.auditLog.findMany({
    where: { entityId: { in: [candidateId, ...applications.map((a) => a.id)] } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { action: true, entityType: true, entityId: true, details: true, createdAt: true },
  });
}

// Staff listing: phone numbers are masked.
async function listCandidates({ search, ...page }) {
  const where = search ? { fullName: { contains: search, mode: "insensitive" } } : {};
  const [items, total] = await Promise.all([
    prisma.candidate.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" } }),
    prisma.candidate.count({ where }),
  ]);
  return { items: items.map((c) => ({ ...c, phone: maskPhone(c.phone) })), total, ...page };
}

module.exports = {
  getProfile,
  updateProfile,
  saveAddress,
  uploadPhoto,
  uploadDocument,
  getDocumentFile,
  getHistory,
  listCandidates,
};
