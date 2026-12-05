const notificationService = require("../services/notificationService");
const templateService = require("../services/templateService");
const deliveryService = require("../services/deliveryService");
const { ok, created } = require("../../../utils/respond");

exports.deliveryReceipt = async (req, res) =>
  ok(res, await deliveryService.handleReceipt(req.rawBody, req.get("x-vendor-signature"), req.body));

exports.listTemplates = async (req, res) => ok(res, await templateService.listTemplates());
exports.createTemplate = async (req, res) => created(res, await templateService.createTemplate(req.body));
exports.updateTemplate = async (req, res) => ok(res, await templateService.updateTemplate(req.params.code, req.body));

exports.createCampaign = async (req, res) => created(res, await notificationService.createCampaign(req.body));
exports.campaignStats = async (req, res) => ok(res, await notificationService.campaignStats(req.params.name));

exports.list = async (req, res) => ok(res, await notificationService.list(req.validatedQuery));
exports.listFailed = async (req, res) => ok(res, await notificationService.list({ ...req.validatedQuery, status: "FAILED" }));
exports.listMine = async (req, res) => ok(res, await notificationService.listMine(req.user.candidateId));
exports.retryOne = async (req, res) => ok(res, await notificationService.retryFailed(req.params.id));
exports.retryAll = async (req, res) => ok(res, await notificationService.retryFailed());
