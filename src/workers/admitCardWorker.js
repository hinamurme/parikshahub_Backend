const { startWorker } = require("./workerRunner");
const { generateCardVersion } = require("../services/admit-card-service/services/cardGenerator");

// Run any number of these: `docker compose up --scale admit-card-worker=3`.
if (require.main === module) {
  startWorker({
    name: "admit-card-worker",
    queue: "admitCard",
    service: "admit-card-service",
    handler: generateCardVersion,
    concurrency: Number(process.env.WORKER_CONCURRENCY || 2),
  });
}

module.exports = { handler: generateCardVersion };
