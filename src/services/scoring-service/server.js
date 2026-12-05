const config = require("../../config/env");
const { startService } = require("../../app");

// Scoring itself runs in src/workers/scoringWorker.js (separate process).
const service = {
  name: "scoring-service",
  port: config.ports.scoring,
  routes: [["/api/scoring", require("./routes/scoringRoutes")]],
  consumers: require("../../events/consumers/scoringConsumers"),
};

if (require.main === module) startService(service);

module.exports = service;
