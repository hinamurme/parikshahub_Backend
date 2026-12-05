const config = require("../../config/env");
const { startService } = require("../../app");

// Sending happens in src/workers/notificationWorker.js (separate process).
const service = {
  name: "notification-service",
  port: config.ports.notification,
  routes: [["/api/notifications", require("./routes/notificationRoutes")]],
  consumers: require("../../events/consumers/notificationConsumers"),
};

if (require.main === module) startService(service);

module.exports = service;
