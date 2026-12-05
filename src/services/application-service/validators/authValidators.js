const { z, phone } = require("../../../utils/validation");

const password = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(72)
  .regex(/[A-Z]/, "Password needs an uppercase letter")
  .regex(/\d/, "Password needs a digit");

const otpPurpose = z.enum(["PHONE_VERIFICATION", "PASSWORD_RESET"]);
const otpCode = z.string().regex(/^\d{6}$/, "OTP must be 6 digits");

exports.register = z.object({
  fullName: z.string().trim().min(2).max(100),
  fatherName: z.string().trim().min(2).max(100).optional(),
  phone,
  email: z.email().optional(),
  password,
  dateOfBirth: z.iso.date(),
  gender: z.enum(["MALE", "FEMALE", "OTHER"]),
  category: z.enum(["UR", "OBC", "SC", "ST", "EWS"]),
  isPwd: z.boolean().default(false),
  disabilityType: z.string().trim().max(100).optional(),
});

exports.login = z.object({ login: z.string().trim().min(3), password: z.string().min(1) });
exports.switchRole = z.object({ roleCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,49}$/) });

exports.otpRequest = z.object({ phone, purpose: otpPurpose.default("PHONE_VERIFICATION") });

exports.otpVerify = z.object({ phone, code: otpCode, purpose: otpPurpose.default("PHONE_VERIFICATION") });

exports.resetPassword = z.object({ phone, code: otpCode, newPassword: password });

const staffRoleCode = z.string().regex(/^[A-Z][A-Z0-9_]{1,49}$/);

exports.createStaff = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone,
  email: z.email(),
  password,
  roles: z.array(staffRoleCode).min(1).refine((roles) => new Set(roles).size === roles.length, "Roles must be unique"),
  scopeId: z.string().min(1).optional(), // departmentId / centre code for scoped roles
});
