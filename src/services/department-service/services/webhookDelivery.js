const prisma = require("../../../config/database");
const { hmac } = require("../../../utils/crypto");
const { postJson } = require("../../../utils/http");

// Signature header: "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>"
// Departments verify it with their webhook secret and reject old timestamps.
function sign(secret, body, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${hmac(secret, `${timestamp}.${body}`)}`;
}

// Worker job: POST one delivery. Non-2xx / network errors throw, so the
// worker runner retries with exponential backoff and finally marks FAILED.
async function deliver(job, { workerId }) {
  const webhook = await prisma.departmentWebhook.findUnique({ where: { id: job.webhookId } });
  const body = JSON.stringify({ deliveryId: job.id, eventType: job.eventType, sentAt: new Date().toISOString(), data: job.payload });
  let response;
  try {
    response = await postJson(webhook.url, body, {
      timeoutMs: 10000,
      headers: { "x-parikshahub-signature": sign(webhook.secret, body), "x-parikshahub-delivery": job.id },
    });
  } catch (error) {
    throw new Error(`Department endpoint unreachable: ${error.message}`);
  }
  if (!response.ok) {
    await prisma.departmentDelivery.update({ where: { id: job.id }, data: { responseStatus: response.status } });
    throw new Error(`Department endpoint answered ${response.status}`);
  }
  await prisma.departmentDelivery.updateMany({
    where: { id: job.id, lockedBy: workerId, status: "SENDING" },
    data: { status: "DELIVERED", responseStatus: response.status, deliveredAt: new Date(), lockedBy: null, lockedUntil: null, lastError: null },
  });
}

module.exports = { deliver, sign };
