import { describe, expect, it } from "vitest";
import { emptyWorkspace } from "lib/rosterAutopsy/manual";
import type { Observation, Result } from "lib/tradeValue/contracts";
import type { OfficePlayer } from "../types";
import { emptyOfficeData } from "../workspace";
import { compareManualTrade, tradePeriods, type ManualOffer } from "./manualTrade";
import { compareDeskTrade, discoverTrades, MAX_SEND, MAX_TARGETS, type Search } from "./tradeDiscovery";
import { prepareYahooDesk } from "./yahooDesk";
import { replayFrame } from "./yahooRehearsal.fixture";
import { verifyYahooQualification, type QualificationProof } from "./yahooQualification";
import { tradeDeskExample, yahooTradeExample as example } from "./tradeDeskExample";
import {
  adaptYahooPlanningRead, evaluateTradeValuation, normalizeManualLeague, normalizeYahooLeague,
  type Impact, type ManualSnapshot, type TradeRequest, type YahooSnapshot,
} from ".";

const day = "2026-12-12", asOf = day + "T12:00:00Z";
const from = "2026-12-14", through = "2026-12-15", timeZone = "America/New_York";
const scope = { leagueId: "477.l.1", seasonId: 20262027 };
const games = [{ team: "NYR", date: from }, { team: "BOS", date: from },
  { team: "BOS", date: through }, { team: "DAL", date: through }];
const teams = ["NYR", "BOS", "DAL"];
const player = (id: string, team: string, eligibility: string, status: OfficePlayer["status"] = "active"): OfficePlayer =>
  ({ id, name: id, team, eligibility, status });
const mine = [player("wing", "NYR", "LW"), player("flex", "BOS", "D/LW"), player("anchor", "DAL", "D", "bench")];
const theirs = [player("defender", "BOS", "D"), player("peer-flex", "BOS", "LW/D")];
const free = [player("wire-d", "BOS", "D", "bench"), player("wire-w", "NYR", "LW", "bench"),
  player("wrong-position", "BOS", "C", "bench"), player("claim", "BOS", "D", "bench")];
type Mode = "points" | "categories";

function manual(mode: Mode = "points"): ManualSnapshot {
  return structuredClone({
    ...scope, asOf, availability: { "wire-d": "available", "wire-w": "available", "wrong-position": "available", claim: "claim" },
    office: {
      ...emptyOfficeData(), principalId: null, slots: { ...emptyWorkspace().slots, LW: "1", D: "1" }, slotsReviewed: true,
      league: { name: "Example", teamName: "Home", teamCount: 2, capacity: 3, timeZone, scoring: mode, lineupMode: "daily",
        metrics: [{ key: "G", weight: mode === "points" ? 3 : 1, direction: "higher" }, { key: "BLK", weight: 1, direction: "higher" }] },
      own: { id: "home", name: "Home", players: mine, reviewed: true, asOf: day }, rosterAsOf: day,
      peers: [{ id: "away", name: "Away", players: theirs, reviewed: true, asOf: day }],
      wire: free, wireComplete: true, wireAsOf: day, schedule: { from, through, games, teams, asOf: day },
    },
  } satisfies ManualSnapshot);
}

function yahoo(mode: Mode = "points"): YahooSnapshot {
  const evidence = { source: "synthetic-yahoo", asOf, seasonId: scope.seasonId, completeness: "complete" as const };
  const roster = (rows: OfficePlayer[]) => rows.map(p => ({ playerId: p.id, position: p.status }));
  return structuredClone({
    leagueName: "Example", teamName: "Home", teamCount: 2, scheduleTeams: teams,
    peers: [{ teamKey: "away", name: "Away", roster: roster(theirs), evidence }],
    wireIds: free.map(p => p.id).reverse(), scannedPlayers: free.length,
    snapshot: {
      context: { ...scope, provider: "yahoo", teamId: "home", asOf, timeZone, startDate: from, endDate: through },
      roster: roster(mine).reverse(), lockedAssignments: [],
      rules: { lineupMode: "daily", rosterSlots: { D: 1, BN: 1, LW: 1 }, unsupported: [],
        scoring: { mode, weights: { GOALS: 3, BLOCKED_SHOTS: 1 },
          categories: [{ key: "BLOCKS", direction: "higher" }, { key: "GOALS", direction: "higher" }] } },
      games: games.map(g => ({ teamAbbreviation: g.team, date: g.date, status: "scheduled" as const })).reverse(),
      players: [...mine, ...theirs, ...free].map(p => ({
        id: p.id, name: p.name, teamAbbreviation: p.team, eligiblePositions: p.eligibility.split("/").reverse(),
        eligibilityVerified: true, playerClass: "skater" as const, ownership: 99,
        availability: p.id === "claim" ? "waivers" as const : free.includes(p) ? "free_agent" as const : "rostered" as const,
      })),
      evidence: { rules: { ...evidence }, roster: { ...evidence }, availability: { ...evidence }, schedule: { ...evidence } },
    },
  } satisfies YahooSnapshot);
}

function request(): TradeRequest {
  return {
    peerTeamId: "away", giveId: "wing", takeId: "defender", categoryPriority: { mine: "BLK", theirs: "G" },
    policy: { decisionAt: day + "T12:05:00Z", maxAgeMs: 3_600_000, marketMaxAgeMs: 86_400_000 },
    scenario: { ...scope, from, through, asOf, source: "synthetic conditional rates", perStart: {
      wing: { G: 1, BLK: 0 }, flex: { G: 1, BLK: 1 }, anchor: { G: 0, BLK: 6 },
      defender: { G: 0, BLK: 4 }, "peer-flex": { G: 1, BLK: 1 },
      "wire-d": { G: 0, BLK: 4 }, "wire-w": { G: 0, BLK: 0 },
      claim: { G: 10, BLK: 10 }, "wrong-position": { G: 20, BLK: 20 },
    } },
  };
}

function available<T>(result: Result<T>): T {
  if (result.status !== "available") throw Error(result.reasons.join(", "));
  return result.value;
}
function benchmark(impact: Impact, side: "incoming" | "outgoing", metric: string) {
  const role = available(impact.replacement)[side][0];
  return available(role.benchmarks).find(b => b.metric === metric);
}

