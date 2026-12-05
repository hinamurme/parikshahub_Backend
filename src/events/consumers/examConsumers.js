const { EVENTS } = require("../eventTypes");
const allocationService = require("../../services/exam-service/services/allocationService");

module.exports = {
  [EVENTS.APPLICATION_SUBMITTED]: (payload, tx) => allocationService.registerApplication(tx, payload),
  [EVENTS.PAYMENT_SUCCEEDED]: (payload, tx) => allocationService.markEligible(tx, payload),
};
