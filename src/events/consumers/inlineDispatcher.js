const { handleEvent } = require("./eventHandler");

// In-process event delivery for single-process mode (EVENT_TRANSPORT=inline)
// and for tests. Uses exactly the same idempotent handlers as RabbitMQ.
const registered = new Map(); // consumer name -> handlers

function registerInlineConsumer(consumer, handlers) {
  registered.set(consumer, handlers);
}

async function dispatchInline(event) {
  const failures = [];
  for (const [consumer, handlers] of registered) {
    try {
      await handleEvent(consumer, handlers, event);
    } catch (error) {
      failures.push(`${consumer}: ${error.message}`);
    }
  }
  // Throwing keeps the outbox row unpublished; consumers that already
  // succeeded are skipped on the retry thanks to ProcessedEvent.
  if (failures.length) throw new Error(failures.join("; "));
}

module.exports = { registerInlineConsumer, dispatchInline };