describe("Front Office one-for-one offline valuation", () => {
  it.each(["points", "categories"] as const)("normalizes manual and synthetic Yahoo %s inputs to the same economics", mode => {
    const a = normalizeManualLeague(manual(mode)), b = normalizeYahooLeague(yahoo(mode));
    const manualResult = evaluateTradeValuation(a, request()), yahooResult = evaluateTradeValuation(b, request());
    expect(manualResult.provenance.source).toBe("manual");
    expect(yahooResult.provenance.source).toBe("yahoo");
    expect(yahooResult.provenance.wire.asOf).toBe(asOf);
    expect(available(yahooResult.mine).after.usable).toBe(4);
    expect(available(yahooResult.theirs).after.usable).toBe(3);
    expect({ ...yahooResult, provenance: manualResult.provenance }).toStrictEqual(manualResult);
    expect({ ...b, source: a.source, rulesEvidence: a.rulesEvidence, wireEvidence: a.wireEvidence,
      teams: b.teams.map((team, i) => ({ ...team, evidence: a.teams[i].evidence })),
      schedule: { ...b.schedule, evidence: a.schedule.evidence } }).toStrictEqual(a);
  });

  it("audits both sides, reassigns a dual-eligible player and benches the extra scheduled game", () => {
    const result = evaluateTradeValuation(normalizeManualLeague(manual()), request());
    const home = available(result.mine), away = available(result.theirs);
    expect(home.before.totals).toEqual({ G: 3, BLK: 8, FP: 17 });
    expect(home.after.totals).toEqual({ G: 2, BLK: 12, FP: 18 });
    expect(home.meters).toEqual([{ metric: "FP", unit: "league_points", direction: "higher", before: 17, after: 18, delta: 1 }]);
    expect(home).toMatchObject({ scheduledDelta: 1, usableDelta: 0, before: { scheduled: 4, usable: 4 }, after: { scheduled: 5, usable: 4 } });
    expect(home.before.days[0].starters).toContainEqual(expect.objectContaining({ playerId: "flex", slotId: "D#1" }));
    expect(home.after.days[0].starters).toContainEqual(expect.objectContaining({ playerId: "flex", slotId: "LW#1" }));
    expect(home.after.days[1].benched).toEqual(["defender"]);
    expect(away).toMatchObject({ outgoing: "defender", incoming: "wing", scheduledDelta: -1, usableDelta: -1,
      before: { totals: { G: 2, BLK: 10, FP: 16 } }, after: { totals: { G: 3, BLK: 2, FP: 11 } }, meters: [{ delta: -5 }] });
    for (const lineup of [home.before, home.after, away.before, away.after]) {
      for (const d of lineup.days) {
        expect(new Set(d.starters.map(s => s.playerId)).size).toBe(d.starters.length);
        expect(new Set(d.starters.map(s => s.slotId)).size).toBe(d.starters.length);
      }
    }
    expect(benchmark(home, "incoming", "FP")).toMatchObject({ alternativeId: "wire-d", alternativeStarts: 1,
      playerMarginal: 4, replacementMarginal: 4, aboveReplacement: 0 });
    expect(benchmark(away, "outgoing", "FP")).toMatchObject({ playerMarginal: 8, replacementMarginal: 8 });
    expect(benchmark(home, "outgoing", "FP")).toMatchObject({ alternativeId: "wire-w", aboveReplacement: 3 });
    expect(result.grade).toEqual({ status: "unavailable", reasons: ["unvalidated_grading_rule"] });
    expect(result.market.status).toBe("unavailable");
  });

  it("applies changed league weights and allows an empty slot instead of a negative points start", () => {
    const input = manual();
    input.office.league.metrics[0].weight = 6;
    const weighted = evaluateTradeValuation(normalizeManualLeague(input), request());
    expect(available(weighted.mine).meters[0]).toMatchObject({ before: 26, after: 24, delta: -2 });
    input.office.league.metrics[0].weight = -1;
    expect(available(evaluateTradeValuation(normalizeManualLeague(input), request()).mine).before.days[0].benched).toEqual(["wing"]);
  });

  it("reverses goals versus blocks scarcity when only the available replacements change", () => {
    const initial = manual("categories");
    const scenario = request();
    const first = evaluateTradeValuation(normalizeManualLeague(initial), scenario);
    const home = available(first.mine), away = available(first.theirs);
    expect(home.meters).toMatchObject([{ metric: "BLK", delta: 4 }, { metric: "G", delta: -1 }]);
    expect(away.meters).toMatchObject([{ metric: "BLK", delta: -8 }, { metric: "G", delta: 1 }]);
    expect(benchmark(home, "outgoing", "G")?.aboveReplacement).toBe(1);
    expect(benchmark(home, "incoming", "BLK")?.aboveReplacement).toBe(0);
    const changed = manual("categories");
    changed.office.wire = [player("goal-scorer", "NYR", "LW", "bench"), player("other-d", "BOS", "D", "bench")];
    changed.availability = { "goal-scorer": "available", "other-d": "available" };
    scenario.scenario.perStart["goal-scorer"] = { G: 1, BLK: 0 };
    scenario.scenario.perStart["other-d"] = { G: 0, BLK: 0 };
    const next = evaluateTradeValuation(normalizeManualLeague(changed), scenario);
    expect(available(next.mine).meters).toEqual(home.meters);
    expect(benchmark(available(next.mine), "outgoing", "G")?.aboveReplacement).toBe(0);
    expect(benchmark(available(next.mine), "incoming", "BLK")?.aboveReplacement).toBe(4);
    expect(benchmark(available(next.theirs), "outgoing", "BLK")?.aboveReplacement).toBe(8);
  });

  it("keeps a lower-is-better category's raw delta separate from its replacement advantage", () => {
    const input = manual("categories"), trade = request();
    input.office.league.metrics.push({ key: "PIM", weight: 1, direction: "lower" });
    for (const stats of Object.values(trade.scenario.perStart)) stats.PIM = 0;
    trade.scenario.perStart.wing.PIM = 2;
    trade.scenario.perStart["wire-d"].PIM = 4;
    const home = available(evaluateTradeValuation(normalizeManualLeague(input), trade).mine);
    expect(home.meters).toContainEqual({ metric: "PIM", direction: "lower", unit: "category_total", before: 2, after: 0, delta: -2 });
    expect(benchmark(home, "incoming", "PIM")).toMatchObject({ direction: "lower", aboveReplacement: 4 });
  });
});

