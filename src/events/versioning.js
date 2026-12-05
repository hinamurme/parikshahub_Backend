// Event schema versioning (scenario 17).
//
// Producers and consumers are deployed independently, so during a rollout an
// old consumer can receive a NEW event shape and a new consumer can receive an
// OLD one. Every shape change therefore ships with a pair of pure converters:
//
//   UPCASTERS[type][n]   : payload v(n)   -> payload v(n+1)
//   DOWNCASTERS[type][n] : payload v(n)   -> payload v(n-1)
//
// Before a handler runs, the envelope is converted step by step to the version
// that handler was written for (handler.eventVersion, default 1). A version no
// converter chain reaches is rejected (UnsupportedEventVersionError) and goes
// to the retry / dead-letter path - it never crashes the consumer or corrupts
// data. Unknown extra fields are ignored by every handler (tolerant reader).
//
// Rules for a shape change (see docs/events.md):
//   1. add the converters here and bump LATEST_VERSION
//   2. deploy consumers (they can now read both versions)
//   3. switch producers with EVENT_VERSIONS=<type>:<n> (or by changing PRODUCED_VERSION)
//   4. once nothing produces the old version, the old converters can go

// payment.succeeded v2: "amountPaise" becomes "amount: { paise, currency }".
const UPCASTERS = {
  "payment.succeeded": {
    1: ({ amountPaise, ...rest }) => ({ ...rest, amount: { paise: amountPaise, currency: "INR" } }),
  },
};

const DOWNCASTERS = {
  "payment.succeeded": {
    2: ({ amount, ...rest }) => ({ ...rest, amountPaise: amount?.paise }),
  },
};

// Highest version each type has a definition for (types without converters: 1).
function latestVersion(type) {
  const ups = Object.keys(UPCASTERS[type] || {}).map(Number);
  return ups.length ? Math.max(...ups) + 1 : 1;
}

function supportedVersions(type) {
  return Array.from({ length: latestVersion(type) }, (_, i) => i + 1);
}

// Version producers emit. Code builds payloads in v1 (the native shape) and
// the publisher converts to the produced version, so flipping a producer to
// v2 is configuration, not a code change:  EVENT_VERSIONS=payment.succeeded:2
function producedVersions() {
  const overrides = Object.fromEntries(
    (process.env.EVENT_VERSIONS || "")
      .split(",")
      .map((pair) => pair.trim().split(":"))
      .filter(([type, version]) => type && version)
      .map(([type, version]) => [type, Number(version)]),
  );
  return overrides;
}

const runtimeOverrides = {};

// Tests / the scenario runner flip a producer version without restarting.
function setProducedVersion(type, version) {
  if (version === undefined) delete runtimeOverrides[type];
  else runtimeOverrides[type] = version;
}

function producedVersion(type) {
  return runtimeOverrides[type] ?? producedVersions()[type] ?? 1;
}

// Converts payload from version `from` to version `to`; null when impossible.
function convert(type, payload, from, to) {
  let current = payload;
  for (let v = from; v < to; v++) {
    const up = UPCASTERS[type]?.[v];
    if (!up) return null;
    current = up(current);
  }
  for (let v = from; v > to; v--) {
    const down = DOWNCASTERS[type]?.[v];
    if (!down) return null;
    current = down(current);
  }
  return current;
}

module.exports = { supportedVersions, producedVersion, setProducedVersion, convert };
