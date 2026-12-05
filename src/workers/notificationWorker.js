const { startWorker } = require("./workerRunner");
const { processNotification } = require("../services/notification-service/services/deliveryService");

if (require.main === module) {
  startWorker({
    name: "notification-worker",
    queue: "notification",
    service: "notification-service",
    handler: processNotification,
    concurrency: Number(process.env.WORKER_CONCURRENCY || 20), // I/O bound
  });
}

module.exports = { handler: processNotification };
