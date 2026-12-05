// Demo data: `npm run db:seed` (runs automatically in Docker Compose).
// Safe to run repeatedly - it stops if the demo exam already exists.
//
// Staff logins (password Password@123):
//   admin@parikshahub.local, exam.controller@..., finance@..., scanning@...,
//   evaluator@..., results@..., notifications@..., rail.officer@..., centre.lko@...
// Candidate logins: phone 9800000001.. 9800000040, password Password@123
const bcrypt = require("bcryptjs");
const prisma = require("../src/config/database");
const config = require("../src/config/env");
const { seedReferenceData } = require("./referenceData");
const { ROLES } = require("../src/utils/roles");
const { solidPng } = require("../src/utils/png");
const { seededHash, sha256 } = require("../src/utils/crypto");
const authService = require("../src/services/application-service/services/authService");
const candidateService = require("../src/services/application-service/services/candidateService");
const applicationService = require("../src/services/application-service/services/applicationService");

const PASSWORD = "Password@123";
const EXAM_CODE = "SSC-CGL-27";
const DEMO_CANDIDATES = Number(process.env.DEMO_CANDIDATES || 40);
const DISTRICTS = [["LKO", "Lucknow"], ["KNP", "Kanpur Nagar"], ["VNS", "Varanasi"], ["AGR", "Agra"], ["PRY", "Prayagraj"]];

const STAFF = [
  ["Super Admin", "admin@parikshahub.local", "9000000001", ROLES.SUPER_ADMIN],
  ["Exam Controller", "exam.controller@parikshahub.local", "9000000002", ROLES.EXAM_CONTROLLER],
  ["Finance Officer", "finance@parikshahub.local", "9000000003", ROLES.FINANCE_OFFICER],
  ["Scanning Operator", "scanning@parikshahub.local", "9000000004", ROLES.SCANNING_OPERATOR],
  ["Evaluator", "evaluator@parikshahub.local", "9000000005", ROLES.EVALUATOR],
  ["Result Officer", "results@parikshahub.local", "9000000006", ROLES.RESULT_OFFICER],
  ["Notification Officer", "notifications@parikshahub.local", "9000000007", ROLES.NOTIFICATION_OFFICER],
];

async function createStaff(passwordHash, fullName, email, phone, roleCode, scopeId) {
  const role = await prisma.role.findUnique({ where: { code: roleCode } });
  await prisma.user.upsert({
    where: { phone },
    create: { fullName, email, phone, passwordHash, phoneVerifiedAt: new Date(), roles: { create: { roleId: role.id, scopeId } } },
    update: {},
  });
}

async function seedExam() {
  const exam = await prisma.exam.create({ data: { code: EXAM_CODE, name: "Combined Graduate Level Examination 2027", totalQuestions: 10, status: "OPEN", allocationSeed: 2027 } });
  const shifts = [];
  for (const [code, start] of [["S1", "2027-03-01T03:30:00Z"], ["S2", "2027-03-01T08:30:00Z"]]) {
    const startsAt = new Date(start);
    shifts.push(await prisma.examShift.create({ data: { examId: exam.id, code, startsAt, endsAt: new Date(startsAt.getTime() + 2 * 3600000) } }));
  }
  for (const [code, name] of DISTRICTS) {
    const district = await prisma.district.upsert({ where: { code }, create: { code, name, state: "Uttar Pradesh" }, update: {} });
    for (const n of [1, 2]) {
      const centre = await prisma.examCentre.create({
        data: { code: `${code}-0${n}`, name: `${name} Exam Centre ${n}`, address: `${n} Civil Lines, ${name}`, districtId: district.id },
      });
      for (const shift of shifts) await prisma.centreCapacity.create({ data: { centreId: centre.id, shiftId: shift.id, totalSeats: 6, groundFloorSeats: 2 } });
    }
  }
  return exam;
}

async function seedDepartments(passwordHash, examId) {
  const webhookUrl = process.env.DEMO_DEPARTMENT_WEBHOOK_URL || "http://department-simulator:5004/webhooks/parikshahub";
  const secret = process.env.DEPARTMENT_WEBHOOK_SECRET || "whsec_demo_department_secret";
  const rail = await prisma.department.create({
    data: {
      code: "RAIL",
      name: "Ministry of Railways",
      contactEmail: "recruitment@rail.gov.example",
      webhooks: { create: { url: webhookUrl, secret } },
      posts: { create: [{ examId, code: "CLERK", title: "Junior Clerk", vacancies: { UR: 4, OBC: 2, SC: 1, ST: 1, EWS: 1 }, priority: 1 }] },
    },
  });
  await prisma.department.create({
    data: {
      code: "POSTAL",
      name: "Department of Posts",
      contactEmail: "recruitment@post.gov.example",
      webhooks: { create: { url: webhookUrl, secret } },
      posts: { create: [{ examId, code: "MTS", title: "Multi Tasking Staff", vacancies: { UR: 3, OBC: 1, SC: 1 }, priority: 2 }] },
    },
  });
  await createStaff(passwordHash, "Railways Officer", "rail.officer@parikshahub.local", "9000000008", ROLES.DEPARTMENT_OFFICER, rail.id);
  await createStaff(passwordHash, "Lucknow Centre Manager", "centre.lko@parikshahub.local", "9000000009", ROLES.CENTRE_MANAGER, "LKO-01");
}

