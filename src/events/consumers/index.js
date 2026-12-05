// Every consumer queue (named after its service) and the events it handles.
// Publishers declare this whole topology before publishing, so an event can
// never be dropped because its consumer's queue did not exist yet.
module.exports = {
  "application-service": require("./applicationConsumers"),
  "payment-service": require("./paymentConsumers"),
  "exam-service": require("./examConsumers"),
  "admit-card-service": require("./admitCardConsumers"),
  "scoring-service": require("./scoringConsumers"),
  "result-service": require("./resultConsumers"),
  "notification-service": require("./notificationConsumers"),
  "department-service": require("./departmentConsumers"),
};
