const express = require("express");
const { randomUUID } = require("node:crypto");
const { createSwitchboard } = require("./switchboard");
const { hmac } = require("../utils/crypto");

// Shared behaviour of the SMS and WhatsApp vendor simulators.
//   POST /messages { to, body, reference, callbackUrl } -> 202 { messageId }
// then a signed delivery receipt is POSTed to callbackUrl - except for the
// "silent" failures, which are accepted but never delivered or reported.
// Switches: vendorFailure (503 for everything), silentFailureRate,
//           explicitFailureRate, receiptDelayMs, ratePerSecond.
function createMessagingVendor({ channel, ratePerSecond, silentFailureRate, secret = process.env.VENDOR_WEBHOOK_SECRET || "dev-vendor-secret" }) {
  const app = express();
  app.use(express.json());
  const { switches, router } = createSwitchboard({
    vendorFailure: false,
    silentFailureRate,
    explicitFailureRate: 0,
    receiptDelayMs: 200,
    ratePerSecond,
  });
  app.use(router);

  const stats = { accepted: 0, rateLimited: 0, delivered: 0, silentlyDropped: 0, failed: 0 };
  const window = { second: 0, count: 0 };
  const inbox = []; // last messages, for demos

  function overLimit() {
    const second = Math.floor(Date.now() / 1000);
    if (window.second !== second) Object.assign(window, { second, count: 0 });
    return ++window.count > switches.ratePerSecond;
  }

  async function sendReceipt({ callbackUrl, reference }, messageId, status) {
    const body = JSON.stringify({ messageId, reference, status, channel });
    await fetch(callbackUrl, { method: "POST", headers: { "content-type": "application/json", "x-vendor-signature": hmac(secret, body) }, body }).catch(() => {});
  }

  app.post("/messages", (req, res) => {
    if (switches.vendorFailure) return res.status(503).json({ error: "vendor unavailable" });
    if (overLimit()) {
      stats.rateLimited++;
      return res.status(429).json({ error: `rate limit ${switches.ratePerSecond}/s exceeded` });
    }
    const messageId = `${channel.toLowerCase()}_${randomUUID()}`;
    stats.accepted++;
    inbox.unshift({ messageId, to: req.body.to, body: req.body.body, at: new Date().toISOString() });
    inbox.length = Math.min(inbox.length, 200);
    res.status(202).json({ messageId });

    const roll = Math.random();
    if (roll < switches.silentFailureRate) return stats.silentlyDropped++;
    const status = roll < switches.silentFailureRate + switches.explicitFailureRate ? "FAILED" : "DELIVERED";
    stats[status === "FAILED" ? "failed" : "delivered"]++;
    setTimeout(() => sendReceipt(req.body, messageId, status), switches.receiptDelayMs);
  });

  app.get("/__stats", (req, res) => res.json(stats));
  app.get("/__inbox", (req, res) => res.json(inbox));
  return { app, switches, stats };
}

module.exports = { createMessagingVendor };
