const router = require("express").Router();
const scanningController = require("../controllers/scanningController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { upload } = require("../../../middlewares/uploadMiddleware");
const { authenticateHubOrOperator } = require("../services/hubService");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/scanningValidators");

const operator = [authenticate, requirePermission("scanning:operate")];

// Hub machines (X-Hub-Key) or scanning operators (JWT)
router.post("/batches", authenticateHubOrOperator, validate({ body: schemas.createBatch }), scanningController.createBatch);
router.get("/batches/:id", authenticateHubOrOperator, validate({ params: idParams }), scanningController.getBatch);
router.put(
  "/batches/:id/sheets/:sequence",
  authenticateHubOrOperator,
  validate({ params: schemas.sheetParams }),
  upload("sheetImage", "image", { allowCorrupt: true }),
  validate({ body: schemas.sheetFields }),
  scanningController.uploadSheet,
);
router.post("/batches/:id/complete", authenticateHubOrOperator, validate({ params: idParams }), scanningController.completeBatch);

// Operators
router.post("/hubs", authenticate, requirePermission("hub:manage"), validate({ body: schemas.registerHub }), scanningController.registerHub);
router.get("/hubs", ...operator, scanningController.listHubs);
router.get("/batches", ...operator, validate({ query: schemas.batchQuery }), scanningController.listBatches);
router.get("/sheets/:id", ...operator, validate({ params: idParams }), scanningController.getSheet);
router.get("/reviews", ...operator, validate({ query: schemas.reviewQuery }), scanningController.listReviews);
router.post("/reviews/:id/resolve", ...operator, validate({ params: idParams, body: schemas.resolveReview }), scanningController.resolveReview);

// Centre managers
router.post("/attendance", authenticate, requirePermission("attendance:mark"), validate({ body: schemas.attendance }), scanningController.markAttendance);
router.get(
  "/attendance/summary",
  authenticate,
  requirePermission("attendance:read"),
  validate({ query: schemas.attendanceQuery }),
  scanningController.attendanceSummary,
);

module.exports = router;
