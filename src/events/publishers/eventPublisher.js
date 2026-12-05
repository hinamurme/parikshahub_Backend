const { convert, producedVersion } = require("../versioning");
const { getContext } = require("../../utils/requestContext");
const { randomUUID } = require("node:crypto");

// Transactional outbox: the event row is written with the SAME transaction
// (`tx`) as the business change, so a crash can never lose the event or emit
// an event for a change that rolled back. The outbox relay publishes it later.
function createPublisher(source) {
  return function recordEvent(tx, eventType, payload) {
    // Code builds the v1 (native) payload; emit the version this producer is set to.
    const eventVersion = producedVersion(eventType);
    const shaped = eventVersion === 1 ? payload : convert(eventType, payload, 1, eventVersion);
    if (!shaped) throw new Error(`No converter from ${eventType} v1 to v${eventVersion}`);
    return tx.outboxEvent.create({
      data: {
        source,
        eventType,
        eventVersion,
        correlationId: getContext().correlationId || randomUUID(),
        payload: shaped,
      },
    });
  };
}

// The envelope every consumer receives.
function toEnvelope(row) {
  return {
    eventId: row.id,
    eventType: row.eventType,
    eventVersion: row.eventVersion,
    occurredAt: new Date(row.occurredAt).toISOString(),
    correlationId: row.correlationId,
    source: row.source,
    payload: row.payload,
  };
}

module.exports = { createPublisher, toEnvelope };
