const prisma = require("../../../config/database");
const { notFound } = require("../../../utils/AppError");
const { cached, invalidate } = require("../../../utils/cache");
const { audit } = require("../../../utils/audit");

const EXAMS_CACHE = "exam:list";

const listExams = () =>
  cached(EXAMS_CACHE, 60, () => prisma.exam.findMany({ include: { shifts: { orderBy: { startsAt: "asc" } } }, orderBy: { createdAt: "desc" } }));

async function getExam(examId) {
  const exam = await prisma.exam.findUnique({ where: { id: examId }, include: { shifts: { orderBy: { startsAt: "asc" } } } });
  if (!exam) throw notFound("Exam");
  return exam;
}

async function createExam(data) {
  const exam = await prisma.exam.create({ data });
  await invalidate(EXAMS_CACHE);
  await audit({ action: "EXAM_CREATED", entityType: "Exam", entityId: exam.id });
  return exam;
}

async function updateExam(examId, data) {
  await getExam(examId);
  const exam = await prisma.exam.update({ where: { id: examId }, data });
  await invalidate(EXAMS_CACHE);
  await audit({ action: "EXAM_UPDATED", entityType: "Exam", entityId: examId, details: data });
  return exam;
}

async function addShift(examId, shift) {
  await getExam(examId);
  const created = await prisma.examShift.create({ data: { examId, ...shift } });
  await invalidate(EXAMS_CACHE);
  return created;
}

// ── scribes ──
const listScribeRequests = (examId, status) =>
  prisma.scribeRequirement.findMany({
    where: { status, allocation: { examId } },
    include: { allocation: { select: { applicationId: true, rollNumber: true, candidateSnapshot: true } } },
    orderBy: { createdAt: "asc" },
  });

async function reviewScribe(scribeId, data, reviewerId) {
  const scribe = await prisma.scribeRequirement.findUnique({ where: { id: scribeId } });
  if (!scribe) throw notFound("Scribe requirement");
  const updated = await prisma.scribeRequirement.update({ where: { id: scribeId }, data: { ...data, reviewedBy: reviewerId } });
  await audit({ action: `SCRIBE_${data.status}`, entityType: "ScribeRequirement", entityId: scribeId });
  return updated;
}

module.exports = { listExams, getExam, createExam, updateExam, addShift, listScribeRequests, reviewScribe };
