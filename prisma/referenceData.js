const { ROLE_NAMES } = require("../src/utils/roles");

// Reference data every environment needs (used by the seed and by tests).
// Roles and permissions come from the single RBAC policy in src/utils/permissions.js.
const { PERMISSIONS, ROLE_DETAILS, ROLE_PERMISSIONS } = require("../src/utils/permissions");

const TEMPLATES = {
  OPS_REVIEW_ALERT: "ParikshaHub ops: batch {{batchCode}} has sheets needing manual review ({{reason}}). Open the scanning review queue.",
  OTP: "Your ParikshaHub OTP is {{code}}. It is valid for {{minutes}} minutes. Do not share it with anyone.",
  PAYMENT_RECEIVED: "Dear {{name}}, we received your application fee of Rs {{amount}}.",
  ADMIT_CARD_READY: "Dear {{name}}, your admit card (roll no {{rollNumber}}) for {{examName}} is ready. Centre: {{centre}}, {{shiftTime}}.",
  ALLOCATION_CANCELLED: "Dear {{name}}, your exam centre has changed ({{reason}}). A new admit card will be issued shortly.",
  RESULT_PUBLISHED: "Dear {{name}}, results for {{examName}} are out. Roll no {{rollNumber}}: rank {{rank}}.",
  RESULT_REVISED: "Dear {{name}}, results for {{examName}} were revised (revision {{revision}}). Your rank is now {{rank}}.",
  REFUND_PROCESSED: "Dear candidate, a refund of Rs {{amount}} has been processed ({{reason}}).",
};

async function seedReferenceData(prisma) {
  for (const [code, description] of Object.entries(PERMISSIONS)) {
    const module = code.split(/[:.]/, 1)[0].replace(/^./, (letter) => letter.toUpperCase());
    await prisma.permission.upsert({ where: { code }, create: { code, description, module }, update: { description, module } });
  }
  for (const [code, permissionCodes] of Object.entries(ROLE_PERMISSIONS)) {
    const details = ROLE_DETAILS[code] || {};
    const role = await prisma.role.upsert({
      where: { code },
      create: { code, name: ROLE_NAMES[code] || code, panelName: details.panelName || `${code} Panel`, description: details.description || "" },
      update: { name: ROLE_NAMES[code] || code, panelName: details.panelName || `${code} Panel`, description: details.description || "" },
    });
    const permissions = await prisma.permission.findMany({ where: { code: { in: permissionCodes } } });
    // Keep the database identical to the policy (revoked grants are removed).
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { notIn: permissions.map((p) => p.id) } } });
    await prisma.rolePermission.createMany({
      data: permissions.map((p) => ({ roleId: role.id, permissionId: p.id })),
      skipDuplicates: true,
    });
  }
  await prisma.permission.deleteMany({ where: { code: { notIn: Object.keys(PERMISSIONS) } } });
  for (const [code, body] of Object.entries(TEMPLATES)) {
    await prisma.notificationTemplate.upsert({ where: { code }, create: { code, body }, update: {} });
  }
}

module.exports = { seedReferenceData };
