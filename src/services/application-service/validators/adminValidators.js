const { z, phone } = require("../../../utils/validation");

const id = z.coerce.number().int().positive();
const roleCode = z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,49}$/);
const permissionCode = z.string().trim().regex(/^[a-z][a-z0-9_.:-]{1,79}$/);
const password = z.string().min(8).max(72).regex(/[A-Z]/).regex(/\d/);

exports.roleId = z.object({ id });
exports.permissionId = z.object({ id });
exports.userId = z.object({ id: z.uuid() });
exports.listUsers = z.object({ search: z.string().trim().max(100).optional(), role: roleCode.optional(), status: z.enum(["active", "inactive"]).optional() });
exports.createRole = z.object({
  code: roleCode,
  name: z.string().trim().min(2).max(80),
  panelName: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).optional(),
  permissions: z.array(permissionCode).default([]),
});
exports.updateRole = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  panelName: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(500).optional(),
  isActive: z.boolean().optional(),
  permissions: z.array(permissionCode).optional(),
}).refine((data) => Object.keys(data).length > 0, "Provide at least one field to update");
exports.createPermission = z.object({ code: permissionCode, module: z.string().trim().min(2).max(50), description: z.string().trim().min(2).max(300) });
exports.updatePermission = z.object({ module: z.string().trim().min(2).max(50).optional(), description: z.string().trim().min(2).max(300).optional() }).refine((data) => Object.keys(data).length > 0);
exports.createUser = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone,
  email: z.email(),
  password,
  roles: z.array(roleCode).min(1),
  scopeId: z.string().trim().min(1).max(120).optional(),
});
exports.updateUser = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: phone.optional(),
  email: z.email().optional(),
  isActive: z.boolean().optional(),
}).refine((data) => Object.keys(data).length > 0);
exports.assignRoles = z.object({ roles: z.array(z.object({ code: roleCode, scopeId: z.string().trim().min(1).max(120).optional() })) });
exports.resetPassword = z.object({ password: password.optional() });
exports.auditQuery = z.object({ search: z.string().trim().max(100).optional() });
