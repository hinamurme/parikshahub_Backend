const config = require("../../config/env");
const { startService } = require("../../app");
const resultService = require("./services/resultService");
const logger = require("../../utils/logger");

// Publishes scheduled revisions once their release time has passed.
function startReleaseScheduler() {
  const timer = setInterval(() => {
    resultService.releaseDueRevisions().catch((error) => logger.error("result release failed", { error: error.message }));
  }, Number(process.env.RESULT_RELEASE_POLL_MS || 5000));
  return async () => clearInterval(timer);
}

const service = {
  name: "result-service",
  port: config.ports.result,
  routes: [["/api/results", require("./routes/resultRoutes")]],
  consumers: require("../../events/consumers/resultConsumers"),
  background: [startReleaseScheduler],
};

if (require.main === module) startService(service);

module.exports = service;
