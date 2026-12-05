const hubService = require("../services/hubService");
const batchService = require("../services/batchService");
const sheetService = require("../services/sheetService");
const attendanceService = require("../services/attendanceService");
const { ok, created } = require("../../../utils/respond");

// A hub key restricts access to that hub's own batches.
const hubScope = (req) => req.hub?.id;

exports.registerHub = async (req, res) => created(res, await hubService.registerHub(req.body));
exports.listHubs = async (req, res) => ok(res, await hubService.listHubs());

exports.createBatch = async (req, res) => {
  const { hubId, ...input } = req.body;
  const { batch, duplicate } = await batchService.createBatch(batchService.resolveHubId(req, hubId), input);
  res.status(duplicate ? 200 : 201).json({ success: true, data: { ...batch, duplicate } });
};

exports.getBatch = async (req, res) => ok(res, await batchService.getUploadStatus(req.params.id, hubScope(req)));
exports.listBatches = async (req, res) => ok(res, await batchService.listBatches(req.validatedQuery));

exports.uploadSheet = async (req, res) => {
  const result = await batchService.uploadSheet(req.params.id, hubScope(req), req.params.sequence, req.body, req.file);
  res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
};

exports.completeBatch = async (req, res) => ok(res, await batchService.completeBatch(req.params.id, hubScope(req)));
exports.getSheet = async (req, res) => ok(res, await sheetService.getSheet(req.params.id));
exports.listReviews = async (req, res) => ok(res, await sheetService.listReviews(req.validatedQuery));
exports.resolveReview = async (req, res) => ok(res, await sheetService.resolveReview(req.params.id, req.body, req.user.id));
exports.markAttendance = async (req, res) => ok(res, await attendanceService.markAttendance(req.user, req.body));
exports.attendanceSummary = async (req, res) =>
  ok(res, await attendanceService.attendanceSummary(req.validatedQuery.examId, req.validatedQuery.shiftId, req.user));
