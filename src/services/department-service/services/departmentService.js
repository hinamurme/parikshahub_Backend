const prisma = require("../../../config/database");
const { randomToken } = require("../../../utils/crypto");
const { notFound, forbidden } = require("../../../utils/AppError");
const { can } = require("../../../utils/permissions");
const { hasRole } = require("../../../middlewares/roleMiddleware");
const { ROLES } = require("../../../utils/roles");
const { audit } = require("../../../utils/audit");

// Department officers may only touch their own department (JWT scope).
function assertAccess(user, departmentId) {
  if (can(user, "department:admin")) return;
  if (hasRole(user, ROLES.DEPARTMENT_OFFICER) && user.scopes.DEPARTMENT_OFFICER === departmentId) return;
  throw forbidden("You can only access your own department");
}

async function registerDepartment({ webhookUrl, ...data }) {
  const secret = webhookUrl ? `whsec_${randomToken(20)}` : undefined;
  const department = await prisma.department.create({
    data: { ...data, webhooks: webhookUrl ? { create: { url: webhookUrl, secret } } : undefined },
  });
  await audit({ action: "DEPARTMENT_REGISTERED", entityType: "Department", entityId: department.id });
  return { ...department, webhookSecret: secret }; // secret shown once
}

const listDepartments = () => prisma.department.findMany({ orderBy: { code: "asc" } });

async function getDepartment(user, departmentId) {
  assertAccess(user, departmentId);
  const department = await prisma.department.findUnique({
    where: { id: departmentId },
    include: { posts: true, webhooks: { select: { id: true, url: true, isActive: true, createdAt: true } } },
  });
  if (!department) throw notFound("Department");
  return department;
}

async function updateDepartment(user, departmentId, data) {
  assertAccess(user, departmentId);
  return prisma.department.update({ where: { id: departmentId }, data });
}

async function addWebhook(user, departmentId, url) {
  assertAccess(user, departmentId);
  const secret = `whsec_${randomToken(20)}`;
  const webhook = await prisma.departmentWebhook.create({ data: { departmentId, url, secret } });
  return { id: webhook.id, url, secret };
}

async function createPost(user, departmentId, data) {
  assertAccess(user, departmentId);
  const post = await prisma.recruitmentPost.create({ data: { departmentId, ...data } });
  await audit({ action: "POST_CREATED", entityType: "RecruitmentPost", entityId: post.id, details: { vacancies: data.vacancies } });
  return post;
}

function listPosts(user, departmentId) {
  assertAccess(user, departmentId);
  return prisma.recruitmentPost.findMany({ where: { departmentId }, orderBy: { priority: "asc" } });
}

// Vacancy management. Changes apply to the next result revision.
async function updatePost(user, postId, data) {
  const post = await prisma.recruitmentPost.findUnique({ where: { id: postId } });
  if (!post) throw notFound("Post");
  assertAccess(user, post.departmentId);
  const updated = await prisma.recruitmentPost.update({ where: { id: postId }, data });
  await audit({ action: "POST_UPDATED", entityType: "RecruitmentPost", entityId: postId, details: data });
  return updated;
}

async function listSelections(user, departmentId, revision) {
  assertAccess(user, departmentId);
  const posts = await prisma.recruitmentPost.findMany({ where: { departmentId }, select: { id: true } });
  const latest = await prisma.departmentSelection.aggregate({ where: { postId: { in: posts.map((p) => p.id) } }, _max: { resultRevision: true } });
  const resultRevision = revision ?? latest._max.resultRevision;
  if (!resultRevision) return { resultRevision: null, selections: [] };
  const selections = await prisma.departmentSelection.findMany({
    where: { postId: { in: posts.map((p) => p.id) }, resultRevision },
    include: { post: { select: { code: true, title: true } } },
    orderBy: [{ postId: "asc" }, { overallRank: "asc" }],
  });
  return { resultRevision, selections };
}

function listDeliveries(user, departmentId) {
  assertAccess(user, departmentId);
  return prisma.departmentDelivery.findMany({
    where: { departmentId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, eventType: true, status: true, attempts: true, responseStatus: true, lastError: true, deliveredAt: true, createdAt: true },
  });
}

async function retryDelivery(user, deliveryId) {
  const delivery = await prisma.departmentDelivery.findUnique({ where: { id: deliveryId } });
  if (!delivery) throw notFound("Delivery");
  assertAccess(user, delivery.departmentId);
  return prisma.departmentDelivery.update({
    where: { id: deliveryId },
    data: { status: "PENDING", attempts: 0, nextRunAt: new Date(), lastError: null },
  });
}

module.exports = {
  registerDepartment,
  listDepartments,
  getDepartment,
  updateDepartment,
  addWebhook,
  createPost,
  listPosts,
  updatePost,
  listSelections,
  listDeliveries,
  retryDelivery,
};
