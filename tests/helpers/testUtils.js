const prisma = require("../../src/config/database");
const config = require("../../src/config/env");
const { createApp, loadServices } = require("../../src/app");
const { relayOnce } = require("../../src/events/publishers/outboxRelay");
const { registerInlineConsumer, dispatchInline } = require("../../src/events/consumers/inlineDispatcher");
const { signToken } = require("../../src/middlewares/authMiddleware");
const { seedReferenceData } = require("../../prisma/referenceData");
const { ROLES } = require("../../src/utils/roles");

const services = loadServices();
for (const service of services) registerInlineConsumer(service.name, service.consumers);

// Empties every table in every service schema, then re-adds reference data.
async function resetDatabase() {
  const tables = await prisma.$queryRaw`
    SELECT format('%I.%I', table_schema, table_name) AS name
      FROM information_schema.tables
     WHERE table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations'
       AND table_schema NOT IN ('pg_catalog', 'information_schema', 'public')`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => t.name).join(", ")} RESTART IDENTITY CASCADE`);
  await seedReferenceData(prisma);
}

// Delivers outbox events to all consumers (exactly as the relay would) until
// nothing is left. Returns how many events were delivered.
async function drainEvents({ maxRounds = 50 } = {}) {
  let delivered = 0;
  for (let round = 0; round < maxRounds; round++) {
    const { found, published } = await relayOnce(null, dispatchInline);
    delivered += published;
    if (found === 0 || published === 0) break;
  }
  return delivered;
}

let server;
let baseUrl;

async function startApi() {
  if (server) return baseUrl;
  const app = createApp(services.flatMap((s) => s.routes), "test");
  server = await new Promise((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  return baseUrl;
}

// Minimal HTTP client for the API under test.
async function api(method, path, { token, body, headers = {}, form } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(form ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: form || (body === undefined ? undefined : JSON.stringify(body)),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, body: data };
}

const staffToken = (role, scopes = {}) => signToken({ id: `staff-${role}`, roles: [role], candidateId: null, scopes });
const candidateToken = (candidateId, userId = `user-${candidateId}`) =>
  signToken({ id: userId, roles: [ROLES.CANDIDATE], candidateId, scopes: {} });

function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, () => resolve({ server: s, url: `http://127.0.0.1:${s.address().port}` }));
  });
}

async function stopAll(...servers) {
  for (const s of [server, ...servers]) if (s) await new Promise((resolve) => s.close(resolve));
  server = undefined;
  await prisma.$disconnect();
}

async function waitFor(check, { timeoutMs = 5000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

module.exports = { prisma, config, resetDatabase, drainEvents, startApi, api, staffToken, candidateToken, listen, stopAll, waitFor };
