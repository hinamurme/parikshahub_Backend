// Repeatable end-to-end scenario with a fixed seed.
//
//   npm run scenario                 (uses TEST_DATABASE_URL - the database is RESET)
//   SCENARIO_SEED=7 SCENARIO_CANDIDATES=40 npm run scenario
//
// Runs the whole exam lifecycle in one process through the real HTTP API,
// the simulators and the workers (events delivered in-process), injecting
// the assessment's failure cases on the way, then prints a summary and a
// fingerprint of every outcome. Same seed => same fingerprint.
require("../tests/helpers/setup");
const { randomUUID } = require("node:crypto");
const { prisma, config, resetDatabase, drainEvents, startApi, api, staffToken, listen, stopAll, waitFor } = require("../tests/helpers/testUtils");
const { createPaymentGateway } = require("../src/simulators/paymentSimulator");
const { createSmsVendor } = require("../src/simulators/smsSimulator");
const { createWhatsappVendor } = require("../src/simulators/whatsappSimulator");
const { createDepartmentEndpoint } = require("../src/simulators/departmentSimulator");
const { uploadBatch } = require("../src/simulators/scanningSimulator");
const { runOnce } = require("../src/workers/workerRunner");
const { claimJob } = require("../src/utils/jobQueue");
const { seededHash, sha256 } = require("../src/utils/crypto");
const { solidPng } = require("../src/utils/png");
const { ROLES } = require("../src/utils/roles");
const paymentService = require("../src/services/payment-service/services/paymentService");
const resultService = require("../src/services/result-service/services/resultService");

const WORKERS = {
  admitCard: require("../src/workers/admitCardWorker").handler,
  scoring: require("../src/workers/scoringWorker").handler,
  notification: require("../src/workers/notificationWorker").handler,
  departmentDelivery: require("../src/workers/departmentDeliveryWorker").handler,
};
const DISTRICTS = ["LKO", "KNP", "VNS", "AGR"];
const CATEGORIES = ["UR", "UR", "OBC", "OBC", "SC", "ST", "EWS"];
const QUESTIONS = 10;
const log = (step, data = "") => console.log(`- ${step}`, typeof data === "string" ? data : JSON.stringify(data));

async function work(queue, workerId = `${queue}-worker`, leaseSeconds = 30) {
  let jobs = 0;
  while (await runOnce({ queue, workerId, handler: WORKERS[queue], leaseSeconds })) jobs++;
  return jobs;
}

async function startSimulators(baseUrl) {
  const sims = {
    gateway: createPaymentGateway({ secret: config.payment.gatewaySecret }),
    sms: createSmsVendor(),
    whatsapp: createWhatsappVendor(),
    department: createDepartmentEndpoint(),
  };
  const servers = [];
  for (const sim of Object.values(sims)) {
    const { server, url } = await listen(sim.app);
    sim.url = url;
    servers.push(server);
  }
  Object.assign(config.payment, { gatewayUrl: sims.gateway.url, callbackUrl: `${baseUrl}/api/payments/callbacks/gateway` });
  Object.assign(config.notification, {
    smsUrl: sims.sms.url,
    whatsappUrl: sims.whatsapp.url,
    deliveryCallbackUrl: `${baseUrl}/api/notifications/delivery-receipts`,
    deliveryTimeoutSeconds: 1,
  });
  sims.sms.switches.receiptDelayMs = 10;
  sims.whatsapp.switches.receiptDelayMs = 10;
  return { sims, servers };
}

