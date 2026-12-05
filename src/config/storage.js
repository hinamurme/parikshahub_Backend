const fs = require("node:fs/promises");
const path = require("node:path");
const Minio = require("minio");
const config = require("./env");

// Object storage (MinIO / S3). Files never go into PostgreSQL.
// STORAGE_DRIVER=local stores files on disk (tests, quick local runs).

let minioClient;
let bucketReady = false;

function minio() {
  if (!minioClient) {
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
