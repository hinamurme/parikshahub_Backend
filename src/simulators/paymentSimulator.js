const express = require("express");
const { randomUUID } = require("node:crypto");
const { createSwitchboard, startSimulator, sleep } = require("./switchboard");
const { hmac } = require("../utils/crypto");

// Local payment gateway.
//   POST /orders                 create (idempotent on orderId)
//   POST /orders/:orderId/pay    simulate the candidate completing checkout
//   GET  /orders/:orderId        status (used by reconciliation)
//   POST /refunds                refund (idempotent on idempotencyKey)
//   GET  /__stats                counters (used by tests)
// Switches: timeout, networkFailure, duplicateCallback, delayedCallbackMs,
//           dropCallback, declineAll, invalidCallbackSignature, amountMismatch,
//           unknownTransaction, currencyMismatch.
function createPaymentGateway({ secret = process.env.PAYMENT_GATEWAY_SECRET || "dev-gateway-secret", publicUrl } = {}) {
  const app = express();
  app.use(express.json());
  const { switches, router } = createSwitchboard({
    timeout: false, // create the order but answer only after timeoutMs
    timeoutMs: 30000,
    networkFailure: false, // drop the connection on order creation
    duplicateCallback: false, // send every callback twice
    delayedCallbackMs: 0, // wait before sending the callback
    dropCallback: false, // never send the callback (reconciliation must catch it)
    declineAll: false,
    invalidCallbackSignature: false,
    amountMismatch: false,
    unknownTransaction: false,
    currencyMismatch: false,
    refundFailure: false,
    refundTimeout: false,
  });
  app.use(router);

  const orders = new Map();
  const refunds = new Map();
  const stats = { ordersCreated: 0, charges: 0, refunds: 0, callbacksSent: 0 };

  async function sendCallback(order) {
    const body = JSON.stringify({
      eventId: `evt_${order.orderId}_${order.status}`,
      orderId: switches.unknownTransaction ? `unknown_${order.orderId}` : order.orderId,
      gatewayPaymentId: order.gatewayPaymentId,
      status: order.status,
      amountPaise: order.amountPaise + (switches.amountMismatch ? 1 : 0),
      currency: switches.currencyMismatch ? "USD" : order.currency,
    });
    const copies = switches.duplicateCallback ? 2 : 1;
    for (let i = 0; i < copies; i++) {
      stats.callbacksSent++;
      await fetch(order.callbackUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "x-gateway-signature": switches.invalidCallbackSignature ? "invalid" : hmac(secret, body) },
        body,
      }).catch(() => {}); // network failure on callback: reconciliation recovers
    }
  }

  app.post("/orders", async (req, res) => {
    if (switches.networkFailure) return req.socket.destroy();
    const { orderId, amountPaise, currency, callbackUrl } = req.body;
    if (!orderId || !Number.isInteger(amountPaise) || amountPaise < 0 || currency !== "INR" || !callbackUrl) {
      return res.status(400).json({ error: "order must include an id, non-negative paise amount, INR currency and callback URL" });
    }
    if (!orders.has(orderId)) {
      orders.set(orderId, { orderId, amountPaise, currency, callbackUrl, status: "CREATED", gatewayPaymentId: null });
      stats.ordersCreated++;
    }
    const existing = orders.get(orderId);
    if (existing.amountPaise !== amountPaise || existing.currency !== currency) return res.status(409).json({ error: "idempotency conflict: order amount or currency differs" });
    if (switches.timeout) await sleep(switches.timeoutMs);
    const base = publicUrl || `${req.protocol}://${req.get("host")}`;
    res.json({ orderId, amountPaise, currency, status: orders.get(orderId).status, paymentUrl: `${base}/checkout/${orderId}` });
  });

  // The candidate "pays". Paying an order twice is a real-world double charge.
  app.post("/orders/:orderId/pay", async (req, res) => {
    const order = orders.get(req.params.orderId);
    if (!order) return res.status(404).json({ error: "order not found" });
    const wasSucceeded = order.status === "SUCCESS";
    const outcome = switches.declineAll ? "FAILED" : req.body?.outcome || "SUCCESS";
    order.status = outcome;
    if (outcome === "SUCCESS" && !wasSucceeded) {
      order.gatewayPaymentId = order.gatewayPaymentId || `pay_${randomUUID()}`;
      stats.charges++;
    }
    res.json({ orderId: order.orderId, status: order.status });
    if (switches.dropCallback) return;
    setTimeout(() => sendCallback(order), switches.delayedCallbackMs);
  });

  // Named local controls make simulator scenarios easy to drive without
  // implying that this is a real bank or payment provider.
  app.post("/simulator/payments/:id/:action", async (req, res) => {
    const order = orders.get(req.params.id);
    if (!order) return res.status(404).json({ error: "unknown transaction" });
    const action = req.params.action;
    if (action === "timeout") return res.status(504).json({ orderId: order.orderId, status: "UNKNOWN" });
    if (action === "success" || action === "fail") {
      order.status = action === "success" ? "SUCCESS" : "FAILED";
      if (action === "success" && !order.gatewayPaymentId) {
        order.gatewayPaymentId = `pay_${randomUUID()}`;
        stats.charges++;
      }
      const response = { orderId: order.orderId, status: order.status };
      res.json(response);
      if (!switches.dropCallback) setTimeout(() => sendCallback(order), switches.delayedCallbackMs);
      return;
    }
    if (action === "duplicate-callback") {
      const previous = switches.duplicateCallback;
      switches.duplicateCallback = true;
      await sendCallback(order);
      switches.duplicateCallback = previous;
      return res.json({ orderId: order.orderId, callbacksSent: 2 });
    }
    if (action === "delayed-callback") {
      const delayMs = Math.max(0, Math.min(Number(req.body?.delayMs) || 1000, 60000));
      setTimeout(() => sendCallback(order), delayMs);
      return res.json({ orderId: order.orderId, callbackInMs: delayMs });
    }
    return res.status(404).json({ error: "unknown simulator action" });
  });

  app.get("/simulator/payments/:id/status", (req, res) => {
    const order = orders.get(req.params.id);
    if (!order) return res.status(404).json({ error: "unknown transaction" });
    res.json(order);
  });

  app.get("/orders/:orderId", (req, res) => {
    const order = orders.get(req.params.orderId);
    if (!order) return res.status(404).json({ error: "order not found" });
    res.json(order);
  });

  app.post("/refunds", async (req, res) => {
    if (switches.refundFailure) return res.status(503).json({ error: "simulated refund failure" });
    if (switches.refundTimeout) await sleep(switches.timeoutMs);
    const { idempotencyKey, gatewayPaymentId, amountPaise } = req.body;
    if (!refunds.has(idempotencyKey)) {
      refunds.set(idempotencyKey, { refundId: `rfnd_${randomUUID()}`, gatewayPaymentId, amountPaise, status: "PROCESSED" });
      stats.refunds++;
    }
    res.json(refunds.get(idempotencyKey));
  });

  app.get("/refunds/:idempotencyKey", (req, res) => {
    const refund = refunds.get(req.params.idempotencyKey);
    if (!refund) return res.status(404).json({ error: "refund not found" });
    res.json(refund);
  });

  app.get("/__stats", (req, res) => res.json(stats));
  return { app, switches, stats, orders };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 5001);
  startSimulator(createPaymentGateway({ publicUrl: process.env.PUBLIC_URL }).app, port, "payment-gateway");
}

module.exports = { createPaymentGateway };
