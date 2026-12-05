const allocationService = require("../services/allocationService");
const { ok } = require("../../../utils/respond");

exports.runAllocation = async (req, res) => {
  await allocationService.assertCanAllocate(req.params.id);
  ok(res, await allocationService.runAllocation(req.params.id, { seed: req.body.seed }));
};
exports.getSummary = async (req, res) => ok(res, await allocationService.getSummary(req.params.id));
exports.listAllocations = async (req, res) => ok(res, await allocationService.listAllocations(req.params.id, req.validatedQuery));
