const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, drainEvents, startApi, api, stopAll } = require("../helpers/testUtils");
const { EXAM, SHIFT, makeSheets, markPresent, registerHub } = require("../helpers/scanning");
const { uploadBatch, buildBatch } = require("../../src/simulators/scanningSimulator");

let baseUrl;
before(async () => (baseUrl = await startApi()));
after(() => stopAll());
beforeEach(resetDatabase);

test("re-sending the same batch is detected and never creates or scores sheets twice", async () => {
  const hub = await registerHub();
  await markPresent(1, 6);
  const batch = { baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "LKO-B07", sheets: makeSheets(1, 6) };

  const first = await uploadBatch({ ...batch, duplicateBatch: true }); // creation request sent twice
  assert.equal(first.duplicate, true, "second creation answered as duplicate");
  assert.equal(await prisma.scanningBatch.count(), 1);

  const resent = await uploadBatch(batch); // the whole batch sent again
  assert.equal(resent.batchId, first.batchId);
  assert.equal(resent.duplicate, true);
  assert.equal(resent.uploaded, 0);

  assert.equal(await prisma.answerSheet.count(), 6);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "answer_sheet.uploaded" } }), 6);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "scanning.batch.created" } }), 1);
  await drainEvents();
  await drainEvents();
  assert.equal(await prisma.sheetResponse.count(), 6);
});

test("the same batch code with a different manifest is a conflict", async () => {
  const hub = await registerHub();
  const { manifestSha256 } = buildBatch({ batchCode: "B01", sheets: makeSheets(1, 3) });
  const body = { batchCode: "B01", examId: EXAM, shiftId: SHIFT, expectedSheets: 3, manifestSha256 };
  const headers = { "x-hub-key": hub.apiKey };
  assert.equal((await api("POST", "/api/scanning/batches", { headers, body })).status, 201);
  assert.equal((await api("POST", "/api/scanning/batches", { headers, body })).status, 200);
  const changed = { ...body, manifestSha256: buildBatch({ batchCode: "B01", sheets: makeSheets(4, 6) }).manifestSha256 };
  assert.equal((await api("POST", "/api/scanning/batches", { headers, body: changed })).status, 409);
});

test("parallel duplicate batch creation results in one batch", async () => {
  const hub = await registerHub();
  const { manifestSha256 } = buildBatch({ batchCode: "B-RACE", sheets: makeSheets(1, 2) });
  const body = { batchCode: "B-RACE", examId: EXAM, shiftId: SHIFT, expectedSheets: 2, manifestSha256 };
  const responses = await Promise.all(Array.from({ length: 5 }, () => api("POST", "/api/scanning/batches", { headers: { "x-hub-key": hub.apiKey }, body })));
  assert.equal(new Set(responses.map((r) => r.body.data.id)).size, 1);
  assert.equal(responses.filter((r) => r.status === 201).length, 1);
  assert.equal(await prisma.scanningBatch.count(), 1);
});

test("the same candidate's sheet arriving in a second batch is held for review, not scored twice", async () => {
  const hub = await registerHub();
  const other = await registerHub("HUB-KNP");
  await markPresent(1, 3);
  await uploadBatch({ baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "FIRST", sheets: makeSheets(1, 3) });
  const second = await uploadBatch({ baseUrl, hubKey: other.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "RESCAN", sheets: makeSheets(2, 2) });
  assert.deepEqual(second.summary.sheets, { NEEDS_REVIEW: 1 });
  const review = await prisma.manualReview.findFirst();
  assert.equal(review.reason, "DUPLICATE_ROLL_NUMBER");
  await drainEvents();
  assert.equal(await prisma.sheetResponse.count(), 3);
});

test("a hub key only sees its own batches", async () => {
  const hub = await registerHub();
  const other = await registerHub("HUB-VNS");
  const { batchId } = await uploadBatch({ baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "PRIVATE", sheets: makeSheets(1, 1), partialUpload: 1 });
  assert.equal((await api("GET", `/api/scanning/batches/${batchId}`, { headers: { "x-hub-key": other.apiKey } })).status, 404);
  assert.equal((await api("GET", `/api/scanning/batches/${batchId}`, { headers: { "x-hub-key": "hub_wrong" } })).status, 401);
});