// ── 1. exam set-up through the exam-service API ──
async function setUpExam(controller) {
  const exam = (await api("POST", "/api/exams", { token: controller, body: { code: "SCN27", name: "Scenario Recruitment Exam 2027", totalQuestions: QUESTIONS } })).body.data;
  const shifts = [];
  for (const [code, day] of [["S1", "01"], ["S2", "02"]]) {
    shifts.push((await api("POST", `/api/exams/${exam.id}/shifts`, { token: controller, body: { code, startsAt: `2027-03-${day}T03:30:00Z`, endsAt: `2027-03-${day}T05:30:00Z` } })).body.data);
  }
  for (const code of DISTRICTS) await api("POST", "/api/districts", { token: controller, body: { code, name: `District ${code}`, state: "Uttar Pradesh" } });
  const centres = [];
  for (const [code, district, seats, ground] of [["LKO-01", "LKO", 5, 2], ["KNP-01", "KNP", 4, 1], ["VNS-01", "VNS", 4, 1], ["AGR-01", "AGR", 3, 1]]) {
    const centre = (await api("POST", "/api/centres", { token: controller, body: { code, name: `Govt Inter College ${code}`, address: `${code} Civil Lines`, districtCode: district } })).body.data;
    for (const shift of shifts) await api("PUT", `/api/centres/${centre.id}/capacities`, { token: controller, body: { shiftId: shift.id, totalSeats: seats, groundFloorSeats: ground } });
    centres.push(centre);
  }
  await api("PATCH", `/api/exams/${exam.id}`, { token: controller, body: { status: "OPEN" } });
  return { exam, shifts, centres };
}

// ── 1b. departments with recruitment posts and webhooks ──
async function setUpDepartments(examId, endpoint) {
  const admin = staffToken(ROLES.SUPER_ADMIN);
  const posts = { RAIL: ["CLERK", "Junior Clerk", { UR: 3, OBC: 2, SC: 1 }], POSTAL: ["MTS", "Multi Tasking Staff", { UR: 2, SC: 1, ST: 1, EWS: 1 }] };
  for (const [code, [postCode, title, vacancies]] of Object.entries(posts)) {
    const department = (await api("POST", "/api/departments", { token: admin, body: { code, name: `${code} Department`, contactEmail: `${code.toLowerCase()}@gov.example`, webhookUrl: `${endpoint.url}/webhooks/parikshahub` } })).body.data;
    endpoint.secrets.add(department.webhookSecret);
    const officer = staffToken(ROLES.DEPARTMENT_OFFICER, { DEPARTMENT_OFFICER: department.id });
    await api("POST", `/api/departments/${department.id}/posts`, { token: officer, body: { examId, code: postCode, title, vacancies, priority: code === "RAIL" ? 1 : 2 } });
  }
}

// ── 2. candidates register, verify, upload and apply ──
async function registerCandidates(examId, count, seed) {
  const candidates = [];
  for (let i = 1; i <= count; i++) {
    const h = seededHash(seed, `candidate-${i}`);
    const category = CATEGORIES[h % CATEGORIES.length];
    const phone = `9${String(100000000 + i)}`;
    const registered = await api("POST", "/api/auth/register", {
      body: {
        fullName: `Candidate ${String(i).padStart(3, "0")}`,
        fatherName: `Father ${i}`,
        phone,
        password: "Password1",
        dateOfBirth: `199${h % 10}-0${(h % 9) + 1}-1${h % 10}`,
        gender: h % 3 === 0 ? "FEMALE" : "MALE",
        category,
      },
    });
    await api("POST", "/api/auth/otp/verify", { body: { phone, code: registered.body.data.devOtp } });
    const token = (await api("POST", "/api/auth/login", { body: { login: phone, password: "Password1" } })).body.data.token;

    const upload = async (path, field, buffer, name) => {
      const form = new FormData();
      form.append(field, new Blob([buffer]), name);
      await api("POST", path, { token, form });
    };
    await upload("/api/candidates/me/photo", "photo", solidPng(60, 75, [200, 170 + (i % 50), 150]), "photo.png");
    await upload("/api/candidates/me/documents/ID_PROOF", "document", Buffer.from(`%PDF-1.4 id ${i}`), "id.pdf");
    if (category !== "UR") await upload("/api/candidates/me/documents/CATEGORY_CERTIFICATE", "document", Buffer.from(`%PDF-1.4 cat ${i}`), "cat.pdf");
    await api("PUT", "/api/candidates/me/address", { token, body: { line1: `${i} Main Road`, city: "Lucknow", districtCode: "LKO", state: "UP", pincode: "226001" } });

    const preferences = [...DISTRICTS].sort((a, b) => seededHash(h, a) - seededHash(h, b)).slice(0, 3);
    const application = await api("POST", "/api/applications", { token, body: { examId, preferences, needsScribe: i % 11 === 0 } });
    await api("POST", `/api/applications/${application.body.data.id}/submit`, { token });
    candidates.push({ i, token, candidateId: registered.body.data.candidateId, applicationId: application.body.data.id });
  }
  return candidates;
}

