const { EVENTS } = require("../eventTypes");
const paymentService = require("../../services/payment-service/services/paymentService");

module.exports = {
  [EVENTS.APPLICATION_SUBMITTED]: (payload, tx) => paymentService.createApplicationPayment(tx, payload),
  [EVENTS.OBJECTION_CREATED]: (payload, tx) => paymentService.createObjectionPayment(tx, payload),
  [EVENTS.OBJECTION_DECIDED]: (payload, tx) => paymentService.settleObjection(tx, payload),
};
