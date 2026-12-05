const router = require("express").Router();
const applicationController = require("../controllers/applicationController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireCandidate } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/applicationValidators");

router.use(authenticate);

router.post("/", requireCandidate, validate({ body: schemas.create }), applicationController.createApplication);
router.get("/me", requireCandidate, applicationController.getMyApplications);
router.put("/:id/preferences", requireCandidate, validate({ params: idParams, body: schemas.preferences }), applicationController.updatePreferences);
router.post("/:id/submit", requireCandidate, validate({ params: idParams }), applicationController.submitApplication);
router.get("/:id/status", requirePermission("candidate:self", "application:read"), validate({ params: idParams }), applicationController.getApplicationStatus);
router.get("/:id", requirePermission("candidate:self", "application:read"), validate({ params: idParams }), applicationController.getApplication);
router.get("/", requirePermission("application:read"), validate({ query: schemas.listQuery }), applicationController.listApplications);

module.exports = router;
