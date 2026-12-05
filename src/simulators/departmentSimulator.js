const express = require("express");
const { createSwitchboard, startSimulator, sleep } = require("./switchboard");
const { hmac, safeEqual } = require("../utils/crypto");

// A department's webhook endpoint. Verifies the ParikshaHub signature,
// ignores repeated deliveries (same delivery id) and can be taken "down".
// Switches: downtime (503), slowMs, failureRate.
// One simulator can stand in for several departments: add each webhook
// secret with `secrets.add(...)` (or a comma-separated DEPARTMENT_WEBHOOK_SECRET).
function createDepartmentEndpoint({ secret = process.env.DEPARTMENT_WEBHOOK_SECRET || "whsec_demo_department_secret" } = {}) {
  const secrets = new Set(secret.split(","));
  const app = express();
  app.use(express.json({ verify: (req, res, buf) => (req.rawBody = buf.toString()) }));
  const { switches, router } = createSwitchboard({ downtime: false, slowMs: 0, failureRate: 0 });
  app.use(router);

  const received = new Map(); // deliveryId -> payload
  const stats = { requests: 0, rejectedSignature: 0, duplicates: 0, unavailable: 0 };

  function validSignature(header, body) {
    const parts = Object.fromEntries(String(header || "").split(",").map((kv) => kv.split("=")));
    const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
    return fresh && parts.v1 && [...secrets].some((key) => safeEqual(hmac(key, `${parts.t}.${body}`), parts.v1));
  }

  app.post("/webhooks/parikshahub", async (req, res) => {
    stats.requests++;
    if (switches.slowMs) await sleep(switches.slowMs);
    if (switches.downtime || Math.random() < switches.failureRate) {
      stats.unavailable++;
      return res.status(503).json({ error: "department system unavailable" });
    }
    if (!validSignature(req.get("x-parikshahub-signature"), req.rawBody)) {
      stats.rejectedSignature++;
      return res.status(401).json({ error: "bad signature" });
    }
    const deliveryId = req.get("x-parikshahub-delivery");
    if (received.has(deliveryId)) stats.duplicates++;
    else received.set(deliveryId, req.body);
    res.json({ received: true });
  });

  app.get("/received", (req, res) => res.json([...received.entries()].map(([id, body]) => ({ id, ...body }))));
  app.get("/__stats", (req, res) => res.json(stats));
  return { app, switches, received, stats, secrets };
}

if (require.main === module) startSimulator(createDepartmentEndpoint().app, Number(process.env.PORT || 5004), "department-endpoint");

module.exports = { createDepartmentEndpoint };
