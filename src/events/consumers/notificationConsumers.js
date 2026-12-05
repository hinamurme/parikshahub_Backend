const { EVENTS } = require("../eventTypes");
const config = require("../../config/env");
const notificationService = require("../../services/notification-service/services/notificationService");

const rupees = (paise) => (paise / 100).toFixed(2);
const istTime = (iso) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

const resultNotifications = (templateCode) => (payload, tx) =>
  notificationService.enqueue(
    tx,
    payload.ranks.map((r) => ({
      idempotencyKey: `result:${payload.revisionId}:${r.candidateId}`,
      candidateId: r.candidateId,
      templateCode,
      variables: { examName: payload.examName || "the examination", rollNumber: r.rollNumber, rank: r.overallRank, revision: payload.revisionNumber },
      campaign: `result-revision-${payload.revisionNumber}`,
    })),
  );

// Domain events -> candidate notifications (each with a unique idempotency key).
module.exports = {
  [EVENTS.CANDIDATE_REGISTERED]: (payload, tx) => notificationService.saveContact(tx, payload),

  // Operations alert: ONE message per batch and reason (not one per sheet), so
  // 3,000 unreadable sheets do not become 3,000 SMS.
  [EVENTS.SCANNING_REVIEW_OPENED]: (payload, tx) =>
    config.opsAlertPhone
      ? notificationService.enqueue(tx, [
          {
            idempotencyKey: `ops-review:${payload.batchId}:${payload.reason}`,
            phone: config.opsAlertPhone,
            templateCode: "OPS_REVIEW_ALERT",
            variables: { batchCode: payload.batchCode || payload.batchId, reason: payload.reason.replace(/_/g, " ").toLowerCase() },
            priority: 9,
          },
        ])
      : null,

  [EVENTS.NOTIFICATION_REQUESTED]: (payload, tx) => notificationService.enqueue(tx, [payload]),

  [EVENTS.PAYMENT_SUCCEEDED]: (payload, tx) => {
    if (payload.waived || payload.purpose !== "APPLICATION_FEE") return null;
    return notificationService.enqueue(tx, [
      { idempotencyKey: `payment:${payload.paymentId}`, candidateId: payload.candidateId, templateCode: "PAYMENT_RECEIVED", variables: { amount: rupees(payload.amountPaise) } },
    ]);
  },

  [EVENTS.PAYMENT_REFUNDED]: (payload, tx) =>
    notificationService.enqueue(tx, [
      {
        idempotencyKey: `refund:${payload.refundId}`,
        candidateId: payload.candidateId,
        templateCode: "REFUND_PROCESSED",
        variables: { amount: rupees(payload.amountPaise), reason: payload.reason.replace(/_/g, " ").toLowerCase() },
      },
    ]),

  [EVENTS.ADMIT_CARD_GENERATED]: (payload, tx) =>
    notificationService.enqueue(tx, [
      {
        idempotencyKey: `admitcard:${payload.admitCardId}:v${payload.version}`,
        candidateId: payload.candidateId,
        templateCode: "ADMIT_CARD_READY",
        variables: { rollNumber: payload.rollNumber, examName: payload.examName, centre: payload.centre, shiftTime: istTime(payload.shiftStartsAt) },
        priority: 5,
      },
    ]),

  [EVENTS.ALLOCATION_CANCELLED]: (payload, tx, event) =>
    notificationService.enqueue(tx, [
      {
        idempotencyKey: `allocation-cancelled:${event.eventId}`,
        candidateId: payload.candidateId,
        templateCode: "ALLOCATION_CANCELLED",
        variables: { reason: payload.reason },
        priority: 8,
      },
    ]),

  [EVENTS.RESULT_PUBLISHED]: resultNotifications("RESULT_PUBLISHED"),
  [EVENTS.RESULT_REVISED]: resultNotifications("RESULT_REVISED"),
};
