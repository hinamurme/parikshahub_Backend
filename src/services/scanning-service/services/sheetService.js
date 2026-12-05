const prisma = require("../../../config/database");
const { notFound, conflict } = require("../../../utils/AppError");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");

// Parks a sheet for a person. Only this sheet waits: the batch and every other
// sheet carry on. Announced once per (sheet, reason) so operations is told.
async function openReview(tx, sheet, reason) {
  await tx.answerSheet.update({ where: { id: sheet.id }, data: { status: "NEEDS_REVIEW" } });
  const { count } = await tx.manualReview.createMany({ data: [{ answerSheetId: sheet.id, reason }], skipDuplicates: true });
  if (count === 0) return;
  await publish(tx, EVENTS.SCANNING_REVIEW_OPENED, {
    answerSheetId: sheet.id,
    batchId: sheet.batchId,
    examId: sheet.examId,
    shiftId: sheet.shiftId,
    sequence: sheet.sequence,
    reason,
  });
}

// Tells the rest of the platform a review closed (and whether the sheet is
// now rejected for good or still has another review open).
async function announceResolved(tx, sheet, decision) {
  const stillOpen = (await tx.manualReview.count({ where: { answerSheetId: sheet.id, status: "OPEN" } })) > 0;
  await publish(tx, EVENTS.SCANNING_REVIEW_RESOLVED, { answerSheetId: sheet.id, examId: sheet.examId, rollNumber: sheet.rollNumber, decision, stillOpen });
}

// Accepts a sheet and hands it to scoring exactly once (sentForScoringAt guard).
async function acceptSheet(tx, sheet) {
  await tx.answerSheet.update({ where: { id: sheet.id }, data: { status: "ACCEPTED" } });
  const sent = await tx.answerSheet.updateMany({ where: { id: sheet.id, sentForScoringAt: null }, data: { sentForScoringAt: new Date() } });
  if (sent.count === 0) return;
  await publish(tx, EVENTS.ANSWER_SHEET_UPLOADED, {
    answerSheetId: sheet.id,
    examId: sheet.examId,
    shiftId: sheet.shiftId,
    rollNumber: sheet.rollNumber,
    responses: sheet.responses,
  });
}

// Checks run when a batch completes: image integrity, attendance, duplicates.
async function validateSheet(tx, sheet, { skipAttendance = false } = {}) {
  if (sheet.image.isCorrupt) return openReview(tx, sheet, "CORRUPT_IMAGE");

  if (!skipAttendance) {
    const attendance = await tx.attendance.findUnique({ where: { examId_rollNumber: { examId: sheet.examId, rollNumber: sheet.rollNumber } } });
    if (!attendance || attendance.status !== "PRESENT" || attendance.shiftId !== sheet.shiftId) {
      return openReview(tx, sheet, "ATTENDANCE_MISMATCH");
    }
  }

  const alreadyAccepted = await tx.answerSheet.findFirst({
    where: { examId: sheet.examId, rollNumber: sheet.rollNumber, status: "ACCEPTED", id: { not: sheet.id } },
  });
  if (alreadyAccepted) return openReview(tx, sheet, "DUPLICATE_ROLL_NUMBER");

  return acceptSheet(tx, sheet);
}

