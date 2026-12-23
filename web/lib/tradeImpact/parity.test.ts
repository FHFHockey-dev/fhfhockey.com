// @vitest-environment node
/** Trade Analyzer and RSO must price the same roster the same way (TJ #352). This reads RSO's planner and changes nothing in it:
 * if either side's scoring, ratio, goalie or lineup rule moves, these fail. */
import { beforeEach, expect, it, vi } from "vitest";
import * as rsoPolicy from "lib/player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "lib/player-forecasts/rsoUsePolicy.fixtures";
import { evaluatePlan } from "lib/rosterScheduleOptimizer/planning";
import type { LeagueRules, PlanningPlayer, PlanningSnapshot, StatLine } from "lib/rosterScheduleOptimizer/planningTypes";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { defaultIntent } from "lib/rosterScheduleOptimizer/workspace";
import { startCounts } from "lib/rosterScheduleOptimizer/startCounts";
import { compareOffer } from "./compare";
import { lineupEvaluator, type Lineup } from "./lineup";
import { canonicalMetric } from "./metrics";
import type { ImpactRead } from "./read";
import type { ImpactMetric } from "./types";

const STATS = ["GOALS", "ASSISTS", "SHOTS_ON_GOAL", "HITS", "WINS_GOALIE", "SAVES_GOALIE", "SHOTS_AGAINST_GOALIE", "GOALS_AGAINST_GOALIE", "GOALIE_MINUTES"];
const DAYS = ["2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25"], ISSUED = "2026-10-22T10:00:00Z", AS_OF = "2026-10-22T14:00:00Z", TEAMS = ["BOS", "NYR", "TOR", "EDM"];
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], STATS)); });
const random = (seed: number) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

function week(seed: number, positions: string[][], slots: Record<string, number>, scoring: LeagueRules["scoring"]) {
  const next = random(seed), pick = <T,>(values: T[]) => values[Math.floor(next() * values.length)], stat = (most: number) => Math.round(next() * most * 1000) / 1000;
  const players: PlanningPlayer[] = positions.map((eligiblePositions, index) => { const goalie = eligiblePositions[0] === "G", team = goalie ? TEAMS[index % TEAMS.length] : pick(TEAMS);
    return { id: `p${index}`, nhlId: index + 1, nhlTeamId: TEAMS.indexOf(team) + 1, rosterRevision: "r", name: `p${index}`, teamAbbreviation: team, eligiblePositions, eligibilityVerified: true,
      playerClass: goalie ? "goalie" : "skater", availability: "rostered", ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }; });
  const games = DAYS.flatMap(date => TEAMS.filter(() => next() < 0.7).map(team => ({ id: `${team}-${date}`, scheduleRevision: "s", date, startsAt: `${date}T23:00:00Z`, teamAbbreviation: team, opponent: "OPP", home: true, status: "scheduled" as const })));
  const forecasts = games.flatMap(game => players.filter(player => player.teamAbbreviation === game.teamAbbreviation).map(player => {
    const chance = stat(1), against = stat(4) * chance, saves = stat(35) * chance;
    const stats: StatLine = player.playerClass === "goalie" ? { WINS_GOALIE: 0.5 * chance, SAVES_GOALIE: saves, GOALS_AGAINST_GOALIE: against, SHOTS_AGAINST_GOALIE: saves + against, GOALIE_MINUTES: 60 * chance }
      : { GOALS: stat(0.6), ASSISTS: stat(0.8), SHOTS_ON_GOAL: stat(4), HITS: stat(3) };
    return { playerId: player.id, gameId: game.id, ...fixtureRsoBound("fixture", ISSUED, Object.keys(stats)), stats, conditioning: "unconditional" as const, sourceKind: "detailed" as const, sourceWatermark: "w", cutoffAt: ISSUED, issuedAt: ISSUED,
      expiresAt: game.startsAt, modelVersion: "fixture", revisionId: `${player.id}-${game.id}`, startProbability: player.playerClass === "goalie" ? chance : null, confirmedStart: false, limitations: [],
      issuedContext: { version: "forge-issued-context-v1" as const, playerId: player.id, gameId: game.id, nhlPlayerId: player.nhlId!, teamId: player.nhlTeamId!, seasonId: 20262027, scheduledAt: game.startsAt, scheduleRevision: "s", rosterRevision: "r",
        observedAt: ISSUED, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false } };
  }));
  const snapshot: PlanningSnapshot = { id: "parity", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: DAYS[0], endDate: DAYS[3], timeZone: "America/New_York", asOf: AS_OF },
    players, roster: players.map(player => ({ playerId: player.id, position: "active" })), games, forecasts, lockedAssignments: [], realized: Object.fromEntries(STATS.map(key => [key, 0])), opponent: null,
    rules: { lineupMode: "daily", rosterSlots: { ...slots, BN: 20 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [], scoring, goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [] },
    evidence: { schedule: { source: "s", asOf: AS_OF, seasonId: 20262027, completeness: "complete", limitations: [] } } };
  const metrics: ImpactMetric[] = scoring.mode === "points" ? Object.entries(scoring.weights).map(([key, weight]) => ({ key, weight, direction: "higher" })) : scoring.categories.map(({ key, direction }) => ({ key, weight: 1, direction }));
  const perGame: Record<string, Record<string, StatLine>> = {};
  for (const row of forecasts) (perGame[row.playerId] ??= {})[games.find(game => game.id === row.gameId)!.date] = row.stats;
  const project = lineupEvaluator({ rules: { scoring: scoring.mode, metrics }, slots: expandActiveSlots(slots).activeSlots, schedule: { games: games.map(game => ({ date: game.date, team: game.teamAbbreviation })) } },
    { source: "FORGE", from: DAYS[0], through: DAYS[3], perStart: {}, perGame, leaveOutMissing: true });
  const lineup = (priority: string): Lineup => { const result = project(players.map(player => ({ id: player.id, name: player.name, team: player.teamAbbreviation!, eligibility: player.eligiblePositions.join("/"), status: "active" })), priority);
    if (result.status !== "available") throw new Error(result.reasons.join()); return result.value; };
  return { snapshot, lineup };
}

