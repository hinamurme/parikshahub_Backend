const router = require("express").Router();
const centreController = require("../controllers/centreController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/examValidators");

const manage = requirePermission("exam:manage");
const read = requirePermission("centre:read");

router.use(authenticate);
router.get("/", read, validate({ query: schemas.centreQuery }), centreController.listCentres);
router.post("/", manage, validate({ body: schemas.createCentre }), centreController.createCentre);
router.get("/:id", read, validate({ params: idParams }), centreController.getCentre);
router.put("/:id/capacities", manage, validate({ params: idParams, body: schemas.capacity }), centreController.setCapacity);
router.post("/:id/cancel", requirePermission("allocation:run"), validate({ params: idParams, body: schemas.cancelCentre }), centreController.cancelCentre);
router.get(
  "/:id/seating",
  read,
  validate({ params: idParams, query: schemas.seatingQuery }),
  centreController.getSeating,
);

module.exports = router;
