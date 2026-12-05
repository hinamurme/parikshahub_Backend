const { EVENTS } = require("../eventTypes");
const resultService = require("../../services/result-service/services/resultService");

module.exports = {
  [EVENTS.ALLOCATION_COMPLETED]: (payload, tx) => resultService.registerCandidate(tx, payload),
  [EVENTS.SCORING_COMPLETED]: (payload, tx) => resultService.recordScores(tx, payload),
  // Publication gate inputs (invariant 6): the result service keeps its own
  // view of sheets and current final keys instead of reading other databases.
  [EVENTS.ANSWER_SHEET_UPLOADED]: (payload, tx, event) => resultService.onSheetAccepted(tx, payload, event),
  [EVENTS.SCANNING_REVIEW_OPENED]: (payload, tx, event) => resultService.onReviewOpened(tx, payload, event),
  [EVENTS.SCANNING_REVIEW_RESOLVED]: (payload, tx, event) => resultService.onReviewResolved(tx, payload, event),
  [EVENTS.ANSWER_KEY_PUBLISHED]: (payload, tx) => resultService.onAnswerKeyPublished(tx, payload),
};