// Fixed demo hub key so the scanning simulator can be used straight away.
const seedHub = () =>
  prisma.scanningHub.create({ data: { code: "HUB-LKO", name: "Lucknow Scanning Hub", city: "Lucknow", apiKeyHash: sha256(process.env.DEMO_HUB_KEY || "hub_demo_key_lucknow") } });

// Candidates go through the real application-service code, so their events
// flow to the other services once those are running.
async function seedCandidates(examId) {
  const file = (buffer, name, mime) => ({ buffer, size: buffer.length, originalname: name, detectedMime: mime });
  for (let i = 1; i <= DEMO_CANDIDATES; i++) {
    const h = seededHash(2027, `demo-${i}`);
    const phone = `98${String(i).padStart(8, "0")}`;
    const category = ["UR", "UR", "OBC", "SC", "ST", "EWS"][h % 6];
    const { candidateId } = await authService.registerCandidate({
      fullName: `Demo Candidate ${String(i).padStart(2, "0")}`,
      fatherName: `Father ${i}`,
      phone,
      email: `candidate${i}@example.com`,
      password: PASSWORD,
      dateOfBirth: `199${h % 10}-0${(h % 9) + 1}-1${h % 10}`,
      gender: h % 3 === 0 ? "FEMALE" : "MALE",
      category,
      isPwd: i % 13 === 0,
    });
    await prisma.user.update({ where: { phone }, data: { phoneVerifiedAt: new Date() } });
    await candidateService.uploadPhoto(candidateId, file(solidPng(60, 75, [200, 160 + (i % 60), 140]), "photo.png", "image/png"));
    await candidateService.uploadDocument(candidateId, "ID_PROOF", file(Buffer.from(`%PDF-1.4 demo id ${i}`), "id.pdf", "application/pdf"));
    if (category !== "UR") await candidateService.uploadDocument(candidateId, "CATEGORY_CERTIFICATE", file(Buffer.from(`%PDF-1.4 cat ${i}`), "cat.pdf", "application/pdf"));
    if (i % 13 === 0) await candidateService.uploadDocument(candidateId, "DISABILITY_CERTIFICATE", file(Buffer.from(`%PDF-1.4 pwd ${i}`), "pwd.pdf", "application/pdf"));
    await candidateService.saveAddress(candidateId, { line1: `${i} Hazratganj`, city: "Lucknow", districtCode: "LKO", state: "Uttar Pradesh", pincode: "226001" });
    const preferences = DISTRICTS.map(([code]) => code).sort((a, b) => seededHash(h, a) - seededHash(h, b)).slice(0, 3);
    const application = await applicationService.createApplication(candidateId, { examId, preferences, needsScribe: i % 13 === 0, needsGroundFloor: false });
    await applicationService.submitApplication(candidateId, application.id);
  }
}

async function bootstrapProductionSuperAdmin() {
  const name = process.env.BOOTSTRAP_SUPER_ADMIN_NAME;
  const email = process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL;
  const phone = process.env.BOOTSTRAP_SUPER_ADMIN_PHONE;
  const password = process.env.BOOTSTRAP_SUPER_ADMIN_PASSWORD;
  if (![name, email, phone, password].every(Boolean)) return false;
  if (password.length < 16 || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    throw new Error("Bootstrap Super Admin password must be at least 16 characters with uppercase, digit, and symbol");
  }
  if (!/^[6-9]\d{9}$/.test(phone) || !/^\S+@\S+\.\S+$/.test(email)) {
    throw new Error("Bootstrap Super Admin email or phone is invalid");
  }
  const activeAdmins = await prisma.user.count({ where: { isActive: true, roles: { some: { role: { code: ROLES.SUPER_ADMIN, isActive: true } } } } });
  if (activeAdmins) return true;
  const role = await prisma.role.findFirst({ where: { code: ROLES.SUPER_ADMIN, isActive: true } });
  if (!role) throw new Error("SUPER_ADMIN role is not seeded");
  await prisma.user.create({
    data: {
      fullName: name,
      email,
      phone,
      passwordHash: await bcrypt.hash(password, 12),
      phoneVerifiedAt: new Date(),
      roles: { create: { roleId: role.id } },
    },
  });
  return true;
}

async function main() {
  await seedReferenceData(prisma);
  if (config.isProduction) {
    await bootstrapProductionSuperAdmin();
    console.log("Production RBAC reference data seeded; demo users and passwords were not created.");
    return;
  }
  if (await prisma.exam.findUnique({ where: { code: EXAM_CODE } })) {
    console.log("Demo data already present - nothing to do.");
    return;
  }
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  for (const [name, email, phone, role] of STAFF) await createStaff(passwordHash, name, email, phone, role);
  const exam = await seedExam();
  await seedDepartments(passwordHash, exam.id);
  await seedHub();
  await seedCandidates(exam.id);
  console.log(`Seeded exam ${EXAM_CODE} (id ${exam.id}), ${STAFF.length + 2} staff users, ${DEMO_CANDIDATES} candidates with submitted applications.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
