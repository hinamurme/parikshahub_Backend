const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const prisma = require("../../src/config/database");
const storage = require("../../src/config/storage");
const candidateService = require("../../src/services/application-service/services/candidateService");
const { upload } = require("../../src/middlewares/uploadMiddleware");
const { errorHandler } = require("../../src/middlewares/errorMiddleware");

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

async function withMocks(overrides, run) {
  const originals = [];
  for (const [object, key, value] of overrides) {
    originals.push([object, key, object[key]]);
    object[key] = value;
  }
  try { await run(); }
  finally { for (const [object, key, value] of originals) object[key] = value; }
}

function transactionStub() {
  return async (callback) => callback({
    candidatePhoto: {
      findUnique: async () => null,
      upsert: async ({ create }) => ({ ...create, uploadedAt: new Date("2026-01-01T00:00:00Z") }),
    },
    auditLog: { create: async () => ({}) },
  });
}

test("valid candidate photo is stored and its profile metadata is returned", async () => {
  let stored;
  await withMocks([
    [prisma.candidate, "findUnique", async () => ({ id: "candidate-1" })],
    [storage, "putObject", async (key, buffer, mime) => { stored = { key, buffer, mime }; return key; }],
    [prisma, "$transaction", transactionStub()],
  ], async () => {
    const result = await candidateService.uploadPhoto("candidate-1", { buffer: png, size: png.length, detectedMime: "image/png" });
    assert.equal(stored.mime, "image/png");
    assert.match(stored.key, /^candidates\/candidate-1\/photo-/);
    assert.equal(result.mimeType, "image/png");
    assert.equal(result.sizeBytes, png.length);
  });
});

test("photo upload rejects a missing candidate before writing storage", async () => {
  let wroteStorage = false;
  await withMocks([
    [prisma.candidate, "findUnique", async () => null],
    [storage, "putObject", async () => { wroteStorage = true; }],
  ], async () => {
    await assert.rejects(
      candidateService.uploadPhoto("missing-candidate", { buffer: png, size: png.length, detectedMime: "image/png" }),
      (error) => error.statusCode === 404 && error.code === "NOT_FOUND",
    );
    assert.equal(wroteStorage, false);
  });
});

async function postUpload(bytes, contentType) {
  const app = express();
  app.post("/photo", upload("photo", "photo"), (req, res) => res.json({ detectedMime: req.file.detectedMime }));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const form = new FormData();
    form.append("photo", new Blob([bytes], { type: contentType }), "photo.png");
    return await fetch(`http://127.0.0.1:${server.address().port}/photo`, { method: "POST", body: form });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("photo upload middleware accepts a real PNG signature", async () => {
  const response = await postUpload(png, "image/png");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { detectedMime: "image/png" });
});

test("photo upload middleware rejects an invalid file type", async () => {
  const response = await postUpload(Buffer.from("not an image"), "image/png");
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error.code, "BAD_REQUEST");
});

test("object storage failure returns a safe temporary-unavailable error", async () => {
  await withMocks([
    [prisma.candidate, "findUnique", async () => ({ id: "candidate-1" })],
    [storage, "putObject", async () => { throw new Error("private storage failure detail"); }],
  ], async () => {
    await assert.rejects(
      candidateService.uploadPhoto("candidate-1", { buffer: png, size: png.length, detectedMime: "image/png" }),
      (error) => error.statusCode === 503 && error.code === "STORAGE_UNAVAILABLE" && error.message === "File storage is temporarily unavailable",
    );
  });
});
