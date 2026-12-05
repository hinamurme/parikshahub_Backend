const PDFDocument = require("pdfkit");
const QRCode = require("qrcode");

const formatTime = (iso) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

// Renders the admit card PDF and returns it as a Buffer.
async function renderAdmitCard({ details, version, qrToken, photo }) {
  const qrPng = await QRCode.toBuffer(qrToken, { errorCorrectionLevel: "M", width: 160 });
  const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: `Admit Card ${details.rollNumber}` } });
  const chunks = [];
  doc.on("data", (chunk) => chunks.push(chunk));
  const done = new Promise((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  doc.fontSize(18).text("ParikshaHub - Admit Card", { align: "center" });
  doc.fontSize(12).text(details.examName, { align: "center" }).moveDown(1.5);

  const top = doc.y;
  if (photo) doc.image(photo, 420, top, { fit: [110, 130] });
  doc.image(qrPng, 420, top + 140, { fit: [110, 110] });

  const rows = [
    ["Roll Number", details.rollNumber],
    ["Name", details.candidate.fullName],
    ["Father's Name", details.candidate.fatherName || "-"],
    ["Date of Birth", details.candidate.dateOfBirth],
    ["Category", details.candidate.category],
    ["Centre", `${details.centre.name} (${details.centre.code})`],
    ["Address", details.centre.address],
    ["District", details.centre.district],
    ["Shift", details.shift.code],
    ["Reporting / Start", formatTime(details.shift.startsAt)],
    ["Ends", formatTime(details.shift.endsAt)],
    ["Seat", `${details.seatNumber}${details.isGroundFloor ? " (ground floor)" : ""}`],
  ];
  if (details.needsScribe) rows.push(["Scribe", "Permitted (bring scribe approval)"]);

  doc.y = top;
  for (const [label, value] of rows) {
    doc.fontSize(10).font("Helvetica-Bold").text(`${label}:`, 50, doc.y, { continued: true, width: 350 });
    doc.font("Helvetica").text(` ${value}`, { width: 350 });
    doc.moveDown(0.4);
  }

  doc.moveDown(2).fontSize(9).text(`Card version ${version}. Only the latest version is valid; scan the QR code to verify.`, 50);
  doc.text("Carry this card and an original photo ID. Electronic devices are not allowed.");
  doc.end();
  return done;
}

module.exports = { renderAdmitCard };
