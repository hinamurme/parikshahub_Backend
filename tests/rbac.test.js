// Role-based access control: the backend enforces it on EVERY endpoint.
//
//  1. The policy (src/utils/permissions.js) and the identity database agree.
//  2. Route audit: every registered route is walked automatically. Without a
//     token each one answers 401 unless it is on the explicit public list;
//     for each of the 10 roles it answers 403 exactly when the policy says the
//     role lacks the route's permission. A new unprotected route fails here.
//  3. The boundaries the board asked for, spelled out.
//  4. Cross-candidate / cross-department / cross-centre data access is refused.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, startApi, api, staffToken, candidateToken, stopAll } = require("./helpers/testUtils");
const { routeTable } = require("../scripts/routeTable");
const { ROLE_PERMISSIONS, PERMISSIONS, permissionsFor } = require("../src/utils/permissions");
const { ROLES } = require("../src/utils/roles");

before(() => startApi());
after(() => stopAll());

const ID = "99999999-0000-4000-8000-000000000000";

// Deliberately public endpoints (each protected another way, see docs/permissions.md).
const PUBLIC = new Set([
  "POST /api/auth/register",
  "POST /api/auth/login",
  "POST /api/auth/otp/request",
  "POST /api/auth/otp/verify",
  "POST /api/auth/password/reset",
  "GET /api/exams", // candidates need the exam list before they have an account
  "GET /api/exams/:id",
  "GET /api/districts", // preference picker on the registration form
  "POST /api/payments/callbacks/gateway", // HMAC-signed by the gateway
  "POST /api/notifications/delivery-receipts", // HMAC-signed by the SMS / WhatsApp vendor
]);

// Any signed-in user, by design (returns only the caller's own account).
const ANY_AUTHENTICATED = new Set(["GET /api/auth/me"]);

// The generic policy refusal; scope refusals ("own department only") differ.
const POLICY_REFUSAL = "You do not have access to this resource";

const fill = (pattern) =>
  pattern
    .replace(":type", "ID_PROOF")
    .replace(":sequence", "1")
    .replace(":code", "OTP")
    .replace(":name", "campaign-x")
    .replace(/:[A-Za-z]+/g, ID);

const ROLE_TOKENS = {
  [ROLES.SUPER_ADMIN]: staffToken(ROLES.SUPER_ADMIN),
  [ROLES.CANDIDATE]: candidateToken("cand-rbac-1"),
  [ROLES.EXAM_CONTROLLER]: staffToken(ROLES.EXAM_CONTROLLER),
  [ROLES.FINANCE_OFFICER]: staffToken(ROLES.FINANCE_OFFICER),
  [ROLES.SCANNING_OPERATOR]: staffToken(ROLES.SCANNING_OPERATOR),
  [ROLES.EVALUATOR]: staffToken(ROLES.EVALUATOR),
  [ROLES.RESULT_OFFICER]: staffToken(ROLES.RESULT_OFFICER),
  [ROLES.NOTIFICATION_OFFICER]: staffToken(ROLES.NOTIFICATION_OFFICER),
  [ROLES.DEPARTMENT_OFFICER]: staffToken(ROLES.DEPARTMENT_OFFICER, { DEPARTMENT_OFFICER: ID }),
  [ROLES.CENTRE_MANAGER]: staffToken(ROLES.CENTRE_MANAGER, { CENTRE_MANAGER: "LKO-01" }),
};

test("the RBAC policy and the identity database are identical", async () => {
  await resetDatabase();
  const roles = await prisma.role.findMany({ include: { permissions: { include: { permission: true } } } });
  assert.deepEqual(roles.map((r) => r.code).sort(), Object.keys(ROLE_PERMISSIONS).sort());
  for (const role of roles) {
    assert.deepEqual(role.permissions.map((p) => p.permission.code).sort(), [...ROLE_PERMISSIONS[role.code]].sort(), role.code);
  }
  assert.deepEqual((await prisma.permission.findMany()).map((p) => p.code).sort(), Object.keys(PERMISSIONS).sort());
  // Super Admin holds every management permission (not candidate self-service).
  assert.deepEqual(permissionsFor([ROLES.SUPER_ADMIN]), Object.keys(PERMISSIONS).filter((p) => p !== "candidate:self").sort());
});

test("every route is either deliberately public or authenticated and permission-guarded", () => {
  const rows = routeTable();
  assert.ok(rows.length > 80, `found ${rows.length} routes`);
  const unguarded = rows.filter((r) => {
    const key = `${r.method} ${r.pattern}`;
    if (PUBLIC.has(key)) return false;
    if (ANY_AUTHENTICATED.has(key)) return !r.auth;
    return !r.auth || !r.permissions;
  });
  // /me-style routes guarded only by authenticate + requireCandidate are covered by `permissions` too.
  assert.deepEqual(unguarded.map((r) => `${r.method} ${r.pattern}`), [], "routes without authentication + permission check");
  const stalePublic = [...PUBLIC].filter((p) => !rows.some((r) => `${r.method} ${r.pattern}` === p));
  assert.deepEqual(stalePublic, []);
});

