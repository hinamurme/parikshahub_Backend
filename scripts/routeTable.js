// Every API route with what protects it, read from the real Express routers.
// Used by the RBAC test and by the permissions matrix generator.
const { loadServices } = require("../src/app");
const { authenticate } = require("../src/middlewares/authMiddleware");

function routeTable() {
  const rows = [];
  for (const service of loadServices()) {
    for (const [base, router] of service.routes) {
      let routerAuth = false; // set once router.use(authenticate) has been passed
      for (const layer of router.stack) {
        if (!layer.route) {
          if (layer.handle === authenticate) routerAuth = true;
          continue;
        }
        const handles = layer.route.stack.map((l) => l.handle);
        const hubKey = handles.some((h) => h.name === "authenticateHubOrOperator");
        const guard = handles.find((h) => Array.isArray(h.permissions));
        for (const method of Object.keys(layer.route.methods)) {
          rows.push({
            method: method.toUpperCase(),
            pattern: `${base}${layer.route.path === "/" ? "" : layer.route.path}`,
            auth: routerAuth || hubKey || handles.includes(authenticate),
            hubKey,
            permissions: guard?.permissions || null,
            needsCandidateProfile: Boolean(guard?.needsCandidateProfile),
          });
        }
      }
    }
  }
  return rows;
}

module.exports = { routeTable };
