const centreService = require("../services/centreService");
const { ok, created } = require("../../../utils/respond");

exports.listDistricts = async (req, res) => ok(res, await centreService.listDistricts());
exports.createDistrict = async (req, res) => created(res, await centreService.createDistrict(req.body));
exports.listCentres = async (req, res) => ok(res, await centreService.listCentres(req.validatedQuery));
exports.getCentre = async (req, res) => ok(res, await centreService.getCentre(req.params.id));
exports.createCentre = async (req, res) => created(res, await centreService.createCentre(req.body));
exports.setCapacity = async (req, res) => ok(res, await centreService.setCapacity(req.params.id, req.body));
exports.cancelCentre = async (req, res) => ok(res, await centreService.cancelCentre(req.params.id, req.body.reason));
exports.getSeating = async (req, res) =>
  ok(res, await centreService.getSeating(req.user, req.params.id, req.validatedQuery.shiftId));
