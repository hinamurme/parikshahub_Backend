const router = require("express").Router();
const candidateController = require("../controllers/candidateController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireCandidate } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { upload } = require("../../../middlewares/uploadMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/candidateValidators");

router.use(authenticate);

router.get("/me", requireCandidate, candidateController.getMyProfile);
router.patch("/me", requireCandidate, validate({ body: schemas.updateProfile }), candidateController.updateMyProfile);
router.put("/me/address", requireCandidate, validate({ body: schemas.address }), candidateController.saveMyAddress);
router.post("/me/photo", requireCandidate, upload("photo", "photo"), candidateController.uploadPhoto);
router.post("/me/documents/:type", requireCandidate, validate({ params: schemas.documentTypeParams }), upload("document", "document"), candidateController.uploadDocument);
router.get("/me/documents/:type", requireCandidate, validate({ params: schemas.documentTypeParams }), candidateController.downloadDocument);
router.get("/me/history", requireCandidate, candidateController.getHistory);

router.get("/", requirePermission("candidate:read"), validate({ query: schemas.listQuery }), candidateController.listCandidates);
router.get("/:id", requirePermission("candidate:read"), validate({ params: idParams }), candidateController.getCandidateById);

module.exports = router;
