const router = require("express").Router();
const adminController = require("../controllers/adminController");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { requirePermission, requireRole } = require("../../../middlewares/roleMiddleware");
const { validate } = require("../../../middlewares/validateMiddleware");
const schemas = require("../validators/adminValidators");

router.use(authenticate, requireRole("SUPER_ADMIN"));
const superAdminPermission = requirePermission("platform:admin");

router.get("/roles", superAdminPermission, adminController.roles);
router.post("/roles", superAdminPermission, validate({ body: schemas.createRole }), adminController.createRole);
router.patch("/roles/:id", superAdminPermission, validate({ params: schemas.roleId, body: schemas.updateRole }), adminController.updateRole);
router.delete("/roles/:id", superAdminPermission, validate({ params: schemas.roleId }), adminController.deleteRole);

router.get("/permissions", superAdminPermission, adminController.permissions);
router.post("/permissions", superAdminPermission, validate({ body: schemas.createPermission }), adminController.createPermission);
router.patch("/permissions/:id", superAdminPermission, validate({ params: schemas.permissionId, body: schemas.updatePermission }), adminController.updatePermission);
router.delete("/permissions/:id", superAdminPermission, validate({ params: schemas.permissionId }), adminController.deletePermission);

router.get("/users", superAdminPermission, validate({ query: schemas.listUsers }), adminController.users);
router.post("/users", superAdminPermission, validate({ body: schemas.createUser }), adminController.createUser);
router.patch("/users/:id", superAdminPermission, validate({ params: schemas.userId, body: schemas.updateUser }), adminController.updateUser);
router.put("/users/:id/roles", superAdminPermission, validate({ params: schemas.userId, body: schemas.assignRoles }), adminController.assignRoles);
router.post("/users/:id/reset-password", superAdminPermission, validate({ params: schemas.userId, body: schemas.resetPassword }), adminController.resetPassword);

router.get("/audit", superAdminPermission, validate({ query: schemas.auditQuery }), adminController.audit);
router.get("/users/:id/audit", superAdminPermission, validate({ params: schemas.userId }), (req, res) => {
  req.validatedQuery = { userId: req.params.id };
  return adminController.audit(req, res);
});

module.exports = router;
