const prisma = require("../../../config/database");
const { notFound, conflict, forbidden, badRequest } = require("../../../utils/AppError");
const { can } = require("../../../utils/permissions");
const { pageArgs } = require("../../../utils/validation");
const { isTimeout } = require("../../../utils/http");
const { audit } = require("../../../utils/audit");
const logger = require("../../../utils/logger");
const PDFDocument = require("pdfkit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const gateway = require("./gatewayClient");
const feePolicy = require("./feePolicy");

const succeededEvent = (payment, extra = {}) => ({
  paymentId: payment.id,
  purpose: payment.purpose,
  referenceId: payment.referenceId,
  candidateId: payment.candidateId,
  amountPaise: payment.amountPaise,
  waived: false,
  ...extra,
});

// ── creation (from events) ──────────────────────────────────────────────

// application.submitted -> one Payment per application (unique purpose+referenceId).
async function createApplicationPayment(tx, { applicationId, candidateId, candidate }) {
  const fee = feePolicy.applicationFee(candidate);
  const payment = await tx.payment.create({
    data: {
      purpose: "APPLICATION_FEE",
      referenceId: applicationId,
      candidateId,
      amountPaise: fee.waived ? 0 : fee.amountPaise,
      status: fee.waived ? "WAIVED" : "PENDING",
    },
  });
  if (fee.waived) {
    await tx.feeWaiver.create({ data: { paymentId: payment.id, reason: fee.reason } });
    await audit({ action: "FEE_WAIVED", entityType: "Payment", entityId: payment.id, details: { reason: fee.reason, basis: fee.reason, automatic: true } }, tx);
    await publish(tx, EVENTS.FEE_WAIVED, { paymentId: payment.id, applicationId, candidateId, reason: fee.reason, basis: fee.reason });
    await publish(tx, EVENTS.PAYMENT_SUCCEEDED, succeededEvent(payment, { waived: true }));
  }
  return payment;
}

// objection.created -> objection fee payment.
async function createObjectionPayment(tx, { objectionId, candidateId, answerKeyVersionId, questionNumber }) {
  return tx.payment.create({
    data: {
      purpose: "OBJECTION_FEE",
      referenceId: objectionId,
      candidateId,
      amountPaise: feePolicy.objectionFeePaise(),
      objectionPayment: { create: { objectionId, answerKeyVersionId, questionNumber } },
    },
  });
}

// ── paying ──────────────────────────────────────────────────────────────

async function getOwnedPayment(user, paymentId) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) throw notFound("Payment");
  // Own payment, or finance. Other staff roles get 403 (not "any staff").
  if (!can(user, "payment:manage") && payment.candidateId !== user.candidateId) throw forbidden();
  return payment;
}

const attemptView = (attempt, extra = {}) => ({
  attemptId: attempt.id,
  orderId: attempt.gatewayOrderId,
  amountPaise: attempt.amountPaise,
  currency: attempt.currency,
  status: attempt.status,
  ...extra,
});

// Starts (or resumes) a payment. Safe to call repeatedly:
//  - the same Idempotency-Key always returns the same attempt
//  - an open attempt is returned instead of opening a second one
//  - a paid/waived payment can not be paid again
async function initiatePayment(user, paymentId, idempotencyKey) {
  const payment = await getOwnedPayment(user, paymentId);

  const sameKey = await prisma.paymentAttempt.findUnique({ where: { idempotencyKey } });
  if (sameKey) {
    if (sameKey.paymentId !== paymentId) throw conflict("Idempotency-Key was already used for another payment");
    return attemptView(sameKey, { idempotentReplay: true });
  }
  const result = await prisma.$transaction(async (tx) => {
    // Serialize competing initiation requests per obligation. This closes the
    // read-then-create race where different idempotency keys could open two orders.
    const current = await lockPayment(tx, paymentId);
    if (current.status !== "PENDING") throw conflict(`Payment is already ${current.status.toLowerCase()}`);

    // TIMED_OUT means the gateway outcome is unknown. Reuse the same order ID;
    // never open a fresh charge until reconciliation confirms the prior order failed.
    const open = await tx.paymentAttempt.findFirst({
      where: { paymentId, status: { in: ["PENDING", "TIMED_OUT"] } },
      orderBy: { createdAt: "desc" },
    });
    if (open) return { attempt: open, resumed: true };

    const created = await tx.paymentAttempt.create({
      data: { paymentId, idempotencyKey, amountPaise: current.amountPaise, currency: current.currency, gatewayOrderId: `ord_${idempotencyKey}` },
    });
    await publish(tx, EVENTS.PAYMENT_INITIATED, { paymentId, attemptId: created.id, purpose: current.purpose, referenceId: current.referenceId });
    return { attempt: created, resumed: false };
  });
  return attemptView(result.attempt, { ...(result.resumed ? { resumed: true } : {}), ...await openGatewayOrder(result.attempt) });
}

