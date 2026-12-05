const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, config, resetDatabase, drainEvents, startApi, api, candidateToken, staffToken, listen, stopAll, waitFor } = require("../helpers/testUtils");
const { createPaymentGateway } = require("../../src/simulators/paymentSimulator");
const paymentService = require("../../src/services/payment-service/services/paymentService");
const { hmac } = require("../../src/utils/crypto");
const { ROLES } = require("../../src/utils/roles");

const CANDIDATE = "20000000-0000-4000-8000-000000000001";
let gateway;
let gatewayServer;
let apiBaseUrl;

before(async () => {
  apiBaseUrl = await startApi();
  gateway = createPaymentGateway({ secret: config.payment.gatewaySecret });
  ({ server: gatewayServer, url: config.payment.gatewayUrl } = await listen(gateway.app));
  config.payment.callbackUrl = `${apiBaseUrl}/api/payments/callbacks/gateway`;
});

after(async () => {
  gatewayServer.closeAllConnections();
  await stopAll(gatewayServer);
});

beforeEach(async () => {
  await resetDatabase();
  Object.assign(gateway.switches, { duplicateCallback: false, timeout: false, dropCallback: false, delayedCallbackMs: 0, currencyMismatch: false });
});

async function newApplicationPayment(applicationId) {
  return prisma.$transaction((tx) =>
    paymentService.createApplicationPayment(tx, {
      applicationId,
      candidateId: CANDIDATE,
      candidate: { category: "UR", gender: "MALE", isPwd: false },
    }),
  );
}

const pay = (orderId) =>
  fetch(`${config.payment.gatewayUrl}/orders/${orderId}/pay`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

const succeededEvents = (paymentId) =>
  prisma.outboxEvent.count({ where: { eventType: "payment.succeeded", payload: { path: ["paymentId"], equals: paymentId } } });

test("a callback delivered twice charges and confirms the application once", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000001");
  const token = candidateToken(CANDIDATE);

  const attempt = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "first-try-0001" } });
  assert.equal(attempt.status, 201);

  // Same Idempotency-Key again (e.g. double click) -> the same attempt, no new order.
  const replay = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "first-try-0001" } });
  assert.equal(replay.body.data.attemptId, attempt.body.data.attemptId);
  assert.equal(gateway.stats.ordersCreated, 1);

  gateway.switches.duplicateCallback = true;
  await pay(attempt.body.data.orderId);
  await waitFor(async () => gateway.stats.callbacksSent === 2 && (await prisma.paymentCallback.count()) === 1);
  await new Promise((resolve) => setTimeout(resolve, 200)); // let the 2nd callback finish

  const settled = await prisma.payment.findUnique({ where: { id: payment.id }, include: { transactions: true } });
  assert.equal(settled.status, "SUCCEEDED");
  assert.equal(settled.transactions.length, 1, "exactly one ledger charge");
  assert.equal(await prisma.paymentCallback.count(), 1, "duplicate gateway event stored once");
  assert.equal(await succeededEvents(payment.id), 1, "payment.succeeded emitted once");
  const receipt = await fetch(`${apiBaseUrl}/api/payments/${payment.id}/receipt`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(receipt.status, 200);
  assert.match(receipt.headers.get("content-type"), /application\/pdf/);
  assert.equal((await receipt.arrayBuffer()).byteLength > 500, true);

  // A third, manual replay of the same signed callback is acknowledged but ignored.
  const order = gateway.orders.get(attempt.body.data.orderId);
  const body = JSON.stringify({ eventId: `evt_${order.orderId}_SUCCESS`, orderId: order.orderId, gatewayPaymentId: order.gatewayPaymentId, status: "SUCCESS", amountPaise: order.amountPaise, currency: order.currency });
  const response = await fetch(config.payment.callbackUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-gateway-signature": hmac(config.payment.gatewaySecret, body) },
    body,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.outcome, "DUPLICATE_EVENT");

  // Paying again is refused.
  const again = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "second-try-0002" } });
  assert.equal(again.status, 409);
});

