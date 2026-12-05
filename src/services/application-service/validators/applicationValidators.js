const { z, id, pagination } = require("../../../utils/validation");

const preferences = z
  .array(z.string().trim().toUpperCase().min(2).max(10))
  .length(3, "Exactly three district preferences are required")
  .refine((codes) => new Set(codes).size === 3, "District preferences must be different");

exports.create = z.object({
  examId: id,
  preferences,
  needsScribe: z.boolean().default(false),
  needsGroundFloor: z.boolean().default(false),
});

exports.preferences = z.object({ preferences });

exports.listQuery = pagination.extend({
  examId: id.optional(),
  status: z.enum(["DRAFT", "SUBMITTED", "PAID", "FEE_WAIVED", "SEAT_ALLOCATED", "ADMIT_CARD_ISSUED", "WITHDRAWN"]).optional(),
});
