const { z, id, pagination } = require("../../../utils/validation");

const rollNumber = z.string().trim().regex(/^[A-Z0-9-]{4,30}$/, "Invalid roll number");

// OMR read-out: { "1": "A", "2": "", "3": "BC" }  ("" = blank, 2+ letters = multiple marks)
const responses = z.record(z.string().regex(/^\d{1,3}$/), z.string().regex(/^[A-D]{0,4}$/));

const parseJson = (value) => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value; // let the schema report the error
  }
};

exports.registerHub = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/),
  name: z.string().trim().min(3).max(100),
  city: z.string().trim().min(2).max(100),
});

exports.createBatch = z.object({
  hubId: id.optional(),
  batchCode: z.string().trim().min(3).max(50),
  examId: id,
  shiftId: id,
  expectedSheets: z.number().int().min(1).max(5000),
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/, "manifestSha256 must be a hex SHA-256"),
});

exports.sheetParams = z.object({ id, sequence: z.coerce.number().int().min(1) });

// multipart fields arrive as strings
exports.sheetFields = z.object({
  rollNumber,
  responses: z.preprocess(parseJson, responses),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

exports.batchQuery = pagination.extend({ examId: id.optional(), status: z.enum(["UPLOADING", "COMPLETED"]).optional() });

exports.reviewQuery = z.object({
  status: z.enum(["OPEN", "APPROVED", "REJECTED"]).optional(),
  reason: z.enum(["CORRUPT_IMAGE", "ATTENDANCE_MISMATCH", "DUPLICATE_ROLL_NUMBER"]).optional(),
});

exports.resolveReview = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  rollNumber: rollNumber.optional(),
  responses: responses.optional(),
  notes: z.string().trim().max(500).optional(),
});

exports.attendance = z.object({
  examId: id,
  shiftId: id,
  centreCode: z.string().trim().toUpperCase().min(2).max(20),
  // recordedAt: when the centre took the attendance (defaults to now).
  records: z
    .array(z.object({ rollNumber, status: z.enum(["PRESENT", "ABSENT"]), recordedAt: z.iso.datetime({ offset: true }).optional() }))
    .min(1)
    .max(2000),
});

exports.attendanceQuery = z.object({ examId: id, shiftId: id });