// Gateway timeouts leave the attempt TIMED_OUT (outcome unknown): a delayed
// callback or the reconciliation job settles it later.
async function openGatewayOrder(attempt) {
  try {
    const order = await gateway.createOrder(attempt);
    return { paymentUrl: order.paymentUrl };
  } catch (error) {
    const status = isTimeout(error) ? "TIMED_OUT" : "FAILED";
    await prisma.$transaction(async (tx) => {
      const changed = await tx.paymentAttempt.updateMany({
        where: { id: attempt.id, status: "PENDING" },
        data: { status, failureReason: error.message },
      });
      if (changed.count) {
        const payment = await tx.payment.findUnique({ where: { id: attempt.paymentId } });
        await publish(tx, status === "TIMED_OUT" ? EVENTS.PAYMENT_TIMEOUT : EVENTS.PAYMENT_FAILED, {
          paymentId: payment.id,
          attemptId: attempt.id,
          purpose: payment.purpose,
          referenceId: payment.referenceId,
          reason: error.message,
          outcomeUnknown: status === "TIMED_OUT",
        });
      }
    });
    logger.warn("gateway order failed", { attemptId: attempt.id, status, error: error.message });
    return { status, message: status === "TIMED_OUT" ? "Gateway is slow. We will confirm your payment shortly." : "Gateway unavailable. Please retry." };
  }
}

// ── settling (callbacks + reconciliation) ───────────────────────────────

async function lockPayment(tx, paymentId) {
  await tx.$queryRaw`SELECT id FROM "payment"."Payment" WHERE id = ${paymentId} FOR UPDATE`;
  return tx.payment.findUnique({ where: { id: paymentId } });
}

async function applySuccess(tx, attempt, update) {
  if (attempt.status === "SUCCEEDED") return "ALREADY_APPLIED";
  if (update.amountPaise !== attempt.amountPaise) return "REJECTED_AMOUNT_MISMATCH";
  if (update.currency !== attempt.currency) return "REJECTED_CURRENCY_MISMATCH";

  await tx.paymentAttempt.update({
    where: { id: attempt.id },
    data: { status: "SUCCEEDED", gatewayPaymentId: update.gatewayPaymentId, failureReason: null },
  });
  await tx.paymentTransaction.create({
    data: { paymentId: attempt.paymentId, type: "CHARGE", amountPaise: attempt.amountPaise, gatewayReference: update.gatewayPaymentId },
  });

  const payment = await lockPayment(tx, attempt.paymentId);
  if (payment.status === "PENDING") {
    const paid = await tx.payment.update({
      where: { id: payment.id },
      data: { status: "SUCCEEDED", succeededAttemptId: attempt.id, paidAt: new Date() },
    });
    await publish(tx, EVENTS.PAYMENT_SUCCEEDED, succeededEvent(paid, { attemptId: attempt.id }));
    if (payment.purpose === "OBJECTION_FEE") {
      await publish(tx, EVENTS.OBJECTION_PAYMENT_SUCCESS, succeededEvent(paid, { attemptId: attempt.id }));
    }
    return "APPLIED";
  }
  // The payment was already settled by another attempt (or waived): the
  // candidate was charged twice at the gateway, so this charge is refunded.
  await tx.refund.create({
    data: {
      paymentId: payment.id,
      attemptId: attempt.id,
      idempotencyKey: `duplicate-charge:${attempt.id}`,
      amountPaise: attempt.amountPaise,
      reason: "DUPLICATE_CHARGE",
    },
  });
  await publish(tx, EVENTS.REFUND_REQUESTED, {
    paymentId: payment.id,
    attemptId: attempt.id,
    amountPaise: attempt.amountPaise,
    reason: "DUPLICATE_CHARGE",
    idempotencyKey: `duplicate-charge:${attempt.id}`,
  });
  await audit({ action: "DUPLICATE_CHARGE_REFUND_REQUESTED", entityType: "Payment", entityId: payment.id, details: { attemptId: attempt.id, gatewayPaymentId: update.gatewayPaymentId } }, tx);
  return "DUPLICATE_CHARGE_REFUNDED";
}

