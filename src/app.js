const express = require("express");
const { randomUUID } = require("node:crypto");
const config = require("./config/env");
const prisma = require("./config/database");
const { closeRabbit } = require("./config/rabbitmq");
const { errorHandler, notFoundHandler } = require("./middlewares/errorMiddleware");
const { runWithContext } = require("./utils/requestContext");
const { startOutboxRelay } = require("./events/publishers/outboxRelay");
const { startRabbitConsumer } = require("./events/consumers/rabbitConsumer");
const { registerInlineConsumer } = require("./events/consumers/inlineDispatcher");
const logger = require("./utils/logger");
const clock = require("./utils/clock");
const { getRedis } = require("./config/redis");
const { authenticate } = require("./middlewares/authMiddleware");
const { requirePermission } = require("./middlewares/roleMiddleware");

const ALLOWED_ORIGIN = process.env.CORS_ORIGIN || "https://parikshahub-frontend.onrender.com";

function cors(req, res, next) {
  res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key, X-Correlation-Id, X-Hub-Key, X-Active-Role");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "X-Correlation-Id");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
}

// Every request runs inside a context carrying its correlation id.
function correlation(req, res, next) {
  const correlationId = req.get("x-correlation-id") || randomUUID();
  res.setHeader("X-Correlation-Id", correlationId);
  runWithContext({ correlationId }, next);
}

// routes: [[mountPath, router], ...]
function createApp(routes, name = "parikshahub") {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors);
  app.use(correlation);
  // rawBody is kept so signed callbacks (payment gateway) can be verified.
  app.use(express.json({ limit: "1mb", verify: (req, res, buf) => (req.rawBody = buf) }));
  app.get("/health", (req, res) => res.json({ status: "ok", service: name }));
  // Platform clock: GET for everyone; PUT (platform:admin = Super Admin, non-production only)
  // pins or moves "now" so release minutes / deadlines can be tested.
  app.get("/api/platform/clock", (req, res) => res.json({ success: true, data: { now: clock.now().toISOString(), offsetMs: clock.offset() } }));
  app.put("/api/platform/clock", authenticate, requirePermission("platform:admin"), async (req, res) => {
    try {
      const { now, advanceMs } = req.body || {};
      const value = advanceMs !== undefined ? await clock.advance(Number(advanceMs)) : await clock.set(now ?? null);
      res.json({ success: true, data: { now: value.toISOString(), offsetMs: clock.offset() } });
    } catch (error) {
      res.status(403).json({ success: false, error: { code: "FORBIDDEN", message: error.message } });
    }
  });
  for (const [path, router] of routes) app.use(path, router);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

async function startConsumers(name, handlers) {
  if (!handlers || Object.keys(handlers).length === 0) return;
  if (config.eventTransport === "inline") registerInlineConsumer(name, handlers);
  else await startRabbitConsumer(name, handlers);
}

function onShutdown(server, stops) {
  const shutdown = async (signal) => {
    logger.info("shutting down", { signal });
    server.close();
    for (const stop of stops) await stop();
    await closeRabbit();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

// Startup tasks (e.g. Super Admin bootstrap) must never stop the API.
async function runStartupTasks(services) {
  for (const service of services) {
    for (const task of service.startup || []) {
      try {
        await task();
      } catch (error) {
        logger.error("startup task failed", { service: service.name, task: task.name, errorName: error.name, errorCode: error.code });
      }
    }
  }
}

// Starts ONE service: HTTP API, its outbox relay, its event consumers and any
// background loops (e.g. payment reconciliation, result release scheduler).
async function startService(service) {
  process.env.SERVICE_NAME = service.name;
  const app = createApp(service.routes, service.name);
  const server = app.listen(service.port, () => logger.info("service listening", { port: service.port }));
  const stops = [await startOutboxRelay([service.name]), clock.startSync(getRedis())];
  await startConsumers(service.name, service.consumers);
  for (const start of service.background || []) stops.push(start());
  onShutdown(server, stops);
  await runStartupTasks([service]);
  return server;
}

const SERVICE_FILES = [
  "application-service",
  "payment-service",
  "exam-service",
  "admit-card-service",
  "scanning-service",
  "scoring-service",
  "result-service",
  "notification-service",
  "department-service",
];

const loadServices = () => SERVICE_FILES.map((dir) => require(`./services/${dir}/server`));

// Development convenience: every service in ONE process on one port
// (`npm run dev`). Docker Compose runs each service as its own container.
async function startAllInOne() {
  process.env.SERVICE_NAME = "all-in-one";
  const services = loadServices();
  const app = createApp(services.flatMap((service) => service.routes), "all-in-one");
  const server = app.listen(config.ports.gateway, () => logger.info("all services listening", { port: config.ports.gateway }));
  const stops = [await startOutboxRelay(null), clock.startSync(getRedis())];
  for (const service of services) {
    await startConsumers(service.name, service.consumers);
    for (const start of service.background || []) stops.push(start());
  }
  onShutdown(server, stops);
  await runStartupTasks(services);
}

// Exported before the main block: service files require this module.
module.exports = { createApp, startService, loadServices };

if (require.main === module) {
  startAllInOne().catch((error) => {
    logger.error("failed to start", { error: error.message });
    process.exit(1);
  });
}
