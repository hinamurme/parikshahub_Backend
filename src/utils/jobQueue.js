const prisma = require("../config/database");
const { backoffSeconds } = require("./backoff");

// Database-backed job queues. A job is claimed with FOR UPDATE SKIP LOCKED and
// a time-limited lease, so:
//   - many worker instances never take the same job (multiple instances)
//   - a crashed worker's lease simply expires and another worker re-claims it
//   - priority + nextRunAt give priority regeneration and retry backoff
// Table/status names below are constants (never user input).
//
// Prisma stores DateTime values as UTC in "timestamp" columns, so every time
// comparison here uses UTC explicitly - independent of the server's TimeZone.
const NOW = "(now() AT TIME ZONE 'UTC')";

const QUEUES = {
  admitCard: { table: '"admitcard"."AdmitCardVersion"', ready: ["QUEUED"], running: "GENERATING", failed: "FAILED" },
  scoring: { table: '"scoring"."ScoringJob"', ready: ["QUEUED"], running: "RUNNING", failed: "FAILED" },
  notification: {
    table: '"notification"."Notification"',
    ready: ["QUEUED", "AWAITING_DELIVERY"], // AWAITING_DELIVERY + due = delivery receipt timed out
    running: "SENDING",
    failed: "FAILED",
  },
  departmentDelivery: { table: '"department"."DepartmentDelivery"', ready: ["PENDING"], running: "SENDING", failed: "FAILED" },
};

async function claimJob(queue, workerId, leaseSeconds) {
  const { table, ready, running } = QUEUES[queue];
  const rows = await prisma.$queryRawUnsafe(
    `UPDATE ${table}
        SET status = '${running}', "lockedBy" = $1, "lockedUntil" = ${NOW} + make_interval(secs => $2),
            attempts = attempts + 1, "updatedAt" = ${NOW}
      WHERE id = (
        SELECT id FROM ${table}
         WHERE (status::text = ANY($3::text[]) AND "nextRunAt" <= ${NOW})
            OR (status::text = '${running}' AND "lockedUntil" < ${NOW})
         ORDER BY priority DESC, "nextRunAt" ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    workerId,
    leaseSeconds,
    ready,
  );
  return rows[0] || null;
}

// Puts a failed job back with exponential backoff, or marks it FAILED when it
// has used all attempts. Only the current lease holder may do this.
async function retryOrFail(queue, job, workerId, error) {
  const { table, ready, running, failed } = QUEUES[queue];
  const exhausted = job.attempts >= job.maxAttempts;
  const status = exhausted ? failed : ready[0];
  await prisma.$executeRawUnsafe(
    `UPDATE ${table}
        SET status = '${status}', "lockedBy" = NULL, "lockedUntil" = NULL, "lastError" = $1,
            "nextRunAt" = ${NOW} + make_interval(secs => $2), "updatedAt" = ${NOW}
      WHERE id = $3 AND "lockedBy" = $4 AND status::text = '${running}'`,
    String(error.message).slice(0, 1000),
    backoffSeconds(job.attempts),
    job.id,
    workerId,
  );
  return exhausted ? "failed" : "retry";
}

// Long jobs (e.g. scoring a whole shift) keep their lease alive.
function extendLease(queue, jobId, workerId, leaseSeconds) {
  const { table, running } = QUEUES[queue];
  return prisma.$executeRawUnsafe(
    `UPDATE ${table} SET "lockedUntil" = ${NOW} + make_interval(secs => $1)
      WHERE id = $2 AND "lockedBy" = $3 AND status::text = '${running}'`,
    leaseSeconds,
    jobId,
    workerId,
  );
}

module.exports = { claimJob, retryOrFail, extendLease };
