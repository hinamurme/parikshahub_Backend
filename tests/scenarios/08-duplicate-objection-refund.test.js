const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { prisma, config, resetDatabase, drainEvents, startApi, api, candidateToken, staffToken, listen, stopAll, waitFor } = require("../helpers/testUtils");
const { createPaymentGateway } = require("../../src/simulators/paymentSimulator");
const paymentService = require("../../src/services/payment-service/services/paymentService");
const answerKeyService = require("../../src/services/scoring-service/services/answerKeyService");
const { handleEvent } = require("../../src/events/consumers/eventHandler");
const paymentConsumers = require("../../src/events/consumers/paymentConsumers");
const { ROLES } = require("../../src/utils/roles");

const CANDIDATE = "20000000-0000-4000-8000-000000000008";
const EXAM = "40000000-0000-4000-8000-000000000001";
const SHIFT = "40000000-0000-4000-8000-000000000002";
let gateway;
let gatewayServer;

before(async () => {
  const baseUrl = await startApi();
  gateway = createPaymentGateway({ secret: config.payment.gatewaySecret });
  ({ server: gatewayServer, url: config.payment.gatewayUrl } = await listen(gateway.app));
  config.payment.callbackUrl = `${baseUrl}/api/payments/callbacks/gateway`;
});
after(() => stopAll(gatewayServer));
beforeEach(async () => {
  await resetDatabase();
  Object.assign(gateway.switches, { refundFailure: false, refundTimeout: false });
});

// Candidate files an objection against a provisional key and pays the fee.
async function paidObjection() {
  const key = await answerKeyService.createVersion(
    { examId: EXAM, shiftId: SHIFT, status: "PROVISIONAL", questions: [{ questionNumber: 1, correctOptions: ["A"] }, { questionNumber: 2, correctOptions: ["B"] }] },
    "evaluator-1",
  );
  const token = candidateToken(CANDIDATE);
  const filed = await api("POST", "/api/scoring/objections", {
    token,
    body: { answerKeyVersionId: key.id, questionNumber: 2, claimedOptions: ["C"], justification: "Option C is the correct answer per NCERT." },
  });
  assert.equal(filed.status, 201);
  await drainEvents(); // payment-service creates the objection fee payment

  const payment = await prisma.payment.findFirst({ where: { purpose: "OBJECTION_FEE", referenceId: filed.body.data.id } });
  assert.equal(payment.amountPaise, config.payment.objectionFeePaise);
  const attempt = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": `obj-${randomUUID()}` } });
  await fetch(`${config.payment.gatewayUrl}/orders/${attempt.body.data.orderId}/pay`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await waitFor(async () => (await prisma.payment.findUnique({ where: { id: payment.id } })).status === "SUCCEEDED");
  await drainEvents(); // scoring-service marks the objection SUBMITTED
  assert.equal((await prisma.answerKeyObjection.findUnique({ where: { id: filed.body.data.id } })).status, "SUBMITTED");
  return { objectionId: filed.body.data.id, payment };
}

test("an upheld objection is refunded exactly once, whatever is repeated", async () => {
  const { objectionId, payment } = await paidObjection();
  const evaluator = staffToken(ROLES.EVALUATOR);

  const review = await api("POST", `/api/scoring/objections/${objectionId}/review`, {
    token: evaluator,
    body: { decision: "UPHELD", remarks: "Accepted: option C is correct." },
  });
  assert.equal(review.status, 200);

  // Reviewing again (double click / second evaluator) is refused.
  const second = await api("POST", `/api/scoring/objections/${objectionId}/review`, {
    token: evaluator,
    body: { decision: "UPHELD", remarks: "Accepted again." },
  });
  assert.equal(second.status, 409);

  await drainEvents(); // payment-service requests the refund
  const decided = await prisma.outboxEvent.findFirst({ where: { eventType: "objection.decided" } });
  const envelope = { eventId: decided.id, eventType: decided.eventType, eventVersion: 1, correlationId: decided.correlationId, payload: decided.payload };

  // RabbitMQ redelivers the same event -> recognised as a duplicate.
  assert.equal(await handleEvent("payment-service", paymentConsumers, envelope), "duplicate");
  // The same decision arriving as a different event (e.g. republished) -> no second refund.
  assert.equal(await handleEvent("payment-service", paymentConsumers, { ...envelope, eventId: randomUUID() }), "processed");
  // Direct concurrent attempts to request the refund.
  const direct = await Promise.all(
    Array.from({ length: 5 }, () => prisma.$transaction((tx) => paymentService.settleObjection(tx, { objectionId, decision: "UPHELD" }))),
  );
  assert.deepEqual(direct, [false, false, false, false, false]);

  await Promise.all([paymentService.processPendingRefunds(), paymentService.processPendingRefunds()]);
  await paymentService.reconcile();
  await drainEvents();

  const refunds = await prisma.refund.findMany({ where: { paymentId: payment.id } });
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].reason, "OBJECTION_UPHELD");
  assert.equal(refunds[0].status, "PROCESSED");
  assert.equal(gateway.stats.refunds, 1, "gateway refunded once");
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "REFUNDED");
  assert.equal(await prisma.paymentTransaction.count({ where: { paymentId: payment.id, type: "REFUND" } }), 1);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "payment.refunded" } }), 1);
  const excessRefund = await api("POST", `/api/payments/${payment.id}/refunds`, {
    token: staffToken(ROLES.FINANCE_OFFICER),
    body: { reason: "Try refunding more than the remaining balance" },
  });
  assert.equal(excessRefund.status, 409);
  assert.equal(await prisma.notification.count({ where: { templateCode: "REFUND_PROCESSED" } }), 0, "no contact registered -> skipped, not duplicated");
});

