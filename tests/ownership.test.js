// Guards the "services own their data" rule: code in a service folder (and
// its event consumers) may only use Prisma models of that service's schema
// (plus the shared platform schema).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const schema = fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");

const modelSchema = {};
for (const [, name, body] of schema.matchAll(/model (\w+) \{([\s\S]*?)\n\}/g)) {
  modelSchema[name[0].toLowerCase() + name.slice(1)] = body.match(/@@schema\("(\w+)"\)/)[1];
}
modelSchema.qRVerification = modelSchema.qRVerification || "admitcard";

const OWNED = {
  "application-service": ["identity", "application"],
  "payment-service": ["payment"],
  "exam-service": ["exam"],
  "admit-card-service": ["admitcard"],
  "scanning-service": ["scanning"],
  "scoring-service": ["scoring"],
  "result-service": ["result"],
  "notification-service": ["notification"],
  "department-service": ["department"],
};
const CONSUMER_FILE = {
  "application-service": "applicationConsumers.js",
  "payment-service": "paymentConsumers.js",
  "exam-service": "examConsumers.js",
  "admit-card-service": "admitCardConsumers.js",
  "scoring-service": "scoringConsumers.js",
  "result-service": "resultConsumers.js",
  "notification-service": "notificationConsumers.js",
  "department-service": "departmentConsumers.js",
};

function filesIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesIn(full) : full.endsWith(".js") ? [full] : [];
  });
}

for (const [service, schemas] of Object.entries(OWNED)) {
  test(`${service} only touches its own tables`, () => {
    const files = filesIn(path.join(root, "src/services", service));
    if (CONSUMER_FILE[service]) files.push(path.join(root, "src/events/consumers", CONSUMER_FILE[service]));
    const violations = [];
    for (const file of files) {
      const code = fs.readFileSync(file, "utf8");
      for (const [, model] of code.matchAll(/\b(?:prisma|tx)\.(\w+)\./g)) {
        const owner = modelSchema[model];
        if (owner && owner !== "platform" && !schemas.includes(owner)) violations.push(`${path.relative(root, file)} uses ${model} (${owner})`);
      }
    }
    assert.deepEqual(violations, []);
  });
}

test("every service's consumers are part of the declared RabbitMQ topology", () => {
  const topology = require("../src/events/consumers");
  for (const service of require("../src/app").loadServices()) {
    const handlers = Object.keys(service.consumers || {});
    if (handlers.length === 0) continue;
    assert.deepEqual(Object.keys(topology[service.name]).sort(), handlers.sort(), service.name);
  }
});
