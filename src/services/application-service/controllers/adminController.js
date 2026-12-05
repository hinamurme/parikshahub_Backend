const { ok, created } = require("../../../utils/respond");
const adminService = require("../services/adminService");
const authService = require("../services/authService");

exports.roles = async (req, res) => ok(res, await adminService.listRoles());
exports.createRole = async (req, res) => created(res, await adminService.createRole(req.body));
exports.updateRole = async (req, res) => ok(res, await adminService.updateRole(req.params.id, req.body));
exports.deleteRole = async (req, res) => ok(res, await adminService.deleteRole(req.params.id));
exports.permissions = async (req, res) => ok(res, await adminService.listPermissions());
exports.createPermission = async (req, res) => created(res, await adminService.createPermission(req.body));
exports.updatePermission = async (req, res) => ok(res, await adminService.updatePermission(req.params.id, req.body));
exports.deletePermission = async (req, res) => ok(res, await adminService.deletePermission(req.params.id));
exports.users = async (req, res) => ok(res, await adminService.listUsers(req.validatedQuery));
exports.createUser = async (req, res) => created(res, await authService.createStaffUser(req.body, req.user.id));
exports.updateUser = async (req, res) => ok(res, await adminService.updateUser(req.params.id, req.user.id, req.body));
exports.assignRoles = async (req, res) => ok(res, await adminService.assignUserRoles(req.params.id, req.user.id, req.body.roles));
exports.resetPassword = async (req, res) => ok(res, await adminService.resetUserPassword(req.params.id, req.user.id, req.body.password));
exports.audit = async (req, res) => ok(res, await adminService.listAudit(req.validatedQuery));