describe("coverage and replacement evidence", () => {
  it("tests the free agent's actual lineup path and keeps each category's alternative separate", () => {
    const input = manual("categories"), trade = request();
    input.office.wire.push(player("a-scorer", "NYR", "D", "bench"), player("b-blocker", "DAL", "D", "bench"));
    Object.assign(input.availability, { "a-scorer": "available", "b-blocker": "available" });
    trade.scenario.perStart["a-scorer"] = { G: 2, BLK: 1 };
    trade.scenario.perStart["b-blocker"] = { G: 0, BLK: 8 };
    const home = available(evaluateTradeValuation(normalizeManualLeague(input), trade).mine);
    // Eight blocks on day two displace six from Anchor. Four on day one add all four.
    expect(available(home.replacement).incoming[0]).toMatchObject({ slot: "D", available: 3 });
    expect(benchmark(home, "incoming", "BLK")).toMatchObject({ alternativeId: "wire-d", replacementMarginal: 4 });
    expect(benchmark(home, "incoming", "G")).toMatchObject({ alternativeId: "a-scorer", replacementMarginal: 2,
      alternativeTotals: { G: 4, BLK: 9 }, aboveReplacement: -2 });
    trade.scenario.perStart["b-blocker"].BLK = null;
    const missing = available(evaluateTradeValuation(normalizeManualLeague(input), trade).mine);
    expect(available(missing.replacement).incoming[0].benchmarks.status).toBe("unavailable");
    expect(benchmark(missing, "outgoing", "G")?.aboveReplacement).toBe(1);
  });

  it("does not substitute a claim, ineligible player, or unscanned catalog entry for a missing free agent", () => {
    const input = yahoo();
    input.wireIds = input.wireIds.filter(id => id !== "wire-d");
    input.scannedPlayers = input.wireIds.length;
    const home = available(evaluateTradeValuation(normalizeYahooLeague(input), request()).mine);
    expect(available(home.replacement).incoming[0]).toMatchObject({ available: 0,
      benchmarks: { status: "unavailable", reasons: ["no_eligible_free_agent"] } });
  });

  it.each(["partial wire", "missing team", "wire conflict", "unknown availability", "unmatched availability", "old wire"])(
    "preserves the two validated lineups but withholds replacement for %s", problem => {
      const input = manual();
      if (problem === "partial wire") input.office.wireComplete = false;
      if (problem === "missing team") input.office.league.teamCount = 3;
      if (problem === "wire conflict") {
        input.office.wire.push({ ...theirs[0], id: "duplicate-defender" });
        input.availability["duplicate-defender"] = "available";
      }
      if (problem === "unknown availability") delete input.availability["wire-d"];
      if (problem === "unmatched availability") input.availability.unlisted = "available";
      if (problem === "old wire") input.office.wireAsOf = "2026-12-05";
      const result = evaluateTradeValuation(normalizeManualLeague(input), request());
      expect(available(result.mine).replacement.status).toBe("unavailable");
      expect(available(result.theirs).replacement.status).toBe("unavailable");
      expect(available(result.mine).meters[0].delta).toBe(1);
    });

  it("rejects an unmatched scan, stale availability, and an unverified free agent even on a completed read", () => {
    const unmatched = yahoo(), stale = yahoo(), gap = yahoo();
    unmatched.scannedPlayers = unmatched.wireIds.length + 1;
    stale.snapshot.evidence.availability.asOf = "2026-12-12T08:00:00Z";
    gap.snapshot.players.find(p => p.id === "wire-d")!.eligibilityVerified = false;
    for (const input of [unmatched, stale, gap]) {
      expect(available(evaluateTradeValuation(normalizeYahooLeague(input), request()).mine).replacement.status).toBe("unavailable");
    }
  });

  it("rejects contradictory ownership even when the two selected rosters agree", () => {
    const input = manual();
    input.office.league.teamCount = 3;
    input.office.peers.push({ id: "third", name: "Third", reviewed: true, asOf: day, players: [mine[0]] });
    const result = evaluateTradeValuation(normalizeManualLeague(input), request());
    expect(result.mine).toEqual({ status: "unavailable", reasons: ["conflicting_roster_ownership"] });
    expect(result.theirs).toEqual(result.mine);
  });

  it.each(["old", "future", "wrong season", "unreviewed opponent", "missing schedule", "duplicate game",
    "reserve", "inactive capacity", "duplicate player", "unverified eligibility", "locked", "weekly", "partial scoring",
    "missing stats", "stale rates", "wrong league rates"])(
    "withholds unsupported trade impacts for %s", problem => {
      const input = yahoo(), trade = request();
      const { snapshot } = input;
      if (problem === "old") trade.policy.decisionAt = day + "T14:00:00Z";
      if (problem === "future") snapshot.context.asOf = day + "T12:06:00Z";
      if (problem === "wrong season") snapshot.evidence.rules.seasonId = 20252026;
      if (problem === "unreviewed opponent") input.peers[0].evidence.completeness = "partial";
      if (problem === "missing schedule") input.scheduleTeams = ["BOS", "NYR"];
      if (problem === "duplicate game") snapshot.games.push(snapshot.games[0]);
      if (problem === "reserve") {
        snapshot.rules.rosterSlots.IR = 1;
        snapshot.roster.find(p => p.playerId === "wing")!.position = "IR";
      }
      if (problem === "inactive capacity") snapshot.rules.rosterSlots = { LW: 1, D: 1, IR: 1 };
      if (problem === "duplicate player") input.peers[0].roster.push({ playerId: "wing", position: "bench" });
      if (problem === "unverified eligibility") snapshot.players[0].eligiblePositions.push("unknown");
      if (problem === "locked") snapshot.lockedAssignments.push({ date: from, playerId: "wing", slotId: "LW#1" });
      if (problem === "weekly") snapshot.rules.lineupMode = "weekly";
      if (problem === "partial scoring") snapshot.evidence.rules.completeness = "unknown";
      if (problem === "missing stats") trade.scenario.perStart.wing.G = null;
      if (problem === "stale rates") trade.scenario.asOf = day + "T10:00:00Z";
      if (problem === "wrong league rates") trade.scenario.leagueId = "other";
      const result = evaluateTradeValuation(normalizeYahooLeague(input), trade);
      expect(result.mine.status).toBe("unavailable");
      expect(result.theirs.status).toBe("unavailable");
      expect(result.grade.status).toBe("unavailable");
    });

  it("requires a declared category priority for each side and refuses to add ratios", () => {
    const input = manual("categories"), trade = request();
    trade.categoryPriority = { mine: "G", theirs: "" };
    const result = evaluateTradeValuation(normalizeManualLeague(input), trade);
    expect(available(result.mine).priority).toBe("G");
    expect(result.theirs).toMatchObject({ status: "unavailable", reasons: ["category_priority_required"] });
    input.office.league.metrics.push({ key: "GAA", direction: "lower", weight: 1 });
    expect(evaluateTradeValuation(normalizeManualLeague(input), request()).mine.status).toBe("unavailable");
  });
});

