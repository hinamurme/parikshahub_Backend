const bcrypt = require("bcryptjs");
const prisma = require("../../../config/database");
const rateLimit = require("../../../utils/rateLimit");
const { signToken } = require("../../../middlewares/authMiddleware");
const { unauthorized, forbidden, notFound, badRequest, AppError } = require("../../../utils/AppError");
const { ROLES } = require("../../../utils/roles");
const { permissionsFor, expandPermissions } = require("../../../utils/permissions");
const { audit } = require("../../../utils/audit");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const otpService = require("./otpService");

const publicUser = (user) => ({
  id: user.id,
  fullName: user.fullName,
  phone: user.phone,
  email: user.email,
  phoneVerified: Boolean(user.phoneVerifiedAt),
  roles: user.roles.filter(({ role }) => role.isActive !== false).map((userRole) => userRole.role.code),
  roleConfigurations: user.roles.filter(({ role }) => role.isActive !== false).map(({ role, scopeId }) => ({
    code: role.code,
    name: role.name,
    panelName: role.panelName || `${role.code} Panel`,
    description: role.description || "",
    scopeId,
    permissions: expandPermissions((role.permissions || []).map(({ permission }) => permission.code)),
  })),
  scopes: Object.fromEntries(user.roles.filter((userRole) => userRole.scopeId && userRole.role.isActive !== false).map((userRole) => [userRole.role.code, userRole.scopeId])),
  // What the UI may show; every API still enforces it on the server.
  permissions: user.roles.some((userRole) => userRole.role.permissions)
    ? expandPermissions([...new Set(user.roles.filter(({ role }) => role.isActive !== false).flatMap((userRole) => (userRole.role.permissions || []).map(({ permission }) => permission.code)))])
    : permissionsFor(user.roles.map((userRole) => userRole.role.code)),
});

async function registerCandidate(input) {
  const passwordHash = await bcrypt.hash(input.password, 10);
  const candidate = await prisma.$transaction(async (tx) => {
    const role = await tx.role.findFirst({ where: { code: ROLES.CANDIDATE, isActive: true } });
    if (!role) throw forbidden("Candidate registration is currently unavailable");
    const user = await tx.user.create({
      data: {
        phone: input.phone,
        email: input.email,
        fullName: input.fullName,
        passwordHash,
        roles: { create: { roleId: role.id } },
      },
    });
    const created = await tx.candidate.create({
      data: {
        userId: user.id,
        fullName: input.fullName,
        fatherName: input.fatherName,
        dateOfBirth: new Date(input.dateOfBirth),
        gender: input.gender,
        category: input.category,
        isPwd: input.isPwd,
        disabilityType: input.disabilityType,
        phone: input.phone,
        email: input.email,
      },
    });
    await publish(tx, EVENTS.CANDIDATE_REGISTERED, {
      candidateId: created.id,
      fullName: created.fullName,
      phone: created.phone,
    });
    await audit({ action: "CANDIDATE_REGISTERED", entityType: "Candidate", entityId: created.id }, tx);
    return created;
  });

  const otp = await otpService.issueOtp(input.phone, "PHONE_VERIFICATION");
  return { candidateId: candidate.id, userId: candidate.userId, message: "OTP sent to your mobile number", ...otp };
}

async function login({ login: identifier, password }) {
  const failKey = `login-fail:${identifier.toLowerCase()}`;
  // Emails match case-insensitively, so "Admin@X.com" and "admin@x.com" are
  // the same login for staff, candidates and the Super Admin alike.
  const user = await prisma.user.findFirst({
    where: { OR: [{ phone: identifier }, { email: { equals: identifier, mode: "insensitive" } }] },
    include: {
      roles: { where: { role: { isActive: true } }, include: { role: { include: { permissions: { include: { permission: true } } } } } },
      candidate: { select: { id: true } },
    },
  });

  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    const { allowed } = await rateLimit.hit(failKey, 5, 900);
    if (!allowed) throw new AppError(429, "Too many failed logins. Try again in 15 minutes.", "RATE_LIMITED");
    throw unauthorized("Invalid login or password");
  }
  if (!user.isActive) throw forbidden("Account is disabled");
  await rateLimit.reset(failKey);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  const claims = {
    id: user.id,
    roles: user.roles.filter(({ role }) => role.isActive !== false).map((userRole) => userRole.role.code),
    candidateId: user.candidate?.id || null,
    scopes: Object.fromEntries(user.roles.filter((r) => r.scopeId && r.role.isActive !== false).map((r) => [r.role.code, r.scopeId])),
  };
  return { token: signToken(claims), user: publicUser(user) };
}

async function getMe(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { roles: { where: { role: { isActive: true } }, include: { role: { include: { permissions: { include: { permission: true } } } } } } },
  });
  if (!user) throw notFound("User");
  const permissions = new Set(user.roles.flatMap((r) => r.role.permissions.map((p) => p.permission.code)));
  return { ...publicUser(user), permissions: expandPermissions([...permissions]) };
}

async function switchRole(userId, roleCode) {
  const assignment = await prisma.userRole.findFirst({
    where: { userId, role: { code: roleCode, isActive: true } },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  if (!assignment) throw forbidden("You can only switch to an active role assigned to your account");
  await audit({ action: "ROLE_SWITCHED", entityType: "User", entityId: userId, details: { role: roleCode } });
  return {
    activeRole: assignment.role.code,
    name: assignment.role.name,
    panelName: assignment.role.panelName || assignment.role.name,
    scopeId: assignment.scopeId,
    permissions: expandPermissions(assignment.role.permissions.map(({ permission }) => permission.code)),
  };
}

async function verifyPhone({ phone, code, purpose }) {
  await otpService.verifyOtp(phone, code, purpose);
  await prisma.user.update({ where: { phone }, data: { phoneVerifiedAt: new Date() } });
  return { phoneVerified: true };
}

async function resetPassword({ phone, code, newPassword }) {
  await otpService.verifyOtp(phone, code, "PASSWORD_RESET");
  const user = await prisma.user.update({ where: { phone }, data: { passwordHash: await bcrypt.hash(newPassword, 10) } });
  await audit({ action: "PASSWORD_RESET", entityType: "User", entityId: user.id });
  return { passwordReset: true };
}

async function createStaffUser({ fullName, phone, email, password, roles, scopeId }, assignedBy) {
  const roleRows = await prisma.role.findMany({ where: { code: { in: roles }, isActive: true } });
  if (!roles?.length || roleRows.length !== new Set(roles).size || roleRows.some(({ code }) => code === ROLES.CANDIDATE)) throw badRequest("Choose active staff roles that exist in the system");
  const user = await prisma.user.create({
    data: {
      fullName,
      phone,
      email,
      passwordHash: await bcrypt.hash(password, 10),
      roles: { create: roleRows.map((role) => ({ roleId: role.id, scopeId, assignedBy })) },
    },
    include: {
      roles: {
        include: {
          role: {
            include: {
              permissions: { include: { permission: true } },
            },
          },
        },
      },
    },
  });
  await audit({ action: "STAFF_CREATED", entityType: "User", entityId: user.id, details: { roles } });
  const otp = await otpService.issueOtp(phone, "PHONE_VERIFICATION");
  return { ...publicUser(user), message: "OTP sent to the registered mobile number", ...otp };
}

module.exports = {
  registerCandidate,
  login,
  getMe,
  switchRole,
  verifyPhone,
  resetPassword,
  createStaffUser,
  requestOtp: ({ phone, purpose }) => otpService.issueOtp(phone, purpose),
};
