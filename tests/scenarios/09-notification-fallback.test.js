const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, config, resetDatabase, startApi, stopAll, listen, waitFor } = require("../helpers/testUtils");
const { createSmsVendor } = require("../../src/simulators/smsSimulator");
const { createWhatsappVendor } = require("../../src/simulators/whatsappSimulator");
const notificationService = require("../../src/services/notification-service/services/notificationService");
const { acquireSmsSlot } = require("../../src/services/notification-service/services/smsRateLimiter");
const { runOnce } = require("../../src/workers/workerRunner");
const { handler: processNotification } = require("../../src/workers/notificationWorker");

let sms;
let whatsapp;
const servers = [];

before(async () => {
  const baseUrl = await startApi();
  sms = createSmsVendor();
  whatsapp = createWhatsappVendor();
  for (const [vendor, key] of [[sms, "smsUrl"], [whatsapp, "whatsappUrl"]]) {
    const { server, url } = await listen(vendor.app);
    servers.push(server);
    config.notification[key] = url;
  }
  config.notification.deliveryCallbackUrl = `${baseUrl}/api/notifications/delivery-receipts`;
  config.notification.deliveryTimeoutSeconds = 1;
});
after(() => stopAll(...servers));
beforeEach(async () => {
  await resetDatabase();
  Object.assign(sms.switches, { vendorFailure: false, silentFailureRate: 0, receiptDelayMs: 20 });
  Object.assign(whatsapp.switches, { vendorFailure: false, silentFailureRate: 0, receiptDelayMs: 20 });
});

async function queue(count, prefix = "n") {
  return prisma.$transaction((tx) =>
    notificationService.enqueue(
      tx,
      Array.from({ length: count }, (_, i) => ({ idempotencyKey: `${prefix}-${i}`, phone: `98765${String(i).padStart(5, "0")}`, templateCode: "OTP", variables: { code: "123456", minutes: 10 } })),
    ),
  );
}

// Runs the worker until every notification is DELIVERED or FAILED.
async function deliverAll(timeoutMs = 10000) {
  await waitFor(
    async () => {
      while (await runOnce({ queue: "notification", workerId: "notifier", handler: processNotification }));
      return (await prisma.notification.count({ where: { status: { notIn: ["DELIVERED", "FAILED"] } } })) === 0;
    },
    { timeoutMs, intervalMs: 100 },
  );
}

test("normal delivery goes out by SMS and is confirmed by the receipt", async () => {
  await queue(5);
  await deliverAll();
  const rows = await prisma.notification.findMany();
  assert.ok(rows.every((n) => n.status === "DELIVERED" && n.deliveredChannel === "SMS"));
});

test("a silently lost SMS (no receipt) falls back to WhatsApp", async () => {
  sms.switches.silentFailureRate = 1; // every SMS vanishes
  await queue(4);
  await deliverAll();
  const rows = await prisma.notification.findMany({ include: { sendAttempts: { orderBy: { attemptNumber: "asc" } } } });
  for (const n of rows) {
    assert.equal(n.status, "DELIVERED");
    assert.equal(n.deliveredChannel, "WHATSAPP");
    assert.deepEqual(n.sendAttempts.map((a) => [a.channel, a.status]), [["SMS", "TIMED_OUT"], ["WHATSAPP", "DELIVERED"]]);
  }
});

test("the 2% silent SMS loss of the real simulator still reaches everyone", async () => {
  sms.switches.silentFailureRate = 0.02;
  await queue(150);
  await deliverAll(20000);
  assert.equal(await prisma.notification.count({ where: { status: "DELIVERED" } }), 150);
  assert.equal(sms.stats.rateLimited, 0, "worker stays under the vendor rate limit");
});

test("the same notification is never queued twice", async () => {
  const first = await queue(3, "dup");
  const second = await queue(3, "dup");
  assert.deepEqual(first, { queued: 3, duplicates: 0 });
  assert.deepEqual(second, { queued: 0, duplicates: 3 });
  assert.equal(await prisma.notification.count(), 3);
});

test("when every channel is down the notification lands in the failed queue and can be retried", async () => {
  sms.switches.vendorFailure = true;
  whatsapp.switches.vendorFailure = true;
  await queue(1);
  await waitFor(
    async () => {
      await prisma.notification.updateMany({ where: { status: "QUEUED" }, data: { nextRunAt: new Date() } }); // skip backoff waits
      await runOnce({ queue: "notification", workerId: "notifier", handler: processNotification });
      return (await prisma.notification.findFirst()).status === "FAILED";
    },
    { timeoutMs: 10000 },
  );
  assert.equal(await prisma.notificationAttempt.count(), 4);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "notification.failed" } }), 1);

  sms.switches.vendorFailure = false;
  whatsapp.switches.vendorFailure = false;
  assert.deepEqual(await notificationService.retryFailed(), { requeued: 1 });
  await deliverAll();
  assert.equal((await prisma.notification.findFirst()).status, "DELIVERED");
});

test("the shared SMS limiter never allows more than the configured rate per second", async () => {
  const original = config.notification.smsPerSecond;
  config.notification.smsPerSecond = 5;
  const started = Date.now();
  const stamps = [];
  await Promise.all(Array.from({ length: 12 }, async () => {
    await acquireSmsSlot();
    stamps.push(Math.floor(Date.now() / 1000));
  }));
  config.notification.smsPerSecond = original;
  const perSecond = stamps.reduce((acc, s) => ({ ...acc, [s]: (acc[s] || 0) + 1 }), {});
  assert.ok(Object.values(perSecond).every((n) => n <= 5), JSON.stringify(perSecond));
  assert.ok(Date.now() - started >= 1000);
});
