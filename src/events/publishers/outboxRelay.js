const prisma = require("../../config/database");
const config = require("../../config/env");
const { createConfirmChannel, assertConsumerQueue, EXCHANGE } = require("../../config/rabbitmq");
const { toEnvelope } = require("./eventPublisher");
const { dispatchInline } = require("../consumers/inlineDispatcher");
const logger = require("../../utils/logger");

const BATCH_SIZE = 100;

// Publishes unpublished outbox rows. Rows are locked with SKIP LOCKED so any
// number of relays can run; a row is marked published only after the broker
// confirms it, so a crash at any point causes re-publication (never loss).
async function relayOnce(sources, publish) {
  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw`
        SELECT * FROM "platform"."OutboxEvent"
        WHERE "publishedAt" IS NULL AND (${sources}::text[] IS NULL OR source = ANY(${sources}::text[]))
        ORDER BY "occurredAt", id
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`;

      let published = 0;
      for (const row of rows) {
        try {
          await publish(toEnvelope(row));
          await tx.outboxEvent.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
          published++;
        } catch (error) {
          await tx.outboxEvent.update({
            where: { id: row.id },
            data: { attempts: { increment: 1 }, lastError: String(error.message).slice(0, 500) },
          });
        }
      }
      return { found: rows.length, published };
    },
    { timeout: 120000 },
  );
}

async function rabbitPublisher() {
  const channel = await createConfirmChannel();
  const topology = require("../consumers"); // required lazily: it loads every service's handlers
  for (const [queue, handlers] of Object.entries(topology)) await assertConsumerQueue(channel, queue, Object.keys(handlers));
  return async (envelope) => {
    channel.publish(EXCHANGE, envelope.eventType, Buffer.from(JSON.stringify(envelope)), {
      persistent: true,
      contentType: "application/json",
      messageId: envelope.eventId,
      type: envelope.eventType,
    });
    await channel.waitForConfirms();
  };
}

// sources: array of service names, or null for all (single-process mode).
async function startOutboxRelay(sources, { intervalMs = 500 } = {}) {
  const publish = config.eventTransport === "inline" ? dispatchInline : await rabbitPublisher();
  let stopped = false;
  let running = Promise.resolve();

  const tick = async () => {
    if (stopped) return;
    running = relayOnce(sources, publish).catch((error) => logger.error("outbox relay failed", { error: error.message }));
    const { found } = (await running) || {};
    setTimeout(tick, found === BATCH_SIZE ? 0 : intervalMs);
  };
  tick();

  return async function stop() {
    stopped = true;
    await running;
  };
}

module.exports = { startOutboxRelay, relayOnce };
