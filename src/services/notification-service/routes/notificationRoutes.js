const router = require("express").Router();
const notificationController = require("../controllers/notificationController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireCandidate } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/notificationValidators");

// Signed delivery receipts from the SMS / WhatsApp vendors.
router.post("/delivery-receipts", validate({ body: schemas.receipt }), notificationController.deliveryReceipt);

router.use(authenticate);
const officer = requirePermission("notification:manage");

router.get("/me", requireCandidate, notificationController.listMine);
router.get("/templates", officer, notificationController.listTemplates);
router.post("/templates", officer, validate({ body: schemas.createTemplate }), notificationController.createTemplate);
router.patch("/templates/:code", officer, validate({ params: schemas.templateParams, body: schemas.updateTemplate }), notificationController.updateTemplate);
router.post("/campaigns", officer, validate({ body: schemas.campaign }), notificationController.createCampaign);
router.get("/campaigns/:name/stats", officer, validate({ params: schemas.campaignParams }), notificationController.campaignStats);
router.get("/failed", officer, validate({ query: schemas.listQuery }), notificationController.listFailed);
router.post("/failed/retry", officer, notificationController.retryAll);
router.post("/:id/retry", officer, validate({ params: idParams }), notificationController.retryOne);
router.get("/", officer, validate({ query: schemas.listQuery }), notificationController.list);

module.exports = router;
