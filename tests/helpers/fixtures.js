// Test data builders. They write straight into the owning service's tables
// (as a seed would) so each scenario can start from a precise state.
const { prisma } = require("./testUtils");
const storage = require("../../src/config/storage");
const { seededHash } = require("../../src/utils/crypto");
const { solidPng } = require("../../src/utils/png");

const DISTRICTS = ["LKO", "KNP", "VNS", "AGR"];

// centres: [{ code, district, seats, groundFloor }] - same capacity in every shift
async function createExam({ code = "TEST26", shifts = 2, centres, totalQuestions = 10, seed = 42 } = {}) {
  const exam = await prisma.exam.create({ data: { code, name: `Test Exam ${code}`, totalQuestions, allocationSeed: seed, status: "OPEN" } });
  const shiftRows = [];
  for (let i = 1; i <= shifts; i++) {
    shiftRows.push(
      await prisma.examShift.create({
        data: { examId: exam.id, code: `S${i}`, startsAt: new Date(`2027-03-0${i}T03:30:00Z`), endsAt: new Date(`2027-03-0${i}T05:30:00Z`) },
      }),
    );
  }
  const districts = {};
  for (const districtCode of new Set(centres.map((c) => c.district))) {
    districts[districtCode] = await prisma.district.upsert({
      where: { code: districtCode },
      create: { code: districtCode, name: `District ${districtCode}`, state: "UP" },
      update: {},
    });
  }
  const centreRows = [];
  for (const centre of centres) {
    const row = await prisma.examCentre.create({
      data: { code: centre.code, name: `Centre ${centre.code}`, address: `${centre.code} Road`, districtId: districts[centre.district].id },
    });
    for (const shift of shiftRows) {
      await prisma.centreCapacity.create({
        data: { centreId: row.id, shiftId: shift.id, totalSeats: centre.seats, groundFloorSeats: centre.groundFloor || 0 },
      });
    }
    centreRows.push(row);
  }
  return { exam, shifts: shiftRows, centres: centreRows };
}

// Deterministic pseudo-random candidates in the exam-service input table.
async function createEligibleCandidates(examId, count, { seed = 7, groundFloorEvery = 0, photoKey = null } = {}) {
  const rows = [];
  for (let i = 1; i <= count; i++) {
    const h = seededHash(seed, `cand-${i}`);
    const prefs = [...DISTRICTS].sort((a, b) => seededHash(h, a) - seededHash(h, b)).slice(0, 3);
    rows.push({
      examId,
      applicationId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      candidateId: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      candidateSnapshot: {
        fullName: `Candidate ${i}`,
        dateOfBirth: `199${i % 10}-0${(i % 9) + 1}-1${i % 10}`,
        gender: i % 2 ? "MALE" : "FEMALE",
        category: ["UR", "OBC", "SC", "ST", "EWS"][i % 5],
        isPwd: false,
        photoKey,
        applicationNumber: `APP-${i}`,
      },
      preferences: prefs,
      // a few identical timestamps on purpose, to exercise the seeded tie-break
      submittedAt: new Date(Date.UTC(2026, 9, 1, 10, 0, Math.floor(i / 3))),
      needsGroundFloor: groundFloorEvery > 0 && i % groundFloorEvery === 0,
      status: "ELIGIBLE",
    });
  }
  await prisma.seatAllocation.createMany({ data: rows });
  return rows;
}

async function storePhoto(key = "candidates/test/photo.png") {
  await storage.putObject(key, solidPng(60, 75, [210, 190, 170]), "image/png");
  return key;
}

module.exports = { createExam, createEligibleCandidates, storePhoto, DISTRICTS };
