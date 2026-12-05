const { EVENTS } = require("../eventTypes");
const scoringService = require("../../services/scoring-service/services/scoringService");
const objectionService = require("../../services/scoring-service/services/objectionService");

module.exports = {
  [EVENTS.ANSWER_SHEET_UPLOADED]: (payload, tx) => scoringService.receiveSheet(tx, payload),
  [EVENTS.PAYMENT_SUCCEEDED]: (payload, tx) => objectionService.markPaid(tx, payload),
};