describe("Yahoo qualification", () => {
  // Fictional pre-filter receipts and elapsed times. Neither a live request log nor
  // a reconstruction from the loader's filtered player catalog. One hour is test-only.
  const pair = { giveId: "11", playerId: "21" };
  const stopped = { status: "stop", lineups: false, slotDepth: false, replacement: false };
  const limited = { status: "partial", lineups: true, slotDepth: false, replacement: false };
  const passed = { status: "pass", reason: "selected-pair", lineups: true, slotDepth: true, replacement: true };
  function exercise() {
    const frame = replayFrame("league-a", "complete", 0);
    const at = (time: string) => day + "T" + time + ":00.000Z";
    const scope = { leagueId: "league-a", seasonId: 20262027 };
    const row = (playerId: string, eligibility: string, position = "active") =>
      ({ key: "453.p.1" + playerId, playerId, position, eligiblePositions: eligibility.split("/") });
    const order = ["settings", "owner", "scoreboard", "rosters", "wire-0"] as const;
    const proof: QualificationProof = {
      selection: { authorized: true, ...scope, teamId: "team-a", peerId: "league-a-peer", startDate: from, endDate: through, timeZone },
      rosterTeamIds: ["team-a", "league-a-peer"],
      snapshotId: "yahoo:team-a:" + at("12:00"),
      attempts: order.map((resource, i) => ({ resource, startMs: i * 100, endMs: i * 100 + 80, status: 200 })),
      home: { declared: 3, asOf: at("11:59"), openForModel: true,
        rows: [row("11", "LW"), row("12", "LW/D"), row("13", "D", "bench")] },
      peer: { declared: 3, asOf: at("11:58"), openForModel: true,
        rows: [row("21", "D", "bench"), row("22", "LW/D"), row("23", "D")] },
      pages: [{ ...scope, start: 0, declared: 4, observedAt: at("11:50"), population: 4,
        rows: ["31", "32", "33", "34"].map(playerId => ({
          key: "453.p.1" + playerId, playerId, ownership: playerId === "34" ? "waivers" : "freeagents",
        })) }],
    };
    return { frame, proof, page: proof.pages[0], verify: () => verifyYahooQualification(frame, proof, pair) };
  }

  it("requires independent review even when the saved read reports success and a complete page", () => {
    const { frame, proof, verify } = exercise();
    const raw = replayFrame("league-a", "raw", 0);
    expect(raw.read.capabilities.availability).toBe(true);
    expect(verifyYahooQualification(raw, proof, pair)).toEqual({ ...stopped, reason: "unverified-review" });
    frame.names.name = "PRIVATE_LABEL";
    frame.read.capabilities.diagnostics = ["PRIVATE_DIAGNOSTIC"];
    const before = structuredClone({ frame, proof });
    expect(verify()).toEqual(passed);
    expect({ frame, proof }).toEqual(before);
  });

  it("requires each independent input and rejects a provider error inside an otherwise successful result", () => {
    const { frame, proof, verify } = exercise();
    frame.read.code = "PRIVATE_PROVIDER_TEXT";
    expect(verify()).toEqual({ ...stopped, reason: "scope-or-read-failure" });
    delete frame.read.code;
    delete frame.scenario;
    expect(verify()).toEqual({ ...stopped, reason: "missing-projections" });
    frame.read.snapshot.evidence.schedule.completeness = "partial";
    expect(verify()).toEqual({ ...stopped, reason: "schedule-coverage-or-freshness" });
    proof.rosterTeamIds.pop();
    expect(verify()).toEqual({ ...stopped, reason: "missing-participant" });
    delete frame.review!.confirmedSettingsAsOf;
    expect(verify()).toEqual({ ...stopped, reason: "unverified-review" });
  });

  it("rejects unbound selections, cross-league pages and a different snapshot", () => {
    for (const change of [{ authorized: false }, { leagueId: "other" }, { peerId: "other" }, { startDate: day }, { timeZone: "UTC" }]) {
      const { proof, verify } = exercise();
      Object.assign(proof.selection, change);
      expect(verify()).toMatchObject(stopped);
    }
    const { proof, page, verify } = exercise();
    page.leagueId = "other";
    expect(verify()).toEqual({ ...stopped, reason: "wrong-page-scope" });
    page.leagueId = proof.selection.leagueId;
    proof.snapshotId = "other";
    expect(verify()).toEqual({ ...stopped, reason: "scope-or-read-failure" });
  });

  it("stops at a failed or redirected request, retry, overlap, timeout or exhausted budget", () => {
    const { proof, verify } = exercise();
    const log = proof.attempts;
    for (const status of [302, 401, 403, 429, 500]) {
      log[4].status = status;
      expect(verify()).toEqual({ ...stopped, reason: "failed-read" });
    }
    log[4].status = 200;
    log[4].startMs = log[3].startMs;
    expect(verify()).toEqual({ ...stopped, reason: "unsafe-attempts" });
    Object.assign(log[4], { startMs: 400, endMs: 10_400 });
    expect(verify()).toEqual({ ...stopped, reason: "unsafe-attempts" });
    Object.assign(log[4], { startMs: 44_000, endMs: 45_000 });
    expect(verify()).toEqual({ ...stopped, reason: "unsafe-attempts" });
    log[4] = { ...log[3], startMs: 400, endMs: 480 };
    expect(verify()).toEqual({ ...stopped, reason: "unsafe-attempts" });
    log.push(log[4], log[4]);
    expect(verify()).toEqual({ ...stopped, reason: "over-budget" });
  });

  it.each(["home", "peer"] as const)("stops on stale, truncated, duplicate, unmatched or locked %s roster", side => {
    const { frame, proof, verify } = exercise();
    const roster = proof[side];
    roster.openForModel = false;
    expect(verify()).toEqual({ ...stopped, reason: "roster-time-or-lock" });
    roster.openForModel = true;
    roster.declared++;
    expect(verify()).toEqual({ ...stopped, reason: "roster-count" });
    roster.declared--;
    const first = roster.rows[0];
    roster.rows[0] = roster.rows[1];
    expect(verify()).toEqual({ ...stopped, reason: "roster-identity" });
    roster.rows[0] = { ...first, playerId: null };
    expect(verify()).toEqual({ ...stopped, reason: "roster-identity" });
    roster.rows[0] = { ...first, eligiblePositions: ["C"] };
    expect(verify()).toEqual({ ...stopped, reason: "roster-position" });
    roster.rows[0] = first;
    roster.asOf = day + "T11:00:59.000Z";
    if (side === "peer") frame.review!.opponent!.asOf = roster.asOf;
    else frame.read.snapshot.evidence.roster.asOf = roster.asOf;
    expect(verify()).toEqual({ ...stopped, reason: "roster-coverage-or-freshness" });
  });

  it.each(["weekly", "ratio", "missing", "locked", "unmatched"] as const)("withholds comparisons for %s", variant => {
    expect(verifyYahooQualification(replayFrame("league-a", variant, 0), exercise().proof, pair)).toMatchObject(stopped);
  });

  it("keeps comparisons but withholds wire claims on truncation, missing end proof or missing original rows", () => {
    const { proof, page, verify } = exercise();
    page.rows.pop();
    expect(verify()).toEqual({ ...limited, reason: "page-count" });
    page.declared--;
    expect(verify()).toEqual({ ...limited, reason: "population-count" });
    page.population = null;
    expect(verify()).toEqual({ ...limited, reason: "no-terminal-page" });
    page.population = 3;
    expect(verify()).toEqual({ ...limited, reason: "scan-mismatch" });
    proof.pages = [];
    proof.attempts.pop();
    expect(verify()).toEqual({ ...limited, reason: "no-original-scan" });
  });

  it("distinguishes unmatched, duplicate, conflicting and unknown wire rows from a confirmed absence", () => {
    const { frame, page, verify } = exercise();
    const first = page.rows[0];
    page.rows[0] = { ...first, playerId: null };
    expect(verify()).toEqual({ ...limited, reason: "wire-identity" });
    page.rows[0] = { ...first, ownership: "unknown" };
    expect(verify()).toEqual({ ...limited, reason: "wire-status" });
    page.rows[0] = page.rows[1];
    expect(verify()).toEqual({ ...limited, reason: "duplicate-wire-key" });
    page.rows[0] = first;
    const { players } = frame.read.snapshot;
    players.find(p => p.id === "31")!.nhlId = players.find(p => p.id === "11")!.nhlId;
    expect(verify()).toEqual({ ...limited, reason: "wire-identity" });
  });

  it("keeps stale wire or incomplete league coverage independent from the two fresh teams", () => {
    const { frame, proof, page, verify } = exercise();
    proof.rosterTeamIds.push(proof.selection.teamId);
    expect(verify()).toEqual({ ...limited, reason: "incomplete_league_rosters" });
    proof.rosterTeamIds.pop();
    frame.review!.teamCount = 12;
    proof.rosterTeamIds.push(...Array.from({ length: 10 }, (_, i) => "other-team-" + i));
    expect(verify()).toEqual({ ...limited, reason: "incomplete_league_rosters" });
    frame.review!.teamCount = 2;
    proof.rosterTeamIds.length = 2;
    page.observedAt = day + "T10:50:00.000Z";
    expect(verify()).toEqual({ ...limited, reason: "page-clock" });
    frame.review!.scan!.asOf = frame.read.snapshot.evidence.availability.asOf = page.observedAt;
    expect(verify()).toEqual({ ...limited, reason: "incomplete_or_stale_wire" });
  });

  it("excludes an unavailable claim even after its stated clearance and never promotes it to a benchmark", () => {
    const { frame, page, verify } = exercise();
    const defender = frame.read.snapshot.players.find(p => p.id === "31")!;
    defender.waiverClearsAt = day + "T10:00:00.000Z";
    defender.availability = "waivers";
    expect(verify()).toEqual({ ...limited, reason: "wire-status" });
    page.rows[0].ownership = "waivers";
    expect(verify()).toEqual({ ...limited, slotDepth: true, reason: "no-free-alternative" });
  });

  it("separates known positional depth from a missing alternative projection", () => {
    const { frame, verify } = exercise();
    delete frame.scenario!.perStart["31"];
    expect(verify()).toEqual({ ...limited, slotDepth: true, reason: "missing-alternative-evidence" });
  });

  it("checks both pages before matching and refuses a full second page as proof of exhaustion", () => {
    const { frame, proof, page, verify } = exercise();
    const { players } = frame.read.snapshot;
    const base = players.find(p => p.id === "33")!;
    function fill(target: typeof page, length: number) {
      while (target.rows.length < length) {
        const id = String(1000 + target.start + target.rows.length), key = "453.p." + id;
        target.rows.push({ key, playerId: id, ownership: "freeagents" });
        players.push({ ...base, id, name: "Extra " + id, nhlId: Number(id), providerId: key });
        frame.review!.scan!.providerIds.push(key);
      }
      target.declared = length;
      target.population = length && length < 25 ? target.start + length : null;
    }
    fill(page, 25);
    expect(verify()).toEqual({ ...limited, reason: "no-terminal-page" });
    proof.attempts.push({ resource: "wire-25", startMs: 500, endMs: 580, status: 200 });
    const last: typeof page = { ...page, start: 25, rows: [] };
    proof.pages.push(last);
    fill(last, 0);
    expect(verify()).toEqual(passed);
    fill(last, 1);
    expect(verify()).toEqual(passed);
    proof.attempts[5].resource = "wire-0";
    expect(verify()).toEqual({ ...stopped, reason: "unsafe-attempts" });
    proof.attempts[5].resource = "wire-25";
    page.population = 27;
    expect(verify()).toEqual({ ...limited, reason: "unstable-total" });
    page.population = null;
    last.start = 50;
    expect(verify()).toEqual({ ...limited, reason: "noncontiguous-pages" });
    last.start = 25;
    last.rows.push(page.rows[24]);
    last.declared++;
    expect(verify()).toEqual({ ...limited, reason: "duplicate-wire-key" });
    last.rows.pop();
    fill(last, 25);
    expect(verify()).toEqual({ ...limited, reason: "no-terminal-page" });
  });
});

