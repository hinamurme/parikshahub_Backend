const os = require("node:os");
const config = require("../config/env");
const prisma = require("../config/database");
const { claimJob, retryOrFail } = require("../utils/jobQueue");
const { startOutboxRelay } = require("../events/publishers/outboxRelay");
const logger = require("../utils/logger");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Simulator switch: SIMULATE_WORKER_CRASH_RATE=0.2 kills the process right
// after a job is claimed (lease held, work not done) to prove recovery.
function maybeCrash(job) {
  if (config.worker.crashRate > 0 && Math.random() < config.worker.crashRate) {
    logger.error("SIMULATED WORKER CRASH", { jobId: job.id });
    process.exit(137);
  }
}

// Processes one job if one is available. Returns true when a job was handled.
async function runOnce({ queue, workerId, handler, leaseSeconds = config.worker.leaseSeconds }) {
  const job = await claimJob(queue, workerId, leaseSeconds);
  if (!job) return false;
  maybeCrash(job);
  try {
    await handler(job, { workerId, leaseSeconds });
  } catch (error) {
    const outcome = await retryOrFail(queue, job, workerId, error);
    logger.warn("job failed", { queue, jobId: job.id, attempt: job.attempts, outcome, error: error.message });
  }
  return true;
}

// Long-running worker process: independent, horizontally scalable,
// graceful shutdown on SIGTERM/SIGINT (finishes the current job first).
async function startWorker({ name, queue, handler, service, concurrency = 1 }) {
  process.env.SERVICE_NAME = name;
  const workerId = `${name}-${os.hostname()}-${process.pid}`;
  const stopRelay = await startOutboxRelay([service]);
  let stopping = false;

  const loop = async () => {
    while (!stopping) {
      const worked = await runOnce({ queue, workerId, handler }).catch((error) => {
        logger.error("worker loop error", { error: error.message });
        return false;
      });
      if (!worked) await sleep(config.worker.pollMs);
    }
  };
  const loops = Array.from({ length: concurrency }, loop);
  logger.info("worker started", { workerId, queue, concurrency });

  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info("worker shutting down", { signal });
    await Promise.all(loops);
    await stopRelay();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = { startWorker, runOnce };
