// Read-only identity/RBAC diagnostic. Never prints user emails, phones,
// passwords or password hashes. The bootstrap account's hash is compared
// in memory against BOOTSTRAP_SUPER_ADMIN_PASSWORD and only true/false is shown.
require("../src/config/env");

const bcrypt = require("bcryptjs");
const prisma = require("../src/config/database");
const { ROLES } = require("../src/utils/roles");
const { readBootstrapConfig } = require("../src/services/application-service/services/superAdminBootstrap");

async function superAdminReport() {
  const role = await prisma.role.findUnique({
    where: { code: ROLES.SUPER_ADMIN },
    select: { isActive: true, permissions: { select: { permission: { select: { code: true } } } } },
  });
  const adminFilter = { roles: { some: { role: { code: ROLES.SUPER_ADMIN } } } };
  const accounts = {
    total: await prisma.user.count({ where: adminFilter }),
    active: await prisma.user.count({ where: { ...adminFilter, isActive: true } }),
    demoAccounts: await prisma.user.count({ where: { ...adminFilter, email: { endsWith: "@parikshahub.local" } } }),
  };

  const settings = readBootstrapConfig();
  const bootstrap = { configured: settings.configured, missing: settings.missing, problems: settings.problems };
  if (settings.configured) {
    const { email, phone, password } = settings.values;
    const matches = await prisma.user.findMany({
      where: { OR: [{ email: { equals: email, mode: "insensitive" } }, { phone }] },
      select: { id: true, email: true, phone: true, isActive: true, passwordHash: true, roles: { select: { role: { select: { code: true, isActive: true } } } } },
    });
    bootstrap.matchingAccounts = await Promise.all(matches.map(async (user) => ({
      userId: user.id,
      matchedBy: [user.email?.toLowerCase() === email && "email", user.phone === phone && "phone"].filter(Boolean),
      isActive: user.isActive,
      roles: user.roles.map(({ role: r }) => `${r.code}${r.isActive ? "" : " (inactive role)"}`),
      passwordMatchesBootstrapEnv: await bcrypt.compare(password, user.passwordHash),
    })));
  }

  return {
    role: role && {
      isActive: role.isActive,
      permissionCount: role.permissions.length,
      hasPlatformAdmin: role.permissions.some(({ permission }) => permission.code === "platform:admin"),
    },
    accounts,
    bootstrap,
  };
}

async function main() {
  const url = new URL(process.env.DATABASE_URL);
  const candidate = await prisma.role.findUnique({
    where: { code: ROLES.CANDIDATE },
    select: {
      code: true,
      isActive: true,
      permissions: { select: { permission: { select: { code: true } } } },
      _count: { select: { users: true } },
    },
  });
  const activeRoleCounts = await prisma.role.groupBy({ by: ["code", "isActive"], _count: { _all: true } });
  const userCount = await prisma.user.count();
  const assignedUsers = await prisma.userRole.count({ where: { role: { code: ROLES.CANDIDATE } } });
  console.log(JSON.stringify({
    database: { host: url.hostname, name: url.pathname.slice(1) },
    userCount,
    candidateRole: candidate && {
      code: candidate.code,
      isActive: candidate.isActive,
      assignedUsers,
      permissions: candidate.permissions.map(({ permission }) => permission.code).sort(),
    },
    roleCounts: activeRoleCounts.map(({ code, isActive, _count }) => ({ code, isActive, count: _count._all })),
    superAdmin: await superAdminReport(),
  }, null, 2));
}

main()
  .catch((error) => {
    console.error("Identity verification failed:", error.code || error.name);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