test("amount-mismatched callbacks do not settle a payment", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000009");
  const token = candidateToken(CANDIDATE);
  const attemptResult = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "amount-check-01" } });
  const outcome = await paymentService.applyGatewayUpdate({
    eventId: "evt-amount-mismatch-01",
    orderId: attemptResult.body.data.orderId,
    gatewayPaymentId: "pay-amount-mismatch",
    status: "SUCCESS",
    amountPaise: payment.amountPaise + 1,
    currency: "INR",
  }, { test: true });
  assert.equal(outcome.outcome, "REJECTED_AMOUNT_MISMATCH");
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PENDING");
  assert.equal(await prisma.paymentTransaction.count({ where: { paymentId: payment.id } }), 0);
  const wrongCurrency = await paymentService.applyGatewayUpdate({
    eventId: "evt-currency-mismatch-01",
    orderId: attemptResult.body.data.orderId,
    gatewayPaymentId: "pay-currency-mismatch",
    status: "SUCCESS",
    amountPaise: payment.amountPaise,
    currency: "USD",
  }, { test: true });
  assert.equal(wrongCurrency.outcome, "REJECTED_CURRENCY_MISMATCH");
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PENDING");
});

test("candidates cannot read another candidate's payment", async () => {
  const payment = await prisma.$transaction((tx) => paymentService.createApplicationPayment(tx, {
    applicationId: "30000000-0000-4000-8000-000000000010",
    candidateId: "20000000-0000-4000-8000-000000000099",
    candidate: { category: "UR", gender: "MALE", isPwd: false },
  }));
  const response = await api("GET", `/api/payments/${payment.id}`, { token: candidateToken(CANDIDATE) });
  assert.equal(response.status, 403);
});

test("application and objection fees use server-configured paise values, and eligible applicants are waived", async () => {
  const payable = await newApplicationPayment("30000000-0000-4000-8000-000000000006");
  assert.equal(payable.amountPaise, 50000);
  assert.equal(payable.status, "PENDING");
  const claimedWaiver = await api("POST", `/api/payments/${payable.id}/waiver`, {
    token: candidateToken(CANDIDATE),
    body: { reason: "I am eligible for a waiver" },
  });
  assert.equal(claimedWaiver.status, 403);

  const waived = await prisma.$transaction((tx) => paymentService.createApplicationPayment(tx, {
    applicationId: "30000000-0000-4000-8000-000000000007",
    candidateId: CANDIDATE,
    candidate: { category: "SC", gender: "MALE", isPwd: false },
  }));
  assert.equal(waived.amountPaise, 0);
  assert.equal(waived.status, "WAIVED");
  assert.equal((await prisma.feeWaiver.findUnique({ where: { paymentId: waived.id } })).reason, "Category SC");
  assert.equal(await prisma.paymentAttempt.count({ where: { paymentId: waived.id } }), 0);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "fee.waived" } }), 1);
  const financeAudit = await api("GET", `/api/payments/audit?entityId=${waived.id}`, { token: staffToken(ROLES.FINANCE_OFFICER) });
  assert.equal(financeAudit.status, 200);
  assert.ok(financeAudit.body.data.items.some((entry) => entry.action === "FEE_WAIVED"));
  const candidateAudit = await api("GET", "/api/payments/audit", { token: candidateToken(CANDIDATE) });
  assert.equal(candidateAudit.status, 403);
});

test("a failed gateway result leaves the payment unpaid and retryable", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000008");
  const token = candidateToken(CANDIDATE);
  const attempt = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "failed-attempt-01" } });
  await fetch(`${config.payment.gatewayUrl}/orders/${attempt.body.data.orderId}/pay`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ outcome: "FAILED" }),
  });
  await waitFor(async () => (await prisma.paymentAttempt.findUnique({ where: { id: attempt.body.data.attemptId } })).status === "FAILED");
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PENDING");
});

test("concurrent callbacks with different event ids for one order apply once", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000002");
  const token = candidateToken(CANDIDATE);
  const attempt = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "concurrent-0001" } });
  const orderId = attempt.body.data.orderId;

  const outcomes = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      paymentService.applyGatewayUpdate(
        { eventId: `evt-race-${i}`, orderId, gatewayPaymentId: "pay_race", status: "SUCCESS", amountPaise: payment.amountPaise, currency: "INR" },
        { test: i },
      ),
    ),
  );
  const applied = outcomes.filter((o) => o.outcome === "APPLIED").length;
  assert.equal(applied, 1);
  assert.equal(outcomes.filter((o) => o.outcome === "ALREADY_APPLIED").length, 5);
  assert.equal(await prisma.paymentTransaction.count({ where: { paymentId: payment.id } }), 1);
  assert.equal(await succeededEvents(payment.id), 1);
});

