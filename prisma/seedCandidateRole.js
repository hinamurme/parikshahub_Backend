// Safely ensure the public candidate role and its required grants exist.
// This deliberately does not remove permissions, role grants, or user assignments.
require("../src/config/env");

const prisma = require("../src/config/database");
const { ROLES, ROLE_NAMES } = require("../src/utils/roles");
const { PERMISSIONS, ROLE_DETAILS, ROLE_PERMISSIONS } = require("../src/utils/permissions");

async function seedCandidateRole(db) {
  const code = ROLES.CANDIDATE;
  const permissionCodes = ROLE_PERMISSIONS[code];
  if (!permissionCodes?.length) throw new Error("CANDIDATE role has no permission policy");

  const permissionData = permissionCodes.map((permissionCode) => {
    const description = PERMISSIONS[permissionCode];
    if (!description) throw new Error(`Missing permission policy for ${permissionCode}`);
    const module = permissionCode.split(/[:.]/, 1)[0].replace(/^./, (letter) => letter.toUpperCase());
    return { code: permissionCode, description, module };
  });

  return db.$transaction(async (tx) => {
    const details = ROLE_DETAILS[code] || {};
    const role = await tx.role.upsert({
      where: { code },
      create: {
        code,
        name: ROLE_NAMES[code] || code,
        panelName: details.panelName || `${code} Panel`,
        description: details.description || "",
        isActive: true,
      },
      // Preserve existing role metadata and all existing user assignments.
      update: { isActive: true },
    });

    // Bulk insert only missing permissions. skipDuplicates leaves the metadata
    // of existing permission records untouched and avoids N sequential upserts.
    await tx.permission.createMany({ data: permissionData, skipDuplicates: true });
    const permissions = await tx.permission.findMany({
      where: { code: { in: permissionCodes } },
      select: { id: true, code: true },
    });
    if (permissions.length !== permissionCodes.length) {
      throw new Error("Could not load all required CANDIDATE permissions after seeding");
    }

    const grants = await tx.rolePermission.createMany({
      data: permissions.map((permission) => ({ roleId: role.id, permissionId: permission.id })),
      skipDuplicates: true,
    });

    return { roleCreatedOrFound: true, active: role.isActive, grantsAdded: grants.count };
  }, { maxWait: 10000, timeout: 30000 });
}

if (require.main === module) {
  seedCandidateRole(prisma)
    .then((result) => console.log(`CANDIDATE role is active; added ${result.grantsAdded} missing permission grant(s).`))
    .catch((error) => {
      console.error("Could not ensure CANDIDATE role:", error.message);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

module.exports = { seedCandidateRole };
