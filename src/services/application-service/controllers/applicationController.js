const applicationService = require("../services/applicationService");
const { ok, created } = require("../../../utils/respond");

exports.createApplication = async (req, res) =>
  created(
    res,
    await applicationService.createApplication(req.user.candidateId, req.body),
  );

exports.updatePreferences = async (req, res) =>
  ok(
    res,
    await applicationService.updatePreferences(
      req.user.candidateId,
      req.params.id,
      req.body.preferences,
    ),
  );

exports.submitApplication = async (req, res) =>
  ok(
    res,
    await applicationService.submitApplication(
      req.user.candidateId,
      req.params.id,
    ),
  );

exports.getMyApplications = async (req, res) =>
  ok(res, await applicationService.listMyApplications(req.user.candidateId));

exports.getApplication = async (req, res) =>
  ok(res, await applicationService.getApplication(req.user, req.params.id));

exports.getApplicationStatus = async (req, res) => {
  const { id, applicationNumber, status, submittedAt, updatedAt } =
    await applicationService.getApplication(req.user, req.params.id);
  ok(res, { id, applicationNumber, status, submittedAt, updatedAt });
};

exports.listApplications = async (req, res) =>
  ok(res, await applicationService.listApplications(req.validatedQuery));
