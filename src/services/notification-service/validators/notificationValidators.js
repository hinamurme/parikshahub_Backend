const { z, id, pagination } = require("../../../utils/validation");

const templateCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,50}$/);

exports.receipt = z.object({
  messageId: z.string().min(1).max(100),
  reference: z.uuid().optional(), // our attempt id, echoed back by the vendor
  status: z.enum(["DELIVERED", "FAILED"]),
  channel: z.enum(["SMS", "WHATSAPP"]),
});

exports.createTemplate = z.object({ code: templateCode, body: z.string().trim().min(5).max(1000) });
exports.updateTemplate = z.object({ body: z.string().trim().min(5).max(1000).optional(), isActive: z.boolean().optional() });
exports.templateParams = z.object({ code: templateCode });

exports.campaign = z.object({
  name: z.string().trim().regex(/^[a-z0-9-]{3,60}$/, "Use lowercase letters, digits and dashes"),
  templateCode,
  variables: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  candidateIds: z.array(id).max(100000).optional(), // omit = every known candidate
});

exports.campaignParams = z.object({ name: z.string().min(3).max(60) });

exports.listQuery = pagination.extend({
  status: z.enum(["QUEUED", "SENDING", "AWAITING_DELIVERY", "DELIVERED", "FAILED"]).optional(),
  campaign: z.string().max(60).optional(),
});
