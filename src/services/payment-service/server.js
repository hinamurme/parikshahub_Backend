const config = require("../../config/env");
const { startService } = require("../../app");
const paymentService = require("./services/paymentService");
const logger = require("../../utils/logger");

// Settles attempts whose callback never arrived and pushes pending refunds.
function startReconciliationLoop() {
  const timer = setInterval(() => {
    paymentService
      .reconcile({ olderThanSeconds: config.payment.reconcileAfterSeconds })
      .catch((error) => logger.error("reconciliation failed", { error: error.message }));
  }, 30000);
  return async () => clearInterval(timer);
}

const service = {
  name: "payment-service",
  port: config.ports.payment,
  routes: [["/api/payments", require("./routes/paymentRoutes")]],
  consumers: require("../../events/consumers/paymentConsumers"),
  background: [startReconciliationLoop],
};

if (require.main === module) startService(service);

module.exports = service;
