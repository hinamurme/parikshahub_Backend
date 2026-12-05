// Role-based access control policy: the ONE definition of who may do what.
//
// It is persisted into the identity schema (Permission, Role, RolePermission)
// by prisma/referenceData.js, which GET /api/auth/me reads; a test checks the
// database and this file never drift apart. Request-time checks derive a
// user's permissions from the roles in their signed token using this map,
// so every service can authorise without reading the identity database.
//
// Data scoping (own candidate record, own department, own centre) is enforced
// on top of these permissions inside the services, using the token's
// candidateId / scopes. See docs/permissions.md for the full matrix.
const { ROLES } = require("./roles");

const PERMISSIONS = Object.freeze({
  "candidate:self": "Manage own profile, documents, applications, payments, admit cards, objections and results",
  "candidate:read": "View candidate records (phone numbers masked)",
  "application:read": "View and list any candidate's application",
  "exam:manage": "Configure exams, shifts, districts and centres",
  "allocation:run": "Run and inspect seat allocation, review scribe requests, cancel centres",
  "admitcard:manage": "List, regenerate and invalidate admit cards",
  "admitcard:verify": "Verify an admit card QR code at the gate",
  "centre:read": "View centres and seating (centre managers: own centre only)",
  "attendance:mark": "Mark attendance (own centre only)",
  "attendance:read": "View attendance summaries",
  "payment:manage": "View payments, grant waivers, refunds and reconciliation",
  "scanning:operate": "View scanning hubs and batches, resolve manual reviews",
  "answerkey:manage": "Create answer keys (including drafts), re-scoring, view scores",
  "objection:review": "Review answer key objections",
  "result:manage": "Compute result revisions, view marks and ranks, rebuild merit lists",
  "result:publish": "Schedule the publication of a result revision",
  "notification:manage": "Manage templates, campaigns and failed notifications",
  "department:read": "View own department, posts, selections and deliveries",
  "department:manage": "Edit own department, posts and webhooks; retry deliveries",
  "department:admin": "Register and list all departments",
  "user:manage": "Create staff accounts and assign roles",
  "hub:manage": "Register scanning hubs",
  "platform:admin": "Platform operations (e.g. move the test clock outside production)",
  "user.read": "View user accounts",
  "user.create": "Create staff accounts",
  "user.update": "Update user details and account status",
  "user.delete": "Remove eligible user accounts",
  "user.manage_roles": "Assign roles to users",
  "candidate.update": "Update candidate records",
  "candidate.verify": "Verify candidate information",
  "application.create": "Create applications",
  "application.update": "Update applications",
  "application.submit": "Submit applications",
  "payment.read": "View payment records",
  "payment.verify": "Verify payments",
  "payment.refund": "Process eligible refunds",
  "payment.reconcile": "Reconcile payment records",
  "exam.read": "View examination configuration",
  "exam.create": "Create examinations",
  "exam.update": "Update examinations",
  "exam.manage_schedule": "Manage examination dates and shifts",
  "centre.create": "Create examination centres",
  "centre.update": "Update centre information",
  "centre.allocate": "Allocate and reallocate candidates",
  "centre.manage_capacity": "Manage centre capacity",
  "scanning.read": "View scanning batches",
  "scanning.upload": "Upload scanning batches",
  "scanning.process": "Process scanned sheets",
  "scanning.retry": "Retry failed scanning batches",
  "evaluation.read": "View evaluation queues and scores",
  "evaluation.score": "Score answer sheets",
  "evaluation.manual_review": "Review scoring and objections manually",
  "evaluation.rescore": "Rescore answer sheets",
  "result.read": "View results",
  "result.generate": "Generate result revisions",
  "result.revise": "Revise published results",
  "department.view_merit_list": "View assigned department merit lists",
  "department.manage_selection": "Manage department selections",
  "audit.read": "View audit history",
});

// Legacy route names remain supported while admin-assigned granular codes
// resolve to the same existing API guards.
const PERMISSION_ALIASES = Object.freeze({
  "candidate:self": ["candidate.update", "application.create", "application.update", "application.submit"],
  "candidate:read": ["candidate.read"],
  "application:read": ["application.read"],
  "exam:manage": ["exam.create", "exam.update", "exam.manage_schedule"],
  "allocation:run": ["centre.allocate"],
  "centre:read": ["centre.read"],
  "payment:manage": ["payment.read", "payment.verify", "payment.refund", "payment.reconcile"],
  "scanning:operate": ["scanning.read", "scanning.upload", "scanning.process", "scanning.retry"],
  "answerkey:manage": ["evaluation.read", "evaluation.score", "evaluation.rescore"],
  "objection:review": ["evaluation.manual_review"],
  "result:manage": ["result.read", "result.generate", "result.revise"],
  "result:publish": ["result.publish"],
  "department:read": ["department.read", "department.view_merit_list"],
  "department:manage": ["department.manage", "department.manage_selection"],
  "department:admin": ["department.manage"],
  "user:manage": ["user.read", "user.create", "user.update", "user.manage_roles"],
  "audit:read": ["audit.read"],
});

