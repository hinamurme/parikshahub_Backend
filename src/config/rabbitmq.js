const amqp = require("amqplib");
const config = require("./env");
const logger = require("../utils/logger");

const EXCHANGE = "parikshahub.events";
// Failed messages wait in tiered retry queues, then go to "<queue>.dlq".
const RETRY_DELAYS_MS = [5000, 30000, 120000];

let connectionPromise;

async function connectWithRetry(attempt = 1) {
  try {
    const connection = await amqp.connect(config.rabbitUrl);
    connection.on("error", (error) => logger.error("rabbitmq connection error", { error: error.message }));
    connection.on("close", () => {
      logger.error("rabbitmq connection closed - exiting so the supervisor restarts us");
      process.exit(1);
    });
    return connection;
  } catch (error) {
    if (attempt >= 30) throw error;
    logger.warn("rabbitmq not ready, retrying", { attempt });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return connectWithRetry(attempt + 1);
  }
}

function getConnection() {
  connectionPromise = connectionPromise || connectWithRetry();
  return connectionPromise;
}

async function createConfirmChannel() {
  const channel = await (await getConnection()).createConfirmChannel();
  await channel.assertExchange(EXCHANGE, "topic", { durable: true });
  return channel;
}

// Main queue bound to the event types + retry queues + dead-letter queue.
async function assertConsumerQueue(channel, queue, eventTypes) {
  await channel.assertQueue(queue, { durable: true });
  for (const type of eventTypes) await channel.bindQueue(queue, EXCHANGE, type);
  for (const [index, delay] of RETRY_DELAYS_MS.entries()) {
    await channel.assertQueue(`${queue}.retry.${index + 1}`, {
      durable: true,
      arguments: { "x-message-ttl": delay, "x-dead-letter-exchange": "", "x-dead-letter-routing-key": queue },
    });
  }
  await channel.assertQueue(`${queue}.dlq`, { durable: true });
}

async function closeRabbit() {
  if (!connectionPromise) return;
  const connection = await connectionPromise;
  connection.removeAllListeners("close");
  await connection.close().catch(() => {});
}

module.exports = { EXCHANGE, RETRY_DELAYS_MS, createConfirmChannel, assertConsumerQueue, closeRabbit };
