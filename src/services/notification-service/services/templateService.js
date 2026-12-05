const prisma = require("../../../config/database");
const { notFound } = require("../../../utils/AppError");
const { cached, invalidate } = require("../../../utils/cache");

const CACHE_KEY = "notification:templates";

const loadTemplates = () =>
  cached(CACHE_KEY, 60, async () => {
    const rows = await prisma.notificationTemplate.findMany({ where: { isActive: true } });
    return Object.fromEntries(rows.map((t) => [t.code, t.body]));
  });

const fill = (body, variables = {}) => body.replace(/{{(\w+)}}/g, (_, key) => String(variables[key] ?? ""));

async function render(templateCode, variables) {
  const templates = await loadTemplates();
  if (!templates[templateCode]) throw new Error(`Unknown notification template ${templateCode}`);
  return fill(templates[templateCode], variables);
}

const listTemplates = () => prisma.notificationTemplate.findMany({ orderBy: { code: "asc" } });

async function createTemplate(data) {
  const template = await prisma.notificationTemplate.create({ data });
  await invalidate(CACHE_KEY);
  return template;
}

// Editing bumps the version so sent messages can be traced to a wording.
async function updateTemplate(code, data) {
  const existing = await prisma.notificationTemplate.findUnique({ where: { code } });
  if (!existing) throw notFound("Template");
  const template = await prisma.notificationTemplate.update({ where: { code }, data: { ...data, version: { increment: 1 } } });
  await invalidate(CACHE_KEY);
  return template;
}

module.exports = { render, fill, listTemplates, createTemplate, updateTemplate };
