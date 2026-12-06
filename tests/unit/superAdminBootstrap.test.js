const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { bootstrapSuperAdmin, runSuperAdminBootstrap } = require("../../src/services/application-service/services/superAdminBootstrap");
const { ROLE_PERMISSIONS } = require("../../src/utils/permissions");
const { createFakeIdentityDb } = require("../helpers/fakeIdentityDb");

const PASSWORD = "Bootstrap#Secret2026";
const ENV = {
  BOOTSTRAP_SUPER_ADMIN_NAME: "  Platform Owner ",
  BOOTSTRAP_SUPER_ADMIN_EMAIL: " Owner@ParikshaHub.Example ",
  BOOTSTRAP_SUPER_ADMIN_PHONE: "9876501234",
  BOOTSTRAP_SUPER_ADMIN_PASSWORD: PASSWORD,
};

function captureLogger() {
  const lines = [];
  const log = (level) => (message, meta = {}) => lines.push({ level, message, meta });
  return { lines, logger: { info: log("info"), warn: log("warn"), error: log("error") } };
}

// Nothing secret or identifying may reach the logs.
function assertNoSecrets(lines, extra = []) {
  const text = JSON.stringify(lines);
  for (const secret of [PASSWORD, "Owner@ParikshaHub.Example", "owner@parikshahub.example", "9876501234", "$2a$", "$2b$", ...extra]) {
    assert.equal(text.includes(secret), false, `logs must not contain ${secret.slice(0, 4)}...`);
  }
}

const adminRoleId = (db) => db.state.roles.find((r) => r.code === "SUPER_ADMIN").id;

test("creates one active Super Admin with a normalized email, a verifiable hash and full SUPER_ADMIN grants", async () => {
  const db = createFakeIdentityDb();
  const { lines, logger } = captureLogger();

  const result = await bootstrapSuperAdmin({ db, env: ENV, logger });

  assert.equal(result.status, "created");
  assert.equal(db.state.users.length, 1);
  const [user] = db.state.users;
  assert.equal(user.email, "owner@parikshahub.example");
  assert.equal(user.fullName, "Platform Owner");
  assert.equal(user.phone, "9876501234");
  assert.equal(user.isActive, true);
  assert.ok(user.phoneVerifiedAt instanceof Date);
  assert.notEqual(user.passwordHash, PASSWORD);
  assert.equal(await bcrypt.compare(PASSWORD, user.passwordHash), true);
  assert.equal(await bcrypt.compare("wrong-password", user.passwordHash), false);
  assert.deepEqual(db.state.userRoles, [{ userId: user.id, roleId: adminRoleId(db) }]);

  const role = db.state.roles.find((r) => r.code === "SUPER_ADMIN");
  assert.equal(role.isActive, true);
  const granted = db.state.grants.filter((g) => g.roleId === role.id).map((g) => db.state.permissions.find((p) => p.id === g.permissionId).code);
  assert.deepEqual(granted.sort(), [...ROLE_PERMISSIONS.SUPER_ADMIN].sort());
  assert.ok(granted.includes("platform:admin"));
  assert.ok(!granted.includes("candidate:self"));

  assert.ok(lines.some((l) => l.message === "super admin bootstrap: account created" && l.meta.userId === user.id));
  assertNoSecrets(lines, [user.passwordHash]);
});

test("is idempotent: restarts never duplicate the account or reset its password", async () => {
  const db = createFakeIdentityDb();
  await bootstrapSuperAdmin({ db, env: ENV, logger: captureLogger().logger });
  const originalHash = db.state.users[0].passwordHash;

  const { lines, logger } = captureLogger();
  const second = await bootstrapSuperAdmin({ db, env: { ...ENV, BOOTSTRAP_SUPER_ADMIN_PASSWORD: "A-Different#Password99" }, logger });
  const third = await bootstrapSuperAdmin({ db, env: { ...ENV, BOOTSTRAP_SUPER_ADMIN_EMAIL: "OWNER@parikshahub.example" }, logger });

  assert.equal(second.status, "exists");
  assert.equal(third.status, "exists");
  assert.equal(db.state.users.length, 1);
  assert.equal(db.state.userRoles.length, 1);
  assert.equal(db.state.users[0].passwordHash, originalHash);
  assert.ok(lines.every((l) => l.level === "info"));
  assertNoSecrets(lines, ["A-Different#Password99"]);
});

test("never promotes an existing candidate that owns the bootstrap phone or email", async () => {
  for (const clash of [{ phone: "9876501234", email: "someone@example.com" }, { phone: "9123456789", email: "OWNER@parikshahub.example" }]) {
    const db = createFakeIdentityDb();
    db.addRole("CANDIDATE");
    const candidate = db.addUser({ ...clash, fullName: "Candidate", passwordHash: "x", roleCode: "CANDIDATE", candidateId: "cand-1" });
    const { lines, logger } = captureLogger();

    const result = await bootstrapSuperAdmin({ db, env: ENV, logger });

    assert.equal(result.status, "conflict");
    assert.equal(db.state.users.length, 1);
    assert.deepEqual(db.state.userRoles.filter((ur) => ur.userId === candidate.id).map((ur) => ur.roleId), [db.state.roles.find((r) => r.code === "CANDIDATE").id]);
    assert.ok(lines.some((l) => l.level === "error" && /not promoted/.test(l.message)));
    assertNoSecrets(lines);
  }
});

