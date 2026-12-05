const prisma = require("../../config/database");
const { convert } = require("../versioning");
const { runWithContext } = require("../../utils/requestContext");
const logger = require("../../utils/logger");

class UnsupportedEventVersionError extends Error {}

// Runs one handler for one event exactly once per consumer:
// the ProcessedEvent row and the handler's writes commit in ONE transaction,
// so a redelivered event (RabbitMQ at-least-once) is recognised and skipped.
async function handleEvent(consumer, handlers, event) {
  const handler = handlers[event.eventType];
  if (!handler) return "ignored";
  // Convert the envelope to the version this handler was written for, so old
  // and new producers / consumers can run side by side (events/versioning.js).
  const wanted = handler.eventVersion || 1;
  const payload = convert(event.eventType, event.payload, event.eventVersion || 1, wanted);
  if (payload === null) {
    throw new UnsupportedEventVersionError(`${event.eventType} v${event.eventVersion} cannot be read as v${wanted}`);
  }

  return runWithContext({ correlationId: event.correlationId }, () =>
    prisma.$transaction(
      async (tx) => {
        const claimed = await tx.processedEvent.createMany({
          data: [{ consumer, eventId: event.eventId }],
          skipDuplicates: true,
        });
        if (claimed.count === 0) return "duplicate";
        await handler(payload, tx, { ...event, payload, eventVersion: wanted, receivedVersion: event.eventVersion });
        logger.info("event handled", { consumer, eventType: event.eventType, eventId: event.eventId });
        return "processed";
      },
      { timeout: 60000 },
    ),
  );
}

module.exports = { handleEvent, UnsupportedEventVersionError };
