const multer = require("multer");
const { badRequest } = require("../utils/AppError");
const { detectMime } = require("../utils/fileType");

// Files are kept in memory (small, size-limited) and streamed to object storage
// by the service. The real type is detected from the bytes, not the header.
const RULES = {
  document: { maxBytes: 2 * 1024 * 1024, mimes: ["application/pdf", "image/jpeg", "image/png"] },
  photo: { maxBytes: 500 * 1024, mimes: ["image/jpeg", "image/png"] },
  sheetImage: { maxBytes: 5 * 1024 * 1024, mimes: ["image/png", "image/jpeg", "image/tiff"] },
};

function upload(kind, field = "file", { allowCorrupt = false } = {}) {
  const rule = RULES[kind];
  const parser = multer({ storage: multer.memoryStorage(), limits: { fileSize: rule.maxBytes, files: 1 } }).single(field);

  return (req, res, next) => {
    parser(req, res, (error) => {
      if (error) return next(error);
      if (!req.file) return next(badRequest(`A file is required in field "${field}"`));
      const mime = detectMime(req.file.buffer);
      req.file.detectedMime = mime;
      // Scanning keeps corrupt images (they go to manual review); others reject them.
      if (!allowCorrupt && !rule.mimes.includes(mime)) {
        return next(badRequest(`Unsupported file type. Allowed: ${rule.mimes.join(", ")}`));
      }
      next();
    });
  };
}

module.exports = { upload };
