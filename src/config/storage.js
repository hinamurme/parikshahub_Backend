const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const Minio = require("minio");
const WebSocket = require("ws");
const { createClient } = require("@supabase/supabase-js");
const config = require("./env");
const logger = require("../utils/logger");
const { AppError, badRequest } = require("../utils/AppError");
const { detectMime } = require("../utils/fileType");

const SUPABASE_BUCKET = "candidate-documents";
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MIME_EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf", "image/tiff": "tiff" };

function createStorage({
  settings = config,
  MinioClient = Minio.Client,
  supabaseCreateClient = createClient,
  makeId = randomUUID,
} = {}) {
  let minioClient;
  let supabaseClient;
  let bucketReady = false;

  function assertConfigured() {
    const driver = settings.storage.driver;
    if (!["local", "minio", "supabase"].includes(driver)) {
      throw new Error("Unsupported STORAGE_DRIVER; use local, minio, or supabase");
    }
    if (!settings.isProduction) return;

    const required = ["STORAGE_DRIVER"];
    if (driver === "minio") required.push("MINIO_ENDPOINT", "MINIO_PORT", "MINIO_USE_SSL", "MINIO_ACCESS_KEY", "MINIO_SECRET_KEY", "MINIO_BUCKET");
    if (driver === "supabase") required.push("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY");
    const missing = required.filter((name) => !process.env[name]?.trim());
    if (missing.length) throw new Error(`Production object storage configuration is missing: ${missing.join(", ")}`);
  }

  function minio() {
    if (!minioClient) {
      const { endPoint, port, useSSL, accessKey, secretKey } = settings.storage;
      minioClient = new MinioClient({ endPoint, port, useSSL, accessKey, secretKey });
    }
    return minioClient;
  }

  function supabase() {
    if (!supabaseClient) {
      const url = process.env.SUPABASE_URL;
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !serviceRoleKey) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for Supabase Storage");
      supabaseClient = supabaseCreateClient(url, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
        // Supabase Realtime needs an explicit WS implementation on Node 20.
        realtime: { transport: WebSocket },
      });
    }
    return supabaseClient.storage.from(SUPABASE_BUCKET);
  }

  async function ensureMinioBucket() {
    if (bucketReady) return;
    const { bucket } = settings.storage;
    if (!(await minio().bucketExists(bucket))) await minio().makeBucket(bucket);
    bucketReady = true;
  }

  const localPath = (key) => path.join(settings.storage.localDir, ...key.split("/"));

  function validateFile(key, buffer, contentType) {
    if (!Buffer.isBuffer(buffer)) throw badRequest("Uploaded file data is invalid");
    if (buffer.length > MAX_FILE_BYTES) throw new AppError(413, "File exceeds the 10 MB limit", "FILE_TOO_LARGE");

    // Corrupt scans are deliberately retained for manual review. All other
    // uploads must match a supported file signature and the declared MIME.
    if (contentType === "application/octet-stream" && key.startsWith("scans/")) return;
    const detected = detectMime(buffer);
    const permitted = key.startsWith("scans/")
      ? ["image/jpeg", "image/png", "image/tiff"]
      : key.startsWith("admit-cards/")
        ? ["application/pdf"]
        : key.startsWith("candidates/") && /\/photo-/.test(key)
          ? ["image/jpeg", "image/png"]
          : ["application/pdf", "image/jpeg", "image/png"];
    if (!detected || detected !== contentType || !permitted.includes(detected)) {
      throw badRequest("File content does not match an allowed type for this upload");
    }
  }

  function opaquePath(contentType) {
    const extension = MIME_EXTENSIONS[contentType];
    return `${makeId()}${extension ? `.${extension}` : ""}`;
  }

  async function providerOperation(operation, work) {
    try {
      assertConfigured();
      return await work();
    } catch (error) {
      logger.error("object storage operation failed", {
        operation,
        driver: settings.storage.driver,
        errorName: error.name || "StorageError",
        errorMessage: error.message || "Storage provider returned an error",
        stack: error.stack,
      });
      throw new AppError(503, "File storage is temporarily unavailable", "STORAGE_UNAVAILABLE");
    }
  }

  async function putObject(key, buffer, contentType) {
    validateFile(key, buffer, contentType);
    return providerOperation("upload", async () => {
      if (settings.storage.driver === "local") {
        await fs.mkdir(path.dirname(localPath(key)), { recursive: true });
        await fs.writeFile(localPath(key), buffer);
        return key;
      }
      if (settings.storage.driver === "minio") {
        await ensureMinioBucket();
        await minio().putObject(settings.storage.bucket, key, buffer, buffer.length, { "Content-Type": contentType });
        return key;
      }

      const objectPath = opaquePath(contentType);
      const { error } = await supabase().upload(objectPath, buffer, { contentType, upsert: false });
      if (error) throw error;
      return objectPath;
    });
  }

  async function getObject(key) {
    return providerOperation("download", async () => {
      if (settings.storage.driver === "local") return fs.readFile(localPath(key));
      if (settings.storage.driver === "minio") {
        await ensureMinioBucket();
        const stream = await minio().getObject(settings.storage.bucket, key);
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        return Buffer.concat(chunks);
      }

      const { data, error } = await supabase().download(key);
      if (error) throw error;
      return Buffer.from(await data.arrayBuffer());
    });
  }

  async function deleteObject(key) {
    return providerOperation("delete", async () => {
      if (settings.storage.driver === "local") {
        await fs.rm(localPath(key), { force: true });
        return;
      }
      if (settings.storage.driver === "minio") {
        await minio().removeObject(settings.storage.bucket, key);
        return;
      }
      const { error } = await supabase().remove([key]);
      if (error) throw error;
    });
  }

  async function objectExists(key) {
    try {
      assertConfigured();
      if (settings.storage.driver === "local") {
        await fs.access(localPath(key));
        return true;
      }
      if (settings.storage.driver === "minio") {
        await ensureMinioBucket();
        await minio().statObject(settings.storage.bucket, key);
        return true;
      }
      const lastSlash = key.lastIndexOf("/");
      const folder = lastSlash < 0 ? "" : key.slice(0, lastSlash);
      const name = lastSlash < 0 ? key : key.slice(lastSlash + 1);
      const { data, error } = await supabase().list(folder, { search: name, limit: 100 });
      if (error) throw error;
      return data.some((entry) => entry.name === name);
    } catch (error) {
      logger.error("object storage existence check failed", {
        operation: "exists",
        driver: settings.storage.driver,
        errorName: error.name || "StorageError",
        errorMessage: error.message || "Storage provider returned an error",
        stack: error.stack,
      });
      // Preserve the existing contract: absence and provider errors are false.
      return false;
    }
  }

  return { putObject, getObject, deleteObject, objectExists };
}

module.exports = createStorage();
module.exports.createStorage = createStorage;
module.exports.MAX_FILE_BYTES = MAX_FILE_BYTES;
