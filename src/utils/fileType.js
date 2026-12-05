// Detect a file's real type from its first bytes (never trust the client's MIME).
const SIGNATURES = [
  { mime: "application/pdf", bytes: [0x25, 0x50, 0x44, 0x46] },
  { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mime: "image/tiff", bytes: [0x49, 0x49, 0x2a, 0x00] },
  { mime: "image/tiff", bytes: [0x4d, 0x4d, 0x00, 0x2a] },
];

function detectMime(buffer) {
  const match = SIGNATURES.find(({ bytes }) => bytes.every((byte, i) => buffer[i] === byte));
  return match ? match.mime : null;
}

// An image is treated as corrupt when its signature is wrong or it is truncated
// (PNG must end with the IEND chunk, JPEG with the EOI marker).
function isCorruptImage(buffer) {
  const mime = detectMime(buffer);
  if (!mime || !mime.startsWith("image/")) return true;
  if (mime === "image/png") return buffer.subarray(-8, -4).toString("latin1") !== "IEND";
  if (mime === "image/jpeg") return !(buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9);
  return buffer.length < 64;
}

module.exports = { detectMime, isCorruptImage };
