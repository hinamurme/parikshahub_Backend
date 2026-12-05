const { z, id, pagination } = require("../../../utils/validation");

exports.verifyQuery = z.object({ token: z.string().min(10).max(1000) });
exports.reason = z.object({ reason: z.string().trim().min(5).max(300) });
exports.cardParams = z.object({ id });
exports.listQuery = pagination.extend({ examId: id.optional(), status: z.enum(["ACTIVE", "INVALIDATED"]).optional() });
