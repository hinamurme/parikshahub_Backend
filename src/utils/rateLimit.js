const { getRedis } = require("../config/redis");

// Fixed-window counter in Redis (shared by every instance of a service).
async function hit(key, limit, windowSeconds) {
  const redis = getRedis();
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, windowSeconds);
  return { allowed: count <= limit, count };
}

async function reset(key) {
  await getRedis().del(key);
}

module.exports = { hit, reset };