// ── 3. fees: every 4th payment has its callback delivered twice ──
async function payFees(candidates, gateway) {
  let paid = 0;
  for (const candidate of candidates) {
    const [payment] = (await api("GET", "/api/payments/me", { token: candidate.token })).body.data;
    if (payment.status !== "PENDING") continue;
    const attempt = await api("POST", `/api/payments/${payment.id}/attempts`, { token: candidate.token, headers: { "idempotency-key": `fee-${candidate.i}-${randomUUID().slice(0, 8)}` } });
    gateway.switches.duplicateCallback = candidate.i % 4 === 0;
    await fetch(`${gateway.url}/orders/${attempt.body.data.orderId}/pay`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await waitFor(async () => (await prisma.payment.findUnique({ where: { id: payment.id } })).status === "SUCCEEDED");
    paid++;
  }
  gateway.switches.duplicateCallback = false;
  return paid;
}

// ── 4. answer sheets for everyone who sat the exam ──
function responsesFor(rollNumber, seed) {
  return Object.fromEntries(
    Array.from({ length: QUESTIONS }, (_, q) => {
      const r = seededHash(seed, `${rollNumber}:${q}`) % 10;
      return [String(q + 1), r < 6 ? "A" : r < 8 ? "BCD"[r % 3] : ""]; // mostly "A"
    }),
  );
}

async function scanSheets(baseUrl, exam, shifts, seed) {
  const admin = staffToken(ROLES.SUPER_ADMIN);
  const hub = (await api("POST", "/api/scanning/hubs", { token: admin, body: { code: "HUB-LKO", name: "Lucknow Scanning Hub", city: "Lucknow" } })).body.data;
  const seats = await prisma.seatAllocation.findMany({ where: { status: "ALLOCATED" }, include: { capacity: { include: { centre: true } } }, orderBy: { rollNumber: "asc" } });

  // Centre managers mark attendance; every 9th candidate is absent.
  const present = seats.filter((_, index) => index % 9 !== 4);
  for (const shift of shifts) {
    const byCentre = {};
    for (const seat of present.filter((s) => s.capacity.shiftId === shift.id)) (byCentre[seat.capacity.centre.code] ||= []).push(seat.rollNumber);
    for (const [centreCode, rolls] of Object.entries(byCentre)) {
      const manager = staffToken(ROLES.CENTRE_MANAGER, { CENTRE_MANAGER: centreCode });
      await api("POST", "/api/scanning/attendance", { token: manager, body: { examId: exam.id, shiftId: shift.id, centreCode, records: rolls.map((rollNumber) => ({ rollNumber, status: "PRESENT" })) } });
    }
  }

  for (const shift of shifts) {
    const sheets = present.filter((s) => s.capacity.shiftId === shift.id).map((s) => ({ rollNumber: s.rollNumber, responses: responsesFor(s.rollNumber, seed) }));
    const batch = { baseUrl, hubKey: hub.apiKey, examId: exam.id, shiftId: shift.id, batchCode: `SCN27-${shift.code}-B1`, sheets };
    // Failure injection: interrupted upload, resumed; then the whole batch re-sent.
    await uploadBatch({ ...batch, partialUpload: Math.ceil(sheets.length / 2) });
    await uploadBatch(batch);
    await uploadBatch({ ...batch, duplicateBatch: true });
  }
  return { present: present.length, absent: seats.length - present.length };
}

const keyFor = (overrides = {}) =>
  Array.from({ length: QUESTIONS }, (_, q) => ({ questionNumber: q + 1, correctOptions: ["A"], ...overrides[q + 1] }));

async function publishKeys(evaluator, exam, shifts, status, overrides, reason) {
  const versions = [];
  for (const shift of shifts) {
    versions.push((await api("POST", "/api/scoring/answer-keys", { token: evaluator, body: { examId: exam.id, shiftId: shift.id, status, reason, questions: keyFor(overrides) } })).body.data);
  }
  return versions;
}

async function releaseResults(officer, examId, reason) {
  const revision = (await api("POST", `/api/results/exams/${examId}/revisions`, { token: officer, body: { reason } })).body.data;
  await api("POST", `/api/results/revisions/${revision.id}/schedule`, { token: officer, body: { releaseAt: new Date().toISOString() } });
  await resultService.releaseDueRevisions();
  await drainEvents();
  return revision;
}

async function fingerprint() {
  const latest = await prisma.resultRevision.findFirst({ where: { status: "PUBLISHED" }, orderBy: { revisionNumber: "desc" } });
  const ranks = await prisma.candidateRank.findMany({ where: { revisionId: latest.id } });
  const rankByRoll = Object.fromEntries(ranks.map((r) => [r.rollNumber, r]));
  const selections = await prisma.departmentSelection.findMany({ where: { resultRevision: latest.revisionNumber }, include: { post: true } });
  const postByRoll = Object.fromEntries(selections.map((s) => [s.rollNumber, `${s.post.code}/${s.selectedAgainst}`]));
  const seats = await prisma.seatAllocation.findMany({ include: { capacity: { include: { centre: true, shift: true } } } });
  const rows = seats
    .map((s) => [
      s.candidateSnapshot.fullName,
      s.status,
      s.rollNumber,
      s.capacity ? `${s.capacity.centre.code}/${s.capacity.shift.code}/${s.seatNumber}` : null,
      rankByRoll[s.rollNumber] ? Number(rankByRoll[s.rollNumber].rawScore) : null,
      rankByRoll[s.rollNumber] ? Number(rankByRoll[s.rollNumber].normalisedScore) : null,
      rankByRoll[s.rollNumber]?.overallRank ?? null,
      postByRoll[s.rollNumber] ?? null,
    ])
    .sort((a, b) => a[0].localeCompare(b[0]));
  return { hash: sha256(JSON.stringify(rows)), rows };
}

async function runScenario({ seed = 2027, candidates: count = 30, quiet = false } = {}) {
  const say = quiet ? () => {} : log;
  await resetDatabase();
  const baseUrl = await startApi();
  const { sims, servers } = await startSimulators(baseUrl);
  const controller = staffToken(ROLES.EXAM_CONTROLLER);
  const evaluator = staffToken(ROLES.EVALUATOR);
  const officer = staffToken(ROLES.RESULT_OFFICER);

  try {
    const { exam, shifts } = await setUpExam(controller);
    await setUpDepartments(exam.id, sims.department);
    say("exam and departments configured", { exam: exam.code, shifts: shifts.length, seats: 2 * 16, departments: 2 });

    const candidates = await registerCandidates(exam.id, count, seed);
    await drainEvents();
    say("candidates applied", { candidates: candidates.length, feeWaived: await prisma.payment.count({ where: { status: "WAIVED" } }) });

    const paid = await payFees(candidates, sims.gateway);
    await drainEvents();
    say("fees paid (every 4th callback duplicated)", { paid, callbacksSent: sims.gateway.stats.callbacksSent, charges: await prisma.paymentTransaction.count() });

    const allocation = (await api("POST", `/api/exams/${exam.id}/allocations/run`, { token: controller, body: { seed } })).body.data;
    await drainEvents();
    say("seats allocated", allocation);

    // Worker crash: one admit-card job is claimed and abandoned, then recovered.
    const crashed = await claimJob("admitCard", "crashing-worker", 1);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const cards = await work("admitCard");
    await drainEvents();
    say("admit cards generated (1 worker crash recovered)", { jobs: cards, recoveredAttempts: (await prisma.admitCardVersion.findUnique({ where: { id: crashed.id } })).attempts });

    // Provisional key, an objection on Q3 that is upheld and refunded.
    const provisional = await publishKeys(evaluator, exam, shifts, "PROVISIONAL", {}, "Provisional key");
    const objector = candidates[1];
    const objection = (await api("POST", "/api/scoring/objections", { token: objector.token, body: { answerKeyVersionId: provisional[0].id, questionNumber: 3, claimedOptions: ["B"], justification: "Both A and B are valid for question 3." } })).body.data;
    await drainEvents();
    const fee = await prisma.payment.findFirst({ where: { referenceId: objection.id } });
    const attempt = await api("POST", `/api/payments/${fee.id}/attempts`, { token: objector.token, headers: { "idempotency-key": `objection-${randomUUID().slice(0, 8)}` } });
    await fetch(`${sims.gateway.url}/orders/${attempt.body.data.orderId}/pay`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await waitFor(async () => (await prisma.payment.findUnique({ where: { id: fee.id } })).status === "SUCCEEDED");
    await drainEvents();
    await api("POST", `/api/scoring/objections/${objection.id}/review`, { token: evaluator, body: { decision: "UPHELD", remarks: "B is also correct." } });
    await drainEvents();
    await paymentService.processPendingRefunds();
    await paymentService.processPendingRefunds();
    await drainEvents();
    say("objection upheld and refunded once", { refunds: await prisma.refund.count({ where: { reason: "OBJECTION_UPHELD" } }), gatewayRefunds: sims.gateway.stats.refunds });

    const scanned = await scanSheets(baseUrl, exam, shifts, seed);
    await drainEvents();
    say("answer sheets scanned (partial upload resumed, batch re-sent)", { ...scanned, sheets: await prisma.answerSheet.count(), batches: await prisma.scanningBatch.count() });

    await publishKeys(evaluator, exam, shifts, "FINAL", { 3: { correctOptions: ["A", "B"] } }, "Final key after objections");
    await work("scoring");
    await drainEvents();
    const r1 = await releaseResults(officer, exam.id, "Initial result");
    sims.department.switches.downtime = true; // department system down at first
    await work("departmentDelivery");
    sims.department.switches.downtime = false;
    await prisma.departmentDelivery.updateMany({ where: { status: "PENDING" }, data: { nextRunAt: new Date() } });
    await work("departmentDelivery");
    say("result revision 1 published", { revision: r1.revisionNumber, candidates: r1.candidates, departmentDeliveries: sims.department.received.size });

    await publishKeys(evaluator, exam, shifts, "FINAL", { 3: { correctOptions: ["A", "B"] }, 7: { correctOptions: [], isDropped: true } }, "Question 7 dropped");
    await work("scoring");
    await drainEvents();
    const r2 = await releaseResults(officer, exam.id, "Re-scored after Q7 was dropped");
    await work("departmentDelivery");
    say("result revision 2 published", { revision: r2.revisionNumber, departmentDeliveries: sims.department.received.size });

    sims.sms.switches.silentFailureRate = 0.02;
    await waitFor(async () => {
      await work("notification");
      return (await prisma.notification.count({ where: { status: { notIn: ["DELIVERED", "FAILED"] } } })) === 0;
    }, { timeoutMs: 60000, intervalMs: 200 });
    const byChannel = await prisma.notification.groupBy({ by: ["status", "deliveredChannel"], _count: true });
    say("notifications delivered", byChannel.map((r) => `${r.status}/${r.deliveredChannel}: ${r._count}`).join(", "));

    const ledger = await paymentService.ledgerReport();
    const print = await fingerprint();
    const summary = {
      seed,
      candidates: count,
      allocated: await prisma.seatAllocation.count({ where: { status: "ALLOCATED" } }),
      unallocated: await prisma.seatAllocation.count({ where: { status: "UNALLOCATED" } }),
      admitCards: await prisma.admitCardVersion.count({ where: { status: "GENERATED" } }),
      sheetsScored: await prisma.sheetResponse.count(),
      resultRevisions: await prisma.resultRevision.count(),
      selections: await prisma.departmentSelection.count({ where: { resultRevision: 2 } }),
      ledgerMismatches: ledger.mismatches.length,
      undelivered: await prisma.notification.count({ where: { status: { not: "DELIVERED" } } }),
      fingerprint: print.hash,
    };
    say("summary", summary);
    return { summary, rows: print.rows };
  } finally {
    for (const server of servers) server.closeAllConnections();
    await stopAll(...servers);
  }
}

if (require.main === module) {
  const seed = Number(process.env.SCENARIO_SEED || 2027);
  const candidates = Number(process.env.SCENARIO_CANDIDATES || 30);
  console.log(`ParikshaHub scenario (seed ${seed}, ${candidates} candidates)`);
  runScenario({ seed, candidates })
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}

module.exports = { runScenario };
