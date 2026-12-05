// Runs the complete lifecycle twice with the same seed (scripts/scenarioRunner.js)
// and checks that every outcome is identical and every invariant holds.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { runScenario } = require("../../scripts/scenarioRunner");

test("the full pipeline is repeatable with a fixed seed", { timeout: 300000 }, async () => {
  const first = await runScenario({ seed: 99, candidates: 18, quiet: true });
  const second = await runScenario({ seed: 99, candidates: 18, quiet: true });

  assert.deepEqual(second.rows, first.rows);
  assert.equal(second.summary.fingerprint, first.summary.fingerprint);

  const s = first.summary;
  assert.equal(s.allocated + s.unallocated, 18);
  assert.equal(s.admitCards, s.allocated);
  assert.equal(s.resultRevisions, 2);
  assert.equal(s.ledgerMismatches, 0);
  assert.equal(s.undelivered, 0);
});
