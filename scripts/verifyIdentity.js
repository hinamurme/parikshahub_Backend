// Read-only identity/RBAC diagnostic. Never selects user emails, phones, or password hashes.
require("../src/config/env");

const prisma = require("../src/config/database");
const { ROLES } = require("../src/utils/roles");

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
  }, null, 2));
}

main()
  .catch((error) => {
    console.error("Identity verification failed:", error.code || error.name);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
