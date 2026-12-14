const { isDeepStrictEqual } = require("node:util");

const windows = ["l3", "l5", "l10", "l20"];
const sections = ["header", "page", "physical", "date_key", "distribution"];
const stats = ["shp", "oishp", "ipp", "ppshp"];
const percentiles = [10, 20, 25, 40, 50, 60, 75, 80, 90];

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

function scoreKey(row) {
  return row.player_id + "/" + row.window_code;
}

function index(rows, key, label) {
  const result = new Map();
  for (const row of rows) {
    const id = key(row);
    check(!result.has(id), "Duplicate " + label);
    result.set(id, row);
  }
  return result;
}

function match(row, fields, label) {
  check(row && Object.entries(fields).every(([k, value]) => isDeepStrictEqual(row[k], value)), label);
}

function close(observed, expected) {
  return Number.isFinite(observed) && Math.abs(observed - expected) <= 1e-9 * Math.max(1, Math.abs(expected));
}

// This is the unaligned, tuples-only psql output of the single approved prepared SELECT.
function parseExport(text) {
  return text.trimEnd().split("\n").map(line => {
    const i = line.indexOf("|");
    check(i > 0 && sections.includes(line.slice(0, i)), "Unknown or malformed export record");
    return { section: line.slice(0, i), payload: JSON.parse(line.slice(i + 1)) };
  });
}

function verifyDistribution(row, scores, identity) {
  const n = scores.length;
  check(n > 0, "Empty published window");
  scores.sort((a, b) => a.s_100 - b.s_100 || a.player_id - b.player_id);
  match(row, { ...identity, population_count: n, minimum: scores[0].s_100, maximum: scores[n-1].s_100 },
    "Distribution identity, bounds or population mismatch");
  const mean = scores.reduce((sum, s) => sum + s.s_100, 0) / n;
  const stdev = Math.sqrt(scores.reduce((sum, s) => sum + (s.s_100 - mean) ** 2, 0) / n);
  check(close(row.mean, mean) && close(row.stdev, stdev), "Distribution moments mismatch");
  check(Object.keys(row.percentiles).length === percentiles.length, "Incomplete percentile set");
  for (const p of percentiles) {
    const pos = (n - 1) * p / 100;
    const lo = scores[Math.floor(pos)].s_100;
    const hi = scores[Math.ceil(pos)].s_100;
    check(close(row.percentiles["p" + p], lo + (pos % 1) * (hi - lo)), "Distribution percentile mismatch");
  }
  let i = 0;
  for (let q = 0; q < 5; q++) {
    const size = Math.floor(n / 5) + (q < n % 5 ? 1 : 0);
    for (let j = 0; j < size; j++) check(scores[i++].sustainability_quintile === q, "Quintile mismatch");
  }
}

