const crypto = require("node:crypto");
const prisma = require("../../../config/database");
const config = require("../../../config/env");
const rateLimit = require("../../../utils/rateLimit");
const { sha256 } = require("../../../utils/crypto");
const { badRequest, AppError } = require("../../../utils/AppError");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");

const OTP_TTL_MINUTES = 10;
const MAX_VERIFY_ATTEMPTS = 5;
const hashCode = (phone, code) => sha256(`${phone}:${code}`);

// Creates an OTP and asks the notification service to SMS it.
// Only a hash of the code is stored in the identity schema.
async function issueOtp(phone, purpose) {
  const limit = await rateLimit.hit(`otp:${purpose}:${phone}`, 3, 600);
  if (!limit.allowed) throw new AppError(429, "Too many OTP requests. Try again in 10 minutes.", "RATE_LIMITED");

  const code = String(crypto.randomInt(100000, 1000000));
  await prisma.$transaction(async (tx) => {
    const otp = await tx.otpVerification.create({
      data: { phone, purpose, codeHash: hashCode(phone, code), expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60000) },
    });
    await publish(tx, EVENTS.NOTIFICATION_REQUESTED, {
      idempotencyKey: `otp:${otp.id}`,
      phone,
      templateCode: "OTP",
      variables: { code, minutes: OTP_TTL_MINUTES },
      priority: 10,
    });
  });
  return config.exposeDevOtp ? { devOtp: code } : {};
}

async function verifyOtp(phone, code, purpose) {
  const otp = await prisma.otpVerification.findFirst({
    where: { phone, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!otp) throw badRequest("OTP expired or not found. Request a new one.");
  if (otp.attempts >= MAX_VERIFY_ATTEMPTS) throw badRequest("Too many wrong attempts. Request a new OTP.");

  if (otp.codeHash !== hashCode(phone, code)) {
    await prisma.otpVerification.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
    throw badRequest("Incorrect OTP");
  }
  // Conditional update: the same OTP can only be consumed once.
  const consumed = await prisma.otpVerification.updateMany({
    where: { id: otp.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (consumed.count === 0) throw badRequest("OTP already used");
}

module.exports = { issueOtp, verifyOtp };
