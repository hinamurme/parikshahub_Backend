const { z, id, option, pagination } = require("../../../utils/validation");

const question = z
  .object({
    questionNumber: z.number().int().min(1).max(500),
    correctOptions: z.array(option).max(4).default([]),
    isDropped: z.boolean().default(false),
  })
  .refine((q) => q.isDropped || q.correctOptions.length > 0, "A question needs at least one correct option unless dropped");

exports.createVersion = z.object({
  examId: id,
  shiftId: id,
  status: z.enum(["DRAFT", "PROVISIONAL", "FINAL"]),
  reason: z.string().trim().max(300).optional(),
  questions: z.array(question).min(1).max(500),
});

exports.versionQuery = z.object({ examId: id.optional(), shiftId: id.optional() });

exports.objection = z.object({
  answerKeyVersionId: id,
  questionNumber: z.number().int().min(1),
  claimedOptions: z.array(option).min(1).max(4),
  justification: z.string().trim().min(10).max(2000),
});

exports.review = z.object({ decision: z.enum(["UPHELD", "REJECTED"]), remarks: z.string().trim().min(5).max(1000) });

exports.objectionQuery = z.object({
  status: z.enum(["PAYMENT_PENDING", "SUBMITTED", "UPHELD", "REJECTED"]).optional(),
  answerKeyVersionId: id.optional(),
});

exports.rescore = z.object({ examId: id, shiftId: id });

exports.jobQuery = pagination.extend({ examId: id.optional(), status: z.enum(["QUEUED", "RUNNING", "COMPLETED", "FAILED"]).optional() });

exports.scoreQuery = z.object({ examId: id, shiftId: id.optional(), rollNumber: z.string().max(30).optional() });

exports.sheetParams = z.object({ answerSheetId: id });
