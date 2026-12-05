const authService = require("../services/authService");
const { ok, created } = require("../../../utils/respond");

exports.register = async (req, res) =>
  created(res, await authService.registerCandidate(req.body));
exports.login = async (req, res) => ok(res, await authService.login(req.body));
exports.me = async (req, res) => ok(res, await authService.getMe(req.user.id));
exports.switchRole = async (req, res) => ok(res, await authService.switchRole(req.user.id, req.body.roleCode));
exports.requestOtp = async (req, res) =>
  ok(res, await authService.requestOtp(req.body));
exports.verifyOtp = async (req, res) =>
  ok(res, await authService.verifyPhone(req.body));
exports.resetPassword = async (req, res) =>
  ok(res, await authService.resetPassword(req.body));
exports.createStaff = async (req, res) =>
  created(res, await authService.createStaffUser(req.body, req.user.id));
