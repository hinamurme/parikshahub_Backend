const { getRedis } = require("../config/redis");
const logger = require("./logger");

// Read-through cache. A Redis outage degrades to "no cache", never to an error.
async function cached(key, ttlSeconds, load) {
  const redis = getRedis();
  try {
    const hitValue = await redis.get(key);
    if (hitValue) return JSON.parse(hitValue);
  } catch (error) {
    logger.warn("cache read failed", { key, error: error.message });
  }
  const value = await load();
  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch (error) {
    logger.warn("cache write failed", { key, error: error.message });
  }
  return value;
}

async function invalidate(...keys) {
  try {
    await getRedis().del(...keys);
  } catch (error) {
    logger.warn("cache invalidate failed", { error: error.message });
  }
}

module.exports = { cached, invalidate };