test("without a token, every non-public endpoint answers 401", async () => {
  await resetDatabase();
  const failures = [];
  for (const row of routeTable()) {
    if (PUBLIC.has(`${row.method} ${row.pattern}`)) continue;
    const res = await api(row.method, fill(row.pattern), { body: row.method === "GET" ? undefined : {} });
    if (res.status !== 401) failures.push(`${row.method} ${row.pattern} -> ${res.status}`);
  }
  assert.deepEqual(failures, []);
});

test("for every role x every route, access matches the permission matrix", { timeout: 300000 }, async () => {
  await resetDatabase();
  const failures = [];
  for (const row of routeTable()) {
    if (!row.permissions) continue;
    for (const [role, token] of Object.entries(ROLE_TOKENS)) {
      const granted = permissionsFor([role]).some((p) => row.permissions.includes(p)) && (!row.needsCandidateProfile || role === ROLES.CANDIDATE);
      const res = await api(row.method, fill(row.pattern), { token, body: row.method === "GET" ? undefined : {} });
      // 403 from the policy (not a later "own department / own centre" scope check).
      const refused = res.status === 403 && (res.body?.error?.message === POLICY_REFUSAL || res.body?.error?.message === "Only candidates can use this endpoint");
      if (granted && (refused || res.status === 401)) failures.push(`${role} should reach ${row.method} ${row.pattern} but got ${res.status}`);
      if (!granted && !refused) failures.push(`${role} must be refused ${row.method} ${row.pattern} but got ${res.status}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("required boundaries: finance, scanning, department, candidate and super admin", async () => {
  await resetDatabase();
  const status = (role, method, path, body) => api(method, path, { token: ROLE_TOKENS[role], body: method === "GET" ? undefined : body }).then((r) => r.status);
  // Finance: no scoring, no result computation or publishing.
  for (const [m, p] of [["GET", "/api/scoring/scores?examId=" + ID], ["POST", "/api/scoring/answer-keys"], ["GET", "/api/scoring/jobs"], ["POST", `/api/results/exams/${ID}/revisions`], ["POST", `/api/results/revisions/${ID}/schedule`], ["GET", `/api/results/revisions?examId=${ID}`]]) {
    assert.equal(await status(ROLES.FINANCE_OFFICER, m, p, {}), 403, `finance ${m} ${p}`);
  }
  assert.equal(await status(ROLES.FINANCE_OFFICER, "GET", "/api/payments"), 200);
  // Scanning: no payments, no candidate administration.
  for (const [m, p] of [["GET", "/api/payments"], ["POST", "/api/payments/reconcile"], ["GET", "/api/candidates"], ["GET", `/api/candidates/${ID}`], ["GET", "/api/applications"], ["GET", `/api/applications/${ID}`], ["POST", "/api/auth/staff"]]) {
    assert.equal(await status(ROLES.SCANNING_OPERATOR, m, p, {}), 403, `scanning ${m} ${p}`);
  }
  assert.equal(await status(ROLES.SCANNING_OPERATOR, "GET", "/api/scanning/batches"), 200);
  // Department officers: no candidate, payment or application data; no list of all departments.
  for (const [m, p] of [["GET", "/api/candidates"], ["GET", "/api/payments"], ["GET", `/api/applications/${ID}`], ["GET", `/api/payments/${ID}`], ["GET", "/api/departments"]]) {
    assert.equal(await status(ROLES.DEPARTMENT_OFFICER, m, p), 403, `department ${m} ${p}`);
  }
  // Candidates: no staff endpoint at all.
  for (const [m, p] of [["GET", "/api/candidates"], ["GET", "/api/payments"], ["GET", "/api/applications"], ["GET", "/api/admit-cards"], ["GET", "/api/scanning/reviews"], ["GET", "/api/notifications"]]) {
    assert.equal(await status(ROLES.CANDIDATE, m, p), 403, `candidate ${m} ${p}`);
  }
  // Super admin: platform-level management.
  assert.equal(await status(ROLES.SUPER_ADMIN, "GET", "/api/departments"), 200);
  assert.equal(await status(ROLES.SUPER_ADMIN, "GET", "/api/candidates"), 200);
  assert.equal(await status(ROLES.SUPER_ADMIN, "PUT", "/api/platform/clock", {}), 200);
  assert.equal(await status(ROLES.FINANCE_OFFICER, "PUT", "/api/platform/clock", {}), 403);
});

// ── data ownership ──────────────────────────────────────────────────────

const A = "c0000000-0000-4000-8000-00000000000a";
const B = "c0000000-0000-4000-8000-00000000000b";

async function twoCandidatesWithData() {
  const ids = {};
  for (const [candidateId, phone] of [[A, "9810000001"], [B, "9810000002"]]) {
    const user = await prisma.user.create({ data: { phone, fullName: `Cand ${phone}`, passwordHash: "x", roles: { create: { role: { connect: { code: "CANDIDATE" } } } } } });
    await prisma.candidate.create({ data: { id: candidateId, userId: user.id, fullName: `Cand ${phone}`, dateOfBirth: new Date("2000-01-01"), gender: "FEMALE", category: "UR", phone } });
    const application = await prisma.candidateApplication.create({ data: { candidateId, examId: ID, applicationNumber: `APP-${phone}` } });
    const payment = await prisma.payment.create({ data: { purpose: "APPLICATION_FEE", referenceId: application.id, candidateId, amountPaise: 50000 } });
    const card = await prisma.admitCard.create({ data: { examId: ID, applicationId: application.id, candidateId, rollNumber: `R${phone}` } });
    ids[candidateId] = { userId: user.id, application, payment, card };
  }
  return ids;
}

test("a candidate can never read or change another candidate's data", async () => {
  await resetDatabase();
  const ids = await twoCandidatesWithData();
  const tokenA = candidateToken(A, ids[A].userId);
  const b = ids[B];
  const asA = (method, path, opts = {}) => api(method, path, { token: tokenA, ...opts });

  // Own data: allowed.
  assert.equal((await asA("GET", `/api/applications/${ids[A].application.id}`)).status, 200);
  assert.equal((await asA("GET", `/api/payments/${ids[A].payment.id}`)).status, 200);

  // Someone else's: refused (403) or not found for them (404) - never their data.
  const attempts = [
    ["GET", `/api/applications/${b.application.id}`],
    ["GET", `/api/applications/${b.application.id}/status`],
    ["PUT", `/api/applications/${b.application.id}/preferences`, { preferences: ["LKO", "KNP", "VNS"] }],
    ["POST", `/api/applications/${b.application.id}/submit`],
    ["GET", `/api/payments/${b.payment.id}`],
    ["GET", `/api/payments/${b.payment.id}/status`],
    ["POST", `/api/payments/${b.payment.id}/attempts`, {}, { "idempotency-key": "cross-candidate-01" }],
    ["GET", `/api/admit-cards/me/${b.card.id}/pdf`],
    ["GET", `/api/candidates/${B}`],
  ];
  for (const [method, path, body, headers] of attempts) {
    const res = await asA(method, path, { body, headers });
    assert.ok([403, 404].includes(res.status), `${method} ${path} -> ${res.status}`);
    assert.ok(!JSON.stringify(res.body).includes("9810000002"), `${method} ${path} leaked B's data`);
  }
  // /me endpoints only ever return the caller's own records.
  const mine = await asA("GET", "/api/applications/me");
  assert.deepEqual(mine.body.data.map((a) => a.candidateId), [A]);
  const payments = await asA("GET", "/api/payments/me");
  assert.deepEqual(payments.body.data.map((p) => p.candidateId), [A]);
  // Staff without application:read cannot use "staff" access to read it either.
  assert.equal((await api("GET", `/api/applications/${b.application.id}`, { token: ROLE_TOKENS[ROLES.SCANNING_OPERATOR] })).status, 403);
  assert.equal((await api("GET", `/api/payments/${b.payment.id}`, { token: ROLE_TOKENS[ROLES.EXAM_CONTROLLER] })).status, 403);
});

test("draft answer keys are visible only to people who manage keys", async () => {
  await resetDatabase();
  const key = await prisma.answerKey.create({ data: { examId: ID, shiftId: ID } });
  const draft = await prisma.answerKeyVersion.create({ data: { answerKeyId: key.id, version: 1, status: "DRAFT", createdBy: "x" } });
  assert.equal((await api("GET", `/api/scoring/answer-keys/${draft.id}`, { token: ROLE_TOKENS[ROLES.CANDIDATE] })).status, 404);
  // Finance has no business with answer keys at all.
  assert.equal((await api("GET", `/api/scoring/answer-keys/${draft.id}`, { token: ROLE_TOKENS[ROLES.FINANCE_OFFICER] })).status, 403);
  // Result officers may read published keys, but not drafts.
  assert.equal((await api("GET", `/api/scoring/answer-keys/${draft.id}`, { token: ROLE_TOKENS[ROLES.RESULT_OFFICER] })).status, 404);
  assert.equal((await api("GET", `/api/scoring/answer-keys/${draft.id}`, { token: ROLE_TOKENS[ROLES.EVALUATOR] })).status, 200);
});

test("department officers see only their department; centre managers only their centre", async () => {
  await resetDatabase();
  const own = await prisma.department.create({ data: { code: "RAIL", name: "Railways", contactEmail: "r@x.in" } });
  const other = await prisma.department.create({ data: { code: "POST", name: "Postal", contactEmail: "p@x.in" } });
  const officer = staffToken(ROLES.DEPARTMENT_OFFICER, { DEPARTMENT_OFFICER: own.id });
  for (const path of [`/api/departments/${other.id}`, `/api/departments/${other.id}/posts`, `/api/departments/${other.id}/selections`, `/api/departments/${other.id}/deliveries`]) {
    assert.equal((await api("GET", path, { token: officer })).status, 403, path);
  }
  assert.equal((await api("PATCH", `/api/departments/${other.id}`, { token: officer, body: { name: "Hijacked" } })).status, 403);
  assert.equal((await api("GET", `/api/departments/${own.id}/posts`, { token: officer })).status, 200);
  assert.equal((await api("GET", "/api/departments/me", { token: officer })).body.data.id, own.id);

  // Centre manager: attendance summary is limited to their own centre.
  await prisma.attendance.createMany({
    data: [
      { examId: ID, shiftId: ID, rollNumber: "R1", centreCode: "LKO-01", status: "PRESENT", markedBy: "m" },
      { examId: ID, shiftId: ID, rollNumber: "R2", centreCode: "KNP-01", status: "PRESENT", markedBy: "m" },
    ],
  });
  const summary = await api("GET", `/api/scanning/attendance/summary?examId=${ID}&shiftId=${ID}`, { token: ROLE_TOKENS[ROLES.CENTRE_MANAGER] });
  assert.deepEqual(summary.body.data.map((r) => r.centreCode), ["LKO-01"]);
  const markOther = await api("POST", "/api/scanning/attendance", { token: ROLE_TOKENS[ROLES.CENTRE_MANAGER], body: { examId: ID, shiftId: ID, centreCode: "KNP-01", records: [{ rollNumber: "R0000002", status: "ABSENT" }] } });
  assert.equal(markOther.status, 403);
});

test("login returns the user's permissions; /auth/me reads them from the database", async () => {
  await resetDatabase();
  const bcrypt = require("bcryptjs");
  const user = await prisma.user.create({
    data: { phone: "9820000001", email: "fin@test.local", fullName: "Fin", passwordHash: await bcrypt.hash("Password@123", 4), roles: { create: { role: { connect: { code: "FINANCE_OFFICER" } } } } },
  });
  const login = await api("POST", "/api/auth/login", { body: { login: "fin@test.local", password: "Password@123" } });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.data.user.permissions, [...ROLE_PERMISSIONS.FINANCE_OFFICER].sort());
  const me = await api("GET", "/api/auth/me", { token: login.body.data.token });
  assert.deepEqual(me.body.data.permissions, [...ROLE_PERMISSIONS.FINANCE_OFFICER].sort());

  // Authorization is refreshed from identity data on every request, not from
  // role claims that may be stale in an access token.
  const role = await prisma.role.findUniqueOrThrow({ where: { code: ROLES.CANDIDATE } });
  await prisma.userRole.deleteMany({ where: { userId: user.id } });
  await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
  assert.equal((await api("GET", "/api/payments", { token: login.body.data.token })).status, 403);
  const refreshed = await api("GET", "/api/auth/me", { token: login.body.data.token });
  assert.deepEqual(refreshed.body.data.roles, [ROLES.CANDIDATE]);

  await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
  assert.equal((await api("GET", "/api/auth/me", { token: login.body.data.token })).status, 401);
});

test("staff account creation sends verification OTP to the registered phone", async () => {
  await resetDatabase();
  const authService = require("../src/services/application-service/services/authService");
  const phone = "9820000002";
  const staff = await authService.createStaffUser({
    fullName: "Finance Staff",
    phone,
    email: "staff-otp@test.local",
    password: "Password@123",
    roles: [ROLES.FINANCE_OFFICER],
  });

  const otpEvent = await prisma.outboxEvent.findFirst({ where: { eventType: "notification.requested" } });
  assert.equal(otpEvent.payload.phone, phone);
  assert.equal((await prisma.user.findUnique({ where: { phone } })).phoneVerifiedAt, null);
  assert.ok(staff.devOtp);

  await authService.verifyPhone({ phone, code: staff.devOtp, purpose: "PHONE_VERIFICATION" });
  assert.ok((await prisma.user.findUnique({ where: { phone } })).phoneVerifiedAt);
});
