const { prisma } = require("./testUtils");
const hubService = require("../../src/services/scanning-service/services/hubService");

const EXAM = "50000000-0000-4000-8000-000000000001";
const SHIFT = "50000000-0000-4000-8000-000000000002";

const roll = (i) => `TEST26${String(i).padStart(6, "0")}`;

// Sheets with a fixed, predictable pattern of answers.
function makeSheets(from, to) {
  return Array.from({ length: to - from + 1 }, (_, k) => {
    const i = from + k;
    const responses = Object.fromEntries(Array.from({ length: 10 }, (_, q) => [String(q + 1), "ABCD"[(i + q) % 4]]));
    return { rollNumber: roll(i), responses };
  });
}

async function markPresent(from, to, shiftId = SHIFT) {
  await prisma.attendance.createMany({
    data: Array.from({ length: to - from + 1 }, (_, k) => ({ examId: EXAM, shiftId, rollNumber: roll(from + k), centreCode: "LKO-01", status: "PRESENT", markedBy: "manager" })),
  });
}

const registerHub = (code = "HUB-LKO") => hubService.registerHub({ code, name: `Hub ${code}`, city: "Lucknow" });

module.exports = { EXAM, SHIFT, roll, makeSheets, markPresent, registerHub };
