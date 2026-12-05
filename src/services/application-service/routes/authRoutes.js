const router = require("express").Router();
const authController = require("../controllers/authController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireRole } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const schemas = require("../validators/authValidators");
const { PERMISSIONS } = require("../../../utils/permissions");

router.post("/register", validate({ body: schemas.register }), authController.register);
router.post("/login", validate({ body: schemas.login }), authController.login);
router.post("/otp/request", validate({ body: schemas.otpRequest }), authController.requestOtp);
router.post("/otp/verify", validate({ body: schemas.otpVerify }), authController.verifyOtp);
router.post("/password/reset", validate({ body: schemas.resetPassword }), authController.resetPassword);
router.get("/me", authenticate, authController.me);
router.post("/active-role", authenticate, requirePermission(...Object.keys(PERMISSIONS)), validate({ body: schemas.switchRole }), authController.switchRole);
router.post("/staff", authenticate, requireRole("SUPER_ADMIN"), requirePermission("platform:admin"), validate({ body: schemas.createStaff }), authController.createStaff);

module.exports = router;
