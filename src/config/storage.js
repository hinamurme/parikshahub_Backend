const fs = require("node:fs/promises");
const path = require("node:path");
const Minio = require("minio");
const config = require("./env");

// Object storage (MinIO / S3). Files never go into PostgreSQL.
// STORAGE_DRIVER=local stores files on disk (tests, quick local runs).

let minioClient;
let bucketReady = false;

function assertProductionStorageConfigured() {
  if (!config.isProduction) return;
  const required = ["STORAGE_DRIVER"];
  if (config.storage.driver === "minio") {
    required.push("MINIO_ENDPOINT", "MINIO_PORT", "MINIO_USE_SSL", "MINIO_ACCESS_KEY", "MINIO_SECRET_KEY", "MINIO_BUCKET");
  }
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    const error = new Error(`Production object storage configuration is missing: ${missing.join(", ")}`);
    error.code = "STORAGE_CONFIGURATION_MISSING";
    throw error;
  }
  if (!["minio", "local"].includes(config.storage.driver)) {
    const error = new Error("Unsupported STORAGE_DRIVER; use minio or local");
    error.code = "STORAGE_DRIVER_UNSUPPORTED";
    throw error;
  }
}

function minio() {
  if (!minioClient) {
    assertProductionStorageConfigured();
    const { endPoint, port, useSSL, accessKey, secretKey } = config.storage;
    minioClient = new Minio.Client({ endPoint, port, useSSL, accessKey, secretKey });
  }
  return minioClient;
}

async function ensureBucket() {
  if (bucketReady) return;
  const { bucket } = config.storage;
  if (!(await minio().bucketExists(bucket))) await minio().makeBucket(bucket);
  bucketReady = true;
}

const localPath = (key) => path.join(config.storage.localDir, ...key.split("/"));

async function putObject(key, buffer, contentType) {
  if (config.storage.driver === "local") {
    assertProductionStorageConfigured();
    await fs.mkdir(path.dirname(localPath(key)), { recursive: true });
    await fs.writeFile(localPath(key), buffer);
    return key;
  }
  await ensureBucket();
  await minio().putObject(config.storage.bucket, key, buffer, buffer.length, { "Content-Type": contentType });
  return key;
}

async function getObject(key) {
  if (config.storage.driver === "local") return fs.readFile(localPath(key));
  await ensureBucket();
  const stream = await minio().getObject(config.storage.bucket, key);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function objectExists(key) {
  try {
    if (config.storage.driver === "local") {
      await fs.access(localPath(key));
    } else {
      await ensureBucket();
      await minio().statObject(config.storage.bucket, key);
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = { putObject, getObject, objectExists };
