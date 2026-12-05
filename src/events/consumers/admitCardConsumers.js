const { EVENTS } = require("../eventTypes");
const admitCardService = require("../../services/admit-card-service/services/admitCardService");

module.exports = {
  [EVENTS.ALLOCATION_COMPLETED]: (payload, tx) => admitCardService.requestCard(tx, payload),
  [EVENTS.CANDIDATE_PHOTO_UPDATED]: (payload, tx) => admitCardService.onPhotoUpdated(tx, payload),
  [EVENTS.ALLOCATION_CANCELLED]: (payload, tx) => admitCardService.onAllocationCancelled(tx, payload),
};
