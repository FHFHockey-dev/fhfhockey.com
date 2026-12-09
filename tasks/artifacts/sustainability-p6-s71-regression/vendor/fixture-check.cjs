const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { verifyExport, parseExport } = require("./verify-export.cjs");

module.exports = function checkCapturedFixture(socket, scope, recompute) {
  assert.match(socket, /^\/tmp\/fhfh-natural-pg\.[A-Za-z0-9]+$/);
  assert.match(scope.day, /^\d{4}-\d\d-\d\d$/);
  assert.match(scope.generation, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.match(scope.release, /^[0-9a-f]{40}$/);
  const sql = fs.readFileSync(__dirname + "/score-cycle.sql", "utf8");
  const text = execFileSync("/opt/homebrew/opt/postgresql@15/bin/psql",
    ["-XqAt", "-F", "|", "-v", "ON_ERROR_STOP=1", "-h", socket, "-p", "56220", "-d", "postgres"],
    {encoding:"utf8", maxBuffer:64 * 1024 * 1024, input:"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n" + sql +
      "\nEXECUTE sustainability_readback('" + scope.day + "','" + scope.generation + "','" + scope.release + "');\nROLLBACK;\n"});
  const data = parseExport(text);
  const verify = () => verifyExport(data, scope, recompute);
  const result = verify();
  assert.equal(result.accepted, 3015);
  assert.deepEqual(result.populations, {l3:753,l5:754,l10:754,l20:754});
  assert.deepEqual(result.excludedKeys.map(e => e.key).sort(), ["251/l3","755/l10","755/l20","755/l3","755/l5"]);
  assert(result.excludedKeys.every(e => e.reason === "missing_skill"));

  // A successful case must fail for the same kinds of disagreement the natural pilot could exhibit.
  data.push({section:"date_key", payload:{player_id:99999,season_id:scope.season-10001,window_code:"l10"}});
  assert.throws(verify, /outside frozen cohort/);
  data.pop();
  const score = data.find(r => r.section === "physical" && r.payload.score).payload.score;
  const prev = score.s_raw;
  score.s_raw += 1;
  assert.throws(verify, /Physical score or provenance/);
  score.s_raw = prev;
  const q = score.sustainability_quintile;
  score.sustainability_quintile = (q + 1) % 5;
  assert.throws(verify, /Quintile mismatch/);
  score.sustainability_quintile = q;
  data.find(r => r.section === "distribution").payload.distribution.percentiles.p50 += 1;
  assert.throws(verify, /percentile mismatch/);
  console.info("Readback export fixture", {accepted:result.accepted, excluded:result.excludedKeys.length,
    populations:result.populations, corruptExportsRejected:4});
};
