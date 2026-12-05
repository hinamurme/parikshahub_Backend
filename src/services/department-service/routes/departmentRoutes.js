const router = require("express").Router();
const departmentController = require("../controllers/departmentController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const { idParams } = require("../../../utils/validation");
const schemas = require("../validators/departmentValidators");

const admin = requirePermission("department:admin");
// Officers pass these checks; the service then enforces "own department only".
const read = requirePermission("department:read");
const manage = requirePermission("department:manage");

router.use(authenticate);

router.post("/", admin, validate({ body: schemas.register }), departmentController.register);
router.get("/", admin, departmentController.list);
router.get("/me", read, departmentController.getMine);
router.patch("/posts/:postId", manage, validate({ params: schemas.postParams, body: schemas.updatePost }), departmentController.updatePost);
router.post("/deliveries/:id/retry", manage, validate({ params: idParams }), departmentController.retryDelivery);
router.get("/:id", read, validate({ params: idParams }), departmentController.get);
router.patch("/:id", manage, validate({ params: idParams, body: schemas.update }), departmentController.update);
router.post("/:id/webhooks", manage, validate({ params: idParams, body: schemas.webhook }), departmentController.addWebhook);
router.post("/:id/posts", manage, validate({ params: idParams, body: schemas.createPost }), departmentController.createPost);
router.get("/:id/posts", read, validate({ params: idParams }), departmentController.listPosts);
router.get("/:id/selections", read, validate({ params: idParams, query: schemas.selectionQuery }), departmentController.listSelections);
router.get("/:id/deliveries", read, validate({ params: idParams }), departmentController.listDeliveries);

module.exports = router;
