// End-to-end over the real bootstrap, auth service and authenticate
// middleware, with the database module swapped for an in-memory identity DB.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeIdentityDb } = require("../helpers/fakeIdentityDb");

const db = createFakeIdentityDb();
const databasePath = require.resolve("../../src/config/database");
require.cache[databasePath] = { id: databasePath, filename: databasePath, loaded: true, exports: db };

const bcrypt = require("bcryptjs");
const authService = require("../../src/services/application-service/services/authService");
const { authenticate } = require("../../src/middlewares/authMiddleware");
const { requireRole, requirePermission } = require("../../src/middlewares/roleMiddleware");
const { bootstrapSuperAdmin } = require("../../src/services/application-service/services/superAdminBootstrap");
const { ROLE_PERMISSIONS, expandPermissions } = require("../../src/utils/permissions");

const PASSWORD = "Bootstrap#Secret2026";
const ENV = {
  BOOTSTRAP_SUPER_ADMIN_NAME: "Platform Owner",
  BOOTSTRAP_SUPER_ADMIN_EMAIL: "Owner@ParikshaHub.Example",
  BOOTSTRAP_SUPER_ADMIN_PHONE: "9876501234",
  BOOTSTRAP_SUPER_ADMIN_PASSWORD: PASSWORD,
};
const quiet = { info() {}, warn() {}, error() {} };

// Runs a middleware chain the way Express would and reports the outcome.
async function runMiddleware(middlewares, token) {
  const req = { headers: { authorization: `Bearer ${token}` }, get: () => undefined };
  for (const middleware of middlewares) {
    const error = await new Promise((resolve) => middleware(req, {}, resolve));
    if (error) return { status: error.statusCode || error.status, req };
  }
  return { status: 200, req };
}

test.before(async () => {
  db.addRole("CANDIDATE");
  db.addRole("FINANCE_OFFICER");
  const result = await bootstrapSuperAdmin({ db, env: ENV, logger: quiet });
  assert.equal(result.status, "created");
});

test("bootstrapped Super Admin logs in by email (any case) or phone with the SUPER_ADMIN role and platform permissions", async () => {
  for (const login of ["owner@parikshahub.example", "OWNER@PARIKSHAHUB.EXAMPLE", "9876501234"]) {
    const { token, user } = await authService.login({ login, password: PASSWORD });
    assert.ok(token);
    assert.deepEqual(user.roles, ["SUPER_ADMIN"]);
    assert.equal(user.roleConfigurations[0].panelName, "Super Admin Panel");
    assert.ok(user.permissions.includes("platform:admin"), "frontend routes platform:admin to /admin");
    assert.deepEqual([...user.roleConfigurations[0].permissions].sort(), [...expandPermissions(ROLE_PERMISSIONS.SUPER_ADMIN)].sort());
    assert.equal(JSON.stringify(user).includes("passwordHash"), false);
  }
});

test("the issued token passes requireRole(SUPER_ADMIN) and platform:admin with roles read from the database", async () => {
  const { token } = await authService.login({ login: "owner@parikshahub.example", password: PASSWORD });
  const { status, req } = await runMiddleware([authenticate, requireRole("SUPER_ADMIN"), requirePermission("platform:admin")], token);
  assert.equal(status, 200);
  assert.deepEqual(req.user.roles, ["SUPER_ADMIN"]);
  const me = await authService.getMe(req.user.id);
  assert.deepEqual(me.roles, ["SUPER_ADMIN"]);
  assert.ok(me.permissions.includes("platform:admin"));
});

test("a wrong password is rejected for the Super Admin", async () => {
  await assert.rejects(authService.login({ login: "owner@parikshahub.example", password: `${PASSWORD}x` }), { statusCode: 401 });
});

test("candidates and staff use the same login path but never get Super Admin access", async () => {
  const hash = await bcrypt.hash("Password@123", 4);
  db.addUser({ phone: "9800000001", email: "Cand@Example.com", fullName: "Cand", passwordHash: hash, roleCode: "CANDIDATE", candidateId: "cand-1" });
  db.addUser({ phone: "9000000003", email: "fin@example.com", fullName: "Fin", passwordHash: hash, roleCode: "FINANCE_OFFICER" });

  for (const [login, role] of [["cand@example.com", "CANDIDATE"], ["9000000003", "FINANCE_OFFICER"]]) {
    const { token, user } = await authService.login({ login, password: "Password@123" });
    assert.deepEqual(user.roles, [role]);
    assert.equal(user.permissions.includes("platform:admin"), false);
    const { status } = await runMiddleware([authenticate, requireRole("SUPER_ADMIN")], token);
    assert.equal(status, 403);
  }
});

test("a deactivated Super Admin cannot log in or use an old token", async () => {
  const { token } = await authService.login({ login: "9876501234", password: PASSWORD });
  const admin = db.state.users.find((u) => u.phone === "9876501234");
  admin.isActive = false;
  try {
    await assert.rejects(authService.login({ login: "9876501234", password: PASSWORD }), { statusCode: 403 });
    assert.equal((await runMiddleware([authenticate], token)).status, 401);
  } finally {
    admin.isActive = true;
  }
});
