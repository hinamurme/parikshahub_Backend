const { z, id } = require("../../../utils/validation");

const vacancies = z
  .object({
    UR: z.number().int().min(0).default(0),
    OBC: z.number().int().min(0).default(0),
    SC: z.number().int().min(0).default(0),
    ST: z.number().int().min(0).default(0),
    EWS: z.number().int().min(0).default(0),
  })
  .strict();

const webhookUrl = z.url({ protocol: /^https?$/ });

exports.register = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/),
  name: z.string().trim().min(3).max(200),
  contactEmail: z.email(),
  webhookUrl: webhookUrl.optional(),
});

exports.update = z.object({ name: z.string().trim().min(3).max(200), contactEmail: z.email(), isActive: z.boolean() }).partial();
exports.webhook = z.object({ url: webhookUrl });

exports.createPost = z.object({
  examId: id,
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/),
  title: z.string().trim().min(3).max(200),
  vacancies,
  priority: z.number().int().min(1).max(1000).default(1),
});

exports.updatePost = z.object({ title: z.string().trim().min(3).max(200), vacancies, priority: z.number().int().min(1).max(1000) }).partial();
exports.postParams = z.object({ postId: id });
exports.selectionQuery = z.object({ revision: z.coerce.number().int().min(1).optional() });
