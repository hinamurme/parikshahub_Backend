const router = require("express").Router();
const examController = require("../controllers/examController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/examValidators");

router.patch(
  "/:id",
  authenticate,
  requirePermission("allocation:run"),
  validate({ params: idParams, body: schemas.reviewScribe }),
  examController.reviewScribe,
);

module.exports = router;