test("stops when the email and phone belong to two different accounts", async () => {
  const db = createFakeIdentityDb();
  db.addUser({ phone: "9876501234", email: "a@example.com", fullName: "A", passwordHash: "x" });
  db.addUser({ phone: "9111111111", email: "owner@parikshahub.example", fullName: "B", passwordHash: "x" });
  const result = await bootstrapSuperAdmin({ db, env: ENV, logger: captureLogger().logger });
  assert.equal(result.status, "conflict");
  assert.equal(db.state.users.length, 2);
  assert.equal(db.state.userRoles.length, 0);
});

test("skips without writing when not configured, and reports missing variable names when partial", async () => {
  const db = createFakeIdentityDb();
  const none = captureLogger();
  assert.equal((await bootstrapSuperAdmin({ db, env: {}, logger: none.logger })).status, "not_configured");

  const partial = captureLogger();
  const result = await bootstrapSuperAdmin({ db, env: { ...ENV, BOOTSTRAP_SUPER_ADMIN_PHONE: "  " }, logger: partial.logger });
  assert.equal(result.status, "incomplete");
  assert.deepEqual(result.missing, ["BOOTSTRAP_SUPER_ADMIN_PHONE"]);
  assert.equal(partial.lines[0].level, "error");
  assert.equal(db.state.users.length, 0);
  assert.equal(db.state.roles.length, 0);
  assertNoSecrets([...none.lines, ...partial.lines]);
});

test("rejects weak or padded passwords and invalid contact details without logging them", async () => {
  const cases = [
    [{ BOOTSTRAP_SUPER_ADMIN_PASSWORD: "Short#1" }, /8 characters/],
    [{ BOOTSTRAP_SUPER_ADMIN_PASSWORD: "password@123" }, /uppercase/],
    [{ BOOTSTRAP_SUPER_ADMIN_PASSWORD: `${PASSWORD} ` }, /whitespace/],
    [{ BOOTSTRAP_SUPER_ADMIN_PHONE: "+919876501234" }, /10-digit/],
    [{ BOOTSTRAP_SUPER_ADMIN_EMAIL: "not-an-email" }, /valid email/],
  ];
  for (const [override, expected] of cases) {
    const db = createFakeIdentityDb();
    const { lines, logger } = captureLogger();
    const result = await bootstrapSuperAdmin({ db, env: { ...ENV, ...override }, logger });
    assert.equal(result.status, "invalid");
    assert.ok(result.problems.some((p) => expected.test(p)), `expected ${expected}`);
    assert.equal(db.state.users.length, 0);
    assertNoSecrets(lines, ["Short#1", "password@123", "+919876501234"]);
  }
});

test("does not create an account when the SUPER_ADMIN role is deactivated", async () => {
  const db = createFakeIdentityDb();
  db.addRole("SUPER_ADMIN", { isActive: false });
  const result = await bootstrapSuperAdmin({ db, env: ENV, logger: captureLogger().logger });
  assert.equal(result.status, "role_inactive");
  assert.equal(db.state.users.length, 0);
  assert.equal(db.state.roles.find((r) => r.code === "SUPER_ADMIN").isActive, false);
});

test("leaves a deactivated bootstrap account deactivated", async () => {
  const db = createFakeIdentityDb();
  db.addRole("SUPER_ADMIN");
  db.addUser({ phone: "9876501234", email: "owner@parikshahub.example", fullName: "Owner", passwordHash: "keep", isActive: false, roleCode: "SUPER_ADMIN" });
  const result = await bootstrapSuperAdmin({ db, env: ENV, logger: captureLogger().logger });
  assert.equal(result.status, "exists_inactive");
  assert.equal(db.state.users[0].isActive, false);
  assert.equal(db.state.users[0].passwordHash, "keep");
});

test("two instances starting together still produce exactly one account", async () => {
  const db = createFakeIdentityDb();
  db.hooks.beforeUserCreate = async (data) => {
    // Simulate another instance inserting the same admin first.
    db.hooks.beforeUserCreate = null;
    db.addUser({ ...data, roles: undefined, roleCode: "SUPER_ADMIN" });
  };
  const result = await bootstrapSuperAdmin({ db, env: ENV, logger: captureLogger().logger });
  assert.equal(result.status, "exists");
  assert.equal(db.state.users.length, 1);
});

test("startup wrapper logs failures without secrets and never throws", async () => {
  const db = createFakeIdentityDb();
  db.role.upsert = async () => { throw Object.assign(new Error(`connect failed ${PASSWORD}`), { code: "P1001" }); };
  const previous = { ...process.env };
  Object.assign(process.env, ENV);
  try {
    const { lines, logger } = captureLogger();
    const result = await runSuperAdminBootstrap(db, logger);
    assert.equal(result.status, "failed");
    assert.deepEqual(lines.at(-1).meta, { errorName: "Error", errorCode: "P1001" });
    assertNoSecrets(lines);
  } finally {
    for (const key of Object.keys(ENV)) if (!(key in previous)) delete process.env[key];
  }
});

test("accepts a password that meets the standard staff policy (8+ chars, uppercase, digit)", async () => {
  const db = createFakeIdentityDb();
  const env = { ...ENV, BOOTSTRAP_SUPER_ADMIN_EMAIL: "admin@parikshahub.local", BOOTSTRAP_SUPER_ADMIN_PASSWORD: "Password@123" };
  const { lines, logger } = captureLogger();
  const result = await bootstrapSuperAdmin({ db, env, logger });
  assert.equal(result.status, "created");
  assert.equal(db.state.users[0].email, "admin@parikshahub.local");
  assert.equal(await bcrypt.compare("Password@123", db.state.users[0].passwordHash), true);
  assertNoSecrets(lines, ["Password@123", "admin@parikshahub.local"]);
});