// Late attendance: re-check sheets held only for ATTENDANCE_MISMATCH.
//  - now PRESENT for the sheet's shift -> the review is closed by the system
//    and the sheet goes through the remaining checks (duplicates) once.
//  - ABSENT / wrong shift -> stays flagged for a person; never auto-scored.
// An already ACCEPTED sheet whose attendance turns ABSENT is flagged for review.
async function recheckAttendance(tx, examId, rollNumbers) {
  let released = 0;
  let flagged = 0;
  const sheets = await tx.answerSheet.findMany({ where: { examId, rollNumber: { in: rollNumbers }, status: { in: ["NEEDS_REVIEW", "ACCEPTED"] } }, include: { image: true } });
  for (const sheet of sheets) {
    const attendance = await tx.attendance.findUnique({ where: { examId_rollNumber: { examId, rollNumber: sheet.rollNumber } } });
    const present = attendance && attendance.status === "PRESENT" && attendance.shiftId === sheet.shiftId;

    if (sheet.status === "ACCEPTED") {
      if (!present) {
        await tx.manualReview.createMany({ data: [{ answerSheetId: sheet.id, reason: "ATTENDANCE_MISMATCH" }], skipDuplicates: true });
        flagged++;
      }
      continue;
    }
    if (!present) continue;
    const closed = await tx.manualReview.updateMany({
      where: { answerSheetId: sheet.id, reason: "ATTENDANCE_MISMATCH", status: "OPEN" },
      data: { status: "APPROVED", resolvedBy: "system:attendance", resolvedAt: new Date(), resolution: { notes: "Attendance received late: PRESENT" } },
    });
    if (closed.count === 0) continue;
    await announceResolved(tx, sheet, "APPROVE");
    if ((await tx.manualReview.count({ where: { answerSheetId: sheet.id, status: "OPEN" } })) > 0) continue;
    const before = await tx.answerSheet.findUnique({ where: { id: sheet.id }, select: { sentForScoringAt: true } });
    await validateSheet(tx, { ...sheet, image: sheet.image }, { skipAttendance: true });
    const after = await tx.answerSheet.findUnique({ where: { id: sheet.id }, select: { sentForScoringAt: true } });
    if (!before.sentForScoringAt && after.sentForScoringAt) released++;
  }
  return { releasedForScoring: released, flaggedForReview: flagged };
}

const listReviews = ({ status = "OPEN", reason }) =>
  prisma.manualReview.findMany({
    where: { status, reason },
    include: { answerSheet: { select: { id: true, batchId: true, sequence: true, rollNumber: true, examId: true, shiftId: true, image: { select: { storageKey: true, isCorrupt: true } } } } },
    orderBy: { createdAt: "asc" },
    take: 200,
  });

// Reviewer decision. APPROVE may correct the roll number / responses (e.g.
// after re-scanning); the sheet is accepted once no open review remains.
async function resolveReview(reviewId, { decision, rollNumber, responses, notes }, reviewerId) {
  try {
    return await prisma.$transaction(async (tx) => {
      const review = await tx.manualReview.findUnique({ where: { id: reviewId }, include: { answerSheet: true } });
      if (!review) throw notFound("Review");
      if (review.status !== "OPEN") throw conflict("Review is already resolved");

      await tx.manualReview.update({
        where: { id: reviewId },
        data: { status: decision === "APPROVE" ? "APPROVED" : "REJECTED", resolvedBy: reviewerId, resolvedAt: new Date(), resolution: { notes, rollNumber, corrected: Boolean(responses) } },
      });
      const sheet = await tx.answerSheet.update({
        where: { id: review.answerSheetId },
        data: { rollNumber: rollNumber ?? undefined, responses: responses ?? undefined },
      });
      await announceResolved(tx, sheet, decision);
      if (decision === "REJECT") {
        await tx.answerSheet.update({ where: { id: sheet.id }, data: { status: "REJECTED" } });
      } else if ((await tx.manualReview.count({ where: { answerSheetId: sheet.id, status: "OPEN" } })) === 0) {
        await acceptSheet(tx, sheet);
      }
      await audit({ action: `REVIEW_${decision}`, entityType: "AnswerSheet", entityId: sheet.id, details: { reason: review.reason } }, tx);
      return tx.answerSheet.findUnique({ where: { id: sheet.id } });
    });
  } catch (error) {
    // Partial unique index: another sheet for this roll number is already accepted.
    if (error.code === "P2002") throw conflict("Another sheet for this roll number is already accepted");
    throw error;
  }
}

async function getSheet(sheetId) {
  const sheet = await prisma.answerSheet.findUnique({ where: { id: sheetId }, include: { image: true, reviews: true } });
  if (!sheet) throw notFound("Answer sheet");
  return sheet;
}

module.exports = { validateSheet, recheckAttendance, listReviews, resolveReview, getSheet };