async function applyFailure(tx, attempt, update) {
  if (attempt.status === "SUCCEEDED" || attempt.status === "FAILED") return "ALREADY_APPLIED";
  await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { status: "FAILED", failureReason: update.reason || "Declined" } });
  const payment = await tx.payment.findUnique({ where: { id: attempt.paymentId } });
  await publish(tx, EVENTS.PAYMENT_FAILED, { paymentId: payment.id, attemptId: attempt.id, purpose: payment.purpose, referenceId: payment.referenceId });
  return "APPLIED";
}

// Applies one gateway status update exactly once, whether it arrives as a
// callback, a duplicate callback, a delayed callback or via reconciliation.
// update: { eventId, orderId, gatewayPaymentId, status: SUCCESS|FAILED, amountPaise, reason? }
async function applyGatewayUpdate(update, rawPayload) {
  return prisma.$transaction(async (tx) => {
    const recorded = await tx.paymentCallback.createMany({
      data: [{
        gatewayEventId: update.eventId,
        gatewayOrderId: update.orderId,
        gatewayStatus: update.status,
        signatureValid: true,
        outcome: "PROCESSING",
        rawPayload,
      }],
      skipDuplicates: true,
    });
    if (recorded.count === 0) return { outcome: "DUPLICATE_EVENT" };

    const found = await tx.paymentAttempt.findUnique({ where: { gatewayOrderId: update.orderId } });
    let outcome = "IGNORED_UNKNOWN_ORDER";
    if (found) {
      await lockPayment(tx, found.paymentId); // serialise all updates for this payment
      const attempt = await tx.paymentAttempt.findUnique({ where: { id: found.id } });
      if (update.amountPaise !== attempt.amountPaise) outcome = "REJECTED_AMOUNT_MISMATCH";
      else if (update.currency !== attempt.currency) outcome = "REJECTED_CURRENCY_MISMATCH";
      else outcome = update.status === "SUCCESS" ? await applySuccess(tx, attempt, update) : await applyFailure(tx, attempt, update);
    }
    await tx.paymentCallback.update({
      where: { gatewayEventId: update.eventId },
      data: { outcome, attemptId: found?.id },
    });
    if (rawPayload?.source === "reconciliation" && outcome !== "STILL_PENDING" && outcome !== "IGNORED_UNKNOWN_ORDER") {
      const payment = found ? await tx.payment.findUnique({ where: { id: found.paymentId } }) : null;
      if (payment) await publish(tx, EVENTS.PAYMENT_RECONCILED, { paymentId: payment.id, attemptId: found.id, outcome });
    }
    return { outcome };
  });
}

async function handleGatewayCallback(rawBody, signature, body) {
  if (!gateway.verifySignature(rawBody, signature)) {
    logger.warn("rejected gateway callback with bad signature", { orderId: body?.orderId });
    throw badRequest("Invalid signature");
  }
  return applyGatewayUpdate(body, body);
}

// ── reconciliation ──────────────────────────────────────────────────────

// Asks the gateway about one unsettled attempt and applies the answer.
async function reconcileAttempt(attempt) {
  const order = await gateway.getOrder(attempt.gatewayOrderId);
  await prisma.paymentAttempt.update({ where: { id: attempt.id }, data: { lastCheckedAt: new Date() } });
  if (!order) {
    // The order never reached the gateway (e.g. request timed out before it arrived).
    await prisma.paymentAttempt.updateMany({
      where: { id: attempt.id, status: { in: ["PENDING", "TIMED_OUT"] } },
      data: { status: "FAILED", failureReason: "Order not found at gateway" },
    });
    return "NOT_AT_GATEWAY";
  }
  if (order.status !== "SUCCESS" && order.status !== "FAILED") return "STILL_PENDING";
  const { outcome } = await applyGatewayUpdate(
    {
      eventId: `reconcile:${order.orderId}:${order.status}`,
      orderId: order.orderId,
      gatewayPaymentId: order.gatewayPaymentId,
      status: order.status,
      amountPaise: order.amountPaise,
      currency: order.currency,
    },
    { source: "reconciliation", order },
  );
  return outcome;
}

