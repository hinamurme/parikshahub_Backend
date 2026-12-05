const router = require("express").Router();
const centreController = require("../controllers/centreController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const schemas = require("../validators/examValidators");

router.get("/", centreController.listDistricts); // public (preference picker)
router.post("/", authenticate, requirePermission("exam:manage"), validate({ body: schemas.createDistrict }), centreController.createDistrict);

module.exports = router;
