const { startWorker } = require("./workerRunner");
const { deliver } = require("../services/department-service/services/webhookDelivery");

if (require.main === module) {
  startWorker({
    name: "department-delivery-worker",
    queue: "departmentDelivery",
    service: "department-service",
    handler: deliver,
    concurrency: Number(process.env.WORKER_CONCURRENCY || 4),
  });
}

module.exports = { handler: deliver };
