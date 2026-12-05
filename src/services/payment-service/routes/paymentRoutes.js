const router = require("express").Router();
const paymentController = require("../controllers/paymentController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireCandidate } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/paymentValidators");

// Public, signature-verified gateway callback.
router.post("/callbacks/gateway", validate({ body: schemas.gatewayCallback }), paymentController.gatewayCallback);

router.use(authenticate);
const finance = requirePermission("payment:manage");
// Candidates: own payments only (checked in the service); finance: all.
const ownerOrFinance = requirePermission("candidate:self", "payment:manage");

router.get("/me", requireCandidate, paymentController.getMyPayments);
router.get("/reports/summary", finance, paymentController.financialSummary);
router.get("/reports", finance, paymentController.financialSummary);
router.get("/attempts", finance, validate({ query: schemas.attemptListQuery }), paymentController.listAttempts);
router.get("/callbacks", finance, validate({ query: schemas.callbackListQuery }), paymentController.listCallbacks);
router.get("/audit", finance, validate({ query: schemas.auditListQuery }), paymentController.listPaymentAudit);
router.get("/refunds", finance, validate({ query: schemas.refundListQuery }), paymentController.listRefunds);
router.post("/refunds/:id/retry", finance, validate({ params: idParams }), paymentController.retryRefund);
router.get("/reports/ledger", finance, paymentController.ledgerReport);
router.post("/reconcile", finance, paymentController.reconcile);
router.get("/", finance, validate({ query: schemas.listQuery }), paymentController.listPayments);

router.post("/:id/attempts", requireCandidate, validate({ params: idParams }), paymentController.initiatePayment);
router.get("/:id/receipt", requireCandidate, validate({ params: idParams }), paymentController.getReceipt);
router.get("/:id/status", ownerOrFinance, validate({ params: idParams }), paymentController.getStatus);
router.get("/:id", ownerOrFinance, validate({ params: idParams }), paymentController.getPayment);
router.post("/:id/waiver", finance, validate({ params: idParams, body: schemas.waiver }), paymentController.grantWaiver);
router.post("/:id/refunds", finance, validate({ params: idParams, body: schemas.refund }), paymentController.manualRefund);

module.exports = router;
