// Property-based test: invariant 4 under RANDOM upload sequences.
//
// Two hubs upload batches of answer sheets in a random, messy order: sheets
// sent twice, uploads abandoned halfway and resumed, the same batch created
// again, "complete" called early or twice, and the same candidates' sheets
// arriving through a second hub. After every step:
//   I4a  no sheet is stored twice for the same (batch, sequence)
//   I4b  no roll number is ever handed to scoring more than once
//   I4c  once a batch is complete, every sheet in it has a decided state
//        (accepted, held for review or rejected) - nothing lost in between
// At the end, every sheet that reached the server is accounted for.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { rng } = require("../helpers/random");
const { prisma, resetDatabase, startApi, stopAll } = require("../helpers/testUtils");
const { EXAM, SHIFT, makeSheets, markPresent, registerHub } = require("../helpers/scanning");
const { buildBatch, sheetImage } = require("../../src/simulators/scanningSimulator");
const { sha256 } = require("../../src/utils/crypto");

let baseUrl;
before(async () => (baseUrl = await startApi()));
after(() => stopAll());

const RUNS = Number(process.env.PROPERTY_RUNS || 10);
const BASE_SEED = Number(process.env.PROPERTY_SEED || 20261206);

async function call(hubKey, method, path, body, form) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "x-hub-key": hubKey, ...(form ? {} : { "content-type": "application/json" }) },
    body: form || (body && JSON.stringify(body)),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function checkInvariants(context) {
  const sheets = await prisma.answerSheet.findMany();
  const keys = sheets.map((s) => `${s.batchId}:${s.sequence}`);
  assert.equal(new Set(keys).size, keys.length, `${context}: I4a sheet stored twice`);

  const sent = await prisma.outboxEvent.findMany({ where: { eventType: "answer_sheet.uploaded" } });
  const perRoll = new Map();
  for (const e of sent) perRoll.set(e.payload.rollNumber, (perRoll.get(e.payload.rollNumber) || 0) + 1);
  for (const [roll, n] of perRoll) assert.equal(n, 1, `${context}: I4b roll ${roll} sent to scoring ${n} times`);

  for (const batch of await prisma.scanningBatch.findMany({ where: { status: "COMPLETED" }, include: { sheets: true } })) {
    assert.equal(batch.sheets.length, batch.expectedSheets, `${context}: I4c completed batch ${batch.batchCode} is missing sheets`);
    for (const s of batch.sheets) assert.ok(["ACCEPTED", "NEEDS_REVIEW", "REJECTED"].includes(s.status), `${context}: I4c sheet ${s.sequence} undecided (${s.status})`);
  }
}

async function runSequence(seed) {
  await resetDatabase();
  const r = rng(seed);
  const hubs = [await registerHub("HUB-A"), await registerHub("HUB-B")];
  const total = r.int(4, 10);
  await markPresent(1, total);
  const pool = makeSheets(1, total);
  // Batch plans: each hub gets a batch; hub B may (wrongly) carry some of hub A's candidates.
  const plans = hubs.map((hub, h) => {
    const sheets = h === 0 ? pool : pool.slice(0, r.int(1, total));
    return { hub, code: `B-${seed}-${h}`, batch: buildBatch({ batchCode: `B-${seed}-${h}`, sheets }), id: null };
  });

  const steps = r.int(8, 25);
  const log = [];
  for (let step = 0; step < steps; step++) {
    const plan = r.pick(plans);
    const action = plan.id ? r.pick(["upload", "upload", "upload", "reupload", "complete", "recreate", "status"]) : "create";
    log.push(`${plan.code}:${action}`);
    if (action === "create" || action === "recreate") {
      const res = await call(plan.hub.apiKey, "POST", "/api/scanning/batches", {
        batchCode: plan.code, examId: EXAM, shiftId: SHIFT, expectedSheets: plan.batch.sheets.length, manifestSha256: plan.batch.manifestSha256,
      });
      assert.ok(res.status < 300, `create failed: ${JSON.stringify(res.body)}`);
      if (plan.id) assert.equal(res.body.data.id, plan.id, "re-creating returns the same batch");
      plan.id = res.body.data.id;
    } else if (action === "upload" || action === "reupload") {
      const seq = r.int(1, plan.batch.sheets.length);
      const sheet = plan.batch.sheets[seq - 1];
      const image = sheetImage(sheet.rollNumber);
      const form = new FormData();
      form.append("rollNumber", sheet.rollNumber);
      form.append("responses", JSON.stringify(sheet.responses));
      form.append("imageSha256", sha256(image));
      form.append("image", new Blob([image]), `${seq}.png`);
      const res = await call(plan.hub.apiKey, "PUT", `/api/scanning/batches/${plan.id}/sheets/${seq}`, null, form);
      assert.ok(res.status < 300 || res.status === 409, `upload: ${res.status} ${JSON.stringify(res.body)}`);
    } else if (action === "complete") {
      const res = await call(plan.hub.apiKey, "POST", `/api/scanning/batches/${plan.id}/complete`);
      assert.ok([200, 409, 422].includes(res.status), `complete: ${res.status} ${JSON.stringify(res.body)}`);
    } else {
      assert.equal((await call(plan.hub.apiKey, "GET", `/api/scanning/batches/${plan.id}`)).status, 200);
    }
    await checkInvariants(`seed=${seed} step=${step} steps=[${log.join(",")}]`);
  }

  // Finish every batch (resume = send only what is missing), then account for everything.
  for (const plan of plans) {
    if (!plan.id) continue;
    const status = await call(plan.hub.apiKey, "GET", `/api/scanning/batches/${plan.id}`);
    for (const seq of status.body.data.missingSequences || []) {
      const sheet = plan.batch.sheets[seq - 1];
      const image = sheetImage(sheet.rollNumber);
      const form = new FormData();
      form.append("rollNumber", sheet.rollNumber);
      form.append("responses", JSON.stringify(sheet.responses));
      form.append("imageSha256", sha256(image));
      form.append("image", new Blob([image]), `${seq}.png`);
      await call(plan.hub.apiKey, "PUT", `/api/scanning/batches/${plan.id}/sheets/${seq}`, null, form);
    }
    await call(plan.hub.apiKey, "POST", `/api/scanning/batches/${plan.id}/complete`);
  }
  await checkInvariants(`seed=${seed} final steps=[${log.join(",")}]`);
  const created = plans.filter((p) => p.id);
  const expected = created.reduce((n, p) => n + p.batch.sheets.length, 0);
  assert.equal(await prisma.answerSheet.count(), expected, `seed=${seed}: every sheet of every batch is stored exactly once`);
}

test(`no sheet is lost or sent to scoring twice under ${RUNS} random upload sequences`, { timeout: 600000 }, async () => {
  for (let run = 0; run < RUNS; run++) await runSequence(BASE_SEED + run);
});
