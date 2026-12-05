const { forbidden, unauthorized } = require("../utils/AppError");
const { can } = require("../utils/permissions");

// requirePermission("payment:manage") - the request needs AT LEAST ONE of the
// listed permissions (see utils/permissions.js and docs/permissions.md).
// Must run after authenticate. Data scoping (own record / department /
// centre) is checked again inside the services.
function requirePermission(...permissions) {
  if (permissions.length === 0) throw new Error("requirePermission needs at least one permission");
  const middleware = (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (permissions.some((permission) => can(req.user, permission))) return next();
    next(forbidden());
  };
  middleware.permissions = permissions; // read by the RBAC route audit test
  return middleware;
}

// Candidate self-service routes: a candidate profile on the token, and the
// service only ever uses req.user.candidateId - never an id from the client.
function requireCandidate(req, res, next) {
  if (!req.user) return next(unauthorized());
  if (!req.user.candidateId || !can(req.user, "candidate:self")) return next(forbidden("Only candidates can use this endpoint"));
  next();
}
requireCandidate.permissions = ["candidate:self"];
requireCandidate.needsCandidateProfile = true;

const hasRole = (user, role) => user.roles.includes(role);

function requireRole(...roles) {
  const middleware = (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (roles.some((role) => hasRole(req.user, role))) return next();
    next(forbidden());
  };
  middleware.roles = roles;
  return middleware;
}

module.exports = { requirePermission, requireRole, requireCandidate, hasRole };