test("forged callbacks are rejected", async () => {
  const response = await fetch(config.payment.callbackUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-gateway-signature": "not-a-signature" },
    body: JSON.stringify({ eventId: "evt-fake", orderId: "ord_x", status: "SUCCESS", amountPaise: 1, currency: "INR" }),
  });
  assert.equal(response.status, 400);
  assert.equal(await prisma.paymentCallback.count(), 0);
});

test("gateway timeout resumes the same uncertain order instead of creating a second charge", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000003");
  const token = candidateToken(CANDIDATE);
  const ordersBefore = gateway.stats.ordersCreated;
  const chargesBefore = gateway.stats.charges;
  const originalTimeout = config.payment.gatewayTimeoutMs;
  config.payment.gatewayTimeoutMs = 300;
  Object.assign(gateway.switches, { timeout: true, timeoutMs: 1500 });

  const first = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "timeout-try-01" } });
  assert.equal(first.body.data.status, "TIMED_OUT");

  gateway.switches.timeout = false;
  config.payment.gatewayTimeoutMs = originalTimeout;
  const second = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "timeout-try-02" } });
  assert.equal(second.body.data.status, "TIMED_OUT");
  assert.equal(second.body.data.orderId, first.body.data.orderId);
  assert.equal(gateway.stats.ordersCreated, ordersBefore + 1);

  await pay(second.body.data.orderId);
  await waitFor(async () => (await prisma.payment.findUnique({ where: { id: payment.id } })).status === "SUCCEEDED");
  await paymentService.processPendingRefunds();
  await paymentService.processPendingRefunds(); // repeated run does nothing more
  await paymentService.reconcile(); // reconciliation sees both attempts settled

  const final = await prisma.payment.findUnique({ where: { id: payment.id }, include: { refunds: true, transactions: true } });
  assert.equal(final.status, "SUCCEEDED");
  assert.equal(final.refunds.length, 0);
  assert.equal(gateway.stats.charges, chargesBefore + 1);
  const net = final.transactions.reduce((sum, t) => sum + t.amountPaise, 0);
  assert.equal(net, payment.amountPaise, "candidate is charged exactly one fee in the end");
  assert.equal(await succeededEvents(payment.id), 1);
  assert.deepEqual((await paymentService.ledgerReport()).mismatches, []);
});

test("a successful callback delivered after a timeout settles the original attempt", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000011");
  const token = candidateToken(CANDIDATE);
  const originalTimeout = config.payment.gatewayTimeoutMs;
  config.payment.gatewayTimeoutMs = 300;
  Object.assign(gateway.switches, { timeout: true, timeoutMs: 1000 });
  const initiation = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "late-callback-0001" } });
  config.payment.gatewayTimeoutMs = originalTimeout;
  gateway.switches.timeout = false;

  gateway.switches.delayedCallbackMs = 300;
  await pay(initiation.body.data.orderId);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PENDING");
  await waitFor(async () => (await prisma.payment.findUnique({ where: { id: payment.id } })).status === "SUCCEEDED");
  assert.equal(await prisma.paymentAttempt.count({ where: { paymentId: payment.id } }), 1);
});

test("concurrent initiation with different idempotency keys shares one open order", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000005");
  const token = candidateToken(CANDIDATE);
  const ordersBefore = gateway.stats.ordersCreated;
  const responses = await Promise.all([
    api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "parallel-start-01" } }),
    api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "parallel-start-02" } }),
  ]);
  assert.equal(responses[0].status, 201);
  assert.equal(responses[1].status, 201);
  assert.equal(responses[0].body.data.attemptId, responses[1].body.data.attemptId);
  assert.equal(await prisma.paymentAttempt.count({ where: { paymentId: payment.id } }), 1);
  assert.equal(gateway.stats.ordersCreated, ordersBefore + 1);
});

test("an attempt whose callback never arrives is settled by reconciliation", async () => {
  const payment = await newApplicationPayment("30000000-0000-4000-8000-000000000004");
  const token = candidateToken(CANDIDATE);
  const attempt = await api("POST", `/api/payments/${payment.id}/attempts`, { token, headers: { "idempotency-key": "dropped-cb-01" } });
  gateway.switches.dropCallback = true;
  await pay(attempt.body.data.orderId);

  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "PENDING");
  const report = await paymentService.reconcile();
  assert.equal(report.outcomes.APPLIED, 1);
  assert.equal((await prisma.payment.findUnique({ where: { id: payment.id } })).status, "SUCCEEDED");
  assert.equal(await drainEvents() >= 1, true);
});
