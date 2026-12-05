const Redis = require("ioredis");
const config = require("./env");
const logger = require("../utils/logger");

// Redis is used for caching, OTP rate limits and the shared SMS rate limiter.
// When REDIS_URL is empty a tiny in-memory stand-in is used (tests, quick local runs).

function createMemoryClient() {
  const store = new Map();
  const live = (key) => {
    const entry = store.get(key);
    if (entry && entry.expiresAt && entry.expiresAt <= Date.now()) store.delete(key);
    return store.get(key);
  };
  return {
    async get(key) {
      return live(key)?.value ?? null;
    },
    async set(key, value, mode, seconds) {
      store.set(key, { value: String(value), expiresAt: mode === "EX" ? Date.now() + seconds * 1000 : null });
      return "OK";
    },
    async incr(key) {
      const entry = live(key) || { value: "0", expiresAt: null };
      entry.value = String(Number(entry.value) + 1);
      store.set(key, entry);
      return Number(entry.value);
    },
    async expire(key, seconds) {
      const entry = live(key);
      if (entry) entry.expiresAt = Date.now() + seconds * 1000;
      return entry ? 1 : 0;
    },
    async del(...keys) {
      keys.forEach((key) => store.delete(key));
      return keys.length;
    },
    async quit() {},
  };
}

let client;

function getRedis() {
  if (client) return client;
  if (!config.redisUrl) {
    client = createMemoryClient();
    return client;
  }
  client = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
  client.on("error", (error) => logger.warn("redis error", { error: error.message }));
  return client;
}

module.exports = { getRedis };
