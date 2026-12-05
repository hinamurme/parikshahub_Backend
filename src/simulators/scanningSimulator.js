const { sha256 } = require("../utils/crypto");
const { solidPng } = require("../utils/png");

// Scanning hub client. Uploads a batch of answer-sheet scans to the scanning
// service exactly like a hub would: create batch -> upload sheets -> complete.
// Switches (options or SIM_* env):
//   partialUpload: stop after N sheets (then run again to resume)
//   duplicateBatch: send the batch creation twice
//   corruptSequences: sheet numbers to send as corrupt (truncated) images
const sheetImage = (rollNumber) => solidPng(120, 160, [240, 240, 240 - (Number(rollNumber.slice(-3)) % 200)]);

function buildBatch({ batchCode, sheets }) {
  const manifest = sheets.map((s, i) => `${i + 1}:${s.rollNumber}:${sha256(sheetImage(s.rollNumber))}`).join("\n");
  return { batchCode, sheets, manifestSha256: sha256(manifest) };
}

async function request(baseUrl, hubKey, method, path, body, form) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "x-hub-key": hubKey, ...(form ? {} : { "content-type": "application/json" }) },
    body: form || (body && JSON.stringify(body)),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

// sheets: [{ rollNumber, responses }]
async function uploadBatch({ baseUrl, hubKey, examId, shiftId, batchCode, sheets, partialUpload = 0, duplicateBatch = false, corruptSequences = [] }) {
  const batch = buildBatch({ batchCode, sheets });
  const createBody = { batchCode, examId, shiftId, expectedSheets: sheets.length, manifestSha256: batch.manifestSha256 };
  let created = await request(baseUrl, hubKey, "POST", "/api/scanning/batches", createBody);
  if (duplicateBatch) created = await request(baseUrl, hubKey, "POST", "/api/scanning/batches", createBody);
  if (created.status >= 400) throw new Error(`batch creation failed: ${JSON.stringify(created.body)}`);
  const batchId = created.body.data.id;

  // Resume: only send what the server does not have yet.
  const status = await request(baseUrl, hubKey, "GET", `/api/scanning/batches/${batchId}`);
  const missing = status.body.data.missingSequences;
  const toSend = partialUpload ? missing.slice(0, partialUpload) : missing;

  for (const sequence of toSend) {
    const sheet = sheets[sequence - 1];
    let image = sheetImage(sheet.rollNumber);
    if (corruptSequences.includes(sequence)) image = image.subarray(0, image.length - 20); // truncated scan
    const form = new FormData();
    form.append("rollNumber", sheet.rollNumber);
    form.append("responses", JSON.stringify(sheet.responses));
    form.append("imageSha256", sha256(image));
    form.append("image", new Blob([image]), `${sequence}.png`);
    const uploaded = await request(baseUrl, hubKey, "PUT", `/api/scanning/batches/${batchId}/sheets/${sequence}`, null, form);
    if (uploaded.status >= 400) throw new Error(`sheet ${sequence} failed: ${JSON.stringify(uploaded.body)}`);
  }

  if (partialUpload && toSend.length < missing.length) {
    return { batchId, duplicate: created.body.data.duplicate, uploaded: toSend.length, completed: false };
  }
  const completed = await request(baseUrl, hubKey, "POST", `/api/scanning/batches/${batchId}/complete`);
  return { batchId, duplicate: created.body.data.duplicate, uploaded: toSend.length, completed: completed.status === 200, summary: completed.body.data };
}

// CLI: node src/simulators/scanningSimulator.js <batch.json>
// batch.json: { baseUrl, hubKey, examId, shiftId, batchCode, sheets: [...] }
if (require.main === module) {
  const input = require(require("node:path").resolve(process.argv[2]));
  uploadBatch({
    ...input,
    partialUpload: Number(process.env.SIM_PARTIAL_UPLOAD || input.partialUpload || 0),
    duplicateBatch: process.env.SIM_DUPLICATE_BATCH === "true" || input.duplicateBatch,
  })
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}

module.exports = { uploadBatch, buildBatch, sheetImage };
