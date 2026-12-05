const paymentService = require("../services/paymentService");
const schemas = require("../validators/paymentValidators");
const { ok, created } = require("../../../utils/respond");

exports.initiatePayment = async (req, res) => {
  const idempotencyKey = schemas.idempotencyHeader.parse(req.get("idempotency-key"));
  created(res, await paymentService.initiatePayment(req.user, req.params.id, idempotencyKey));
};

// Gateway -> us. Always answer 200 for valid, signed callbacks (even
// duplicates) so the gateway stops retrying.
exports.gatewayCallback = async (req, res) =>
  ok(res, await paymentService.handleGatewayCallback(req.rawBody, req.get("x-gateway-signature"), req.body));

exports.getStatus = async (req, res) => ok(res, await paymentService.getStatus(req.user, req.params.id));
exports.getPayment = async (req, res) => ok(res, await paymentService.getPayment(req.user, req.params.id));
exports.getReceipt = async (req, res) => {
  const receipt = await paymentService.getReceipt(req.user, req.params.id);
  res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${receipt.fileName}"` });
  res.send(receipt.buffer);
};
exports.getMyPayments = async (req, res) => ok(res, await paymentService.listMyPayments(req.user.candidateId));
exports.listPayments = async (req, res) => ok(res, await paymentService.listPayments(req.validatedQuery));
exports.listRefunds = async (req, res) => ok(res, await paymentService.listRefunds(req.validatedQuery));
exports.listAttempts = async (req, res) => ok(res, await paymentService.listAttempts(req.validatedQuery));
exports.listCallbacks = async (req, res) => ok(res, await paymentService.listCallbacks(req.validatedQuery));
exports.listPaymentAudit = async (req, res) => ok(res, await paymentService.listPaymentAudit(req.validatedQuery));
exports.financialSummary = async (req, res) => ok(res, await paymentService.financialSummary());
exports.reconcile = async (req, res) => ok(res, await paymentService.reconcile());
exports.ledgerReport = async (req, res) => ok(res, await paymentService.ledgerReport());
exports.grantWaiver = async (req, res) => ok(res, await paymentService.grantWaiver(req.params.id, req.body.reason, req.user.id));
exports.manualRefund = async (req, res) => ok(res, await paymentService.manualRefund(req.params.id, req.body.reason));
exports.retryRefund = async (req, res) => ok(res, await paymentService.retryRefund(req.params.id));
