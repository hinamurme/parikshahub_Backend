const test = require("node:test");
const assert = require("node:assert/strict");
const { seedCandidateRole } = require("../../prisma/seedCandidateRole");
const { ROLE_PERMISSIONS } = require("../../src/utils/permissions");

test("candidate role seed is idempotent and preserves existing RBAC records", async () => {
  const codes = ROLE_PERMISSIONS.CANDIDATE;
  const state = {
    role: { id: 7, code: "CANDIDATE", name: "Existing Candidate Name", isActive: false },
    permissions: new Map([[codes[0], { id: 12, code: codes[0], description: "Keep this description", module: "Existing Module" }]]),
    grants: new Set(["7:12", "8:99"]),
    assignments: [{ userId: "existing-user", roleId: 7, scopeId: "existing-scope" }],
    unrelated: { role: { code: "STAFF", id: 8 }, permission: { code: "staff:manage", id: 99 }, grant: "8:99" },
  };
  const calls = { roleUpsert: [], permissionCreateMany: [], permissionFindMany: [], grantCreateMany: [], transactionOptions: null };
  let nextPermissionId = 20;

  const db = {
    $transaction: async (callback, options) => {
      calls.transactionOptions = options;
      return callback({
        role: { upsert: async (args) => {
          calls.roleUpsert.push(args);
          state.role.isActive = true;
          return state.role;
        } },
        permission: {
          createMany: async ({ data, skipDuplicates }) => {
            calls.permissionCreateMany.push({ data, skipDuplicates });
            let count = 0;
            for (const row of data) {
              if (!state.permissions.has(row.code)) {
                state.permissions.set(row.code, { ...row, id: nextPermissionId++ });
                count++;
              }
            }
            return { count };
          },
          findMany: async (args) => {
            calls.permissionFindMany.push(args);
            return args.where.code.in.map((code) => state.permissions.get(code)).filter(Boolean).map(({ id, code }) => ({ id, code }));
          },
        },
        rolePermission: { createMany: async ({ data, skipDuplicates }) => {
          calls.grantCreateMany.push({ data, skipDuplicates });
          let count = 0;
          for (const grant of data) {
            const key = `${grant.roleId}:${grant.permissionId}`;
            if (!state.grants.has(key)) { state.grants.add(key); count++; }
          }
          return { count };
        } },
      });
    },
  };

  const first = await seedCandidateRole(db);
  const second = await seedCandidateRole(db);

  assert.equal(state.role.isActive, true);
  assert.equal(state.role.name, "Existing Candidate Name");
  assert.deepEqual(calls.roleUpsert[0].update, { isActive: true });
  assert.equal(state.permissions.get(codes[0]).description, "Keep this description");
  assert.equal(state.permissions.get(codes[0]).module, "Existing Module");
  assert.equal(state.permissions.size, codes.length);
  assert.equal(state.grants.size, codes.length + 1);
  assert.deepEqual(state.assignments, [{ userId: "existing-user", roleId: 7, scopeId: "existing-scope" }]);
  assert.equal(state.unrelated.role.code, "STAFF");
  assert.equal(state.unrelated.permission.code, "staff:manage");
  assert.ok(state.grants.has(state.unrelated.grant));
  assert.equal(first.grantsAdded, codes.length - 1);
  assert.equal(second.grantsAdded, 0);
  assert.equal(calls.permissionCreateMany.length, 2);
  assert.ok(calls.permissionCreateMany.every(({ skipDuplicates }) => skipDuplicates));
  assert.equal(calls.permissionFindMany.length, 2);
  assert.equal(calls.grantCreateMany.length, 2);
  assert.ok(calls.grantCreateMany.every(({ skipDuplicates }) => skipDuplicates));
  assert.deepEqual(calls.transactionOptions, { maxWait: 10000, timeout: 30000 });
});
