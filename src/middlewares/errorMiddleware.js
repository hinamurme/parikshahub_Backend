const { ZodError } = require("zod");
const multer = require("multer");
const { Prisma } = require("@prisma/client");
const { AppError } = require("../utils/AppError");
const logger = require("../utils/logger");

function toResponse(error) {
  if (error instanceof AppError) return [error.statusCode, error.code, error.message, error.details];

  if (error instanceof ZodError) {
    const details = error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
    return [400, "VALIDATION_ERROR", "Request validation failed", details];
  }

  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return [status, "UPLOAD_ERROR", error.message];
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") return [409, "CONFLICT", "A record with these details already exists"];
    if (error.code === "P2025") return [404, "NOT_FOUND", "Resource not found"];
  }

  if (error.type === "entity.parse.failed") return [400, "BAD_JSON", "Malformed JSON body"];

  return [500, "INTERNAL_ERROR", "Something went wrong"];
}

// Central error handler: consistent { success:false, error:{ code, message, details } }.
// Internal error messages and stack traces are never sent to clients.
// eslint-disable-next-line no-unused-vars
function errorHandler(error, req, res, next) {
  const [status, code, message, details] = toResponse(error);
  if (status >= 500) logger.error("unhandled error", { error: error.message, stack: error.stack, path: req.path });
  res.status(status).json({ success: false, error: { code, message, details } });
}

function notFoundHandler(req, res) {
  res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: `Route ${req.method} ${req.path} not found` } });
}

module.exports = { errorHandler, notFoundHandler };
