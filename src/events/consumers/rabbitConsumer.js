const { createConfirmChannel, assertConsumerQueue, RETRY_DELAYS_MS } = require("../../config/rabbitmq");
const { handleEvent, UnsupportedEventVersionError } = require("./eventHandler");
const logger = require("../../utils/logger");

// Consumes the service's queue. On failure the message is re-queued through
// the tiered retry queues (5s, 30s, 2m) and finally parked in "<queue>.dlq".
async function startRabbitConsumer(consumer, handlers) {
  const channel = await createConfirmChannel();
  await channel.prefetch(10);
  await assertConsumerQueue(channel, consumer, Object.keys(handlers));

  await channel.consume(consumer, async (message) => {
    if (!message) return;
    try {
      const event = JSON.parse(message.content.toString());
      await handleEvent(consumer, handlers, event);
    } catch (error) {
      await retryOrDeadLetter(channel, consumer, message, error);
    }
    channel.ack(message);
  });
  logger.info("consumer started", { queue: consumer, events: Object.keys(handlers) });
  return channel;
}

async function retryOrDeadLetter(channel, queue, message, error) {
  const retries = Number(message.properties.headers?.["x-retries"] || 0);
  const permanent = error instanceof SyntaxError || error instanceof UnsupportedEventVersionError;
  const target = !permanent && retries < RETRY_DELAYS_MS.length ? `${queue}.retry.${retries + 1}` : `${queue}.dlq`;
  logger.warn("event handling failed", { queue, target, retries, error: error.message });
  channel.sendToQueue(target, message.content, {
    persistent: true,
    contentType: "application/json",
    headers: { "x-retries": retries + 1, "x-last-error": String(error.message).slice(0, 500) },
  });
  await channel.waitForConfirms(); // never ack the original before the copy is safe
}

module.exports = { startRabbitConsumer };