async function reconcile({ olderThanSeconds = 0 } = {}) {
  // olderThanSeconds = 0 means "every open attempt". Comparing a DB-stamped
  // createdAt with the app clock at age 0 would skip attempts when the two
  // clocks differ by a few milliseconds.
  const age = olderThanSeconds > 0 ? { createdAt: { lte: new Date(Date.now() - olderThanSeconds * 1000) } } : {};
  const attempts = await prisma.paymentAttempt.findMany({
    where: { status: { in: ["PENDING", "TIMED_OUT"] }, ...age },
    take: 200,
    orderBy: { createdAt: "asc" },
  });
  const outcomes = {};
  for (const attempt of attempts) {
    const outcome = await reconcileAttempt(attempt).catch((error) => `ERROR: ${error.message}`);
    outcomes[outcome] = (outcomes[outcome] || 0) + 1;
  }
  const refunds = await processPendingRefunds();
  return { checkedAttempts: attempts.length, outcomes, refunds };
}

// ── refunds ─────────────────────────────────────────────────────────────

// Creates a refund at most once: the idempotency key is unique.
async function requestRefund(tx, payment, { reason, idempotencyKey, attemptId }) {
  const targetAttemptId = attemptId || payment.succeededAttemptId;
  if (!targetAttemptId) throw conflict("There is no successful charge to refund");
  const already = await tx.refund.findUnique({ where: { idempotencyKey } });
  if (already) return false;
  const [charge, refunded] = await Promise.all([
    tx.paymentTransaction.aggregate({ where: { paymentId: payment.id, type: "CHARGE", gatewayReference: (await tx.paymentAttempt.findUnique({ where: { id: targetAttemptId } }))?.gatewayPaymentId }, _sum: { amountPaise: true } }),
    tx.refund.aggregate({ where: { paymentId: payment.id, attemptId: targetAttemptId, status: { in: ["PENDING", "PROCESSED", "DEAD_LETTER"] } }, _sum: { amountPaise: true } }),
  ]);
  const refundable = (charge._sum.amountPaise || 0) - (refunded._sum.amountPaise || 0);
  const amountPaise = reason === "DUPLICATE_CHARGE" ? (charge._sum.amountPaise || 0) : Math.min(payment.amountPaise, refundable);
  if (amountPaise <= 0 || amountPaise > refundable) throw conflict("Refund exceeds the refundable balance");
  const created = await tx.refund.createMany({
    data: [{ paymentId: payment.id, attemptId: targetAttemptId, idempotencyKey, amountPaise, reason }],
    skipDuplicates: true,
  });
  if (created.count) {
    await publish(tx, EVENTS.REFUND_REQUESTED, { paymentId: payment.id, attemptId: targetAttemptId, amountPaise, reason, idempotencyKey });
  }
  return created.count === 1;
}

async function processRefund(refund) {
  const payment = await prisma.payment.findUnique({ where: { id: refund.paymentId } });
  const attemptId = refund.attemptId || payment.succeededAttemptId;
  const attempt = await prisma.paymentAttempt.findUnique({ where: { id: attemptId } });
  // Resolve an earlier timed-out request first. Reusing this key at the
  // gateway makes a retry safe even if the refund succeeded before a crash.
  const result = await gateway.getRefund(refund.idempotencyKey) || await gateway.refund({
    gatewayPaymentId: attempt.gatewayPaymentId,
    amountPaise: refund.amountPaise,
    idempotencyKey: refund.idempotencyKey,
  });
  if (result.status !== "PROCESSED") throw new Error(`Gateway refund is ${result.status || "unknown"}`);

  await prisma.$transaction(async (tx) => {
    const done = await tx.refund.updateMany({
      where: { id: refund.id, status: "PENDING" },
      data: { status: "PROCESSED", gatewayRefundId: result.refundId, processedAt: new Date() },
    });
    if (done.count === 0) return; // another instance finished it first
    await tx.paymentTransaction.create({
      data: { paymentId: payment.id, type: "REFUND", amountPaise: -refund.amountPaise, gatewayReference: result.refundId },
    });
    if (refund.reason !== "DUPLICATE_CHARGE") await tx.payment.update({ where: { id: payment.id }, data: { status: "REFUNDED" } });
    await publish(tx, EVENTS.PAYMENT_REFUNDED, {
      paymentId: payment.id,
      refundId: refund.id,
      reason: refund.reason,
      purpose: payment.purpose,
      referenceId: payment.referenceId,
      candidateId: payment.candidateId,
      amountPaise: refund.amountPaise,
    });
    await publish(tx, EVENTS.REFUND_SUCCESS, { paymentId: payment.id, refundId: refund.id, amountPaise: refund.amountPaise });
  });
}

