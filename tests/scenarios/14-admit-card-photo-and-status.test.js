// Scenario 5 - a candidate updates their photo after their card was generated:
//              only their card is regenerated, and it jumps ahead of the bulk run.
// Scenario 6 - candidates check / download while generation is still running:
//              they see where theirs is, and nothing falls over.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, drainEvents, startApi, api, candidateToken, stopAll } = require("../helpers/testUtils");
const { createExam, createEligibleCandidates, storePhoto } = require("../helpers/fixtures");
const allocationService = require("../../src/services/exam-service/services/allocationService");
const candidateService = require("../../src/services/application-service/services/candidateService");
const admitCardService = require("../../src/services/admit-card-service/services/admitCardService");
const { claimJob } = require("../../src/utils/jobQueue");
const { runOnce } = require("../../src/workers/workerRunner");
const { handler: generateCard } = require("../../src/workers/admitCardWorker");
const { solidPng } = require("../../src/utils/png");

before(() => startApi());
after(() => stopAll());
beforeEach(resetDatabase);

const work = (n = Infinity, workerId = "w") =>
  (async () => {
    let done = 0;
    while (done < n && (await runOnce({ queue: "admitCard", workerId, handler: generateCard, leaseSeconds: 5 }))) done++;
    return done;
  })();

async function setup(count) {
  const photoKey = await storePhoto();
  const { exam } = await createExam({ centres: [{ code: "LKO-01", district: "LKO", seats: 100, groundFloor: 10 }], shifts: 1 });
  const candidates = await createEligibleCandidates(exam.id, count, { photoKey });
  await allocationService.runAllocation(exam.id);
  await drainEvents();
  return { exam, candidates };
}

// The application service only knows candidates it registered; give the
// chosen one a profile + an existing photo so the upload is an UPDATE.
async function registerProfile(candidateId) {
  const user = await prisma.user.create({ data: { phone: "9811111111", fullName: "Photo Changer", passwordHash: "x" } });
  await prisma.candidate.create({
    data: { id: candidateId, userId: user.id, fullName: "Photo Changer", dateOfBirth: new Date("2000-01-01"), gender: "MALE", category: "UR", phone: "9811111111" },
  });
  const file = (rgb) => ({ buffer: solidPng(60, 75, rgb), detectedMime: "image/png", size: 500, originalname: "p.png" });
  await candidateService.uploadPhoto(candidateId, file([10, 10, 10]));
  return file;
}

test("a photo change re-issues only that candidate's card, ahead of the bulk run", async () => {
  const { candidates } = await setup(12);
  const target = candidates[5].candidateId;
  const file = await registerProfile(target);

  // Part of the bulk run is done; the target's card is already generated.
  const targetCard = await prisma.admitCard.findFirst({ where: { candidateId: target } });
  const v1 = await prisma.admitCardVersion.findFirst({ where: { admitCardId: targetCard.id, version: 1 } });
  await prisma.admitCardVersion.update({ where: { id: v1.id }, data: { priority: 1 } }); // make sure it is generated first
  await work(4);
  assert.equal((await prisma.admitCardVersion.findUnique({ where: { id: v1.id } })).status, "GENERATED");
  const bulkLeft = await prisma.admitCardVersion.count({ where: { status: "QUEUED" } });
  assert.ok(bulkLeft > 0, "bulk run still in progress");

  await candidateService.uploadPhoto(target, file([200, 50, 50]));
  await drainEvents();

  // Only the target got a new version; nobody else's card changed.
  assert.equal(await prisma.admitCardVersion.count({ where: { version: 2 } }), 1);
  const v2 = await prisma.admitCardVersion.findFirst({ where: { admitCardId: targetCard.id, version: 2 } });
  assert.equal(v2.priority, 10);
  assert.match(v2.details.candidate.photoKey, /^candidates\//);
  // The old card is invalid everywhere, including its QR code.
  assert.equal((await admitCardService.verify((await prisma.admitCardVersion.findUnique({ where: { id: v1.id } })).qrToken, "gate")).result, "INVALIDATED");

  // The next job any worker claims is the re-issue, despite the bulk backlog.
  const next = await claimJob("admitCard", "w2", 5);
  assert.equal(next.id, v2.id);

  // Re-delivering the same photo event is a no-op.
  await prisma.processedEvent.deleteMany({ where: { consumer: "admit-card-service" } });
  const event = await prisma.outboxEvent.findFirst({ where: { eventType: "candidate.photo.updated" }, orderBy: { occurredAt: "desc" } });
  const { handleEvent } = require("../../src/events/consumers/eventHandler");
  const { toEnvelope } = require("../../src/events/publishers/eventPublisher");
  await handleEvent("admit-card-service", require("../../src/events/consumers/admitCardConsumers"), toEnvelope(event));
  assert.equal(await prisma.admitCardVersion.count({ where: { admitCardId: targetCard.id } }), 2);
});

test("candidates see their card's position while generation runs, and concurrent checks never fail", async () => {
  const { candidates } = await setup(30);
  await work(10);

  const tokens = candidates.map((c) => candidateToken(c.candidateId));
  const responses = await Promise.all(
    tokens.flatMap((token) => [api("GET", "/api/admit-cards/me", { token }), api("GET", "/api/admit-cards/me", { token })]),
  );
  assert.ok(responses.every((r) => r.status === 200), "every status check answered");

  const views = responses.map((r) => r.body.data[0]);
  const generated = views.filter((v) => v.generationStatus === "GENERATED");
  const waiting = views.filter((v) => v.generationStatus === "QUEUED");
  assert.equal(generated.length, 20);
  assert.equal(waiting.length, 40);
  assert.deepEqual([...new Set(waiting.map((v) => v.queuePosition))].sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));

  // Downloading a card that is not ready is a clear 409, not a crash.
  const pending = views.find((v) => v.generationStatus === "QUEUED");
  const card = await prisma.admitCard.findUnique({ where: { id: pending.admitCardId } });
  const download = await api("GET", `/api/admit-cards/me/${card.id}/pdf`, { token: candidateToken(card.candidateId) });
  assert.equal(download.status, 409);

  // A candidate can never read someone else's card.
  const other = candidates.find((c) => c.candidateId !== card.candidateId);
  assert.equal((await api("GET", `/api/admit-cards/me/${card.id}/pdf`, { token: candidateToken(other.candidateId) })).status, 403);
});
