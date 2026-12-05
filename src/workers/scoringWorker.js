const { startWorker } = require("./workerRunner");
const { runScoringJob } = require("../services/scoring-service/services/scoringService");

if (require.main === module) {
  startWorker({
    name: "scoring-worker",
    queue: "scoring",
    service: "scoring-service",
    handler: runScoringJob,
    concurrency: Number(process.env.WORKER_CONCURRENCY || 1),
  });
}

module.exports = { handler: runScoringJob };