// "candidate:self" means acting on one's OWN candidate record, which only
// candidate accounts have; it is not a management permission.
const PLATFORM = Object.keys(PERMISSIONS).filter((p) => p !== "candidate:self");

const ROLE_PERMISSIONS = Object.freeze({
  // Platform-level management: every management permission, granted explicitly.
  [ROLES.SUPER_ADMIN]: PLATFORM,
  [ROLES.CANDIDATE]: ["candidate:self", "candidate.update", "application.create", "application.update", "application.submit"],
  [ROLES.EXAM_CONTROLLER]: ["candidate:read", "application:read", "exam:manage", "allocation:run", "admitcard:manage", "admitcard:verify", "centre:read", "attendance:read", "candidate.read", "application.read", "exam.read", "exam.create", "exam.update", "exam.manage_schedule", "centre.read", "centre.allocate", "centre.manage_capacity"],
  // Finance: money only - no scoring, no result publishing, no exam set-up.
  [ROLES.FINANCE_OFFICER]: ["payment:manage", "application:read", "payment.read", "payment.verify", "payment.refund", "payment.reconcile", "application.read"],
  // Scanning: sheets only - no payments, no candidate administration.
  [ROLES.SCANNING_OPERATOR]: ["scanning:operate", "attendance:read", "scanning.read", "scanning.upload", "scanning.process", "scanning.retry"],
  [ROLES.EVALUATOR]: ["answerkey:manage", "objection:review", "evaluation.read", "evaluation.score", "evaluation.manual_review", "evaluation.rescore"],
  [ROLES.RESULT_OFFICER]: ["result:manage", "result:publish", "result.read", "result.generate", "result.publish", "result.revise"],
  [ROLES.NOTIFICATION_OFFICER]: ["notification:manage"],
  // Department officers: their own department's data only (scoped in the service).
  [ROLES.DEPARTMENT_OFFICER]: ["department:read", "department:manage", "department.read", "department.view_merit_list", "department.manage_selection"],
  // Centre managers: their own centre only (scoped in the service).
  [ROLES.CENTRE_MANAGER]: ["centre:read", "attendance:mark", "attendance:read", "admitcard:verify", "centre.read"],
});

const ROLE_DETAILS = Object.freeze({
  [ROLES.SUPER_ADMIN]: { panelName: "Super Admin Panel", description: "Full platform administration" },
  [ROLES.CANDIDATE]: { panelName: "Candidate Portal", description: "Candidate self-service access" },
  [ROLES.EXAM_CONTROLLER]: { panelName: "Exam Operations Panel", description: "Examination configuration and allocation" },
  [ROLES.FINANCE_OFFICER]: { panelName: "Finance Management Panel", description: "Payments, refunds and reconciliation" },
  [ROLES.CENTRE_MANAGER]: { panelName: "Centre Management Panel", description: "Assigned centre operations" },
  [ROLES.SCANNING_OPERATOR]: { panelName: "Scanning Operations Panel", description: "Scanning batch processing" },
  [ROLES.EVALUATOR]: { panelName: "Evaluation Panel", description: "Answer key and evaluation workflows" },
  [ROLES.DEPARTMENT_OFFICER]: { panelName: "Department Panel", description: "Assigned department selection workflows" },
  [ROLES.RESULT_OFFICER]: { panelName: "Results Panel", description: "Result revision and publication" },
  [ROLES.NOTIFICATION_OFFICER]: { panelName: "Notifications Panel", description: "Notification delivery management" },
});

function permissionsFor(roles = []) {
  const set = new Set();
  for (const role of roles) for (const permission of ROLE_PERMISSIONS[role] || []) set.add(permission);
  return [...set].sort();
}

function expandPermissions(permissions = []) {
  const set = new Set(permissions);
  for (const [legacy, granular] of Object.entries(PERMISSION_ALIASES)) {
    if (set.has(legacy)) granular.forEach((permission) => set.add(permission));
    else if (granular.some((permission) => set.has(permission))) set.add(legacy);
  }
  return [...set].sort();
}

const can = (user, permission) => Boolean(user?.permissions?.includes(permission) || PERMISSION_ALIASES[permission]?.some((p) => user?.permissions?.includes(p)));

module.exports = { PERMISSIONS, PERMISSION_ALIASES, ROLE_DETAILS, ROLE_PERMISSIONS, permissionsFor, expandPermissions, can };
