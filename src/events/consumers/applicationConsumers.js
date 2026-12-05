const { EVENTS } = require("../eventTypes");
const { advanceStatus } = require("../../services/application-service/services/applicationService");

// application-service keeps the candidate-facing status in step with the
// other services.
module.exports = {
  [EVENTS.PAYMENT_SUCCEEDED]: async (payload, tx) => {
    if (payload.purpose !== "APPLICATION_FEE") return;
    await advanceStatus(tx, payload.referenceId, payload.waived ? "FEE_WAIVED" : "PAID", ["SUBMITTED"]);
  },
  [EVENTS.ALLOCATION_COMPLETED]: (payload, tx) =>
    advanceStatus(tx, payload.applicationId, "SEAT_ALLOCATED", ["PAID", "FEE_WAIVED", "ADMIT_CARD_ISSUED"]),
  [EVENTS.ADMIT_CARD_GENERATED]: (payload, tx) =>
    advanceStatus(tx, payload.applicationId, "ADMIT_CARD_ISSUED", ["SEAT_ALLOCATED"]),
};
