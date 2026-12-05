const { z, pagination } = require("../../../utils/validation");

exports.idempotencyHeader = z
  .string({ error: "Idempotency-Key header is required" })
  .regex(/^[A-Za-z0-9_-]{8,64}$/, "Idempotency-Key must be 8-64 characters (letters, digits, - or _)");

exports.gatewayCallback = z.object({
  eventId: z.string().min(1).max(100),
  orderId: z.string().min(1).max(100),
  gatewayPaymentId: z.string().max(100).nullable().optional(),
  status: z.enum(["SUCCESS", "FAILED"]),
  amountPaise: z.number().int().nonnegative(),
  currency: z.literal("INR"),
  reason: z.string().max(200).optional(),
}).superRefine((callback, context) => {
  if (callback.status === "SUCCESS" && !callback.gatewayPaymentId) {
    context.addIssue({ code: "custom", path: ["gatewayPaymentId"], message: "A successful callback must include its gateway transaction ID" });
  }
});

exports.waiver = z.object({ reason: z.string().trim().min(5).max(300) });
exports.refund = z.object({ reason: z.string().trim().min(5).max(300) });

exports.listQuery = pagination.extend({
  status: z.enum(["PENDING", "SUCCEEDED", "WAIVED", "REFUNDED"]).optional(),
  purpose: z.enum(["APPLICATION_FEE", "OBJECTION_FEE"]).optional(),
});

exports.refundListQuery = pagination.extend({ status: z.enum(["PENDING", "PROCESSED", "FAILED", "DEAD_LETTER"]).optional() });
exports.attemptListQuery = pagination.extend({ status: z.enum(["PENDING", "SUCCEEDED", "FAILED", "TIMED_OUT"]).optional() });
exports.callbackListQuery = pagination.extend({ status: z.string().trim().min(1).max(80).optional(), orderId: z.string().trim().min(1).max(100).optional() });
exports.auditListQuery = pagination.extend({ entityId: z.uuid().optional(), action: z.string().trim().min(1).max(100).optional() });