it.each(Array.from({ length: 40 }, (_, index) => index + 1))("points: the same best lineup and total as RSO, week %i", seed => {
  // Negative goalie nights are common under these weights, so an empty crease must beat a losing start in both.
  const { snapshot, lineup } = week(seed, [["C"], ["C", "LW"], ["LW"], ["LW", "RW"], ["RW"], ["D"], ["D"], ["C", "D"], ["G"], ["G"]], { C: 1, LW: 1, RW: 1, D: 1, UTIL: 1, G: 1 },
    { mode: "points", weights: { GOALS: 3, ASSISTS: 2, SHOTS_ON_GOAL: 0.4, WINS_GOALIE: 4, SAVES_GOALIE: 0.1, GOALS_AGAINST_GOALIE: -2 }, categories: [] });
  const rso = evaluatePlan(snapshot, defaultIntent(), "outcome", [], false), here = lineup("FP");
  expect(rso.projectedValue).not.toBeNull();
  expect(here.totals.FP).toBeCloseTo(rso.projectedValue!, 9);
});
it.each(Array.from({ length: 20 }, (_, index) => index + 101))("categories: the same starts, totals and pooled ratios as RSO, week %i", seed => {
  // Everyone fits, so both must seat the same players and only the arithmetic is compared.
  const { snapshot, lineup } = week(seed, [["C"], ["LW"], ["RW"], ["D"], ["G"], ["G"]], { C: 1, LW: 1, RW: 1, D: 1, G: 2 }, { mode: "categories", weights: {}, categories: [
    { key: "GOALS", direction: "higher" }, { key: "SHOTS_ON_GOAL", direction: "higher" }, { key: "GOALS_AGAINST_GOALIE", direction: "lower" },
    { key: "SAVE_PERCENTAGE", direction: "higher", numerator: "SAVES_GOALIE", denominator: "SHOTS_AGAINST_GOALIE" },
    { key: "GOALS_AGAINST_AVERAGE", direction: "lower", numerator: "GOALS_AGAINST_GOALIE", denominator: "GOALIE_MINUTES", multiplier: 60 }] });
  const rso = evaluatePlan(snapshot, defaultIntent(), "agp", [], false), here = lineup("G");
  expect(here.usable).toBe(rso.activeGames);
  for (const { key, own } of rso.categoryResults) {
    const mine = here.ratios?.[key] ? here.ratios[key].value : here.totals[key];
    if (own === null) expect(mine ?? 0).toBe(0); else expect(mine).toBeCloseTo(own, 9);
  }
});

