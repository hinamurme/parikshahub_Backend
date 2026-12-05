const crypto = require("node:crypto");

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// Deterministic 32-bit hash used for seeded, reproducible ordering.
function seededHash(seed, value) {
  return parseInt(sha256(`${seed}:${value}`).slice(0, 8), 16);
}

const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString("hex");

module.exports = { sha256, hmac, safeEqual, seededHash, randomToken };
