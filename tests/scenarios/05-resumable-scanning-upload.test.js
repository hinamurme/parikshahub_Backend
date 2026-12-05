const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, drainEvents, startApi, api, staffToken, stopAll } = require("../helpers/testUtils");
const { EXAM, SHIFT, makeSheets, markPresent, registerHub, roll } = require("../helpers/scanning");
const { uploadBatch, sheetImage } = require("../../src/simulators/scanningSimulator");
const storage = require("../../src/config/storage");
const { sha256 } = require("../../src/utils/crypto");
const { ROLES } = require("../../src/utils/roles");

let baseUrl;
before(async () => (baseUrl = await startApi()));
after(() => stopAll());
beforeEach(resetDatabase);

const uploadedEvents = () => prisma.outboxEvent.count({ where: { eventType: "answer_sheet.uploaded" } });

test("an interrupted upload resumes with only the missing sheets; nothing is lost or duplicated", async () => {
  const hub = await registerHub();
  await markPresent(1, 8);
  const sheets = makeSheets(1, 8);
  const batch = { baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "LKO-2027-03-01-B01", sheets };

  // Connection drops after 3 sheets.
  const partial = await uploadBatch({ ...batch, partialUpload: 3 });
  assert.equal(partial.completed, false);
  const status = await api("GET", `/api/scanning/batches/${partial.batchId}`, { headers: { "x-hub-key": hub.apiKey } });
  assert.deepEqual(status.body.data.missingSequences, [4, 5, 6, 7, 8]);

  // The hub is not sure sheet 3 arrived and sends it again: accepted as a duplicate.
  const form = new FormData();
  form.append("rollNumber", sheets[2].rollNumber);
  form.append("responses", JSON.stringify(sheets[2].responses));
  form.append("image", new Blob([sheetImage(sheets[2].rollNumber)]), "3.png");
  const again = await fetch(`${baseUrl}/api/scanning/batches/${partial.batchId}/sheets/3`, { method: "PUT", headers: { "x-hub-key": hub.apiKey }, body: form });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).data.duplicate, true);

  // Completing early is refused and tells the hub what is missing.
  const early = await api("POST", `/api/scanning/batches/${partial.batchId}/complete`, { headers: { "x-hub-key": hub.apiKey } });
  assert.equal(early.status, 409);
  assert.deepEqual(early.body.error.details.missingSequences, [4, 5, 6, 7, 8]);

  // Resume: only 5 sheets are sent, then the batch completes.
  const resumed = await uploadBatch(batch);
  assert.equal(resumed.batchId, partial.batchId);
  assert.equal(resumed.duplicate, true);
  assert.equal(resumed.uploaded, 5);
  assert.equal(resumed.completed, true);

  const stored = await prisma.answerSheet.findMany({ where: { batchId: partial.batchId }, include: { image: true }, orderBy: { sequence: "asc" } });
  assert.deepEqual(stored.map((s) => s.sequence), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(stored.every((s) => s.status === "ACCEPTED"));
  for (const sheet of stored) assert.ok(await storage.objectExists(sheet.image.storageKey));
  assert.equal(await uploadedEvents(), 8);

  // Completing again is harmless.
  const repeat = await api("POST", `/api/scanning/batches/${partial.batchId}/complete`, { headers: { "x-hub-key": hub.apiKey } });
  assert.equal(repeat.status, 200);
  assert.equal(await uploadedEvents(), 8);

  // Scoring receives every sheet exactly once.
  await drainEvents();
  assert.equal(await prisma.sheetResponse.count(), 8);
});

test("a damaged transfer and a conflicting re-upload are rejected", async () => {
  const hub = await registerHub();
  const sheets = makeSheets(1, 2);
  const { batchId } = await uploadBatch({ baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "B-DAMAGE", sheets, partialUpload: 1 });

  const put = (sequence, image, checksum) => {
    const form = new FormData();
    form.append("rollNumber", sheets[0].rollNumber);
    form.append("responses", JSON.stringify(sheets[0].responses));
    if (checksum) form.append("imageSha256", checksum);
    form.append("image", new Blob([image]), "x.png");
    return fetch(`${baseUrl}/api/scanning/batches/${batchId}/sheets/${sequence}`, { method: "PUT", headers: { "x-hub-key": hub.apiKey }, body: form });
  };
  const image = sheetImage("OTHER-IMAGE-1");
  assert.equal((await put(2, image, sha256(Buffer.from("something else")))).status, 422, "checksum mismatch");
  assert.equal((await put(1, image)).status, 409, "different image for an existing sheet");
});

test("corrupt images and attendance mismatches go to manual review and are released once", async () => {
  const hub = await registerHub();
  await markPresent(1, 3); // sheet 4 has no attendance record
  const sheets = makeSheets(1, 4);
  const { batchId, summary } = await uploadBatch({ baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "B-REVIEW", sheets, corruptSequences: [2] });
  assert.deepEqual(summary.sheets, { ACCEPTED: 2, NEEDS_REVIEW: 2 });
  assert.equal(await uploadedEvents(), 2);

  const operator = staffToken(ROLES.SCANNING_OPERATOR);
  const reviews = await api("GET", "/api/scanning/reviews", { token: operator });
  assert.deepEqual(reviews.body.data.map((r) => r.reason).sort(), ["ATTENDANCE_MISMATCH", "CORRUPT_IMAGE"]);

  const corrupt = reviews.body.data.find((r) => r.reason === "CORRUPT_IMAGE");
  const approve = { decision: "APPROVE", notes: "Rescanned and verified manually" };
  assert.equal((await api("POST", `/api/scanning/reviews/${corrupt.id}/resolve`, { token: operator, body: approve })).status, 200);
  assert.equal((await api("POST", `/api/scanning/reviews/${corrupt.id}/resolve`, { token: operator, body: approve })).status, 409);

  const absent = reviews.body.data.find((r) => r.reason === "ATTENDANCE_MISMATCH");
  await api("POST", `/api/scanning/reviews/${absent.id}/resolve`, { token: operator, body: { decision: "REJECT", notes: "Candidate was absent" } });

  assert.equal(await uploadedEvents(), 3, "approved sheet released exactly once, rejected sheet never");
  const final = await prisma.answerSheet.findMany({ where: { batchId }, orderBy: { sequence: "asc" } });
  assert.deepEqual(final.map((s) => s.status), ["ACCEPTED", "ACCEPTED", "ACCEPTED", "REJECTED"]);
  assert.equal(final[3].rollNumber, roll(4));
});