function verifyExport(rows, { day, season, generation, release }, recompute) {
  const data = Object.fromEntries(sections.map(section => [section, []]));
  for (const {section, payload} of rows) {
    check(sections.includes(section) && payload && typeof payload === "object", "Invalid export section");
    data[section].push(payload);
  }
  check(data.header.length === 1 && data.page.length === 4 && data.distribution.length === 4,
    "Incomplete or duplicate cycle, pages or distributions");
  check(data.date_key.length < 4001, "Reverse date-index sentinel reached");
  const [cycle] = data.header;
  match(cycle, {snapshot_date:day, season_id:season, generation, release_sha:release, inputs_complete:true}, "Cycle scope mismatch");
  check(Number.isInteger(cycle.player_count) && cycle.player_count > 0 && cycle.player_count <= 1000, "Invalid cohort size");
  check(cycle.config.active === true && cycle.league_inputs.length > 0 && cycle.league_inputs.length <= 1500, "Invalid frozen config or references");
  check(cycle.league_inputs.every((ref, i, all) =>
    Number.isSafeInteger(ref.player_id) && ref.player_id > 0 &&
    ["C","L","R","LW","RW","D"].includes(ref.position_code) &&
    (i === 0 || all[i-1].player_id <= ref.player_id)), "League reference order or eligibility mismatch");
  const identities = {season_id:season, snapshot_date:day, model_version:cycle.config.score_model_version, config_hash:cycle.config.config_hash};
  const forward = index(data.physical, scoreKey, "forward slot");
  const reverse = index(data.date_key, scoreKey, "reverse key");
  const pages = index(data.page, p => p.page_offset, "page offset");
  const distributions = index(data.distribution, d => d.code, "distribution window");
  const scores = Object.fromEntries(windows.map(w => [w, []]));
  const excludedKeys = [];
  let previousId = 0;
  for (const offset of [0, 250, 500, 750]) {
    const page = pages.get(offset);
    check(page && page.snapshot_date === day && Number.isFinite(Date.parse(page.recorded_at)) &&
      /^[a-f0-9]{64}$/.test(page.input_digest) && page.input_digest === page.recomputed_digest, "Unsealed or mismatched page");
    const count = Math.max(0, Math.min(250, cycle.player_count - offset));
    check(page.inputs.length === count && page.outcomes.length === count * 4, "Page length mismatch");
    const positions = new Map();
    for (const input of page.inputs) {
      check(Number.isSafeInteger(input.player_id) && input.player_id > previousId && ["F","D"].includes(input.position_group), "Frozen cohort order or eligibility mismatch");
      previousId = input.player_id;
      positions.set(previousId, input.position_group);
      check(input.luck.length === 16 && new Set(input.luck.map(l => l.window_code + "/" + l.stat_code)).size === 16 &&
        input.luck.every(l => windows.includes(l.window_code) && stats.includes(l.stat_code)), "Window Z membership mismatch");
      check(Array.isArray(input.games) && input.games.length <= 20 && input.games.every((g,i) =>
        /^\d{4}-\d\d-\d\d$/.test(g.date) && g.date <= day && (!i || g.date <= input.games[i-1].date)), "Dated game input mismatch");
    }
    // Normalize as the writer's JSON request does (including negative zero).
    const replay = JSON.parse(JSON.stringify(recompute(day, cycle, page.inputs)));
    check(replay.length === count * 4 && isDeepStrictEqual(page.outcomes, replay), "Stored outcomes differ from frozen scorer replay");
    for (const outcome of replay) {
      const key = scoreKey(outcome);
      const slot = forward.get(key);
      check(slot && slot.page_offset === offset, "Missing or misplaced physical probe");
      forward.delete(key);
      if (outcome.status === "excluded") {
        check(slot.score === null && !reverse.has(key), "Physically present excluded key");
        excludedKeys.push({key, reason:outcome.reason});
        continue;
      }
      check(outcome.status === "written", "Failed score outcome");
      const s = slot.score;
      match(s, {...identities, player_id:outcome.player_id, window_code:outcome.window_code, position_group:positions.get(outcome.player_id),
        s_raw:outcome.score.s_raw, s_100:outcome.score.s_100,
        components:{...outcome.score.components, qualificationGeneration:generation, qualificationInputDigest:page.input_digest}}, "Physical score or provenance mismatch");
      check(reverse.get(key)?.season_id === season, "Accepted key absent from dated reverse inventory");
      reverse.delete(key);
      scores[outcome.window_code].push(s);
    }
  }
  check(forward.size === 0 && reverse.size === 0, "Extra physical or reverse key outside frozen cohort");
  const written = data.date_key.length;
  match(cycle.final_receipt, {status:"finalized", generation, scoreRows:written, snapshotRows:4}, "Final receipt mismatch");
  for (const w of windows) {
    verifyDistribution(distributions.get(w)?.distribution, scores[w], {...identities, config_revision:cycle.config.model_version, window_code:w});
  }
  return {day, season, generation, release, cohort:cycle.player_count, accepted:written, excludedKeys,
    populations:Object.fromEntries(windows.map(w => [w, scores[w].length])), quintiles:written};
}

module.exports = {parseExport, verifyExport};
