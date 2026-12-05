const express = require("express");

// Every simulator exposes its failure switches:
//   GET  /__switches          -> current values
//   POST /__switches {...}    -> change them at runtime (e.g. {"timeout": true})
// Defaults come from SIM_<NAME> environment variables (e.g. SIM_TIMEOUT=true).
function createSwitchboard(defaults) {
  const switches = {};
  for (const [name, value] of Object.entries(defaults)) {
    const fromEnv = process.env[`SIM_${name.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`];
    switches[name] = fromEnv === undefined ? value : typeof value === "number" ? Number(fromEnv) : fromEnv === "true";
  }

  const router = express.Router();
  router.get("/__switches", (req, res) => res.json(switches));
  router.post("/__switches", (req, res) => {
    for (const [name, value] of Object.entries(req.body || {})) if (name in switches) switches[name] = value;
    res.json(switches);
  });
  return { switches, router };
}

function startSimulator(app, port, name) {
  return app.listen(port, () => console.log(JSON.stringify({ simulator: name, port, message: "listening" })));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = { createSwitchboard, startSimulator, sleep };
