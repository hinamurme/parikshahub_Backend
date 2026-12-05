class AppError extends Error {
  constructor(statusCode, message, code = "ERROR", details) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (message, details) => new AppError(400, message, "BAD_REQUEST", details);
const unauthorized = (message = "Authentication required") => new AppError(401, message, "UNAUTHORIZED");
const forbidden = (message = "You do not have access to this resource") => new AppError(403, message, "FORBIDDEN");
const notFound = (what = "Resource") => new AppError(404, `${what} not found`, "NOT_FOUND");
const conflict = (message, details) => new AppError(409, message, "CONFLICT", details);
const unprocessable = (message, details) => new AppError(422, message, "UNPROCESSABLE", details);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict, unprocessable };