async function processPendingRefunds() {
  const refunds = await prisma.refund.findMany({
    where: { status: "PENDING", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }] },
    take: 100,
    orderBy: { createdAt: "asc" },
  });
  let processed = 0;
  for (const refund of refunds) {
    try {
      await processRefund(refund);
      processed++;
    } catch (error) {
      const attemptCount = refund.attemptCount + 1;
      const exhausted = attemptCount >= 8;
      const delayMs = Math.min(1000 * (2 ** Math.min(attemptCount, 12)), 60 * 60 * 1000);
      await prisma.$transaction(async (tx) => {
        await tx.refund.update({
          where: { id: refund.id },
          data: {
            attemptCount,
            failureReason: error.message,
            status: exhausted ? "DEAD_LETTER" : "PENDING",
            nextAttemptAt: exhausted ? null : new Date(Date.now() + delayMs),
          },
        });
        if (exhausted) await publish(tx, EVENTS.REFUND_FAILED, { paymentId: refund.paymentId, refundId: refund.id, reason: error.message, deadLetter: true });
      });
    }
  }
  return { pending: refunds.length, processed };
}

// objection.decided -> refund the objection fee when the objection is upheld.
async function settleObjection(tx, { objectionId, decision }) {
  const link = await tx.objectionPayment.findUnique({ where: { objectionId } });
  if (!link) throw new Error(`No payment for objection ${objectionId} yet`);
  const payment = await lockPayment(tx, link.paymentId);
  await tx.objectionPayment.update({ where: { id: link.id }, data: { outcome: decision, decidedAt: new Date() } });
  if (decision !== "UPHELD" || payment.status !== "SUCCEEDED") return false;
  return requestRefund(tx, payment, { reason: "OBJECTION_UPHELD", idempotencyKey: `objection-upheld:${objectionId}` });
}

async function manualRefund(paymentId, reason) {
  const created = await prisma.$transaction(async (tx) => {
    const payment = await lockPayment(tx, paymentId);
    if (!payment) throw notFound("Payment");
    if (payment.status !== "SUCCEEDED") throw conflict("Only a succeeded payment can be refunded");
    const requested = await requestRefund(tx, payment, { reason: "MANUAL", idempotencyKey: `manual:${paymentId}` });
    await audit({ action: "MANUAL_REFUND_REQUESTED", entityType: "Payment", entityId: paymentId, details: { reason } }, tx);
    return requested;
  });
  return { refundRequested: created, alreadyRequested: !created };
}

async function retryRefund(refundId) {
  return prisma.$transaction(async (tx) => {
    const refund = await tx.refund.findUnique({ where: { id: refundId } });
    if (!refund) throw notFound("Refund");
    if (!["FAILED", "DEAD_LETTER"].includes(refund.status)) throw conflict("Only failed or dead-letter refunds can be retried");
    const changed = await tx.refund.updateMany({
      where: { id: refundId, status: { in: ["FAILED", "DEAD_LETTER"] } },
      data: { status: "PENDING", attemptCount: 0, nextAttemptAt: null, failureReason: null },
    });
    if (!changed.count) throw conflict("Refund retry was already requested");
    const updated = await tx.refund.findUnique({ where: { id: refundId } });
    await publish(tx, EVENTS.REFUND_REQUESTED, { paymentId: refund.paymentId, refundId, amountPaise: refund.amountPaise, reason: refund.reason, idempotencyKey: refund.idempotencyKey, retry: true });
    await audit({ action: "REFUND_RETRY_REQUESTED", entityType: "Refund", entityId: refundId, details: { previousStatus: refund.status } }, tx);
    return updated;
  });
}

// ── fee waiver & queries ────────────────────────────────────────────────

