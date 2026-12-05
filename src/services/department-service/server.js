const config = require("../../config/env");
const { startService } = require("../../app");

// Webhook sending happens in src/workers/departmentDeliveryWorker.js.
const service = {
  name: "department-service",
  port: config.ports.department,
  routes: [["/api/departments", require("./routes/departmentRoutes")]],
  consumers: require("../../events/consumers/departmentConsumers"),
};

if (require.main === module) startService(service);

module.exports = service;
