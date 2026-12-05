const prisma = require("../../../config/database");
const { notFound, conflict } = require("../../../utils/AppError");
const { pageArgs } = require("../../../utils/validation");
const { audit } = require("../../../utils/audit");
const logger = require("../../../utils/logger");
const templateService = require("./templateService");

// candidate.registered -> keep the contact details this service needs.
function saveContact(tx, { candidateId, fullName, phone }) {
  return tx.contact.upsert({
    where: { candidateId },
    create: { candidateId, fullName, phone, whatsappPhone: phone },
    update: { fullName, phone },
  });
}

// Queues notifications. idempotencyKey is unique, so the same trigger
// (event redelivery, double click, campaign re-run) never sends twice.
// items: [{ idempotencyKey, candidateId?, phone?, templateCode, variables, priority?, campaign? }]
async function enqueue(tx, items) {
  const candidateIds = items.filter((i) => !i.phone).map((i) => i.candidateId);
  const contacts = new Map((await tx.contact.findMany({ where: { candidateId: { in: candidateIds } } })).map((c) => [c.candidateId, c]));

  const rows = [];
  for (const item of items) {
    const contact = contacts.get(item.candidateId);
    const phone = item.phone || contact?.phone;
    if (!phone) {
      logger.warn("no contact for notification", { candidateId: item.candidateId, templateCode: item.templateCode });
      continue;
    }
    rows.push({
      idempotencyKey: item.idempotencyKey,
      candidateId: item.candidateId,
      phone,
      whatsappPhone: contact?.whatsappPhone || phone,
      templateCode: item.templateCode,
      body: await templateService.render(item.templateCode, { name: contact?.fullName, ...item.variables }),
      priority: item.priority || 0,
      campaign: item.campaign,
    });
  }
  const { count } = await tx.notification.createMany({ data: rows, skipDuplicates: true });
  return { queued: count, duplicates: rows.length - count };
}

async function createCampaign({ name, templateCode, variables, candidateIds }) {
  const contacts = await prisma.contact.findMany({ where: candidateIds ? { candidateId: { in: candidateIds } } : {} });
  const result = await prisma.$transaction((tx) =>
    enqueue(
      tx,
      contacts.map((c) => ({ idempotencyKey: `campaign:${name}:${c.candidateId}`, candidateId: c.candidateId, templateCode, variables, campaign: name })),
    ),
  );
  await audit({ action: "CAMPAIGN_CREATED", entityType: "Campaign", entityId: name, details: { templateCode, ...result } });
  return { campaign: name, recipients: contacts.length, ...result };
}

async function campaignStats(name) {
  const rows = await prisma.notification.groupBy({ by: ["status", "deliveredChannel"], where: { campaign: name }, _count: true });
  return rows.map((r) => ({ status: r.status, channel: r.deliveredChannel, count: r._count }));
}

async function list({ status, campaign, ...page }) {
  const where = { status, campaign };
  const [items, total] = await Promise.all([
    prisma.notification.findMany({ where, ...pageArgs(page), orderBy: { createdAt: "desc" }, include: { sendAttempts: true } }),
    prisma.notification.count({ where }),
  ]);
  return { items, total, ...page };
}

const listMine = (candidateId) =>
  prisma.notification.findMany({
    where: { candidateId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, templateCode: true, body: true, status: true, deliveredChannel: true, createdAt: true, deliveredAt: true },
  });

// Failed queue: move notifications back for another round of attempts.
async function retryFailed(notificationId) {
  const where = notificationId ? { id: notificationId, status: "FAILED" } : { status: "FAILED" };
  if (notificationId && !(await prisma.notification.findUnique({ where: { id: notificationId } }))) throw notFound("Notification");
  const { count } = await prisma.notification.updateMany({
    where,
    data: { status: "QUEUED", attempts: 0, nextRunAt: new Date(), lastError: null },
  });
  if (notificationId && count === 0) throw conflict("Notification is not in the failed queue");
  return { requeued: count };
}

module.exports = { saveContact, enqueue, createCampaign, campaignStats, list, listMine, retryFailed };