describe("Yahoo Trade Desk rehearsal", () => {
  function find(step: number, variant: "complete" | "partial" = "complete") {
    const frame = replayFrame("league-a", variant, step);
    const desk = prepareYahooDesk(frame);
    if (!desk.context) throw Error(desk.problems.join(" "));
    const search: Search = { periodId: desk.context.outlook!.id, need: "FP", peerPriority: "", giveIds: ["11"],
      targets: [{ peerId: desk.peer!.id, playerId: "21" }], immediate: false };
    const report = discoverTrades({ context: desk.context, search, confirmedAt: frame.policy.decisionAt });
    return { ...desk, context: desk.context, first: report.suggestions[0] };
  }

  it("keeps the saved loader evidence separate from synthetic reviews and projections", () => {
    const raw = replayFrame("league-a", "raw", 0);
    expect(raw.read).toStrictEqual(example().read);
    const unverified = prepareYahooDesk(raw);
    expect(unverified.context).toBeNull();
    expect(unverified.peer).toBeUndefined();
    expect(unverified.wireProblem).toContain("roster");
    expect(unverified.problems.join(" ")).toMatch(/Scoring.*Opponent.*projections/);
    const { league, first } = find(0);
    expect(first.result.league.source).toBe("yahoo");
    expect([league.schedule.evidence, league.rulesEvidence, league.wireEvidence, ...league.teams.map(t => t.evidence)]
      .map(r => r.asOf?.slice(11, 16))).toEqual(["11:28", "11:30", "11:50", "11:58", "11:59"]);
    expect(first.result.trade.scenario.asOf).toContain("11:57");
    expect(league.teams.find(t => t.id === "team-a")!.players.find(p => p.id === "12")?.eligibility).toBe("LW/D");
    expect(league.wire.find(w => w.player.id === "34")?.availability).toBe("claim");
    expect(league.wire.some(w => w.player.id === "41")).toBe(false);
  });

  it("changes the waiver alternative without changing either lineup, then retires old offers across refreshes and leagues", () => {
    const before = find(0), after = find(1);
    const a = before.first.result, b = after.first.result;
    expect(before.first.kind).toBe("both");
    expect([a.mine, a.theirs].map(s => [s.meters[0].before, s.meters[0].after])).toEqual([[17, 19], [14, 16]]);
    for (const side of ["mine", "theirs"] as const) {
      expect(a[side].before).toStrictEqual(b[side].before);
      expect(a[side].after).toStrictEqual(b[side].after);
    }
    expect(benchmark(a.mine, "incoming", "FP")).toMatchObject({ alternativeId: "31", aboveReplacement: 3 });
    expect(benchmark(b.mine, "incoming", "FP")).toMatchObject({ alternativeId: "34", aboveReplacement: 0, alternativeTotals: { FP: 19 } });
    expect(b.mine.after.days[1].benched).toEqual(["21"]);
    expect(compareDeskTrade(after.context, before.first.offer, asOf).ok).toBe(false);
    const edit = compareDeskTrade(after.context, { ...after.first.offer, playerId: "23" }, asOf);
    expect(edit.ok && [edit.mine.meters[0].delta, edit.theirs.meters[0].delta]).toEqual([3, 0]);
    const next = find(2);
    expect(next.first).toBeUndefined();
    expect(next.home.players.map(p => p.id)).toEqual(["12", "13", "32"]);
    expect(next.league.wire.find(w => w.player.id === "11")?.availability).toBe("claim");
    expect(compareDeskTrade(next.context, after.first.offer, asOf).ok).toBe(false);
    const another = prepareYahooDesk(replayFrame("league-b", "complete", 0));
    expect(compareDeskTrade(another.context!, before.first.offer, asOf).ok).toBe(false);
    expect(another.league.rules.metrics.find(m => m.key === "G")?.weight).toBe(2);
    expect(a.league.rules.metrics.find(m => m.key === "G")?.weight).toBe(3);
    expect(a.league.wire.find(w => w.player.id === "34")?.availability).toBe("claim");
  });

  it("keeps partial or old waiver evidence independent of roster freshness", () => {
    const partial = find(0, "partial");
    expect(compareDeskTrade(partial.context, find(0).first.offer, asOf).ok).toBe(false);
    expect(partial.players.find(p => p.id === "33")?.availability).toBe("unknown");
    for (const side of [partial.first.result.mine, partial.first.result.theirs]) {
      expect(side.meters[0].delta).toBe(2);
      expect(side.replacement.status).toBe("unavailable");
    }
    const frame = replayFrame("league-a", "complete", 1);
    frame.read.snapshot.evidence.availability.asOf = frame.review!.scan!.asOf = day + "T09:00:00Z";
    const staleWire = prepareYahooDesk(frame);
    expect(staleWire.wireProblem).toContain("stale");
    expect(staleWire.context).not.toBeNull();
    frame.review!.opponent!.asOf = day + "T09:00:00Z";
    expect(prepareYahooDesk(frame).context).toBeNull();
  });

  it("requires a current identity catalog, schedule and scoped rates even when the owned roster is fresh", () => {
    const stale = day + "T09:00:00Z";
    for (const name of ["identities", "schedule", "yahooLeagueRules"]) {
      const frame = replayFrame("league-a", "complete", 1);
      frame.read.snapshot.evidence[name].asOf = stale;
      expect(prepareYahooDesk(frame).context).toBeNull();
    }
    const another = replayFrame("league-b", "complete", 1);
    const frame = replayFrame("league-a", "complete", 1);
    expect(prepareYahooDesk({ ...frame, scenario: another.scenario }).context).toBeNull();
    expect(prepareYahooDesk({ ...frame, review: another.review }).context).toBeNull();
    frame.read.snapshot.players.find(p => p.id === "11")!.availability = "waivers";
    expect(prepareYahooDesk(frame).context).toBeNull();
  });

  it.each([["weekly", "Weekly locks"], ["locked", "Locked lineups"], ["ratio", "Ratio scoring"], ["stale", "North Stars roster"],
    ["missing", "Missing projection for Defender"], ["unmatched", "player ID and eligibility for Flex"]] as const)(
    "withholds %s evidence without borrowing a manual or sample roster", (variant, reason) => {
      const desk = prepareYahooDesk(replayFrame("league-a", variant, 0));
      expect(desk.context).toBeNull();
      expect(desk.problems.join(" ")).toContain(reason);
    });
});

