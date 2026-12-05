const prisma = require("../config/database");
const { getContext } = require("./requestContext");

// Append an audit entry. Pass `tx` to keep it in the caller's transaction.
function audit({ action, entityType, entityId, details }, tx = prisma) {
  const { user } = getContext();
  return tx.auditLog.create({
    data: {
      service: process.env.SERVICE_NAME || "unknown",
      actorId: user?.id || null,
      actorRole: user?.roles?.join(",") || null,
      action,
      entityType,
      entityId,
      details,
    },
  });
}

module.exports = { audit };
