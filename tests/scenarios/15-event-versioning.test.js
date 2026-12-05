// Scenario 17 - one event type changes shape (payment.succeeded v1 -> v2).
// Producers and consumers on the old and new versions run side by side and
// nothing breaks; a version nobody can read is rejected safely (dead letter).
const { test, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, drainEvents, stopAll } = require("../helpers/testUtils");
const versioning = require("../../src/events/versioning");
const { createPublisher, toEnvelope } = require("../../src/events/publishers/eventPublisher");
const { handleEvent, UnsupportedEventVersionError } = require("../../src/events/consumers/eventHandler");
const notificationService = require("../../src/services/notification-service/services/notificationService");

after(() => stopAll());
beforeEach(resetDatabase);
afterEach(() => versioning.setProducedVersion("payment.succeeded", undefined));

const CANDIDATE = "70000000-0000-4000-8000-000000000001";
const publishPayment = createPublisher("payment-service");

async function emit(paymentId, amountPaise) {
  // Producer code always builds the native (v1) payload.
  return prisma.$transaction((tx) =>
    publishPayment(tx, "payment.succeeded", { paymentId, purpose: "APPLICATION_FEE", referenceId: `app-${paymentId}`, candidateId: CANDIDATE, amountPaise, waived: false }),
  );
}

test("the converters round-trip and reject unknown versions", () => {
  const v1 = { paymentId: "p", amountPaise: 50000, extra: "kept" };
  const v2 = versioning.convert("payment.succeeded", v1, 1, 2);
  assert.deepEqual(v2, { paymentId: "p", extra: "kept", amount: { paise: 50000, currency: "INR" } });
  assert.deepEqual(versioning.convert("payment.succeeded", v2, 2, 1), v1);
  assert.equal(versioning.convert("payment.succeeded", v2, 3, 1), null);
  assert.deepEqual(versioning.supportedVersions("payment.succeeded"), [1, 2]);
});

test("old (v1) and new (v2) producers side by side: the existing v1 consumer handles both", async () => {
  await prisma.$transaction((tx) => notificationService.saveContact(tx, { candidateId: CANDIDATE, fullName: "Asha", phone: "9876543210" }));

  await emit("00000000-0000-4000-8000-0000000000a1", 50000); // old producer -> v1
  versioning.setProducedVersion("payment.succeeded", 2); // new producer rolled out
  await emit("00000000-0000-4000-8000-0000000000a2", 50000); // -> v2

  const stored = await prisma.outboxEvent.findMany({ where: { eventType: "payment.succeeded" }, orderBy: { occurredAt: "asc" } });
  assert.deepEqual(stored.map((e) => e.eventVersion), [1, 2]);
  assert.equal(stored[1].payload.amountPaise, undefined, "v2 really has the new shape");
  assert.deepEqual(stored[1].payload.amount, { paise: 50000, currency: "INR" });

  await drainEvents();
  // notificationConsumers still reads payload.amountPaise (v1 code): both worked.
  const sent = await prisma.notification.findMany({ where: { templateCode: "PAYMENT_RECEIVED" }, orderBy: { createdAt: "asc" } });
  assert.equal(sent.length, 2);
  for (const n of sent) assert.match(n.body, /Rs 500\.00/);
});

test("a consumer already on v2 receives old v1 events in the v2 shape", async () => {
  await emit("00000000-0000-4000-8000-0000000000b1", 12345);
  const seen = [];
  const v2Handler = Object.assign((payload) => seen.push(payload), { eventVersion: 2 });
  const event = toEnvelope(await prisma.outboxEvent.findFirst({ where: { eventType: "payment.succeeded" } }));
  assert.equal(await handleEvent("future-service", { "payment.succeeded": v2Handler }, event), "processed");
  assert.deepEqual(seen[0].amount, { paise: 12345, currency: "INR" });
  assert.equal(seen[0].amountPaise, undefined);
});

test("an event version no converter can reach is rejected without side effects, and is not marked processed", async () => {
  await emit("00000000-0000-4000-8000-0000000000c1", 100);
  const row = await prisma.outboxEvent.findFirst({ where: { eventType: "payment.succeeded" } });
  const fromTheFuture = { ...toEnvelope(row), eventVersion: 3, payload: { totallyNew: true } };
  const handler = () => assert.fail("handler must not run");
  await assert.rejects(handleEvent("notification-service", { "payment.succeeded": handler }, fromTheFuture), UnsupportedEventVersionError);
  assert.equal(await prisma.processedEvent.count({ where: { eventId: row.id } }), 0, "can be replayed once a converter is deployed");
});
