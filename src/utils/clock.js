// The platform's clock. Code that depends on "now" for a business rule
// (result release minute, deadlines) asks this module instead of Date.now(),
// so tests, the scenario runner and reviewers can MOVE time without waiting.
//
//   clock.now()                 -> Date
//   clock.set(isoOrDate | null) -> pin "now" to a moment (null = real time)
//   clock.advance(ms)           -> move forward
//
// In a multi-process deployment the offset is shared through Redis so every
// service agrees on the time. It can only be changed when
// ALLOW_CLOCK_CONTROL=true (never in production).
const config = require("../config/env");

let offsetMs = Number(process.env.CLOCK_OFFSET_MS || 0);
const REDIS_KEY = "platform:clock-offset-ms";
let redis = null;
let timer = null;

const now = () => new Date(Date.now() + offsetMs);

function assertAllowed() {
  if (!config.allowClockControl) throw new Error("Clock control is disabled (set ALLOW_CLOCK_CONTROL=true outside production)");
}

async function share() {
  if (redis) await redis.set(REDIS_KEY, String(offsetMs));
}

async function set(moment) {
  assertAllowed();
  offsetMs = moment === null || moment === undefined ? 0 : new Date(moment).getTime() - Date.now();
  await share();
  return now();
}

async function advance(ms) {
  assertAllowed();
  offsetMs += ms;
  await share();
  return now();
}

// Followers pick up the shared offset (1 s refresh).
function startSync(client) {
  redis = client;
  if (timer || !config.allowClockControl) return () => {};
  const pull = () =>
    redis
      .get(REDIS_KEY)
      .then((value) => {
        if (value !== null) offsetMs = Number(value);
      })
      .catch(() => {});
  pull();
  timer = setInterval(pull, 1000);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    timer = null;
  };
}

module.exports = { now, set, advance, startSync, offset: () => offsetMs };
