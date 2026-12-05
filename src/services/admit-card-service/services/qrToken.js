const config = require("../../../config/env");
const { hmac, safeEqual } = require("../../../utils/crypto");

// QR payload: base64url(JSON) + "." + HMAC. Anyone can read it, nobody can forge it.
function sign({ cardId, version, rollNumber }) {
  const payload = Buffer.from(JSON.stringify({ c: cardId, v: version, r: rollNumber })).toString("base64url");
  return `${payload}.${hmac(config.qrSigningSecret, payload).slice(0, 32)}`;
}

function verify(token) {
  const [payload, signature] = String(token).split(".");
  if (!payload || !signature || !safeEqual(hmac(config.qrSigningSecret, payload).slice(0, 32), signature)) return null;
  try {
    const { c, v, r } = JSON.parse(Buffer.from(payload, "base64url").toString());
    return { cardId: c, version: v, rollNumber: r };
  } catch {
    return null;
  }
}

module.exports = { sign, verify };