async function grantWaiver(paymentId, reason, approvedBy) {
  return prisma.$transaction(async (tx) => {
    const payment = await lockPayment(tx, paymentId);
    if (!payment) throw notFound("Payment");
    if (payment.purpose !== "APPLICATION_FEE") throw badRequest("Only application fees can be waived");
    if (payment.status !== "PENDING") throw conflict(`Payment is already ${payment.status.toLowerCase()}`);
    const open = await tx.paymentAttempt.count({ where: { paymentId, status: { in: ["PENDING", "TIMED_OUT"] } } });
    if (open) throw conflict("A payment attempt is in progress; reconcile it before waiving");

    const waived = await tx.payment.update({ where: { id: paymentId }, data: { status: "WAIVED", amountPaise: 0 } });
    await tx.feeWaiver.create({ data: { paymentId, reason, approvedBy } });
    await publish(tx, EVENTS.FEE_WAIVED, { paymentId, applicationId: payment.referenceId, candidateId: payment.candidateId, reason, approvedBy, basis: "FINANCE_APPROVED" });
    await publish(tx, EVENTS.PAYMENT_SUCCEEDED, succeededEvent(waived, { waived: true }));
    await audit({ action: "FEE_WAIVED", entityType: "Payment", entityId: paymentId, details: { reason } }, tx);
    return waived;
  });
}

// Status query. An unsettled attempt is checked with the gateway on the spot.
async function getStatus(user, paymentId) {
  await getOwnedPayment(user, paymentId);
  const open = await prisma.paymentAttempt.findFirst({ where: { paymentId, status: { in: ["PENDING", "TIMED_OUT"] } } });
  if (open) await reconcileAttempt(open).catch((error) => logger.warn("live status check failed", { error: error.message }));
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { attempts: { orderBy: { createdAt: "desc" } } } });
  return { paymentId, status: payment.status, amountPaise: payment.amountPaise, currency: payment.currency, paidAt: payment.paidAt, attempts: payment.attempts.map((a) => attemptView(a)) };
}

async function getPayment(user, paymentId) {
  await getOwnedPayment(user, paymentId);
  return prisma.payment.findUnique({
    where: { id: paymentId },
    include: { attempts: { orderBy: { createdAt: "desc" } }, refunds: true, feeWaiver: true, objectionPayment: true },
  });
}

