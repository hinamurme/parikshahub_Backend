const router = require("express").Router();
const resultController = require("../controllers/resultController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireCandidate } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams, pagination } = require("../../../utils/validation");
const schemas = require("../validators/resultValidators");

const officer = requirePermission("result:manage");

router.use(authenticate);

router.get("/me", requireCandidate, validate({ query: schemas.myResultQuery }), resultController.getMyResult);

router.get("/exams/:examId/raw-marks", officer, validate({ params: schemas.examParams, query: pagination }), resultController.rawMarks);
router.get("/exams/:examId/shift-statistics", officer, validate({ params: schemas.examParams }), resultController.shiftStatistics);
router.post("/exams/:examId/revisions", officer, validate({ params: schemas.examParams, body: schemas.createRevision }), resultController.createRevision);

router.get("/revisions", officer, validate({ query: schemas.revisionQuery }), resultController.listRevisions);
router.get("/revisions/:id", officer, validate({ params: idParams }), resultController.getRevision);
router.get("/revisions/:id/ranks", officer, validate({ params: idParams, query: schemas.rankQuery }), resultController.listRanks);
router.get("/revisions/:id/readiness", officer, validate({ params: idParams }), resultController.getReadiness);
router.post("/revisions/:id/rebuild", officer, validate({ params: idParams }), resultController.rebuildRevision);
router.post("/revisions/:id/schedule", requirePermission("result:publish"), validate({ params: idParams, body: schemas.schedule }), resultController.scheduleRelease);

module.exports = router;
