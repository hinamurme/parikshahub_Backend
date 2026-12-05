const candidateService = require("../services/candidateService");
const { ok, created } = require("../../../utils/respond");

exports.getMyProfile = async (req, res) =>
  ok(res, await candidateService.getProfile(req.user.candidateId));
exports.updateMyProfile = async (req, res) =>
  ok(res, await candidateService.updateProfile(req.user.candidateId, req.body));
exports.saveMyAddress = async (req, res) =>
  ok(res, await candidateService.saveAddress(req.user.candidateId, req.body));
exports.uploadPhoto = async (req, res) =>
  created(
    res,
    await candidateService.uploadPhoto(req.user.candidateId, req.file),
  );
exports.getHistory = async (req, res) =>
  ok(res, await candidateService.getHistory(req.user.candidateId));
exports.listCandidates = async (req, res) =>
  ok(res, await candidateService.listCandidates(req.validatedQuery));
exports.getCandidateById = async (req, res) =>
  ok(res, await candidateService.getProfile(req.params.id));

exports.uploadDocument = async (req, res) =>
  created(
    res,
    await candidateService.uploadDocument(
      req.user.candidateId,
      req.params.type,
      req.file,
    ),
  );

// Streams a private document back to its owner only (never a public URL).
exports.downloadDocument = async (req, res) => {
  const file = await candidateService.getDocumentFile(
    req.user.candidateId,
    req.params.type,
  );
  res.setHeader("Content-Type", file.mimeType);
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${file.fileName}"`,
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.send(file.buffer);
};
