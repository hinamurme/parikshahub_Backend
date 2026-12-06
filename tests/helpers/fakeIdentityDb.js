// In-memory stand-in for the identity tables (users, roles, permissions,
// grants), enough for the Super Admin bootstrap and login code paths. Used
// by unit tests that must run without PostgreSQL.
const { ROLE_PERMISSIONS } = require("../../src/utils/permissions");

function createFakeIdentityDb() {
  const state = { users: [], roles: [], permissions: [], grants: [], userRoles: [], updates: [] };
  let nextRoleId = 1;
  let nextPermissionId = 1;
  let nextUserId = 1;
  const hooks = { beforeUserCreate: null };

  const uniqueError = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
  const matchEmail = (user, filter) => {
    if (filter === undefined) return false;
    if (typeof filter === "string") return user.email === filter;
    return filter.mode === "insensitive" ? user.email?.toLowerCase() === filter.equals.toLowerCase() : user.email === filter.equals;
  };
  const matchUser = (user, where = {}) => {
    if (where.id && user.id !== where.id) return false;
    if (where.phone && !where.OR && user.phone !== where.phone) return false;
    if (where.OR) return where.OR.some((clause) => (clause.phone !== undefined && user.phone === clause.phone) || matchEmail(user, clause.email));
    return true;
  };
  const roleById = (id) => state.roles.find((role) => role.id === id);
  const rolePermissions = (role) =>
    state.grants.filter((g) => g.roleId === role.id).map((g) => ({ permission: state.permissions.find((p) => p.id === g.permissionId) }));
  // Expands a user the way Prisma's include/select would for the code under test.
  const expandUser = (user, activeRolesOnly) => ({
    ...user,
    roles: state.userRoles
      .filter((ur) => ur.userId === user.id && (!activeRolesOnly || roleById(ur.roleId).isActive))
      .map((ur) => ({ scopeId: ur.scopeId || null, role: { ...roleById(ur.roleId), permissions: rolePermissions(roleById(ur.roleId)) } })),
    candidate: user.candidate || null,
  });
  const onlyActiveRoles = (args) => Boolean(args?.include?.roles?.where?.role?.isActive || args?.select?.roles?.where?.role?.isActive);

  const db = {
    state,
    hooks,
    role: {
      upsert: async ({ where, create }) => {
        let role = state.roles.find((r) => r.code === where.code);
        if (!role) state.roles.push((role = { id: nextRoleId++, isActive: true, ...create }));
        return { ...role };
      },
      findUnique: async ({ where }) => state.roles.find((r) => r.code === where.code) || null,
    },
    permission: {
      createMany: async ({ data }) => {
        let count = 0;
        for (const row of data) {
          if (!state.permissions.some((p) => p.code === row.code)) {
            state.permissions.push({ id: nextPermissionId++, ...row });
            count++;
          }
        }
        return { count };
      },
      findMany: async ({ where }) => state.permissions.filter((p) => where.code.in.includes(p.code)).map(({ id, code }) => ({ id, code })),
    },
    rolePermission: {
      createMany: async ({ data }) => {
        let count = 0;
        for (const grant of data) {
          if (!state.grants.some((g) => g.roleId === grant.roleId && g.permissionId === grant.permissionId)) {
            state.grants.push(grant);
            count++;
          }
        }
        return { count };
      },
    },
    user: {
      findMany: async (args) => state.users.filter((u) => matchUser(u, args.where)).map((u) => expandUser(u, false)),
      findFirst: async (args) => {
        const user = state.users.find((u) => matchUser(u, args.where));
        return user ? expandUser(user, onlyActiveRoles(args)) : null;
      },
      findUnique: async (args) => {
        const user = state.users.find((u) => u.id === args.where.id);
        return user ? expandUser(user, onlyActiveRoles(args)) : null;
      },
      create: async ({ data }) => {
        if (hooks.beforeUserCreate) await hooks.beforeUserCreate(data);
        if (state.users.some((u) => u.phone === data.phone || (data.email && u.email === data.email))) throw uniqueError();
        const { roles, ...fields } = data;
        const user = { id: `user-${nextUserId++}`, isActive: true, candidate: null, ...fields };
        state.users.push(user);
        for (const assignment of [].concat(roles?.create || [])) state.userRoles.push({ userId: user.id, ...assignment });
        return { id: user.id };
      },
      update: async ({ where, data }) => {
        const user = state.users.find((u) => u.id === where.id);
        Object.assign(user, data);
        state.updates.push({ id: user.id, data });
        return user;
      },
    },
  };

  // Test helpers (not part of the Prisma surface).
  db.addRole = (code, { isActive = true } = {}) => {
    const role = { id: nextRoleId++, code, name: code, panelName: `${code} Panel`, description: "", isActive };
    state.roles.push(role);
    for (const permissionCode of ROLE_PERMISSIONS[code] || []) {
      let permission = state.permissions.find((p) => p.code === permissionCode);
      if (!permission) state.permissions.push((permission = { id: nextPermissionId++, code: permissionCode }));
      state.grants.push({ roleId: role.id, permissionId: permission.id });
    }
    return role;
  };
  db.addUser = ({ roleCode, candidateId, ...fields }) => {
    const user = { id: `user-${nextUserId++}`, isActive: true, candidate: candidateId ? { id: candidateId } : null, ...fields };
    state.users.push(user);
    if (roleCode) state.userRoles.push({ userId: user.id, roleId: state.roles.find((r) => r.code === roleCode).id });
    return user;
  };
  return db;
}

module.exports = { createFakeIdentityDb };
