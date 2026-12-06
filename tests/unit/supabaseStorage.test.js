const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createStorage, MAX_FILE_BYTES } = require("../../src/config/storage");
const { createClient } = require("@supabase/supabase-js");
const WebSocket = require("ws");
const logger = require("../../src/utils/logger");
const { runWithContext } = require("../../src/utils/requestContext");

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function withCredentials(values, run) {
  const keys = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  try { await run(); }
  finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

function setup({ uploadResult, downloadResult, removeResult, listResult, makeId = () => "opaque-uuid" } = {}) {
  const calls = { client: null, bucket: null, upload: [], download: [], remove: [], list: [] };
  const bucket = {
    upload: async (...args) => { calls.upload.push(args); return uploadResult || { data: { path: args[0] }, error: null }; },
    download: async (...args) => { calls.download.push(args); return downloadResult || { data: new Blob([png]), error: null }; },
    remove: async (...args) => { calls.remove.push(args); return removeResult || { data: [], error: null }; },
    list: async (...args) => { calls.list.push(args); return listResult || { data: [{ name: "opaque-uuid.png" }], error: null }; },
  };
  const clientFactory = (url, key, options) => {
    calls.client = { url, key, options };
    return { storage: { from: (bucketName) => { calls.bucket = bucketName; return bucket; } } };
  };
  const storage = createStorage({
    settings: { isProduction: false, storage: { driver: "supabase", localDir: ".storage", bucket: "ignored" } },
    supabaseCreateClient: clientFactory,
    makeId,
  });
  return { storage, calls };
}

test("Supabase upload uses the private bucket and a random opaque path", async () => {
  await withCredentials({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-service-role-secret" }, async () => {
    const { storage, calls } = setup();
    const path = await storage.putObject("candidates/user-id/photo-deadbeef.png", png, "image/png");
    assert.equal(calls.bucket, "candidate-documents");
    assert.equal(path, "opaque-uuid.png");
    assert.deepEqual(calls.upload[0], [path, png, { contentType: "image/png", upsert: false }]);
    assert.equal(calls.client.options.auth.persistSession, false);
    assert.equal(calls.client.key, "test-service-role-secret");
  });
});

test("Supabase client initializes on Node 20 with the explicit ws transport", () => {
  const client = createClient("https://example.supabase.co", "test-service-role-secret", {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    realtime: { transport: WebSocket },
  });
  assert.ok(client.storage);
});

test("Supabase download, delete and existence checks use private backend access", async () => {
  await withCredentials({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-service-role-secret" }, async () => {
    const { storage, calls } = setup();
    const downloaded = await storage.getObject("opaque-uuid.png");
    assert.deepEqual(downloaded, png);
    await storage.deleteObject("opaque-uuid.png");
    assert.deepEqual(calls.remove, [[ ["opaque-uuid.png"] ]]);
    assert.equal(await storage.objectExists("opaque-uuid.png"), true);
    assert.equal(calls.bucket, "candidate-documents");
  });
});

test("storage rejects mismatched content MIME before contacting Supabase", async () => {
  await withCredentials({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-service-role-secret" }, async () => {
    const { storage, calls } = setup();
    await assert.rejects(storage.putObject("candidates/id/photo.png", png, "image/jpeg"), (error) => error.statusCode === 400);
    assert.equal(calls.upload.length, 0);
  });
});

test("storage rejects files larger than 10 MB before contacting Supabase", async () => {
  await withCredentials({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-service-role-secret" }, async () => {
    const { storage, calls } = setup();
    await assert.rejects(storage.putObject("candidates/id/document.pdf", Buffer.alloc(MAX_FILE_BYTES + 1), "application/pdf"), (error) => error.statusCode === 413 && error.code === "FILE_TOO_LARGE");
    assert.equal(calls.upload.length, 0);
  });
});

test("Supabase configuration failures become safe STORAGE_UNAVAILABLE errors", async () => {
  await withCredentials({}, async () => {
    const { storage, calls } = setup();
    await assert.rejects(storage.putObject("candidates/id/photo.png", png, "image/png"), (error) => error.statusCode === 503 && error.code === "STORAGE_UNAVAILABLE" && !error.message.includes("secret"));
    assert.equal(calls.upload.length, 0);
  });
});

test("Supabase connection errors become safe STORAGE_UNAVAILABLE errors", async () => {
  await withCredentials({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test-service-role-secret" }, async () => {
    const { storage } = setup({ uploadResult: { data: null, error: { name: "FetchError", message: "connection refused" } } });
    await assert.rejects(storage.putObject("candidates/id/photo.png", png, "image/png"), (error) => error.statusCode === 503 && error.code === "STORAGE_UNAVAILABLE" && error.message === "File storage is temporarily unavailable");
  });
});

test("local storage keeps the existing key interface and supports download/delete", async () => {
  const localDir = await fs.mkdtemp(path.join(os.tmpdir(), "parikshahub-storage-test-"));
  try {
    const storage = createStorage({ settings: { isProduction: false, storage: { driver: "local", localDir } } });
    const key = "candidates/test/photo.png";
    assert.equal(await storage.putObject(key, png, "image/png"), key);
    assert.equal(await storage.objectExists(key), true);
    assert.deepEqual(await storage.getObject(key), png);
    await storage.deleteObject(key);
    assert.equal(await storage.objectExists(key), false);
  } finally {
    await fs.rm(localDir, { recursive: true, force: true });
  }
});

test("storage error logs include correlation ID and redact the service-role key", () => {
  const oldLevel = process.env.LOG_LEVEL;
  const oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const oldError = console.error;
  let output = "";
  process.env.LOG_LEVEL = "error";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-secret";
  console.error = (line) => { output += line; };
  try {
    runWithContext({ correlationId: "corr-test-1" }, () => logger.error("storage failure", {
      errorMessage: `provider leaked ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
      stack: `Error: ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
    }));
  } finally {
    console.error = oldError;
    if (oldLevel === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = oldLevel;
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
  }
  assert.match(output, /corr-test-1/);
  assert.match(output, /\[REDACTED\]/);
  assert.equal(output.includes("service-role-test-secret"), false);
});
