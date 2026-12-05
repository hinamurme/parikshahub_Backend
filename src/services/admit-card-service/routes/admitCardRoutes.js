const router = require("express").Router();
const admitCardController = require("../controllers/admitCardController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireCandidate } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const schemas = require("../validators/admitCardValidators");

const manage = requirePermission("admitcard:manage");

router.use(authenticate);
router.get("/me", requireCandidate, admitCardController.getMyCards);
router.get("/me/:id/pdf", requireCandidate, validate({ params: schemas.cardParams }), admitCardController.downloadMyCard);
router.get("/verify", requirePermission("admitcard:verify"), validate({ query: schemas.verifyQuery }), admitCardController.verify);
router.get("/jobs/summary", manage, admitCardController.jobSummary);
router.post("/jobs/retry-failed", manage, admitCardController.retryFailed);
router.get("/", manage, validate({ query: schemas.listQuery }), admitCardController.listCards);
router.post("/:id/regenerate", manage, validate({ params: schemas.cardParams, body: schemas.reason }), admitCardController.regenerate);
router.post("/:id/invalidate", manage, validate({ params: schemas.cardParams, body: schemas.reason }), admitCardController.invalidate);

module.exports = router;
