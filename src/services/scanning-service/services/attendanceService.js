const { randomUUID } = require("node:crypto");
const prisma = require("../../../config/database");
const sheetService = require("./sheetService");
const { forbidden } = require("../../../utils/AppError");
const { hasRole } = require("../../../middlewares/roleMiddleware");
const { can } = require("../../../utils/permissions");
const { ROLES } = require("../../../utils/roles");

// Centre managers mark attendance for their own centre only.
//
// Offline centres upload late and out of order, so each record carries the
// time the centre took it (recordedAt). A record only replaces the stored one
// when it is NEWER - an old upload arriving last can never undo a later one.
// Sheets that were held because attendance was missing are then re-checked:
// PRESENT releases them for scoring, ABSENT keeps them flagged (never scored).
async function markAttendance(user, { examId, shiftId, centreCode, records }) {
  const isManagerOnly = centreScope(user) !== null;
  if (isManagerOnly && user.scopes.CENTRE_MANAGER !== centreCode) throw forbidden("You can only mark attendance for your centre");

  const now = new Date();
  return prisma.$transaction(
    async (tx) => {
      let applied = 0;
      for (const { rollNumber, status, recordedAt } of records) {
        const at = recordedAt ? new Date(recordedAt) : now;
        applied += await tx.$executeRaw`
          INSERT INTO "scanning"."Attendance" ("id", "examId", "shiftId", "rollNumber", "centreCode", "status", "markedBy", "markedAt", "recordedAt")
          VALUES (${randomUUID()}, ${examId}, ${shiftId}, ${rollNumber}, ${centreCode}, ${status}::"scanning"."AttendanceStatus", ${user.id}, ${now}, ${at})
          ON CONFLICT ("examId", "rollNumber") DO UPDATE
             SET "shiftId" = EXCLUDED."shiftId", "centreCode" = EXCLUDED."centreCode", "status" = EXCLUDED."status",
                 "markedBy" = EXCLUDED."markedBy", "markedAt" = EXCLUDED."markedAt", "recordedAt" = EXCLUDED."recordedAt"
           WHERE "Attendance"."recordedAt" < EXCLUDED."recordedAt"`;
      }
      const recheck = await sheetService.recheckAttendance(tx, examId, records.map((r) => r.rollNumber));
      return { recorded: records.length, applied, stale: records.length - applied, ...recheck };
    },
    { timeout: 60000 },
  );
}

// A centre manager without exam-wide authority sees only their own centre.
function centreScope(user) {
  if (!hasRole(user, ROLES.CENTRE_MANAGER) || can(user, "exam:manage")) return null;
  return user.scopes.CENTRE_MANAGER || "__no_centre__";
}

async function attendanceSummary(examId, shiftId, user) {
  const scope = user ? centreScope(user) : null;
  const rows = await prisma.attendance.groupBy({ by: ["centreCode", "status"], where: { examId, shiftId, ...(scope ? { centreCode: scope } : {}) }, _count: true });
  return rows.map((row) => ({ centreCode: row.centreCode, status: row.status, count: row._count }));
}

module.exports = { markAttendance, attendanceSummary };
