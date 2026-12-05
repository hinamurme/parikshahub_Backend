const { EVENTS } = require("../eventTypes");
const selectionService = require("../../services/department-service/services/selectionService");

module.exports = {
  [EVENTS.RESULT_PUBLISHED]: (payload, tx, event) => selectionService.onResult(tx, payload, event.eventType),
  [EVENTS.RESULT_REVISED]: (payload, tx, event) => selectionService.onResult(tx, payload, event.eventType),
};
