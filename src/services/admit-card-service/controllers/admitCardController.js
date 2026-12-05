const admitCardService = require("../services/admitCardService");
const { ok } = require("../../../utils/respond");

exports.getMyCards = async (req, res) =>
  ok(res, await admitCardService.getMyCards(req.user.candidateId));

exports.downloadMyCard = async (req, res) => {
  const file = await admitCardService.getMyCardPdf(
    req.user.candidateId,
    req.params.id,
  );
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${file.fileName}"`,
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.send(file.buffer);
};

exports.verify = async (req, res) =>
  ok(res, await admitCardService.verify(req.validatedQuery.token, req.user.id));
exports.regenerate = async (req, res) =>
  ok(res, await admitCardService.regenerate(req.params.id, req.body.reason));
exports.invalidate = async (req, res) =>
  ok(res, await admitCardService.invalidate(req.params.id, req.body.reason));
exports.listCards = async (req, res) =>
  ok(res, await admitCardService.listCards(req.validatedQuery));
exports.jobSummary = async (req, res) =>
  ok(res, await admitCardService.jobSummary());
exports.retryFailed = async (req, res) =>
  ok(res, await admitCardService.retryFailed());
