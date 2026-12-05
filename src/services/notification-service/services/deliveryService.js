const prisma = require("../../../config/database");
const config = require("../../../config/env");
const { postJson } = require("../../../utils/http");
const { hmac, safeEqual } = require("../../../utils/crypto");
const { backoffSeconds, secondsFromNow } = require("../../../utils/backoff");
const { badRequest } = require("../../../utils/AppError");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const { acquireSmsSlot } = require("./smsRateLimiter");

// SMS, WhatsApp, SMS, WhatsApp: each failure or missing delivery receipt
// falls back to the other channel. After MAX_SENDS in one round the
// notification goes to the failed queue (status FAILED); an officer's retry
// resets job.attempts and starts a new round.
const MAX_SENDS = 4;
const channelFor = (sendNumber) => (sendNumber % 2 === 1 ? "SMS" : "WHATSAPP");
const vendorUrl = (channel) => (channel === "SMS" ? config.notification.smsUrl : config.notification.whatsappUrl);
const vendorSecret = () => process.env.VENDOR_WEBHOOK_SECRET || "dev-vendor-secret";

// Updates the notification only if this worker still holds it.
const updateHeld = (tx, job, workerId, data) =>
  tx.notification.updateMany({ where: { id: job.id, lockedBy: workerId, status: "SENDING" }, data: { ...data, lockedBy: null, lockedUntil: null } });

async function failPermanently(job, workerId, reason) {
  await prisma.$transaction(async (tx) => {
    const done = await updateHeld(tx, job, workerId, { status: "FAILED", lastError: reason });
    if (done.count) await publish(tx, EVENTS.NOTIFICATION_FAILED, { notificationId: job.id, candidateId: job.candidateId, templateCode: job.templateCode, reason });
  });
}

async function callVendor(channel, job, attemptId) {
  if (channel === "SMS") await acquireSmsSlot();
  const to = channel === "SMS" ? job.phone : job.whatsappPhone || job.phone;
  return postJson(
    `${vendorUrl(channel)}/messages`,
    { to, body: job.body, reference: attemptId, callbackUrl: config.notification.deliveryCallbackUrl },
    { timeoutMs: 5000 },
  );
}

// Worker job: one send attempt on the next channel.
async function processNotification(job, { workerId }) {
  const previous = await prisma.notificationAttempt.findMany({ where: { notificationId: job.id }, orderBy: { attemptNumber: "asc" } });
  const last = previous.at(-1);
  // Claimed while waiting for a receipt = the receipt never came (silent loss).
  if (last?.status === "ACCEPTED") {
    await prisma.notificationAttempt.update({ where: { id: last.id }, data: { status: "TIMED_OUT" } });
  }
  // job.attempts counts claims in this round; every claim sends at most once.
  if (job.attempts > MAX_SENDS) return failPermanently(job, workerId, "No channel confirmed delivery");

  const attemptNumber = previous.length + 1;
  const channel = channelFor(attemptNumber);
  const attempt = await prisma.notificationAttempt.create({ data: { notificationId: job.id, attemptNumber, channel, status: "SENDING" } });

  let response;
  try {
    response = await callVendor(channel, job, attempt.id);
  } catch (error) {
    response = { ok: false, status: 0, data: { error: error.message } };
  }

  if (response.ok) {
    await prisma.$transaction([
      // Conditional: a very fast receipt may already have marked it DELIVERED.
      prisma.notificationAttempt.updateMany({ where: { id: attempt.id, status: "SENDING" }, data: { status: "ACCEPTED", vendorMessageId: response.data.messageId } }),
      // Wait for the delivery receipt; if none arrives the job becomes due again.
      prisma.notification.updateMany({
        where: { id: job.id, lockedBy: workerId, status: "SENDING" },
        data: { status: "AWAITING_DELIVERY", nextRunAt: secondsFromNow(config.notification.deliveryTimeoutSeconds), lockedBy: null, lockedUntil: null },
      }),
    ]);
    return;
  }
  const error = `${channel} vendor error ${response.status}: ${JSON.stringify(response.data).slice(0, 200)}`;
  await prisma.notificationAttempt.update({ where: { id: attempt.id }, data: { status: "ERROR", error } });
  await prisma.$transaction((tx) =>
    updateHeld(tx, job, workerId, { status: "QUEUED", lastError: error, nextRunAt: secondsFromNow(backoffSeconds(attemptNumber, 1, 60)) }),
  );
}

// Vendor -> us. Each receipt is processed once (vendorMessageId unique).
async function handleReceipt(rawBody, signature, { messageId, reference, status, channel }) {
  if (!signature || !safeEqual(hmac(vendorSecret(), rawBody), signature)) throw badRequest("Invalid signature");

  return prisma.$transaction(async (tx) => {
    // The reference (our attempt id) matches even if the receipt beats the
    // worker saving the vendor's message id.
    const attempt =
      (await tx.notificationAttempt.findUnique({ where: { vendorMessageId: messageId } })) ||
      (reference ? await tx.notificationAttempt.findUnique({ where: { id: reference } }) : null);
    const stored = await tx.notificationDelivery.createMany({
      data: [{ vendorMessageId: messageId, attemptId: attempt?.id, channel, status, rawPayload: { messageId, status, channel } }],
      skipDuplicates: true,
    });
    if (stored.count === 0 || !attempt) return { outcome: stored.count === 0 ? "DUPLICATE" : "UNKNOWN_MESSAGE" };

    await tx.notificationAttempt.update({ where: { id: attempt.id }, data: { status, vendorMessageId: messageId } });
    if (status === "DELIVERED") {
      const delivered = await tx.notification.updateMany({
        where: { id: attempt.notificationId, status: { not: "DELIVERED" } },
        data: { status: "DELIVERED", deliveredChannel: channel, deliveredAt: new Date(), lockedBy: null, lockedUntil: null },
      });
      if (delivered.count) await publish(tx, EVENTS.NOTIFICATION_DELIVERED, { notificationId: attempt.notificationId, channel });
    } else {
      // Explicit failure: fall back to the other channel straight away.
      await tx.notification.updateMany({ where: { id: attempt.notificationId, status: "AWAITING_DELIVERY" }, data: { status: "QUEUED", nextRunAt: new Date() } });
    }
    return { outcome: status };
  });
}

module.exports = { processNotification, handleReceipt };
