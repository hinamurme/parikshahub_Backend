// Minimal structured JSON logger.
const { getContext } = require("./requestContext");

const SECRET_ENV_KEYS = /(?:SECRET|PASSWORD|TOKEN|ACCESS_KEY|ROLE_KEY|DATABASE_URL|API_KEY)/i;
function redact(value) {
  if (typeof value !== "string") return value;
  let safe = value.replace(/Bearer\s+[^\s,]+/gi, "Bearer [REDACTED]");
  for (const [key, secret] of Object.entries(process.env)) {
    if (SECRET_ENV_KEYS.test(key) && secret && secret.length >= 4) safe = safe.split(secret).join("[REDACTED]");
  }
  return safe;
}

function sanitize(meta) {
  return Object.fromEntries(Object.entries(meta).map(([key, value]) => [
    key,
    typeof value === "string" ? redact(value) : value,
  ]));
}

function write(level, message, meta = {}) {
  if (process.env.LOG_LEVEL === "silent") return;
  const { correlationId } = getContext();
  const line = { time: new Date().toISOString(), level, service: process.env.SERVICE_NAME, message: redact(message), correlationId, ...sanitize(meta) };
  (level === "error" ? console.error : console.log)(JSON.stringify(line));
}

module.exports = {
  info: (message, meta) => write("info", message, meta),
  warn: (message, meta) => write("warn", message, meta),
  error: (message, meta) => write("error", message, meta),
};
