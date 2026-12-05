const config = require("../../config/env");
const { startService } = require("../../app");

const service = {
  name: "scanning-service",
  port: config.ports.scanning,
  routes: [["/api/scanning", require("./routes/scanningRoutes")]],
  consumers: {}, // scanning only produces events
};

if (require.main === module) startService(service);

module.exports = service;
