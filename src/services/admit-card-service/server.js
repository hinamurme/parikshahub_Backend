const config = require("../../config/env");
const { startService } = require("../../app");

// PDF generation itself runs in src/workers/admitCardWorker.js (separate process).
const service = {
  name: "admit-card-service",
  port: config.ports.admitCard,
  routes: [["/api/admit-cards", require("./routes/admitCardRoutes")]],
  consumers: require("../../events/consumers/admitCardConsumers"),
};

if (require.main === module) startService(service);

module.exports = service;
