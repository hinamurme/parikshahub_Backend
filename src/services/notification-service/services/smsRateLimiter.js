const { getRedis } = require("../../../config/redis");
const config = require("../../../config/env");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Shared per-second budget in Redis, so ALL notification workers together
// stay under the SMS vendor's limit (100 messages/second).
async function acquireSmsSlot() {
  const redis = getRedis();
  for (;;) {
    const second = Math.floor(Date.now() / 1000);
    const key = `sms:rate:${second}`;
    const used = await redis.incr(key);
    if (used === 1) await redis.expire(key, 2);
    if (used <= config.notification.smsPerSecond) return;
    await sleep(1000 - (Date.now() % 1000) + 5); // wait for the next second
  }
}

module.exports = { acquireSmsSlot };
