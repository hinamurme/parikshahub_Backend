const resultService = require("../services/resultService");
const { ok, created } = require("../../../utils/respond");

exports.getMyResult = async (req, res) => ok(res, await resultService.getMyResult(req.user.candidateId, req.validatedQuery.examId));
exports.createRevision = async (req, res) => created(res, await resultService.createRevision(req.params.examId, req.body.reason, req.user.id));
exports.listRevisions = async (req, res) => ok(res, await resultService.listRevisions(req.validatedQuery.examId));
exports.getRevision = async (req, res) => ok(res, await resultService.getRevision(req.params.id));
exports.listRanks = async (req, res) => ok(res, await resultService.listRanks(req.params.id, req.validatedQuery));
exports.scheduleRelease = async (req, res) => ok(res, await resultService.scheduleRelease(req.params.id, req.body.releaseAt));
exports.rawMarks = async (req, res) => ok(res, await resultService.rawMarks(req.params.examId, req.validatedQuery));
exports.shiftStatistics = async (req, res) => ok(res, await resultService.shiftStatistics(req.params.examId));
exports.getReadiness = async (req, res) => ok(res, await resultService.getReadiness(req.params.id));
exports.rebuildRevision = async (req, res) => ok(res, await resultService.rebuildRevision(req.params.id));
