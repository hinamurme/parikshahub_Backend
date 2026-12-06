const prisma = require("../../../config/database");
const storage = require("../../../config/storage");
const { sha256 } = require("../../../utils/crypto");
const { isCorruptImage } = require("../../../utils/fileType");
const { notFound, conflict, badRequest, unprocessable } = require("../../../utils/AppError");
const { pageArgs } = require("../../../utils/validation");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const sheetService = require("./sheetService");

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/tiff": "tif" };

function resolveHubId(req, bodyHubId) {
  if (req.hub) return req.hub.id;
  if (!bodyHubId) throw badRequest("hubId is required when not using a hub key");
  return bodyHubId;
}

// Duplicate detection: (hubId, batchCode) is unique. Re-sending the same
// manifest returns the existing batch; a different manifest is a conflict.
async function createBatch(hubId, input) {
  const existing = await prisma.scanningBatch.findUnique({ where: { hubId_batchCode: { hubId, batchCode: input.batchCode } } });
  if (existing) {
    if (existing.manifestSha256 !== input.manifestSha256) {
      throw conflict("Batch code already used with a different manifest", { batchId: existing.id });
    }
    return { batch: existing, duplicate: true };
  }
  try {
    const batch = await prisma.$transaction(async (tx) => {
      const created = await tx.scanningBatch.create({ data: { hubId, ...input } });
      await publish(tx, EVENTS.SCANNING_BATCH_CREATED, {
        batchId: created.id,
        hubId,
        batchCode: created.batchCode,
        examId: created.examId,
        shiftId: created.shiftId,
        expectedSheets: created.expectedSheets,
      });
      return created;
    });
    return { batch, duplicate: false };
  } catch (error) {
    if (error.code === "P2002") return createBatch(hubId, input); // lost a race: answer as duplicate
    throw error;
  }
}

async function getBatch(batchId, hubId) {
  const batch = await prisma.scanningBatch.findUnique({ where: { id: batchId } });
  if (!batch || (hubId && batch.hubId !== hubId)) throw notFound("Batch");
  return batch;
}

// What a hub needs to resume an interrupted upload.
async function getUploadStatus(batchId, hubId) {
  const batch = await getBatch(batchId, hubId);
  const sheets = await prisma.answerSheet.findMany({ where: { batchId }, select: { sequence: true }, orderBy: { sequence: "asc" } });
  const received = new Set(sheets.map((s) => s.sequence));
  const missing = [];
  for (let n = 1; n <= batch.expectedSheets; n++) if (!received.has(n)) missing.push(n);
  return { ...batch, receivedCount: received.size, missingSequences: missing };
}

// Resumable, idempotent upload of ONE sheet. (batchId, sequence) is unique,
// so retrying a sheet can never create a second copy.
async function uploadSheet(batchId, hubId, sequence, { rollNumber, responses, imageSha256 }, file) {
  const batch = await getBatch(batchId, hubId);
  if (batch.status === "COMPLETED") throw conflict("Batch is already completed");
  if (sequence > batch.expectedSheets) throw badRequest(`Sequence must be between 1 and ${batch.expectedSheets}`);

  const hash = sha256(file.buffer);
  if (imageSha256 && imageSha256 !== hash) throw unprocessable("Image checksum mismatch - the upload was damaged in transit, please retry");

  const existing = await prisma.answerSheet.findUnique({ where: { batchId_sequence: { batchId, sequence } }, include: { image: true } });
  if (existing) return sameSheetOrConflict(existing, hash);

  const corrupt = isCorruptImage(file.buffer);
  const storageKey = `scans/${batchId}/${String(sequence).padStart(5, "0")}-${hash.slice(0, 12)}.${corrupt ? "bin" : EXTENSIONS[file.detectedMime]}`;
  const storedKey = await storage.putObject(storageKey, file.buffer, corrupt ? "application/octet-stream" : file.detectedMime);

  try {
    const sheet = await prisma.answerSheet.create({
      data: {
        batchId,
        sequence,
        examId: batch.examId,
        shiftId: batch.shiftId,
        rollNumber,
        responses,
        image: { create: { storageKey: storedKey, sha256: hash, mimeType: file.detectedMime || "unknown", sizeBytes: file.size, isCorrupt: corrupt } },
      },
    });
    return { sheetId: sheet.id, sequence, duplicate: false, corruptImage: corrupt };
  } catch (error) {
    if (error.code !== "P2002") throw error;
    const raced = await prisma.answerSheet.findUnique({ where: { batchId_sequence: { batchId, sequence } }, include: { image: true } });
    return sameSheetOrConflict(raced, hash);
  }
}

function sameSheetOrConflict(sheet, hash) {
  if (sheet.image.sha256 !== hash) throw conflict(`Sheet ${sheet.sequence} was already uploaded with a different image`);
  return { sheetId: sheet.id, sequence: sheet.sequence, duplicate: true, corruptImage: sheet.image.isCorrupt };
}

// Completes a batch once every sheet is present, then validates each sheet.
// Safe to call again: a completed batch just returns its summary.
async function completeBatch(batchId, hubId) {
  const status = await getUploadStatus(batchId, hubId);
  if (status.status !== "COMPLETED" && status.missingSequences.length) {
    throw conflict("Batch is incomplete", { missingSequences: status.missingSequences });
  }

  await prisma.$transaction(
    async (tx) => {
      const claimed = await tx.scanningBatch.updateMany({ where: { id: batchId, status: "UPLOADING" }, data: { status: "COMPLETED", completedAt: new Date() } });
      if (claimed.count === 0) return; // already completed
      const sheets = await tx.answerSheet.findMany({ where: { batchId, status: "RECEIVED" }, include: { image: true }, orderBy: { sequence: "asc" } });
      for (const sheet of sheets) await sheetService.validateSheet(tx, sheet);
      await publish(tx, EVENTS.SCANNING_BATCH_COMPLETED, { batchId, examId: status.examId, shiftId: status.shiftId, sheets: sheets.length });
    },
    { timeout: 120000 },
  );
  return batchSummary(batchId);
}

async function batchSummary(batchId) {
  const batch = await prisma.scanningBatch.findUnique({ where: { id: batchId } });
  const counts = await prisma.answerSheet.groupBy({ by: ["status"], where: { batchId }, _count: true });
  return { ...batch, sheets: Object.fromEntries(counts.map((c) => [c.status, c._count])) };
}

async function listBatches({ examId, status, ...page }) {
  const where = { examId, status };
  const [items, total] = await Promise.all([
    prisma.scanningBatch.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" } }),
    prisma.scanningBatch.count({ where }),
  ]);
  return { items, total, ...page };
}

module.exports = { resolveHubId, createBatch, getUploadStatus, uploadSheet, completeBatch, listBatches };
