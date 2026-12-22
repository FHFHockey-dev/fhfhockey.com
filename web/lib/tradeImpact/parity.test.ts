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
import { lineupEvaluator, type Lineup } from "./lineup";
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
