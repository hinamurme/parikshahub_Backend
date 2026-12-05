const { z } = require("zod");

// Reusable Zod pieces shared by the services' validators.
const id = z.uuid();
const idParams = z.object({ id });
const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const phone = z.string().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number");
const option = z.enum(["A", "B", "C", "D"]);

const pageArgs = ({ page, pageSize }) => ({ skip: (page - 1) * pageSize, take: pageSize });

module.exports = { z, id, idParams, pagination, phone, option, pageArgs };
