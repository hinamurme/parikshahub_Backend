const config = require("../../config/env");
const { startService } = require("../../app");

const service = {
  name: "application-service",
  port: config.ports.application,
  routes: [
    ["/api/auth", require("./routes/authRoutes")],
    ["/api/admin", require("./routes/adminRoutes")],
    ["/api/candidates", require("./routes/candidateRoutes")],
    ["/api/applications", require("./routes/applicationRoutes")],
  ],
  consumers: require("../../events/consumers/applicationConsumers"),
};

if (require.main === module) startService(service);

module.exports = service;
