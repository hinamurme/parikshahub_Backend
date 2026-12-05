const { PrismaClient } = require("@prisma/client");

// One PrismaClient per process.
function logLevels() {
  if (process.env.PRISMA_LOG === "true") return ["query", "warn", "error"];
  if (process.env.LOG_LEVEL === "silent") return []; // tests provoke errors on purpose
  return ["warn", "error"];
}

const prisma = new PrismaClient({ log: logLevels() });

module.exports = prisma;
