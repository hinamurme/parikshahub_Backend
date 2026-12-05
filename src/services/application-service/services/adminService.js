const bcrypt = require("bcryptjs");
const { randomBytes } = require("node:crypto");
const prisma = require("../../../config/database");
const { notFound, forbidden, conflict, badRequest } = require("../../../utils/AppError");
const { audit } = require("../../../utils/audit");
const otpService = require("./otpService");

const SYSTEM_ROLES = new Set([
  "SUPER_ADMIN", "CANDIDATE", "EXAM_CONTROLLER", "FINANCE_OFFICER",
  "CENTRE_MANAGER", "SCANNING_OPERATOR", "EVALUATOR", "DEPARTMENT_OFFICER",
  "RESULT_OFFICER", "NOTIFICATION_OFFICER",
]);
const roleInclude = {
  permissions: { include: { permission: true } },
  users: { include: { user: { select: { id: true, fullName: true, email: true, isActive: true } } } },
  _count: { select: { users: true } },
};
const userInclude = {
  roles: {
    include: {
      role: { select: { id: true, code: true, name: true, panelName: true, description: true, isActive: true, permissions: { include: { permission: true } } } },
    },
  },
};

function roleView(role) {
  return {
    id: role.id,
    code: role.code,
    name: role.name,
    panelName: role.panelName,
    description: role.description,
    isActive: role.isActive,
    userCount: role._count?.users ?? role.users?.length ?? 0,
    permissions: role.permissions.map(({ permission }) => permission),
    users: role.users?.map(({ user }) => ({ id: user.id, fullName: user.fullName, email: user.email, isActive: user.isActive })),
  };
}

function userView(user) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    isActive: user.isActive,
    phoneVerified: Boolean(user.phoneVerifiedAt),
    roles: user.roles.map(({ role, scopeId, assignedAt, assignedBy }) => ({
      id: role.id,
      code: role.code,
      name: role.name,
      panelName: role.panelName,
      isActive: role.isActive,
      scopeId,
      assignedAt,
      assignedBy,
      permissions: role.permissions.map(({ permission }) => permission.code),
    })),
    permissions: [...new Set(user.roles.filter(({ role }) => role.isActive).flatMap(({ role }) => role.permissions.map(({ permission }) => permission.code)))].sort(),
  };
}

async function listRoles() {
  const rows = await prisma.role.findMany({ include: roleInclude, orderBy: { name: "asc" } });
  return rows.map(roleView);
}

async function createRole(data) {
  const permissions = data.permissions || [];
  const permissionRows = await prisma.permission.findMany({ where: { code: { in: permissions } } });
  if (permissionRows.length !== permissions.length) throw badRequest("One or more permissions do not exist");
  const role = await prisma.$transaction(async (tx) => {
    const created = await tx.role.create({ data: { code: data.code, name: data.name, panelName: data.panelName, description: data.description || "" } });
    if (permissionRows.length) await tx.rolePermission.createMany({ data: permissionRows.map(({ id: permissionId }) => ({ roleId: created.id, permissionId })) });
    return tx.role.findUnique({ where: { id: created.id }, include: roleInclude });
  });
  await audit({ action: "ROLE_CREATED", entityType: "Role", entityId: String(role.id), details: { code: role.code, permissions } });
  return roleView(role);
}

async function updateRole(id, data) {
  const existing = await prisma.role.findUnique({ where: { id }, include: roleInclude });
  if (!existing) throw notFound("Role");
  if (existing.code === "SUPER_ADMIN" && data.isActive === false) throw conflict("The system Super Admin role cannot be deactivated");
  const permissions = data.permissions;
  if (permissions) {
    const rows = await prisma.permission.findMany({ where: { code: { in: permissions } } });
    if (rows.length !== permissions.length) throw badRequest("One or more permissions do not exist");
  }
  const role = await prisma.$transaction(async (tx) => {
    if (permissions) {
      await tx.rolePermission.deleteMany({ where: { roleId: id } });
      const permissionRows = await tx.permission.findMany({ where: { code: { in: permissions } } });
      await tx.rolePermission.createMany({ data: permissionRows.map(({ id: permissionId }) => ({ roleId: id, permissionId })) });
    }
    if (existing.code === "SUPER_ADMIN" && permissions && (!permissions.includes("platform:admin") || !permissions.some((code) => ["user:manage", "user.manage_roles"].includes(code)))) {
      throw conflict("Super Admin must retain platform and user management permissions");
    }
    return tx.role.update({ where: { id }, data: { name: data.name, panelName: data.panelName, description: data.description, isActive: data.isActive }, include: roleInclude });
  });
  await audit({ action: "ROLE_UPDATED", entityType: "Role", entityId: String(id), details: { before: { name: existing.name, panelName: existing.panelName, isActive: existing.isActive, permissions: existing.permissions.map(({ permission }) => permission.code) }, after: data } });
  return roleView(role);
}

async function deleteRole(id) {
  const role = await prisma.role.findUnique({ where: { id }, include: { _count: { select: { users: true } } } });
  if (!role) throw notFound("Role");
  if (SYSTEM_ROLES.has(role.code)) throw forbidden("System roles cannot be deleted");
  if (role._count.users > 0) throw conflict("A role assigned to users cannot be deleted");
  await prisma.role.delete({ where: { id } });
  await audit({ action: "ROLE_DELETED", entityType: "Role", entityId: String(id), details: { code: role.code } });
  return { deleted: true };
}

async function listPermissions() {
  return prisma.permission.findMany({ include: { _count: { select: { roles: true } } }, orderBy: [{ module: "asc" }, { code: "asc" }] });
}