/** Trade Analyzer's own read and offer built from an RSO week: the first player goes for a listed stranger, so "before" is the whole roster. */
function offered({ context, players, games, forecasts, rules, roster }: PlanningSnapshot, slots: Record<string, number>) {
  const bench = new Set(roster.filter(row => row.position === "bench").map(row => row.playerId));
  const date = new Map(games.map(game => [game.id, game.date])), stranger = { id: "x", name: "x", team: players[0].teamAbbreviation!, positions: ["C"], playerClass: "skater" as const };
  const read: ImpactRead = { asOf: context.asOf, from: context.startDate, through: context.endDate, edition: { status: "one", key: "a", from: ISSUED, to: ISSUED }, teams: TEAMS, scheduleComplete: true,
    catalog: [...players.map(player => ({ id: player.id, name: player.name, team: player.teamAbbreviation, positions: player.eligiblePositions, playerClass: player.playerClass })), stranger],
    games: games.map(game => ({ date: game.date, team: game.teamAbbreviation, startsAt: game.startsAt, status: game.status })), forecastDates: [...new Set(games.map(game => game.date))], perGame: {}, startChance: {} };
  for (const row of forecasts) { (read.perGame[row.playerId] ??= {})[date.get(row.gameId)!] = row.stats;
    (read.startChance[row.playerId] ??= {})[date.get(row.gameId)!] = { confirmedStart: row.confirmedStart, startProbability: row.startProbability }; }
  read.perGame.x = read.perGame[players[0].id];
  const entered = (id: string, positions: string[]) => ({ key: id, name: id, positions: positions.join("/"), status: "active" });
  const { mode, weights, categories } = rules.scoring;
  const scored = mode === "points" ? Object.entries(weights).map(([key, weight]) => ({ key: canonicalMetric(key)!, weight, direction: "higher" as const })) : categories.map(({ key, direction }) => ({ key: canonicalMetric(key)!, weight: 1, direction }));
  const result = compareOffer({ read, now: AS_OF, timeZone: "America/New_York", slots, picks: {}, listed: [], rules: { scoring: mode === "points" ? "points" : "categories", metrics: scored },
    teams: [{ id: "a", players: players.map(player => ({ ...entered(player.id, player.eligiblePositions), status: bench.has(player.id) ? "bench" : "active" })), capacity: 20, give: [players[0].id], drop: [], priority: "G" }, { id: "b", players: [entered("x", ["C"])], capacity: 20, give: ["x"], drop: [], priority: "G" }] });
  if (result.status !== "ready") throw new Error(result.reason);
  const [a] = result.teams; if (a.blockedByPlayers) throw new Error("blocked");
  return a.starts.before!;
}
/** FORGE's shapes for goalies: a blank line with no chance, no row at all, and a confirmed starter whose projected win is null. */
function blankSome(snapshot: PlanningSnapshot, seed: number) {
  const next = random(seed + 7), goalies = new Set(snapshot.players.filter(player => player.playerClass === "goalie").map(player => player.id));
  snapshot.forecasts = snapshot.forecasts.flatMap(row => { const roll = next();
    return !goalies.has(row.playerId) || roll > 0.7 ? [row] : roll < 0.1 ? [] : roll < 0.45 ? [{ ...row, startProbability: null, stats: Object.fromEntries(Object.keys(row.stats).map(key => [key, null])) }]
      : [{ ...row, confirmedStart: true, startProbability: 1, stats: { ...row.stats, WINS_GOALIE: null } }]; });
}
function sameStarts(snapshot: PlanningSnapshot, slots: Record<string, number>, objective: "agp" | "outcome") {
  const rso = startCounts(evaluatePlan(snapshot, defaultIntent(), objective, [], false)), here = offered(snapshot, slots);
  expect([here.skaterGames, here.goalieStarts, here.confirmedStarts]).toEqual([rso.skaterGames, expect.closeTo(rso.goalieStarts, 9), expect.closeTo(rso.confirmedStarts, 9)]);
  expect(here.unknown.map(key => { const [id, game] = key.split(":"), [date, team] = game.split("|"); return `${id}:${team}-${date}`; }).sort()).toEqual([...rso.unknown].sort());
}
it.each(Array.from({ length: 40 }, (_, index) => index + 201))("goalie starts: the same counts and the same unknown goalies as RSO on FORGE's blank lines, week %i (TJ #342, #434)", seed => {
  const slots = { C: 1, LW: 1, RW: 1, D: 1, G: 3 }, { snapshot } = week(seed, [["C"], ["LW"], ["RW"], ["D"], ["G"], ["G"], ["G"]], slots, { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }, { key: "WINS_GOALIE", direction: "higher" }, { key: "SAVES_GOALIE", direction: "higher" }] });
  blankSome(snapshot, seed); sameStarts(snapshot, slots, "agp");
});
it.each([1, 2].flatMap(crease => Array.from({ length: 40 }, (_, index) => [crease, index + 301] as const)))("goalie starts with four goalies for %i G slot(s): RSO's own order fills what is left, week %i", (crease, seed) => {
  const slots = { C: 1, LW: 1, RW: 1, D: 1, G: crease }, { snapshot } = week(seed, [["C"], ["LW"], ["RW"], ["D"], ["G"], ["G"], ["G"], ["G"]], slots, { mode: "points", weights: { GOALS: 3, WINS_GOALIE: 4, SAVES_GOALIE: 0.1 }, categories: [] });
  // Two of them are listed on the bench, first in the roster: active ones still go ahead.
  snapshot.roster = snapshot.roster.map(row => ["p4", "p5"].includes(row.playerId) ? { ...row, position: "bench" } : row);
  blankSome(snapshot, seed); sameStarts(snapshot, slots, "outcome");
});
