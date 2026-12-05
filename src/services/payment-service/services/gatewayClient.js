const config = require("../../../config/env");
const { postJson, getJson } = require("../../../utils/http");
const { hmac, safeEqual } = require("../../../utils/crypto");

// Read lazily so tests/simulators can point it at another gateway.
const settings = () => config.payment;

// Creates an order at the gateway. Our order id is sent, so the call is
// idempotent at the gateway and can be looked up later even after a timeout.
async function createOrder(attempt) {
  const { gatewayUrl, callbackUrl, gatewayTimeoutMs } = settings();
  const response = await postJson(
    `${gatewayUrl}/orders`,
    { orderId: attempt.gatewayOrderId, amountPaise: attempt.amountPaise, currency: attempt.currency, callbackUrl },
    { timeoutMs: gatewayTimeoutMs },
  );
  if (!response.ok) throw new Error(`Gateway rejected order (${response.status})`);
  if (response.data.orderId !== attempt.gatewayOrderId || response.data.amountPaise !== attempt.amountPaise || response.data.currency !== attempt.currency) {
    throw new Error("Gateway order details do not match the payment amount and currency");
  }
  return response.data; // { orderId, paymentUrl, status }
}

async function getOrder(orderId) {
  const { gatewayUrl, gatewayTimeoutMs } = settings();
  const response = await getJson(`${gatewayUrl}/orders/${encodeURIComponent(orderId)}`, { timeoutMs: gatewayTimeoutMs });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Gateway status check failed (${response.status})`);
  return response.data; // { orderId, status: CREATED|SUCCESS|FAILED, gatewayPaymentId, amountPaise }
}

async function refund({ gatewayPaymentId, amountPaise, idempotencyKey }) {
  const { gatewayUrl, gatewayTimeoutMs } = settings();
  const response = await postJson(
    `${gatewayUrl}/refunds`,
    { gatewayPaymentId, amountPaise, idempotencyKey },
    { timeoutMs: gatewayTimeoutMs },
  );
  if (!response.ok) throw new Error(`Gateway refund failed (${response.status})`);
  if (response.data.status !== "PROCESSED") throw new Error(`Gateway refund is ${response.data.status || "unknown"}`);
  return response.data;
}

async function getRefund(idempotencyKey) {
  const { gatewayUrl, gatewayTimeoutMs } = settings();
  const response = await getJson(`${gatewayUrl}/refunds/${encodeURIComponent(idempotencyKey)}`, { timeoutMs: gatewayTimeoutMs });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Gateway refund status check failed (${response.status})`);
  return response.data;
}

const verifySignature = (rawBody, signature) => Boolean(signature) && safeEqual(hmac(settings().gatewaySecret, rawBody), signature);

module.exports = { createOrder, getOrder, refund, getRefund, verifySignature };
