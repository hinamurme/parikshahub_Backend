const router = require("express").Router();
const examController = require("../controllers/examController");
const allocationController = require("../controllers/allocationController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/examValidators");

const manage = requirePermission("exam:manage");
const allocate = requirePermission("allocation:run");

// Public: candidates need the exam list to apply.
router.get("/", examController.listExams);
router.get("/:id", validate({ params: idParams }), examController.getExam);

router.use(authenticate);
router.post("/", manage, validate({ body: schemas.createExam }), examController.createExam);
router.patch("/:id", manage, validate({ params: idParams, body: schemas.updateExam }), examController.updateExam);
router.post("/:id/shifts", manage, validate({ params: idParams, body: schemas.createShift }), examController.addShift);
router.get("/:id/scribes", allocate, validate({ params: idParams, query: schemas.scribeQuery }), examController.listScribes);

router.post("/:id/allocations/run", allocate, validate({ params: idParams, body: schemas.runAllocation }), allocationController.runAllocation);
router.get("/:id/allocations/summary", allocate, validate({ params: idParams }), allocationController.getSummary);
router.get("/:id/allocations", allocate, validate({ params: idParams, query: schemas.allocationQuery }), allocationController.listAllocations);

module.exports = router;