describe("actual Yahoo planning read → Front Office", () => {
  const ids: Record<string, string> = {
    wing: "11", flex: "12", anchor: "13", defender: "21", "peer-flex": "22",
    "wire-d": "31", "wire-w": "32", "wrong-position": "33", claim: "34",
  };

  it("keeps the loader's clocks, IDs and unknowns without promoting a successful read to full coverage", () => {
    const { read, trade } = example();
    const { league, players } = adaptYahooPlanningRead(read);
    expect(league.asOf).toBe("2026-12-12T12:00:00.000Z");
    expect(league.teams[0].evidence).toMatchObject({ completeness: "complete", asOf: "2026-12-12T11:59:00.000Z" });
    expect(league.schedule.evidence.asOf).toBe("2026-12-12T11:28:00.000Z");
    expect(league.rulesEvidence).toMatchObject({ completeness: "unknown", asOf: "2026-12-12T11:30:00.000Z" });
    expect(league.wireEvidence).toMatchObject({ completeness: "unknown", asOf: "2026-12-12T11:50:00.000Z" });
    expect(league.rules).toMatchObject({ capacity: 3, teamCount: null, lineupMode: "daily", timeZone, scoring: "points",
      metrics: [{ key: "BLK", weight: 1 }, { key: "G", weight: 3 }] });
    expect(league.slots.map(s => s.type)).toEqual(["LW", "D"]);
    expect(players.find(p => p.id === "12")).toEqual({ id: "12", nhlId: 9000012, providerId: "453.p.112", availability: "rostered" });
    expect(league.teams[0].players.find(p => p.id === "12")?.eligibility).toBe("LW/D");
    expect(players.find(p => p.id === "41")?.availability).toBe("unknown");
    expect(league.wire.map(w => [w.player.id, w.availability])).toEqual([
      ["31", "available"], ["32", "available"], ["33", "available"], ["34", "claim"],
    ]);
    expect(evaluateTradeValuation(league, trade).mine.status).toBe("unavailable");
  });

  it("reproduces the manual trade on both sides including every start and replacement baseline", () => {
    const { read, review, trade } = example();
    const input = manual();
    input.leagueId = "league-a";
    input.office.own.id = "team-a";
    for (const p of [...input.office.own.players, ...input.office.peers[0].players, ...input.office.wire]) p.id = ids[p.id];
    input.availability = Object.fromEntries(Object.entries(input.availability).map(([id, state]) => [ids[id], state]));
    const original = structuredClone({ read, review, input });
    const expected = evaluateTradeValuation(normalizeManualLeague(input), trade);
    const { league } = adaptYahooPlanningRead(read, review);
    const actual = evaluateTradeValuation(league, trade);
    expect(actual.mine).toStrictEqual(expected.mine);
    expect(actual.theirs).toStrictEqual(expected.theirs);
    const home = available(actual.mine), away = available(actual.theirs);
    expect(home).toMatchObject({ before: { scheduled: 4, usable: 4 }, after: { scheduled: 5, usable: 4 },
      meters: [{ before: 17, after: 18, delta: 1 }] });
    expect(home.after.days[1].benched).toEqual(["21"]);
    expect(away).toMatchObject({ before: { scheduled: 4, usable: 4 }, after: { scheduled: 3, usable: 3 },
      meters: [{ before: 16, after: 11, delta: -5 }] });
    expect(available(home.replacement).without.totals.FP).toBe(14);
    expect(available(away.replacement).without.totals.FP).toBe(8);
    expect(benchmark(home, "outgoing", "FP")).toMatchObject({ alternativeId: "32", replacementMarginal: 0, aboveReplacement: 3 });
    expect(benchmark(home, "incoming", "FP")).toMatchObject({ alternativeId: "31", replacementMarginal: 4, aboveReplacement: 0 });
    expect(benchmark(away, "outgoing", "FP")).toMatchObject({ alternativeId: "31", replacementMarginal: 8, aboveReplacement: 0 });
    expect(benchmark(away, "incoming", "FP")).toMatchObject({ alternativeId: "32", replacementMarginal: 0, aboveReplacement: 3 });
    expect({ read, review, input }).toStrictEqual(original);
  });

  it.each(["failed page", "partial receipt", "no scan list", "unmatched key", "duplicate key", "unknown availability",
    "missing eligibility", "missing provider ID", "stale scan", "different scan", "incomplete league"])(
    "keeps bilateral impact but withholds all replacement values for %s", problem => {
      const { read, review, trade } = example();
      const { evidence, players } = read.snapshot;
      const candidate = players.find(p => p.id === "31")!;
      if (problem === "failed page") read.capabilities.availability = false;
      if (problem === "partial receipt") evidence.availability.completeness = "partial";
      if (problem === "no scan list") delete review.scan;
      if (problem === "unmatched key") review.scan!.providerIds[0] = "453.p.999";
      if (problem === "duplicate key") review.scan!.providerIds[0] = "453.p.132";
      if (problem === "unknown availability") candidate.availability = "unknown";
      if (problem === "missing eligibility") candidate.eligibilityVerified = false;
      if (problem === "missing provider ID") candidate.providerId = null;
      if (problem === "stale scan") evidence.availability.asOf = review.scan!.asOf = day + "T09:30:00Z";
      if (problem === "different scan") review.scan!.asOf = day + "T11:49:00Z";
      if (problem === "incomplete league") review.teamCount = 12;
      const { league, players: mapped } = adaptYahooPlanningRead(read, review);
      if (problem === "missing provider ID") expect(mapped.find(p => p.id === "31")?.availability).toBe("unknown");
      if (problem === "unknown availability") expect(league.wire.find(w => w.player.id === "31")?.availability).toBe("unknown");
      if (problem === "no scan list") expect(league.wireEvidence.completeness).toBe("unknown");
      else if (problem !== "stale scan" && problem !== "incomplete league") expect(league.wireEvidence.completeness).toBe("partial");
      const result = evaluateTradeValuation(league, trade);
      expect(available(result.mine).meters[0].delta).toBe(1);
      expect(available(result.theirs).meters[0].delta).toBe(-5);
      for (const side of [result.mine, result.theirs]) {
        expect(available(side).replacement.status).toBe("unavailable");
        expect(available(side).replacement).not.toHaveProperty("value");
      }
    });

  it.each(["stale roster", "unmatched roster ID", "identity gap", "partial opponent", "different read", "different league",
    "stale settings", "unconfirmed scoring"])(
    "does not certify either team for %s", problem => {
      const { read, review, trade } = example();
      const { snapshot } = read;
      if (problem === "stale roster") snapshot.evidence.roster.asOf = day + "T10:00:00Z";
      if (problem === "unmatched roster ID") snapshot.roster[0].playerId = "missing";
      if (problem === "identity gap") snapshot.players[0].identityGap = true;
      if (problem === "partial opponent") snapshot.opponent!.roster.pop();
      if (problem === "different read") snapshot.id = "refreshed";
      if (problem === "different league") review.leagueId = "league-b";
      if (problem === "stale settings") snapshot.evidence.yahooLeagueRules.asOf = review.confirmedSettingsAsOf = day + "T09:30:00Z";
      if (problem === "unconfirmed scoring") delete review.confirmedSettingsAsOf;
      const { league } = adaptYahooPlanningRead(read, review);
      if (problem === "stale roster") expect(league.wireEvidence.completeness).toBe("complete");
      const result = evaluateTradeValuation(league, trade);
      expect(result.mine.status).toBe("unavailable");
      expect(result.theirs.status).toBe("unavailable");
    });
});

function observation(): Observation {
  const marketScope = { gameKey: "477", seasonId: String(scope.seasonId) };
  return {
    version: "trade-observation-v1", sample: "synthetic", scope: marketScope, source: "yahoo_trade_market",
    sourceUrl: "https://hockey.fantasysports.yahoo.com/hockey/playertrades?pid=1",
    sourceUse: { display: "public", receipt: "synthetic-use-only", attribution: "Synthetic example", yahooLogoRequired: true },
    sightingId: "example", captureId: "fixture", parserVersion: "synthetic", event: null,
    observedAt: asOf, tradedAt: "2026-12-11T21:00:00Z", rawDateText: null,
    sides: ["defender", "wing"].map((id, i) => ({ label: String(i), assets: [{
      kind: "player", rawText: id, yahooKey: null, identity: { status: "available",
        value: { scope: marketScope, fhfhPlayerId: id, nhlPlayerId: i + 1, receipt: "synthetic-identity" } },
    }] })),
    context: { scoring: null, roster: null, leagueSize: null, keeper: null },
  };
}

