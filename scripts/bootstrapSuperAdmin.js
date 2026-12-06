// Creates the Super Admin from BOOTSTRAP_SUPER_ADMIN_* if it does not exist.
// Idempotent and safe to re-run: never duplicates the account, never resets
// an existing password, never promotes a non-admin account, deletes nothing.
// Prints only the outcome, database host and user id - no credentials.
require("../src/config/env");

const prisma = require("../src/config/database");
const { bootstrapSuperAdmin } = require("../src/services/application-service/services/superAdminBootstrap");

const OK = new Set(["created", "exists"]);

async function main() {
  const host = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).hostname : "(DATABASE_URL not set)";
  const result = await bootstrapSuperAdmin({ db: prisma });
  console.log(JSON.stringify({ database: host, ...result }, null, 2));
  if (!OK.has(result.status)) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("Super Admin bootstrap failed:", error.code || error.name);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
