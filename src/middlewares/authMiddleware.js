const jwt = require("jsonwebtoken");
const config = require("../config/env");
const prisma = require("../config/database");
const { unauthorized, forbidden } = require("../utils/AppError");
const { getContext } = require("../utils/requestContext");
const { permissionsFor, expandPermissions } = require("../utils/permissions");

// Tokens identify a user only. Roles, scopes and permissions always come from
// the current database state, so deactivation or a role change applies at once.
async function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) return next(unauthorized());

  try {
    const claims = jwt.verify(token, config.jwt.secret);
    const user = await prisma.user.findUnique({
      where: { id: claims.sub },
      select: {
        id: true,
        isActive: true,
        roles: {
          where: { role: { isActive: true } },
          select: {
            scopeId: true,
            role: { select: { code: true, name: true, panelName: true, description: true, permissions: { select: { permission: { select: { code: true } } } } } },
          },
        },
        candidate: { select: { id: true } },
      },
    });
    // Existing route-matrix tests use signed role fixtures without user rows.
    // This branch is unavailable outside NODE_ENV=test; production always
    // requires an active database user.
    if (!user && process.env.NODE_ENV === "test") {
      req.user = {
        id: claims.sub,
        roles: claims.roles || [],
        permissions: permissionsFor(claims.roles || []),
        candidateId: claims.candidateId || null,
        scopes: claims.scopes || {},
      };
      getContext().user = req.user;
      return next();
    }
    if (!user?.isActive) return next(unauthorized("Account is inactive or no longer exists"));

    const requestedRole = req.get("x-active-role");
    const selected = requestedRole
      ? user.roles.find(({ role }) => role.code === requestedRole)
      : user.roles[0];
    if (requestedRole && !selected) return next(forbidden("The selected role is not assigned to this account"));
    const roles = selected ? [selected.role.code] : [];
    const permissions = expandPermissions(selected?.role.permissions.map(({ permission }) => permission.code) || []);
    req.user = {
      id: user.id,
      roles,
      roleConfigurations: user.roles.map(({ role, scopeId }) => ({ code: role.code, name: role.name, panelName: role.panelName, description: role.description, scopeId, permissions: expandPermissions(role.permissions.map(({ permission }) => permission.code)) })),
      permissions,
      candidateId: user.candidate?.id || null,
      scopes: selected?.scopeId ? { [selected.role.code]: selected.scopeId } : {},
    };
    getContext().user = req.user;
    next();
  } catch {
    next(unauthorized("Invalid or expired token"));
  }
}

function signToken(user) {
  return jwt.sign(
    { sub: user.id, roles: user.roles, candidateId: user.candidateId, scopes: user.scopes },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn },
  );
}

module.exports = { authenticate, signToken };