describe("independent dated market context", () => {
  it("retains an exact pair and dates without manufacturing a price, acceptance, grade or distinct event", () => {
    const trade = request(), row = observation();
    trade.market = { gameKey: "477", sample: "synthetic", records: [row, row] };
    const result = evaluateTradeValuation(normalizeYahooLeague(yahoo()), trade);
    expect(available(result.market)).toStrictEqual({ records: [row], sightings: 1, provenEvents: 0 });
    expect(result.grade.status).toBe("unavailable");
    expect(result).not.toHaveProperty("acceptanceProbability");
    trade.policy.maxAgeMs = 1;
    const stale = evaluateTradeValuation(normalizeYahooLeague(yahoo()), trade);
    expect(stale.mine.status).toBe("unavailable");
    expect(stale.market).toEqual(result.market);
  });

  it("keeps unavailable market evidence independent of utility, even with 99 percent ownership", () => {
    const league = normalizeYahooLeague(yahoo());
    const other = observation();
    other.sides = [...other.sides, { label: "extra", assets: [{ kind: "unknown", rawText: "extra asset" }] }];
    const wrong = observation();
    wrong.scope = { ...wrong.scope, seasonId: "20252026" };
    const privateRow = observation();
    privateRow.sourceUse.display = "connected_league_only";
    const unmatched = observation();
    const asset = unmatched.sides[0].assets[0];
    if (asset.kind === "player" && asset.identity.status === "available") asset.identity.value.fhfhPlayerId = "unrelated";
    for (const row of [other, wrong, privateRow, unmatched, { ...observation(), tradedAt: null },
      { ...observation(), tradedAt: "2026-11-01T12:00:00Z" }, { ...observation(), observedAt: day + "T14:00:00Z" }]) {
      const result = evaluateTradeValuation(league, { ...request(), market: { gameKey: "477", sample: "synthetic", records: [row] } });
      expect(result.market.status).toBe("unavailable");
      expect(available(result.mine).meters[0].delta).toBe(1);
    }
    expect(evaluateTradeValuation(league, request()).market.status).toBe("unavailable");
  });
});

describe("Trade Desk offline examples", () => {
  it.each(["complete", "partial", "stale"] as const)("compares the same exchange using %s evidence in both modes", state => {
    const manualDesk = tradeDeskExample("manual", state);
    const yahooDesk = tradeDeskExample("yahoo", state);
    expect(manualDesk.report.provenance.source).toBe("manual");
    expect(yahooDesk.report.provenance.source).toBe("yahoo");
    expect(manualDesk.trade).toStrictEqual(yahooDesk.trade);
    expect(manualDesk.report.mine).toStrictEqual(yahooDesk.report.mine);
    expect(manualDesk.report.theirs).toStrictEqual(yahooDesk.report.theirs);
    for (const { report, rosterDay } of [manualDesk, yahooDesk]) {
      expect(report.provenance.wire.completeness).toBe(state === "partial" ? "partial" : "complete");
      if (state === "stale") {
        expect(rosterDay).toBe("2026-12-11");
        for (const impact of [report.mine, report.theirs]) {
          expect(impact).toEqual({ status: "unavailable", reasons: ["unverified_or_stale_rosters"] });
        }
        continue;
      }
      const home = available(report.mine), away = available(report.theirs);
      expect(home.meters[0]).toMatchObject({ before: 17, after: 18, delta: 1 });
      expect(away.meters[0]).toMatchObject({ before: 16, after: 11, delta: -5 });
      expect(home.after.days[1]).toMatchObject({ date: "2026-12-15", benched: ["21"] });
      if (state === "partial") {
        for (const side of [home, away]) {
          expect(side.replacement).toEqual({ status: "unavailable", reasons: ["incomplete_or_stale_wire"] });
        }
      } else {
        expect([home, away].map(side => (["outgoing", "incoming"] as const).map(direction =>
          benchmark(side, direction, "FP")?.aboveReplacement))).toEqual([[3, 0], [0, 3]]);
      }
    }
  });
});

