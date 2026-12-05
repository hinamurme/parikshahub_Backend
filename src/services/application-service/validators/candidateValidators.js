const { z, pagination } = require("../../../utils/validation");

exports.updateProfile = z
  .object({
    fatherName: z.string().trim().min(2).max(100),
    email: z.email(),
    disabilityType: z.string().trim().max(100),
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, "Provide at least one field to update");

exports.address = z.object({
  line1: z.string().trim().min(3).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(2).max(100),
  districtCode: z.string().trim().toUpperCase().min(2).max(10),
  state: z.string().trim().min(2).max(100),
  pincode: z.string().regex(/^\d{6}$/, "Pincode must be 6 digits"),
});

exports.documentTypeParams = z.object({
  type: z.enum(["ID_PROOF", "EDUCATION_CERTIFICATE", "CATEGORY_CERTIFICATE", "DISABILITY_CERTIFICATE", "SIGNATURE"]),
});

exports.listQuery = pagination.extend({ search: z.string().trim().max(100).optional() });