test("a rejected objection is not refunded", async () => {
  const { objectionId, payment } = await paidObjection();
  await api("POST", `/api/scoring/objections/${objectionId}/review`, {
    token: staffToken(ROLES.EVALUATOR),
    body: { decision: "REJECTED", remarks: "The key is correct." },
  });
  await drainEvents();
  await paymentService.processPendingRefunds();
  assert.equal(await prisma.refund.count({ where: { paymentId: payment.id } }), 0);
  assert.equal((await prisma.objectionPayment.findUnique({ where: { objectionId } })).outcome, "REJECTED");
});

test("a transient refund failure backs off and can be retried safely", async () => {
  const { objectionId, payment } = await paidObjection();
  await prisma.$transaction((tx) => paymentService.settleObjection(tx, { objectionId, decision: "UPHELD" }));
  const refund = await prisma.refund.findUnique({ where: { idempotencyKey: `objection-upheld:${objectionId}` } });
  const refundsBefore = gateway.stats.refunds;

  gateway.switches.refundFailure = true;
  await paymentService.processPendingRefunds();
  const waiting = await prisma.refund.findUnique({ where: { id: refund.id } });
  assert.equal(waiting.status, "PENDING");
  assert.equal(waiting.attemptCount, 1);
  assert.ok(waiting.nextAttemptAt > new Date());

  gateway.switches.refundFailure = false;
  await prisma.refund.update({ where: { id: refund.id }, data: { nextAttemptAt: new Date(0) } });
  await paymentService.processPendingRefunds();
  const finished = await prisma.refund.findUnique({ where: { id: refund.id } });
  assert.equal(finished.status, "PROCESSED");
  assert.equal(gateway.stats.refunds, refundsBefore + 1);
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "REFUNDED");
});

test("finance can retry a dead-letter refund; candidates cannot", async () => {
  const { objectionId } = await paidObjection();
  await prisma.$transaction((tx) => paymentService.settleObjection(tx, { objectionId, decision: "UPHELD" }));
  const refund = await prisma.refund.findUnique({ where: { idempotencyKey: `objection-upheld:${objectionId}` } });
  await prisma.refund.update({ where: { id: refund.id }, data: { status: "DEAD_LETTER", attemptCount: 8 } });

  const candidateResponse = await api("POST", `/api/payments/refunds/${refund.id}/retry`, { token: candidateToken(CANDIDATE) });
  assert.equal(candidateResponse.status, 403);
  const financeResponse = await api("POST", `/api/payments/refunds/${refund.id}/retry`, { token: staffToken(ROLES.FINANCE_OFFICER) });
  assert.equal(financeResponse.status, 200);
  assert.equal(financeResponse.body.data.status, "PENDING");
  assert.equal(financeResponse.body.data.attemptCount, 0);
});
