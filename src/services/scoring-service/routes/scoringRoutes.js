const router = require("express").Router();
const scoringController = require("../controllers/scoringController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireCandidate } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/scoringValidators");

const keys = requirePermission("answerkey:manage");
const review = requirePermission("objection:review");

router.use(authenticate);

// Answer keys (candidates see published versions, evaluators also drafts)
router.post("/answer-keys", keys, validate({ body: schemas.createVersion }), scoringController.createVersion);
// Published keys: candidates (to raise objections) and the staff who work with keys or results.
const readKeys = requirePermission("candidate:self", "answerkey:manage", "objection:review", "result:manage");
router.get("/answer-keys", readKeys, validate({ query: schemas.versionQuery }), scoringController.listVersions);
router.get("/answer-keys/:id", readKeys, validate({ params: idParams }), scoringController.getVersion);

// Objections
router.post("/objections", requireCandidate, validate({ body: schemas.objection }), scoringController.fileObjection);
router.get("/objections/me", requireCandidate, scoringController.myObjections);
router.get("/objections", review, validate({ query: schemas.objectionQuery }), scoringController.listObjections);
router.post("/objections/:id/review", review, validate({ params: idParams, body: schemas.review }), scoringController.reviewObjection);

// Scoring jobs and scores
router.post("/jobs", keys, validate({ body: schemas.rescore }), scoringController.requestRescore);
router.get("/jobs", keys, validate({ query: schemas.jobQuery }), scoringController.listJobs);
router.get("/scores", keys, validate({ query: schemas.scoreQuery }), scoringController.listScores);
router.get("/scores/sheets/:answerSheetId", keys, validate({ params: schemas.sheetParams }), scoringController.scoreHistory);

module.exports = router;
