const { z, id, pagination } = require("../../../utils/validation");

exports.examParams = z.object({ examId: id });
exports.createRevision = z.object({ reason: z.string().trim().min(5).max(300) });
exports.schedule = z.object({ releaseAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)) });
exports.myResultQuery = z.object({ examId: id });
exports.rankQuery = pagination.extend({ category: z.enum(["UR", "OBC", "SC", "ST", "EWS"]).optional() });
exports.revisionQuery = z.object({ examId: id });