describe("Trade Desk saved manual offers", () => {
  const offer: ManualOffer = { peerId: "away", periodId: "matchup", giveId: "wing", playerId: "defender", immediate: true };
  function saved(mode: Mode = "points") {
    const { office } = manual(mode);
    office.outlook = { id: "matchup", name: "Next matchup", start: from, end: through };
    // A manual list has no status for pending claims. Only enter the free agents.
    office.wire = office.wire.filter(p => p.id !== "claim");
    for (const [id, line] of Object.entries(request().scenario.perStart)) {
      const games = ["wing", "anchor", "wire-w"].includes(id) ? 1 : 2;
      const stats = Object.fromEntries(Object.entries(line).map(([key, n]) => [key, n! * games]));
      office.evidence[id] = { forecast: { from, through, games, stats, source: "Entered winter edition" } };
    }
    return office;
  }

  it("uses only the selected dates and spreads forecast totals over scheduled games without changing the workspace", () => {
    const ctx = saved();
    ctx.schedule!.from = day;
    ctx.schedule!.games.push({ date: day, team: "BOS" });
    ctx.evidence.defender.forecast!.games = 1;
    const original = structuredClone(ctx);
    const result = compareManualTrade(ctx, offer, asOf);
    if (!result.ok) throw Error(result.issues.join(" "));
    expect(result.trade.scenario.source).toBe("Entered winter edition");
    expect(result.mine.meters[0]).toMatchObject({ before: 17, after: 18, delta: 1 });
    expect(result.theirs.meters[0]).toMatchObject({ before: 16, after: 11, delta: -5 });
    expect(result.mine.after.days[1]).toMatchObject({ date: through, benched: ["defender"] });
    expect(benchmark(result.mine, "incoming", "FP")?.aboveReplacement).toBe(0);
    expect(ctx).toStrictEqual(original);
  });

  it("requires a priority per side and measures every category on those same daily lineups", () => {
    const ctx = saved("categories");
    expect(compareManualTrade(ctx, offer, asOf).ok).toBe(false);
    const result = compareManualTrade(ctx, { ...offer, categoryPriority: { mine: "BLK", theirs: "G" } }, asOf);
    if (!result.ok) throw Error(result.issues.join(" "));
    expect(result.mine.meters.map(m => [m.metric, m.delta])).toEqual([["BLK", 4], ["G", -1]]);
    expect(result.theirs.meters.map(m => [m.metric, m.delta])).toEqual([["BLK", -8], ["G", 1]]);
    expect(result.mine.meters.some(m => m.metric === "FP")).toBe(false);
    expect(benchmark(result.mine, "outgoing", "G")?.aboveReplacement).toBe(1);
  });

  it.each(["partial", "unconfirmed", "stale wire", "missing team"] as const)("retains both impacts without scarcity for %s", why => {
    const ctx = saved();
    if (why === "partial") ctx.wireComplete = false;
    if (why === "stale wire") ctx.wireAsOf = "2026-12-11";
    if (why === "missing team") ctx.league.teamCount = 12;
    const result = compareManualTrade(ctx, { ...offer, immediate: why !== "unconfirmed" }, asOf);
    if (!result.ok) throw Error(result.issues.join(" "));
    expect(result.wireProblem).toBeTruthy();
    expect(result.league.wire.every(w => w.availability === "unknown")).toBe(true);
    expect([result.mine, result.theirs].map(s => [s.meters[0].delta, s.replacement.status])).toEqual([[1, "unavailable"], [-5, "unavailable"]]);
  });

  it("withholds only the affected position when a free agent lacks a matching forecast", () => {
    const ctx = saved();
    ctx.evidence["wire-d"].forecast!.source = "Different edition";
    const result = compareManualTrade(ctx, offer, asOf);
    if (!result.ok) throw Error(result.issues.join(" "));
    expect(available(result.mine.replacement).incoming[0].benchmarks).toMatchObject({ status: "unavailable" });
    expect(benchmark(result.mine, "outgoing", "FP")?.aboveReplacement).toBe(3);
  });

  it("never replaces an owned rate with a conflicting waiver row on a different schedule", () => {
    const ctx = saved();
    ctx.wire.push({ ...ctx.own.players[0], team: "BOS" });
    const result = compareManualTrade(ctx, offer, asOf);
    if (!result.ok) throw Error(result.issues.join(" "));
    expect(result.mine.meters[0].delta).toBe(1);
    expect(result.theirs.meters[0].delta).toBe(-5);
    expect(result.mine.replacement).toEqual({ status: "unavailable", reasons: ["conflicting_wire_or_roster_identity"] });
  });

  it.each([
    ["no roster", "named opponent"], ["stale", "2026-12-11"], ["weekly", "Weekly locks"], ["ratio", "Ratio scoring"],
    ["unknown rules", "point weights"], ["old schedule", "schedule was checked"], ["coverage", "BOS"], ["reserve", "eligible"],
    ["missing", "projection for wing"], ["wrong dates", "projection for wing"], ["conflict", "one projection edition"],
    ["bad GP", "projected GP"], ["missing stat", "BLK"], ["ineligible", "eligible"],
  ])("explains %s without substituting history or demo values", (problem, expected) => {
    const ctx = saved(), forecast = ctx.evidence.wing.forecast!;
    ctx.evidence.wing.recent = { ...forecast };
    if (problem === "no roster") ctx.peers = [];
    if (problem === "stale") ctx.peers[0].asOf = "2026-12-11";
    if (problem === "weekly") ctx.league.lineupMode = "weekly";
    if (problem === "ratio") ctx.league.metrics[0].key = "SV%";
    if (problem === "unknown rules") ctx.league.metrics[0].key = "Other";
    if (problem === "old schedule") ctx.schedule!.asOf = "2026-12-10";
    if (problem === "coverage") ctx.schedule!.teams = ["DAL", "NYR"];
    if (problem === "reserve") ctx.own.players[0].status = "IR";
    if (problem === "missing") delete ctx.evidence.wing.forecast;
    if (problem === "wrong dates") forecast.through = from;
    if (problem === "conflict") forecast.source = "Wrong source";
    if (problem === "bad GP") forecast.games = 2;
    if (problem === "missing stat") forecast.stats.BLK = null;
    if (problem === "ineligible") ctx.own.players[0].eligibility = "C";
    const result = compareManualTrade(ctx, offer, asOf);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.join(" ")).toContain(expected);
    expect(result).not.toHaveProperty("mine");
    expect(result).not.toHaveProperty("theirs");
  });

  it("can use a reviewed future schedule alone and checks the league date again at comparison", () => {
    const ctx = saved();
    delete ctx.outlook;
    const [period] = tradePeriods(ctx);
    const when = "2026-12-13T01:30:00Z";
    expect(compareManualTrade(ctx, { ...offer, periodId: period.id }, when).ok).toBe(true);
    expect(compareManualTrade(ctx, { ...offer, periodId: period.id }, "2026-12-13T05:00:00Z").ok).toBe(false);
  });

  describe("bounded discovery", () => {
    const search: Search = { periodId: "matchup", need: "FP", peerPriority: "", giveIds: ["wing"], immediate: true,
      targets: [{ peerId: "away", playerId: "defender" }, { peerId: "lake", playerId: "stone" }] };
    function league() {
      const ctx = saved();
      ctx.league.teamCount = 3;
      ctx.peers.push({ id: "lake", name: "Owls", asOf: day, reviewed: true, players: [
        player("stone", "BOS", "D", "bench"), player("brook", "BOS", "D"),
      ] });
      for (const [id, goals] of [["stone", 2], ["brook", 0]] as const) {
        ctx.evidence[id] = { forecast: { ...ctx.evidence.defender.forecast!, stats: { G: goals, BLK: goals ? 4 : 12 } } };
      }
      return ctx;
    }

    it("orders two-sided improvements first and matches the editable comparison including replacements and blocked dates", () => {
      const context = league();
      const original = structuredClone(context);
      const report = discoverTrades({ context, search, confirmedAt: asOf });
      expect(report.modeled).toBe(2);
      expect(report.suggestions.map(s => [s.kind, s.offer.peerId, s.result.mine.meters[0].delta, s.result.theirs.meters[0].delta]))
        .toEqual([["both", "lake", 2, 3], ["one-sided", "away", 1, -5]]);
      for (const s of report.suggestions) {
        expect(s.result).toStrictEqual(compareManualTrade(context, s.offer, asOf));
        expect(s.result.mine.after.days[1].benched).toEqual([s.offer.playerId]);
        expect(s.result.mine.replacement.status).toBe("available");
      }
      expect(context).toStrictEqual(original);
    });

    it("does not let a partial wire change either selection or establish a replacement", () => {
      const context = league();
      context.wireComplete = false;
      const report = discoverTrades({ context, search, confirmedAt: asOf });
      expect(report.suggestions.map(s => s.kind)).toEqual(["both", "one-sided"]);
      for (const s of report.suggestions) expect(s.result.mine.replacement).not.toHaveProperty("value");
    });

    it("does not count an extra scheduled game as a usable start or fill an empty list", () => {
      const context = league();
      const report = discoverTrades({ context, search: { ...search, need: "starts" }, confirmedAt: asOf });
      expect(report).toMatchObject({ modeled: 2, qualifying: 0, suggestions: [], partners: [] });
      const reverse = { ...context, own: context.peers[1], peers: [context.own, context.peers[0]] };
      const result = discoverTrades({ context: reverse, confirmedAt: asOf, search: { ...search, need: "starts",
        giveIds: ["stone"], targets: [{ peerId: "home", playerId: "wing" }] } });
      expect(result.suggestions.map(s => s.result.mine.usableDelta)).toEqual([1]);
    });

    it("reports losses as well as gains when both chosen category priorities improve", () => {
      const context = saved("categories");
      const report = discoverTrades({ context, confirmedAt: asOf, search: { ...search, need: "BLK", peerPriority: "G", targets: [search.targets[0]] } });
      expect(report.suggestions.map(s => s.kind)).toEqual(["tradeoff"]);
      expect(report.suggestions[0].result.mine.meters.map(m => m.delta)).toEqual([4, -1]);
      expect(report.suggestions[0].result.theirs.meters.map(m => m.delta)).toEqual([-8, 1]);
    });

    it("uses the league direction for a lower-is-better need without hiding other gains and losses", () => {
      const context = saved("categories");
      context.league.metrics.push({ key: "PIM", weight: 1, direction: "lower" });
      for (const line of Object.values(context.evidence)) line.forecast!.stats.PIM = 0;
      context.evidence.wing.forecast!.stats.PIM = 2;
      const report = discoverTrades({ context, confirmedAt: asOf, search: {
        ...search, need: "PIM", peerPriority: "PIM", targets: [search.targets[0]],
      } });
      expect(report.suggestions.map(s => s.kind)).toEqual(["tradeoff"]);
      const { mine, theirs } = report.suggestions[0].result;
      expect(mine.meters.find(m => m.metric === "PIM")?.delta).toBe(-2);
      expect(theirs.meters.find(m => m.metric === "PIM")?.delta).toBe(2);
    });

    it("separates coverage-only partners from offers and suppresses that signal on stale rosters", () => {
      const context = league();
      delete context.evidence.stone.forecast;
      const partial = discoverTrades({ context, search, confirmedAt: asOf });
      expect(partial.suggestions.map(s => s.offer.peerId)).toEqual(["away"]);
      expect(partial.partners[0].fit).toContain("open slot for Owls");
      expect(partial.partners[0].issues[0]).toContain("projection for stone");
      context.peers[1].asOf = "2026-12-09";
      const stale = discoverTrades({ context, search, confirmedAt: asOf });
      expect(stale.partners[0].fit).toBeUndefined();
      expect(stale.partners[0].issues[0]).toContain("2026-12-09");
      context.own.asOf = "2026-12-09";
      expect(discoverTrades({ context, search, confirmedAt: asOf }).suggestions).toEqual([]);
    });

    it("never expands a selection or silently truncates an invalid request", () => {
      const context = league();
      const run = (edit: Partial<Search>) => discoverTrades({ context, confirmedAt: asOf, search: { ...search, ...edit } });
      expect(run({ targets: [search.targets[0]] }).suggestions.map(s => s.offer.peerId)).toEqual(["away"]);
      expect(run({ targets: [search.targets[0], search.targets[0]] }).problem).toBeTruthy();
      expect(run({ targets: Array.from({ length: MAX_TARGETS + 1 }, (_, i) => ({ peerId: "away", playerId: String(i) })) }).problem).toBeTruthy();
      expect(run({ giveIds: Array.from({ length: MAX_SEND + 1 }, (_, i) => String(i)) }).problem).toBeTruthy();
      expect(run({ targets: [{ peerId: "lake", playerId: "defender" }] }).modeled).toBe(0);
      context.own.players[0].status = "IR";
      expect(run({}).suggestions).toEqual([]);
    });
  });
});
