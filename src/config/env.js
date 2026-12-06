const path = require("node:path");

// Load backend/.env when present (Docker passes real environment variables).
try {
  process.loadEnvFile(path.join(__dirname, "../../.env"));
} catch {
  // no .env file - rely on the environment
}

const env = process.env;
const int = (value, fallback) => (value === undefined || value === "" ? fallback : Number(value));
const bool = (value, fallback = false) => (value === undefined || value === "" ? fallback : value === "true");

const config = {
  nodeEnv: env.NODE_ENV || "development",
  isProduction: env.NODE_ENV === "production",
  isTest: env.NODE_ENV === "test",
  databaseUrl: env.DATABASE_URL,

  jwt: {
    secret: env.JWT_SECRET || "dev-only-jwt-secret-change-me",
    expiresIn: env.JWT_EXPIRES_IN || "8h",
  },
  qrSigningSecret: env.QR_SIGNING_SECRET || "dev-only-qr-secret",

  redisUrl: env.REDIS_URL || "", // empty = in-memory fallback (tests / quick local runs)
  rabbitUrl: env.RABBITMQ_URL || "amqp://guest:guest@localhost:5672",
  // "rabbitmq" (default) or "inline" (dispatch events in-process; single-process dev only)
  eventTransport: env.EVENT_TRANSPORT || "rabbitmq",

  storage: {
    driver: env.STORAGE_DRIVER || "minio", // "minio", "supabase" or "local"
    localDir: env.STORAGE_LOCAL_DIR || path.join(__dirname, "../../.storage"),
    endPoint: env.MINIO_ENDPOINT || "localhost",
    port: int(env.MINIO_PORT, 9000),
    useSSL: bool(env.MINIO_USE_SSL),
    accessKey: env.MINIO_ACCESS_KEY || "minioadmin",
    secretKey: env.MINIO_SECRET_KEY || "minioadmin",
    bucket: env.MINIO_BUCKET || "parikshahub",
  },

  ports: {
    gateway: int(env.PORT, 4000),
    application: int(env.APPLICATION_SERVICE_PORT, 4001),
    payment: int(env.PAYMENT_SERVICE_PORT, 4002),
    exam: int(env.EXAM_SERVICE_PORT, 4003),
    admitCard: int(env.ADMIT_CARD_SERVICE_PORT, 4004),
    scanning: int(env.SCANNING_SERVICE_PORT, 4005),
    scoring: int(env.SCORING_SERVICE_PORT, 4006),
    result: int(env.RESULT_SERVICE_PORT, 4007),
    notification: int(env.NOTIFICATION_SERVICE_PORT, 4008),
    department: int(env.DEPARTMENT_SERVICE_PORT, 4009),
  },

  payment: {
    gatewayUrl: env.PAYMENT_GATEWAY_URL || "http://localhost:5001",
    gatewaySecret: env.PAYMENT_GATEWAY_SECRET || "dev-gateway-secret",
    callbackUrl: env.PAYMENT_CALLBACK_URL || "http://localhost:4002/api/payments/callbacks/gateway",
    gatewayTimeoutMs: int(env.PAYMENT_GATEWAY_TIMEOUT_MS, 5000),
    applicationFeePaise: int(env.APPLICATION_FEE_PAISE, 50000),
    objectionFeePaise: int(env.OBJECTION_FEE_PAISE, 10000),
    reconcileAfterSeconds: int(env.PAYMENT_RECONCILE_AFTER_SECONDS, 60),
  },

  notification: {
    smsUrl: env.SMS_VENDOR_URL || "http://localhost:5002",
    whatsappUrl: env.WHATSAPP_VENDOR_URL || "http://localhost:5003",
    deliveryCallbackUrl:
      env.NOTIFICATION_DLR_URL || "http://localhost:4008/api/notifications/delivery-receipts",
    smsPerSecond: int(env.SMS_RATE_PER_SECOND, 100),
    deliveryTimeoutSeconds: int(env.DELIVERY_RECEIPT_TIMEOUT_SECONDS, 30),
  },

  worker: {
    leaseSeconds: int(env.WORKER_LEASE_SECONDS, 60),
    pollMs: int(env.WORKER_POLL_MS, 1000),
    crashRate: Number(env.SIMULATE_WORKER_CRASH_RATE || 0), // 0..1, simulator switch
  },

  // Lets tests / reviewers move the platform clock (utils/clock.js). Never in production.
  allowClockControl: bool(env.ALLOW_CLOCK_CONTROL, env.NODE_ENV !== "production"),

  // Who is told about sheets needing manual review (scanning operations desk).
  opsAlertPhone: env.OPS_ALERT_PHONE ?? "9000000004",

  exposeDevOtp: bool(env.EXPOSE_DEV_OTP, env.NODE_ENV !== "production"),
};

module.exports = config;
