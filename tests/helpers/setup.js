// Loaded with `node --test --require ./tests/helpers/setup.js` BEFORE any
// application module, so config picks up the test settings.
const path = require("node:path");
const os = require("node:os");

try {
  process.loadEnvFile(path.join(__dirname, "../../.env"));
} catch {
  // optional
}

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
process.env.EVENT_TRANSPORT = "inline"; // events dispatched in-process (no RabbitMQ needed)
process.env.REDIS_URL = ""; // in-memory Redis stand-in
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = path.join(os.tmpdir(), `parikshahub-test-storage-${process.pid}`);
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL || "silent";
process.env.WORKER_POLL_MS = "50";
