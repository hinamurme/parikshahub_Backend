// Scenario 8  - unreadable sheets go to a human queue; scoring of the rest does
//               not wait. Publication DOES wait (decision: see docs/solution.md).
// Scenario 15 - attendance arrives hours late and out of order; a sheet for a
//               candidate marked absent is flagged, never scored.
// Scenario 16 - a corrupt image does not block anything behind it, and the
//               operations desk is told (once per batch, not once per sheet).
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, drainEvents, startApi, api, staffToken, stopAll } = require("../helpers/testUtils");
const { EXAM, SHIFT, makeSheets, registerHub, roll } = require("../helpers/scanning");
const { uploadBatch } = require("../../src/simulators/scanningSimulator");
const resultService = require("../../src/services/result-service/services/resultService");
const { ROLES } = require("../../src/utils/roles");

let baseUrl;
before(async () => (baseUrl = await startApi()));
after(() => stopAll());
beforeEach(resetDatabase);

const manager = staffToken(ROLES.CENTRE_MANAGER, { CENTRE_MANAGER: "LKO-01" });
const operator = staffToken(ROLES.SCANNING_OPERATOR);
const uploadedEvents = () => prisma.outboxEvent.count({ where: { eventType: "answer_sheet.uploaded" } });
const attendance = (records) => api("POST", "/api/scanning/attendance", { token: manager, body: { examId: EXAM, shiftId: SHIFT, centreCode: "LKO-01", records } });
const at = (minutes) => new Date(Date.UTC(2027, 2, 1, 9, minutes)).toISOString();

test("late, out-of-order attendance: newest record wins, held sheets are released or stay flagged", async () => {
  const hub = await registerHub();
  // Sheets arrive BEFORE any attendance (centre offline): all held, none scored.
  const { summary } = await uploadBatch({ baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "B-LATE", sheets: makeSheets(1, 4) });
  assert.deepEqual(summary.sheets, { NEEDS_REVIEW: 4 });
  assert.equal(await uploadedEvents(), 0, "nothing scored without attendance");

  // Hours later the centre reconnects and syncs. Uploads arrive out of order:
  // the 09:30 correction (roll 2 PRESENT) arrives BEFORE the stale 09:05 entry (roll 2 ABSENT).
  let res = await attendance([
    { rollNumber: roll(1), status: "PRESENT", recordedAt: at(5) },
    { rollNumber: roll(2), status: "PRESENT", recordedAt: at(30) },
    { rollNumber: roll(3), status: "ABSENT", recordedAt: at(5) },
  ]);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.releasedForScoring, 2);
  res = await attendance([
    { rollNumber: roll(2), status: "ABSENT", recordedAt: at(5) }, // stale: must be ignored
    { rollNumber: roll(4), status: "ABSENT", recordedAt: at(6) },
  ]);
  assert.equal(res.body.data.stale, 1, "older record did not overwrite the newer one");

  const stored = await prisma.attendance.findUnique({ where: { examId_rollNumber: { examId: EXAM, rollNumber: roll(2) } } });
  assert.equal(stored.status, "PRESENT");

  const sheets = await prisma.answerSheet.findMany({ orderBy: { sequence: "asc" } });
  assert.deepEqual(sheets.map((s) => s.status), ["ACCEPTED", "ACCEPTED", "NEEDS_REVIEW", "NEEDS_REVIEW"]);
  assert.equal(await uploadedEvents(), 2, "absent candidates' sheets are flagged, never scored");

  // Re-sending the same sync changes nothing (no second release).
  await attendance([{ rollNumber: roll(1), status: "PRESENT", recordedAt: at(5) }]);
  assert.equal(await uploadedEvents(), 2);
});

test("attendance that turns ABSENT after a sheet was accepted flags the sheet for review", async () => {
  const hub = await registerHub();
  await attendance([{ rollNumber: roll(1), status: "PRESENT", recordedAt: at(5) }]);
  await uploadBatch({ baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "B-FLIP", sheets: makeSheets(1, 1) });
  assert.equal(await uploadedEvents(), 1);
  const res = await attendance([{ rollNumber: roll(1), status: "ABSENT", recordedAt: at(40) }]);
  assert.equal(res.body.data.flaggedForReview, 1);
  const reviews = await api("GET", "/api/scanning/reviews?reason=ATTENDANCE_MISMATCH", { token: operator });
  assert.equal(reviews.body.data.length, 1);
});

test("corrupt sheets do not block the batch; operations is alerted once per batch", async () => {
  const hub = await registerHub();
  await attendance(Array.from({ length: 6 }, (_, i) => ({ rollNumber: roll(i + 1), status: "PRESENT" })));
  const { summary } = await uploadBatch({
    baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "B-CORRUPT", sheets: makeSheets(1, 6), corruptSequences: [2, 3, 5],
  });
  // Sheets BEHIND the corrupt ones (4, 6) went straight through.
  assert.deepEqual(summary.sheets, { ACCEPTED: 3, NEEDS_REVIEW: 3 });
  assert.equal(await uploadedEvents(), 3);

  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "scanning.review.opened" } }), 3);
  await drainEvents();
  const alerts = await prisma.notification.findMany({ where: { templateCode: "OPS_REVIEW_ALERT" } });
  assert.equal(alerts.length, 1, "one alert for the batch, not one per sheet");
  assert.match(alerts[0].body, /manual review \(corrupt image\)/);
});

test("scenario 8 decision: scoring does not wait for the review queue, publication does", async () => {
  const hub = await registerHub();
  await attendance(Array.from({ length: 4 }, (_, i) => ({ rollNumber: roll(i + 1), status: "PRESENT" })));
  await uploadBatch({ baseUrl, hubKey: hub.apiKey, examId: EXAM, shiftId: SHIFT, batchCode: "B-GATE", sheets: makeSheets(1, 4), corruptSequences: [4] });
  await drainEvents();
  // The result service now knows one sheet is waiting for a person.
  const blockers = await resultService.publicationBlockers(prisma, { examId: EXAM, id: "00000000-0000-4000-8000-000000000000" });
  assert.ok(blockers.some((b) => /still in manual review or waiting to be scored/.test(b)), blockers.join("; "));

  const review = (await api("GET", "/api/scanning/reviews?reason=CORRUPT_IMAGE", { token: operator })).body.data[0];
  await api("POST", `/api/scanning/reviews/${review.id}/resolve`, { token: operator, body: { decision: "REJECT", notes: "Unreadable even by hand" } });
  await drainEvents();
  const pending = await prisma.$queryRaw`SELECT count(*)::int AS n FROM "result"."SheetTracking" WHERE "rejectedAt" IS NULL AND "reviewOpenedAt" IS NOT NULL AND ("reviewClosedAt" IS NULL OR "reviewClosedAt" < "reviewOpenedAt")`;
  assert.equal(pending[0].n, 0, "a decided review no longer blocks publication");
});
