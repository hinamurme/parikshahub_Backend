const examService = require("../services/examService");
const { ok, created } = require("../../../utils/respond");

exports.listExams = async (req, res) => ok(res, await examService.listExams());
exports.getExam = async (req, res) => ok(res, await examService.getExam(req.params.id));
exports.createExam = async (req, res) => created(res, await examService.createExam(req.body));
exports.updateExam = async (req, res) => ok(res, await examService.updateExam(req.params.id, req.body));
exports.addShift = async (req, res) => created(res, await examService.addShift(req.params.id, req.body));
exports.listScribes = async (req, res) => ok(res, await examService.listScribeRequests(req.params.id, req.validatedQuery.status));
exports.reviewScribe = async (req, res) => ok(res, await examService.reviewScribe(req.params.id, req.body, req.user.id));
