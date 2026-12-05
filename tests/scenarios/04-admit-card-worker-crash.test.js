const { test, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { prisma, resetDatabase, drainEvents, stopAll } = require("../helpers/testUtils");
const { createExam, createEligibleCandidates, storePhoto } = require("../helpers/fixtures");
const allocationService = require("../../src/services/exam-service/services/allocationService");
const { claimJob } = require("../../src/utils/jobQueue");
const { runOnce } = require("../../src/workers/workerRunner");
const { handler: generateCard } = require("../../src/workers/admitCardWorker");
const storage = require("../../src/config/storage");
const qrToken = require("../../src/services/admit-card-service/services/qrToken");
const admitCardService = require("../../src/services/admit-card-service/services/admitCardService");

after(() => stopAll());
beforeEach(resetDatabase);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Allocates N candidates and lets admit-card-service queue their cards.
async function queueCards(count) {
  const photoKey = await storePhoto();
  const { exam } = await createExam({ centres: [{ code: "LKO-01", district: "LKO", seats: 50, groundFloor: 5 }], shifts: 1 });
  await createEligibleCandidates(exam.id, count, { photoKey });
  await allocationService.runAllocation(exam.id);
  await drainEvents();
  assert.equal(await prisma.admitCardVersion.count({ where: { status: "QUEUED" } }), count);
}

async function drainWorker(workerId, leaseSeconds = 1) {
  while (await runOnce({ queue: "admitCard", workerId, handler: generateCard, leaseSeconds }));
}

const generatedEvents = () => prisma.outboxEvent.count({ where: { eventType: "admitcard.generated" } });

test("a job abandoned by a crashed worker is recovered after its lease expires, exactly once", async () => {
  await queueCards(3);

  // Worker A claims a job and "crashes" (never finishes it).
  const abandoned = await claimJob("admitCard", "worker-A", 1);
  assert.equal(abandoned.status, "GENERATING");

  // Worker B processes everything it can: the abandoned job is still leased.
  await drainWorker("worker-B");
  assert.equal(await prisma.admitCardVersion.count({ where: { status: "GENERATED" } }), 2);
  assert.equal((await prisma.admitCardVersion.findUnique({ where: { id: abandoned.id } })).status, "GENERATING");

  // After the lease expires, worker B picks it up.
  await sleep(1100);
  await drainWorker("worker-B");
  const recovered = await prisma.admitCardVersion.findUnique({ where: { id: abandoned.id } });
  assert.equal(recovered.status, "GENERATED");
  assert.equal(recovered.attempts, 2, "claimed twice: crash + recovery");
  assert.ok(await storage.objectExists(recovered.pdfKey));
  assert.equal((await storage.getObject(recovered.pdfKey)).subarray(0, 4).toString(), "%PDF");

  // Worker A "wakes up" and tries to finish with its stale lease: ignored.
  await generateCard(abandoned, { workerId: "worker-A" });
  assert.equal(await generatedEvents(), 3, "one admitcard.generated per card");
  assert.equal(await prisma.admitCardVersion.count({ where: { status: "GENERATED" } }), 3);
});

test("a real worker process killed mid-job is recovered by another instance", async () => {
  await queueCards(2);
  const child = spawn(process.execPath, [path.join(__dirname, "../../src/workers/admitCardWorker.js")], {
    env: { ...process.env, SIMULATE_WORKER_CRASH_RATE: "1", WORKER_LEASE_SECONDS: "1", WORKER_CONCURRENCY: "1" },
    stdio: "ignore",
  });
  const exitCode = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(exitCode, 137, "worker crashed (simulated)");

  const orphaned = await prisma.admitCardVersion.findMany({ where: { status: "GENERATING" } });
  assert.equal(orphaned.length, 1);
  assert.match(orphaned[0].lockedBy, /^admit-card-worker-/);

  await sleep(1100);
  await drainWorker("worker-C");
  assert.equal(await prisma.admitCardVersion.count({ where: { status: "GENERATED" } }), 2);
  assert.equal(await generatedEvents(), 2);
});

test("multiple workers in parallel never generate the same card twice", async () => {
  await queueCards(12);
  await Promise.all(["w1", "w2", "w3", "w4"].map((id) => drainWorker(id, 30)));
  const versions = await prisma.admitCardVersion.findMany();
  assert.ok(versions.every((v) => v.status === "GENERATED" && v.attempts === 1));
  assert.equal(await generatedEvents(), 12);
});

test("a failing job is retried with backoff and ends in FAILED after max attempts", async () => {
  await queueCards(1);
  const version = await prisma.admitCardVersion.findFirst();
  await prisma.admitCardVersion.update({ where: { id: version.id }, data: { maxAttempts: 2 } });
  const breakPhoto = (job) => generateCard({ ...job, details: { ...job.details, candidate: { ...job.details.candidate, photoKey: "missing.png" } } }, { workerId: "w" });

  await runOnce({ queue: "admitCard", workerId: "w", handler: breakPhoto });
  let row = await prisma.admitCardVersion.findUnique({ where: { id: version.id } });
  assert.equal(row.status, "QUEUED");
  assert.ok(row.nextRunAt > new Date(), "backoff before retry");
  assert.match(row.lastError, /photo unavailable/);

  await prisma.admitCardVersion.update({ where: { id: version.id }, data: { nextRunAt: new Date() } });
  await runOnce({ queue: "admitCard", workerId: "w", handler: breakPhoto });
  row = await prisma.admitCardVersion.findUnique({ where: { id: version.id } });
  assert.equal(row.status, "FAILED");

  // Operators can requeue failed jobs.
  assert.deepEqual(await admitCardService.retryFailed(), { requeued: 1 });
  await drainWorker("w");
  assert.equal((await prisma.admitCardVersion.findUnique({ where: { id: version.id } })).status, "GENERATED");
});

test("re-allocation invalidates the old card and regenerates with priority; QR shows the old one as invalid", async () => {
  await queueCards(1);
  await drainWorker("w");
  const card = await prisma.admitCard.findFirst();
  const v1 = await prisma.admitCardVersion.findFirst({ where: { admitCardId: card.id, version: 1 } });
  assert.equal((await admitCardService.verify(v1.qrToken, "gate-1")).result, "VALID");

  await admitCardService.regenerate(card.id, "Centre address corrected");
  const v2 = await prisma.admitCardVersion.findFirst({ where: { admitCardId: card.id, version: 2 } });
  assert.equal(v2.priority, 10);
  assert.equal((await admitCardService.verify(v1.qrToken, "gate-1")).result, "INVALIDATED");
  await drainWorker("w");
  const generated = await prisma.admitCardVersion.findUnique({ where: { id: v2.id } });
  assert.equal((await admitCardService.verify(generated.qrToken, "gate-1")).result, "VALID");

  // Flip the last signature character (always to a DIFFERENT hex digit).
  const forged = qrToken.sign({ cardId: card.id, version: 2, rollNumber: card.rollNumber }).replace(/.$/, (c) => (c === "0" ? "1" : "0"));
  assert.equal((await admitCardService.verify(forged, "gate-1")).result, "INVALID_SIGNATURE");
  assert.equal(await prisma.qRVerification.count(), 4);
});
