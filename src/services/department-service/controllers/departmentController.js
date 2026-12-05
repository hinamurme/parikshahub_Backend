const departmentService = require("../services/departmentService");
const { ok, created } = require("../../../utils/respond");
const { forbidden } = require("../../../utils/AppError");

exports.register = async (req, res) => created(res, await departmentService.registerDepartment(req.body));
exports.list = async (req, res) => ok(res, await departmentService.listDepartments());

// Department officers: their department comes from the token.
exports.getMine = async (req, res) => {
  const departmentId = req.user.scopes.DEPARTMENT_OFFICER;
  if (!departmentId) throw forbidden("No department linked to this account");
  ok(res, await departmentService.getDepartment(req.user, departmentId));
};

exports.get = async (req, res) => ok(res, await departmentService.getDepartment(req.user, req.params.id));
exports.update = async (req, res) => ok(res, await departmentService.updateDepartment(req.user, req.params.id, req.body));
exports.addWebhook = async (req, res) => created(res, await departmentService.addWebhook(req.user, req.params.id, req.body.url));
exports.createPost = async (req, res) => created(res, await departmentService.createPost(req.user, req.params.id, req.body));
exports.listPosts = async (req, res) => ok(res, await departmentService.listPosts(req.user, req.params.id));
exports.updatePost = async (req, res) => ok(res, await departmentService.updatePost(req.user, req.params.postId, req.body));
exports.listSelections = async (req, res) =>
  ok(res, await departmentService.listSelections(req.user, req.params.id, req.validatedQuery.revision));
exports.listDeliveries = async (req, res) => ok(res, await departmentService.listDeliveries(req.user, req.params.id));
exports.retryDelivery = async (req, res) => ok(res, await departmentService.retryDelivery(req.user, req.params.id));