async function getReceipt(user, paymentId) {
  const payment = await getOwnedPayment(user, paymentId);
  if (!["SUCCEEDED", "WAIVED", "REFUNDED"].includes(payment.status)) throw conflict("A receipt is available after payment confirmation or fee waiver");
  const full = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { attempts: true, feeWaiver: true, objectionPayment: true, refunds: { where: { status: "PROCESSED" } } },
  });
  const doc = new PDFDocument({ size: "A4", margin: 56, info: { Title: `ParikshaHub receipt ${payment.id}`, Author: "ParikshaHub" } });
  const chunks = [];
  const output = new Promise((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.fontSize(20).text("ParikshaHub", { align: "center" });
  doc.moveDown(0.5).fontSize(15).text(full.status === "WAIVED" ? "Fee Waiver Receipt" : "Payment Receipt", { align: "center" });
  doc.moveDown(2).fontSize(11);
  const successfulAttempt = full.attempts.find((attempt) => attempt.id === full.succeededAttemptId);
  const rows = [
    ["Receipt ID", full.id],
    ["Purpose", full.purpose === "OBJECTION_FEE" ? "Answer key objection fee" : "Application examination fee"],
    ["Reference", full.referenceId],
    ["Amount", `INR ${(full.amountPaise / 100).toFixed(2)}`],
    ["Status", full.status],
    ["Issued", new Date().toISOString()],
  ];
  if (successfulAttempt?.gatewayPaymentId) rows.push(["Gateway transaction", successfulAttempt.gatewayPaymentId]);
  if (full.feeWaiver) rows.push(["Waiver basis", full.feeWaiver.reason]);
  if (full.paidAt) rows.push(["Paid at", full.paidAt.toISOString()]);
  if (full.refunds.length) rows.push(["Refunded", `INR ${(full.refunds.reduce((sum, refund) => sum + refund.amountPaise, 0) / 100).toFixed(2)}`]);
  for (const [label, value] of rows) doc.text(`${label}: ${value}`);
  doc.moveDown(2).fontSize(9).fillColor("#555555").text("This receipt records the payment status verified by ParikshaHub. Simulator transactions are for assessment and development only; they do not represent a bank payment.");
  doc.end();
  return { buffer: await output, fileName: `parikshahub-receipt-${full.id}.pdf` };
}

const listMyPayments = (candidateId) => prisma.payment.findMany({ where: { candidateId }, orderBy: { createdAt: "desc" } });

async function listPayments({ status, purpose, ...page }) {
  const where = { status, purpose };
  const [items, total] = await Promise.all([
    prisma.payment.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" } }),
    prisma.payment.count({ where }),
  ]);
  return { items, total, ...page };
}

async function listRefunds({ status, ...page }) {
  const where = { status };
  const [items, total] = await Promise.all([
    prisma.refund.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" } }),
    prisma.refund.count({ where }),
  ]);
  return { items, total, ...page };
}

async function listAttempts({ status, ...page }) {
  const where = { status };
  const [items, total] = await Promise.all([
    prisma.paymentAttempt.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" }, include: { payment: true } }),
    prisma.paymentAttempt.count({ where }),
  ]);
  return { items, total, ...page };
}

async function listCallbacks({ status, orderId, ...page }) {
  const where = { outcome: status, gatewayOrderId: orderId };
  const [items, total] = await Promise.all([
    prisma.paymentCallback.findMany({ where, ...pageArgs(page), orderBy: { receivedAt: "desc" } }),
    prisma.paymentCallback.count({ where }),
  ]);
  return { items: items.map((item) => ({ ...item, status: item.outcome })), total, ...page };
}

async function listPaymentAudit({ entityId, action, ...page }) {
  const where = { entityType: "Payment", entityId, action: action ? { contains: action, mode: "insensitive" } : undefined };
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" } }),
    prisma.auditLog.count({ where }),
  ]);
  return { items, total, ...page };
}

async function financialSummary() {
  const [payments, attempts, ledger] = await Promise.all([
    prisma.payment.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.paymentAttempt.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.paymentTransaction.groupBy({ by: ["type"], _sum: { amountPaise: true } }),
  ]);
  const count = (rows, status) => rows.find((row) => row.status === status)?._count._all || 0;
  return {
    payments: payments.reduce((sum, row) => sum + row._count._all, 0),
    successfulPayments: count(payments, "SUCCEEDED"),
    failedTransactions: count(attempts, "FAILED"),
    pendingTransactions: count(attempts, "PENDING") + count(attempts, "TIMED_OUT"),
    waivedApplications: count(payments, "WAIVED"),
    refundedPayments: count(payments, "REFUNDED"),
    collectedPaise: ledger.reduce((sum, row) => sum + (row._sum.amountPaise || 0), 0),
    currency: "INR",
  };
}

// Ledger check: every succeeded payment must have exactly its amount charged
// (net of duplicate-charge refunds).
async function ledgerReport() {
  const rows = await prisma.$queryRaw`
    SELECT p.id, p.status, p."amountPaise",
           COALESCE(SUM(t."amountPaise") FILTER (WHERE t.type = 'CHARGE'), 0)::int AS charged,
           COALESCE(-SUM(t."amountPaise") FILTER (WHERE t.type = 'REFUND'), 0)::int AS refunded
      FROM "payment"."Payment" p
      LEFT JOIN "payment"."PaymentTransaction" t ON t."paymentId" = p.id
     GROUP BY p.id`;
  const expectedNet = (row) => (row.status === "SUCCEEDED" ? row.amountPaise : 0);
  const mismatches = rows.filter((row) => row.charged - row.refunded !== expectedNet(row) && row.status !== "PENDING");
  return { payments: rows.length, mismatches };
}

module.exports = {
  createApplicationPayment,
  createObjectionPayment,
  initiatePayment,
  handleGatewayCallback,
  applyGatewayUpdate,
  reconcile,
  processPendingRefunds,
  settleObjection,
  manualRefund,
  retryRefund,
  grantWaiver,
  getStatus,
  getPayment,
  getReceipt,
  listMyPayments,
  listPayments,
  listRefunds,
  listAttempts,
  listCallbacks,
  listPaymentAudit,
  financialSummary,
  ledgerReport,
};
