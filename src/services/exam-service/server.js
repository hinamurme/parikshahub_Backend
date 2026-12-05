const config = require("../../config/env");
const { startService } = require("../../app");

const service = {
  name: "exam-service",
  port: config.ports.exam,
  routes: [
    ["/api/exams", require("./routes/examRoutes")],
    ["/api/districts", require("./routes/districtRoutes")],
    ["/api/centres", require("./routes/centreRoutes")],
    ["/api/scribes", require("./routes/scribeRoutes")],
  ],
  consumers: require("../../events/consumers/examConsumers"),
};

if (require.main === module) startService(service);

module.exports = service;
