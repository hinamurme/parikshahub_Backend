const prisma = require("../../../config/database");
const { sha256, randomToken } = require("../../../utils/crypto");
const { unauthorized, forbidden } = require("../../../utils/AppError");
const { authenticate } = require("../../../middlewares/authMiddleware");
const { can } = require("../../../utils/permissions");
const { audit } = require("../../../utils/audit");

// The API key is returned once; only its hash is stored.
async function registerHub(data) {
  const apiKey = `hub_${randomToken(20)}`;
  const hub = await prisma.scanningHub.create({ data: { ...data, apiKeyHash: sha256(apiKey) } });
  await audit({ action: "HUB_REGISTERED", entityType: "ScanningHub", entityId: hub.id });
  return { id: hub.id, code: hub.code, name: hub.name, city: hub.city, apiKey };
}

const listHubs = () =>
  prisma.scanningHub.findMany({ select: { id: true, code: true, name: true, city: true, isActive: true, createdAt: true } });

// Scanning hubs call with "X-Hub-Key"; operators use their JWT and pass hubId.
async function authenticateHubOrOperator(req, res, next) {
  const key = req.get("x-hub-key");
  if (!key) {
    return authenticate(req, res, (error) => {
      if (error) return next(error);
      next(can(req.user, "scanning:operate") ? undefined : forbidden());
    });
  }
  const hub = await prisma.scanningHub.findFirst({ where: { apiKeyHash: sha256(key), isActive: true } });
  if (!hub) return next(unauthorized("Invalid hub key"));
  req.hub = hub;
  next();
}

authenticateHubOrOperator.permissions = ["scanning:operate"]; // or a valid X-Hub-Key

module.exports = { registerHub, listHubs, authenticateHubOrOperator };
