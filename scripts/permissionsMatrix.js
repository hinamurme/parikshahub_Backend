// Prints the role/permission and endpoint/permission matrices as Markdown,
// read from the live policy and the real Express routers (no hand-kept copy).
//
//   npm run docs:permissions
process.env.LOG_LEVEL = "silent";
const { routeTable } = require("./routeTable");
const { PERMISSIONS, ROLE_PERMISSIONS } = require("../src/utils/permissions");
const { ROLE_NAMES } = require("../src/utils/roles");

const PUBLIC_NOTES = {
  "POST /api/payments/callbacks/gateway": "public, HMAC signature of the gateway",
  "POST /api/notifications/delivery-receipts": "public, HMAC signature of the vendor",
};

const roles = Object.keys(ROLE_PERMISSIONS);
const code = (text) => "`" + text + "`";
const out = [];

out.push("### Roles x permissions\n");
out.push(`| Permission | ${roles.map((r) => ROLE_NAMES[r]).join(" | ")} |`);
out.push(`|---|${roles.map(() => ":-:").join("|")}|`);
for (const permission of Object.keys(PERMISSIONS)) {
  out.push(`| ${code(permission)} | ${roles.map((r) => (ROLE_PERMISSIONS[r].includes(permission) ? "✓" : "")).join(" | ")} |`);
}

out.push("\n### Endpoints\n");
out.push("| Method | Endpoint | Requires (any of) | Roles allowed |");
out.push("|---|---|---|---|");
for (const route of routeTable()) {
  const key = `${route.method} ${route.pattern}`;
  let requires;
  let allowed;
  if (!route.auth) {
    requires = PUBLIC_NOTES[key] || "public";
    allowed = "everyone";
  } else if (!route.permissions) {
    requires = "signed in";
    allowed = "any signed-in user (own account only)";
  } else {
    requires = route.permissions.map(code).join(", ") + (route.needsCandidateProfile ? " + candidate profile" : "") + (route.hubKey ? " (or hub key)" : "");
    allowed = roles
      .filter((r) => ROLE_PERMISSIONS[r].some((p) => route.permissions.includes(p)) && (!route.needsCandidateProfile || r === "CANDIDATE"))
      .map((r) => ROLE_NAMES[r])
      .join(", ");
  }
  out.push(`| ${route.method} | ${code(route.pattern)} | ${requires} | ${allowed} |`);
}

console.log(out.join("\n"));
process.exit(0);
