// Minimal structured JSON logger.
const { getContext } = require("./requestContext");

function write(level, message, meta = {}) {
  if (process.env.LOG_LEVEL === "silent") return;
  const { correlationId } = getContext();
  const line = { time: new Date().toISOString(), level, service: process.env.SERVICE_NAME, message, correlationId, ...meta };
  (level === "error" ? console.error : console.log)(JSON.stringify(line));
}

module.exports = {
  info: (message, meta) => write("info", message, meta),
  warn: (message, meta) => write("warn", message, meta),
  error: (message, meta) => write("error", message, meta),
};
