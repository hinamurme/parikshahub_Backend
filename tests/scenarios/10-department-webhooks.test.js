const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { prisma, resetDatabase, drainEvents, startApi, api, staffToken, stopAll, listen } = require("../helpers/testUtils");
const { createDepartmentEndpoint } = require("../../src/simulators/departmentSimulator");
const selectionService = require("../../src/services/department-service/services/selectionService");
const { runOnce } = require("../../src/workers/workerRunner");
const { handler: deliver } = require("../../src/workers/departmentDeliveryWorker");
const { ROLES } = require("../../src/utils/roles");

const EXAM = "80000000-0000-4000-8000-000000000001";
const SECRET = "whsec_test_secret";
let endpoint;
let endpointServer;
let endpointUrl;

before(async () => {
  await startApi();
  endpoint = createDepartmentEndpoint({ secret: SECRET });
  ({ server: endpointServer, url: endpointUrl } = await listen(endpoint.app));
});
after(() => stopAll(endpointServer));
beforeEach(async () => {
  await resetDatabase();
  endpoint.received.clear();
  endpoint.switches.downtime = false;
});

async function setupDepartments() {
  const make = (code, posts) =>
    prisma.department.create({
      data: {
        code,
        name: `Department ${code}`,
        contactEmail: `${code.toLowerCase()}@gov.example`,
        webhooks: { create: { url: `${endpointUrl}/webhooks/parikshahub`, secret: SECRET } },
        posts: { create: posts.map((p) => ({ examId: EXAM, ...p })) },
      },
    });
  const rail = await make("RAIL", [{ code: "CLERK", title: "Clerk", vacancies: { UR: 2, OBC: 1 }, priority: 1 }]);
  const post = await make("POST", [{ code: "MTS", title: "Multi Tasking Staff", vacancies: { UR: 1, SC: 1 }, priority: 2 }]);
  return { rail, post };
}

const ranks = [
  { rollNumber: "R1", candidateId: "c1", candidateName: "A", category: "UR", overallRank: 1, categoryRank: 1 },
  { rollNumber: "R2", candidateId: "c2", candidateName: "B", category: "OBC", overallRank: 2, categoryRank: 1 },
  { rollNumber: "R3", candidateId: "c3", candidateName: "C", category: "SC", overallRank: 3, categoryRank: 1 },
  { rollNumber: "R4", candidateId: "c4", candidateName: "D", category: "OBC", overallRank: 4, categoryRank: 2 },
  { rollNumber: "R5", candidateId: "c5", candidateName: "E", category: "UR", overallRank: 5, categoryRank: 2 },
  { rollNumber: "R6", candidateId: "c6", candidateName: "F", category: "SC", overallRank: 6, categoryRank: 2 },
];

const publishResult = (revisionNumber, list, previousRevisionNumber = null) =>
  prisma.$transaction((tx) =>
    selectionService.onResult(tx, { examId: EXAM, revisionNumber, previousRevisionNumber, ranks: list }, previousRevisionNumber ? "result.revised" : "result.published"),
  );

const runDeliveries = async () => {
  while (await runOnce({ queue: "departmentDelivery", workerId: "dw", handler: deliver }));
};

test("signed deliveries survive department downtime and are retried until delivered", async () => {
  await setupDepartments();
  await publishResult(1, ranks);
  endpoint.switches.downtime = true;
  await runDeliveries();
  const failed = await prisma.departmentDelivery.findMany();
  assert.equal(failed.length, 2);
  assert.ok(failed.every((d) => d.status === "PENDING" && d.attempts === 1 && d.responseStatus === 503 && d.nextRunAt > new Date()));

  endpoint.switches.downtime = false;
  await prisma.departmentDelivery.updateMany({ data: { nextRunAt: new Date() } }); // time passes
  await runDeliveries();
  assert.ok((await prisma.departmentDelivery.findMany()).every((d) => d.status === "DELIVERED"));
  assert.equal(endpoint.received.size, 2);
  assert.equal(endpoint.stats.rejectedSignature, 0);
});

test("each department only receives and can read its own selections", async () => {
  const { rail, post } = await setupDepartments();
  await publishResult(1, ranks);
  await runDeliveries();
  const bodies = [...endpoint.received.values()];
  const railBody = bodies.find((b) => b.data.posts[0].postCode === "CLERK");
  const postBody = bodies.find((b) => b.data.posts[0].postCode === "MTS");
  assert.equal(railBody.data.posts.length, 1);
  assert.deepEqual(railBody.data.posts[0].selected.map((s) => s.rollNumber), ["R1", "R2", "R4"]);
  assert.deepEqual(postBody.data.posts[0].selected.map((s) => s.rollNumber), ["R3", "R6"]);

  const railOfficer = staffToken(ROLES.DEPARTMENT_OFFICER, { DEPARTMENT_OFFICER: rail.id });
  assert.equal((await api("GET", `/api/departments/${rail.id}/selections`, { token: railOfficer })).status, 200);
  assert.equal((await api("GET", `/api/departments/${post.id}/selections`, { token: railOfficer })).status, 403);
  assert.equal((await api("GET", "/api/departments/me", { token: railOfficer })).body.data.code, "RAIL");
});

test("a result revision sends a revision notification with the changes", async () => {
  await setupDepartments();
  await publishResult(1, ranks);
  const revised = ranks.map((r) => (r.rollNumber === "R4" ? { ...r, overallRank: 6 } : r.rollNumber === "R6" ? { ...r, overallRank: 4 } : r));
  await publishResult(2, revised, 1);
  await drainEvents();
  await runDeliveries();
  const revision = [...endpoint.received.values()].find((b) => b.data.isRevision && b.data.posts[0].postCode === "CLERK");
  assert.equal(revision.data.resultRevision, 2);
  assert.deepEqual(revision.data.posts[0].changes, { added: [], removed: [] }); // OBC seat still goes to R4
  assert.equal(await prisma.departmentSelection.count({ where: { resultRevision: 1 } }), 5);
  assert.equal(await prisma.departmentSelection.count({ where: { resultRevision: 2 } }), 5);
  assert.equal(await prisma.outboxEvent.count({ where: { eventType: "department.selection.updated" } }), 2);
});

test("a repeated result event does not create duplicate deliveries", async () => {
  await setupDepartments();
  await publishResult(1, ranks);
  await publishResult(1, ranks);
  assert.equal(await prisma.departmentDelivery.count(), 2);
  assert.equal(await prisma.departmentSelection.count(), 5);
});