async function createPermission(data) {
  const permission = await prisma.permission.create({ data: { code: data.code, description: data.description, module: data.module } });
  await audit({ action: "PERMISSION_CREATED", entityType: "Permission", entityId: String(permission.id), details: { code: data.code, module: data.module } });
  return permission;
}

async function updatePermission(id, data) {
  const existing = await prisma.permission.findUnique({ where: { id } });
  if (!existing) throw notFound("Permission");
  const permission = await prisma.permission.update({ where: { id }, data: { description: data.description, module: data.module } });
  await audit({ action: "PERMISSION_UPDATED", entityType: "Permission", entityId: String(id), details: { before: { description: existing.description, module: existing.module }, after: data } });
  return permission;
}

async function deletePermission(id) {
  const permission = await prisma.permission.findUnique({ where: { id }, include: { _count: { select: { roles: true } } } });
  if (!permission) throw notFound("Permission");
  if (permission._count.roles) throw conflict("Remove this permission from assigned roles before deleting it");
  await prisma.permission.delete({ where: { id } });
  await audit({ action: "PERMISSION_DELETED", entityType: "Permission", entityId: String(id), details: { code: permission.code } });
  return { deleted: true };
}

async function listUsers({ search, role, status }) {
  const where = {
    ...(search ? { OR: [{ fullName: { contains: search, mode: "insensitive" } }, { email: { contains: search, mode: "insensitive" } }, { phone: { contains: search } }] } : {}),
    ...(role ? { roles: { some: { role: { code: role } } } } : {}),
    ...(status === "active" ? { isActive: true } : status === "inactive" ? { isActive: false } : {}),
  };
  const rows = await prisma.user.findMany({ where, include: userInclude, orderBy: { createdAt: "desc" }, take: 200 });
  return rows.map(userView);
}

async function updateUser(id, actorId, data) {
  if (id === actorId && data.isActive === false) throw forbidden("You cannot deactivate your own account");
  const existing = await prisma.user.findUnique({ where: { id }, include: userInclude });
  if (!existing) throw notFound("User");
  if (data.isActive === false && existing.roles.some(({ role }) => role.code === "SUPER_ADMIN")) {
    const remaining = await prisma.user.count({ where: { id: { not: id }, isActive: true, roles: { some: { role: { code: "SUPER_ADMIN", isActive: true } } } } });
    if (!remaining) throw conflict("The last active Super Admin account cannot be deactivated");
  }
  const updated = await prisma.user.update({ where: { id }, data: { fullName: data.fullName, email: data.email, phone: data.phone, isActive: data.isActive }, include: userInclude });
  await audit({ action: data.isActive === undefined ? "USER_UPDATED" : data.isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED", entityType: "User", entityId: id, details: { before: { fullName: existing.fullName, email: existing.email, phone: existing.phone, isActive: existing.isActive }, after: data } });
  return userView(updated);
}

async function assignUserRoles(id, actorId, assignments) {
  if (id === actorId) throw forbidden("You cannot change your own role assignments");
  const user = await prisma.user.findUnique({ where: { id }, include: userInclude });
  if (!user) throw notFound("User");
  const roles = await prisma.role.findMany({ where: { code: { in: assignments.map(({ code }) => code) }, isActive: true } });
  if (roles.length !== assignments.length) throw badRequest("One or more roles are missing or inactive");
  const removesSuperAdmin = user.roles.some(({ role }) => role.code === "SUPER_ADMIN") && !roles.some(({ code }) => code === "SUPER_ADMIN");
  if (removesSuperAdmin && user.isActive) {
    const remaining = await prisma.user.count({ where: { id: { not: id }, isActive: true, roles: { some: { role: { code: "SUPER_ADMIN", isActive: true } } } } });
    if (!remaining) throw conflict("The last active Super Admin assignment cannot be removed");
  }
  const updated = await prisma.$transaction(async (tx) => {
    await tx.userRole.deleteMany({ where: { userId: id } });
    await tx.userRole.createMany({ data: roles.map((role) => ({ userId: id, roleId: role.id, scopeId: assignments.find(({ code }) => code === role.code)?.scopeId || null, assignedBy: actorId })) });
    return tx.user.findUnique({ where: { id }, include: userInclude });
  });
  await audit({ action: "USER_ROLES_CHANGED", entityType: "User", entityId: id, details: { before: user.roles.map(({ role, scopeId }) => ({ code: role.code, scopeId })), after: assignments } });
  return userView(updated);
}

async function resetUserPassword(id, actorId, password) {
  if (id === actorId) throw forbidden("Use the account recovery flow to reset your own password");
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
  if (!user) throw notFound("User");
  const temporaryPassword = password || randomBytes(18).toString("base64url");
  await prisma.user.update({ where: { id }, data: { passwordHash: await bcrypt.hash(temporaryPassword, 12) } });
  await audit({ action: "USER_PASSWORD_RESET", entityType: "User", entityId: id });
  return { temporaryPassword };
}

async function listAudit({ userId, search }) {
  return prisma.auditLog.findMany({
    where: { AND: [
      ...(userId ? [{ OR: [{ actorId: userId }, { entityId: userId }] }] : []),
      ...(search ? [{ OR: [{ action: { contains: search, mode: "insensitive" } }, { entityType: { contains: search, mode: "insensitive" } }] }] : []),
    ] },
    orderBy: { createdAt: "desc" },
    take: 300,
  });
}

module.exports = { listRoles, createRole, updateRole, deleteRole, listPermissions, createPermission, updatePermission, deletePermission, listUsers, updateUser, assignUserRoles, resetUserPassword, listAudit };
