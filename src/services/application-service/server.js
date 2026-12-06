const config = require("../../config/env");
const prisma = require("../../config/database");
const { startService } = require("../../app");
const { runSuperAdminBootstrap } = require("./services/superAdminBootstrap");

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
  // One-off tasks run after the HTTP server starts (failures are logged only).
  startup: [function superAdminBootstrap() { return runSuperAdminBootstrap(prisma); }],
};

if (require.main === module) startService(service);

module.exports = service;
