// Creates the first Super Admin from BOOTSTRAP_SUPER_ADMIN_* environment
// variables. Runs on every application-service start and from the seed.
//
// Safety rules:
// - Idempotent: an existing bootstrap account is never duplicated, and its
//   password is never reset from the environment.
// - Never promotes: if the email or phone already belongs to a non-admin
//   account (e.g. a candidate), nothing is changed.
// - Logs carry outcomes and user ids only - never the email, phone, password,
//   hash or any token.
const bcrypt = require("bcryptjs");
const { ROLES, ROLE_NAMES } = require("../../../utils/roles");
const { PERMISSIONS, ROLE_DETAILS, ROLE_PERMISSIONS } = require("../../../utils/permissions");
const defaultLogger = require("../../../utils/logger");

const ENV_KEYS = Object.freeze({
  name: "BOOTSTRAP_SUPER_ADMIN_NAME",
  email: "BOOTSTRAP_SUPER_ADMIN_EMAIL",
  phone: "BOOTSTRAP_SUPER_ADMIN_PHONE",
  password: "BOOTSTRAP_SUPER_ADMIN_PASSWORD",
});
const BCRYPT_COST = 12;

const normalizeEmail = (email) => email.trim().toLowerCase();

// Returns { configured, missing, problems, values }. Problems name the rule
// that failed, never the value.
function readBootstrapConfig(env = process.env) {
  const missing = Object.values(ENV_KEYS).filter((key) => !env[key]?.trim());
  if (missing.length) return { configured: false, partial: missing.length < 4, missing, problems: [] };

  const password = env[ENV_KEYS.password];
  const values = {
    name: env[ENV_KEYS.name].trim(),
    email: normalizeEmail(env[ENV_KEYS.email]),
    phone: env[ENV_KEYS.phone].trim(),
    password, // used exactly as given: the login form does not trim passwords either
  };
  const problems = [];
  if (values.name.length < 2) problems.push(`${ENV_KEYS.name} must be at least 2 characters`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) problems.push(`${ENV_KEYS.email} is not a valid email address`);
  if (!/^[6-9]\d{9}$/.test(values.phone)) problems.push(`${ENV_KEYS.phone} must be a 10-digit Indian mobile number without +91`);
  if (password !== password.trim()) problems.push(`${ENV_KEYS.password} must not start or end with whitespace`);
  // Same rule as every other staff password (validators/authValidators.js).
  if (password.length < 8 || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    problems.push(`${ENV_KEYS.password} needs at least 8 characters with an uppercase letter and a digit`);
  }
  if (Buffer.byteLength(password) > 72) problems.push(`${ENV_KEYS.password} must be at most 72 bytes`);
  return { configured: true, partial: false, missing: [], problems, values };
}

// Additive only, like prisma/seedCandidateRole.js: creates the role, its
// permissions and grants if missing; never removes or reactivates anything.
async function ensureSuperAdminRole(db) {
  const code = ROLES.SUPER_ADMIN;
  const details = ROLE_DETAILS[code] || {};
  const role = await db.role.upsert({
    where: { code },
    create: { code, name: ROLE_NAMES[code] || code, panelName: details.panelName || `${code} Panel`, description: details.description || "" },
    update: {},
  });
  const codes = ROLE_PERMISSIONS[code];
  await db.permission.createMany({
    data: codes.map((permissionCode) => ({
      code: permissionCode,
      description: PERMISSIONS[permissionCode],
      module: permissionCode.split(/[:.]/, 1)[0].replace(/^./, (letter) => letter.toUpperCase()),
    })),
    skipDuplicates: true,
  });
  const permissions = await db.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
  const grants = await db.rolePermission.createMany({
    data: permissions.map(({ id }) => ({ roleId: role.id, permissionId: id })),
    skipDuplicates: true,
  });
  return { role, grantsAdded: grants.count };
}

const findMatchingUsers = (db, { email, phone }) =>
  db.user.findMany({
    where: { OR: [{ email: { equals: email, mode: "insensitive" } }, { phone }] },
    select: { id: true, isActive: true, roles: { select: { role: { select: { code: true } } } } },
  });

async function bootstrapSuperAdmin({ db, env = process.env, logger = defaultLogger } = {}) {
  const settings = readBootstrapConfig(env);
  if (!settings.configured) {
    if (settings.partial) {
      logger.error("super admin bootstrap skipped: incomplete configuration", { missing: settings.missing });
      return { status: "incomplete", missing: settings.missing };
    }
    logger.info("super admin bootstrap skipped: not configured");
    return { status: "not_configured" };
  }
  if (settings.problems.length) {
    logger.error("super admin bootstrap rejected: invalid configuration", { problems: settings.problems });
    return { status: "invalid", problems: settings.problems };
  }

  const { role, grantsAdded } = await ensureSuperAdminRole(db);
  if (grantsAdded) logger.info("super admin bootstrap: added missing SUPER_ADMIN permission grants", { grantsAdded });
  if (!role.isActive) {
    logger.error("super admin bootstrap stopped: SUPER_ADMIN role is deactivated");
    return { status: "role_inactive" };
  }

  const { values } = settings;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const matches = await findMatchingUsers(db, values);
    if (matches.length > 1) {
      logger.error("super admin bootstrap stopped: email and phone belong to different existing accounts; nothing changed", {
        userIds: matches.map(({ id }) => id),
      });
      return { status: "conflict" };
    }
    if (matches.length === 1) {
      const [user] = matches;
      if (!user.roles.some(({ role: r }) => r.code === ROLES.SUPER_ADMIN)) {
        logger.error("super admin bootstrap stopped: email or phone belongs to an existing non-admin account; it was not promoted", { userId: user.id });
        return { status: "conflict", userId: user.id };
      }
      if (!user.isActive) {
        logger.warn("super admin bootstrap: account exists but is deactivated; left unchanged", { userId: user.id });
        return { status: "exists_inactive", userId: user.id };
      }
      logger.info("super admin bootstrap: account already exists; password left unchanged", { userId: user.id });
      return { status: "exists", userId: user.id };
    }

    try {
      const created = await db.user.create({
        data: {
          fullName: values.name,
          email: values.email,
          phone: values.phone,
          passwordHash: await bcrypt.hash(values.password, BCRYPT_COST),
          phoneVerifiedAt: new Date(),
          roles: { create: { roleId: role.id } },
        },
        select: { id: true },
      });
      logger.info("super admin bootstrap: account created", { userId: created.id });
      return { status: "created", userId: created.id };
    } catch (error) {
      // Another instance created it between our check and insert: look again.
      if (error.code !== "P2002" || attempt === 2) throw error;
    }
  }
  return { status: "conflict" };
}

// Startup wrapper: a bootstrap failure is logged but never stops the API.
async function runSuperAdminBootstrap(db, logger = defaultLogger) {
  try {
    return await bootstrapSuperAdmin({ db, logger });
  } catch (error) {
    logger.error("super admin bootstrap failed", { errorName: error.name, errorCode: error.code });
    return { status: "failed" };
  }
}

module.exports = { bootstrapSuperAdmin, runSuperAdminBootstrap, readBootstrapConfig, ensureSuperAdminRole, ENV_KEYS };
