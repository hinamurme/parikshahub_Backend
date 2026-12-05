const { z, id, pagination } = require("../../../utils/validation");

const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "Use 2-20 letters, digits or dashes");

exports.createExam = z.object({
  code,
  name: z.string().trim().min(3).max(200),
  totalQuestions: z.number().int().min(1).max(500),
  allocationSeed: z.number().int().min(0).optional(),
});

exports.updateExam = z
  .object({
    name: z.string().trim().min(3).max(200),
    status: z.enum(["DRAFT", "OPEN", "CLOSED", "ALLOCATED"]),
    allocationSeed: z.number().int().min(0),
  })
  .partial();

exports.createShift = z
  .object({ code, startsAt: z.iso.datetime({ offset: true }), endsAt: z.iso.datetime({ offset: true }) })
  .refine((s) => new Date(s.endsAt) > new Date(s.startsAt), "endsAt must be after startsAt")
  .transform((s) => ({ ...s, startsAt: new Date(s.startsAt), endsAt: new Date(s.endsAt) }));

exports.createDistrict = z.object({ code, name: z.string().trim().min(2).max(100), state: z.string().trim().min(2).max(100) });

exports.createCentre = z.object({
  code,
  name: z.string().trim().min(3).max(200),
  address: z.string().trim().min(5).max(500),
  districtCode: code,
});

exports.centreQuery = z.object({ districtCode: code.optional(), status: z.enum(["ACTIVE", "CANCELLED"]).optional() });

exports.capacity = z
  .object({ shiftId: id, totalSeats: z.number().int().min(0).max(10000), groundFloorSeats: z.number().int().min(0) })
  .refine((c) => c.groundFloorSeats <= c.totalSeats, "groundFloorSeats cannot exceed totalSeats");

exports.cancelCentre = z.object({ reason: z.string().trim().min(5).max(300) });

exports.runAllocation = z.object({ seed: z.number().int().min(0).optional() });

exports.allocationQuery = pagination.extend({
  status: z.enum(["AWAITING_PAYMENT", "ELIGIBLE", "ALLOCATED", "UNALLOCATED", "NEEDS_REALLOCATION"]).optional(),
});

exports.seatingQuery = z.object({ shiftId: id });

exports.scribeQuery = z.object({ status: z.enum(["REQUESTED", "APPROVED", "REJECTED"]).optional() });

exports.reviewScribe = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
  scribeName: z.string().trim().min(2).max(100).optional(),
  scribeQualification: z.string().trim().max(200).optional(),
  extraTimeMinutes: z.number().int().min(0).max(120).optional(),
});
