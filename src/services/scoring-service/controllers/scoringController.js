const answerKeyService = require("../services/answerKeyService");
const objectionService = require("../services/objectionService");
const scoringService = require("../services/scoringService");
const { can } = require("../../../utils/permissions");

// Draft (unpublished) keys only for people who manage keys.
const seesDrafts = (user) => can(user, "answerkey:manage");
const { ok, created } = require("../../../utils/respond");

exports.createVersion = async (req, res) => created(res, await answerKeyService.createVersion(req.body, req.user.id));
exports.listVersions = async (req, res) => ok(res, await answerKeyService.listVersions(req.validatedQuery, seesDrafts(req.user)));
exports.getVersion = async (req, res) => ok(res, await answerKeyService.getVersion(req.params.id, seesDrafts(req.user)));
exports.requestRescore = async (req, res) => created(res, await answerKeyService.requestRescore(req.body));

exports.fileObjection = async (req, res) => created(res, await objectionService.fileObjection(req.user.candidateId, req.body));
exports.myObjections = async (req, res) => ok(res, await objectionService.listMine(req.user.candidateId));
exports.listObjections = async (req, res) => ok(res, await objectionService.listObjections(req.validatedQuery));
exports.reviewObjection = async (req, res) => ok(res, await objectionService.reviewObjection(req.params.id, req.body, req.user.id));

exports.listJobs = async (req, res) => ok(res, await scoringService.listJobs(req.validatedQuery));
exports.listScores = async (req, res) => ok(res, await scoringService.listScores(req.validatedQuery));
exports.scoreHistory = async (req, res) => ok(res, await scoringService.scoreHistory(req.params.answerSheetId));
