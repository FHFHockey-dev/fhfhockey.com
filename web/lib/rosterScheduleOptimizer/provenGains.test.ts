import { beforeEach, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { candidatePlanForSort, candidatePlanMetrics } from "./candidatePlanMetrics";
import { evaluatePlan, planRoster } from "./planning";
import { againstHold, comparablePointsDelta, totalsComplete, type LineupGoal } from "./pointsComparison";
import { netStarts } from "./startCounts";
import { todayRankings } from "./todayMoves";
import type { PlanEvaluation, PlanIntent, PlanStep, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

/** TJ #434, checked from outside: a gain under Most starts is proven only if it holds for EVERY allowed value of the unknown
 * start chances. The oracle gives them allowed values, lets the evaluator set BOTH lineups with those chances known, and takes the
 * smallest gain. Nothing the page recommends may have a smallest gain of 0 or less, and no clear gain may read Uncertain.
 * Under Best projected points the points decide, and starts settle only a level total that is complete, and only when proven. */
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], ["pts"])); });
const intent: PlanIntent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
const day = (index: number) => `2026-10-0${5 + index}`;
/** `starts` lists one entry per game: [day, start chance, points]; "confirmed" is a confirmed start. */
type Row = { id: string; team?: string; at?: "G" | "C"; owned?: boolean; starts: Array<[number, number | null | "confirmed", number | null]> };
function week(rows: Row[], { slots = { G: 1, C: 1, BN: 3 } as Record<string, number>, locks = [] as Array<[number, string, string | null]>, minimum = {}, weekly = false } = {}): PlanningSnapshot {
  const asOf = "2026-10-04T12:00:00Z", cutoffAt = "2026-10-04T10:00:00Z";
  const players = rows.map((row, index): PlanningPlayer => ({ id: row.id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: "r", name: row.id, teamAbbreviation: row.team ?? row.id.toUpperCase(), eligiblePositions: [row.at ?? "G"],
    playerClass: (row.at ?? "G") === "G" ? "goalie" : "skater", availability: row.owned === false ? "free_agent" : "rostered", eligibilityVerified: true, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const at = (index: number) => `${day(index)}T23:00:00Z`, id = (row: Row, index: number) => `${row.team ?? row.id.toUpperCase()}-${index}`;
  const games = [...new Map(rows.flatMap(row => row.starts.map(([index]) => [id(row, index), { id: id(row, index), scheduleRevision: "s", date: day(index), startsAt: at(index), teamAbbreviation: row.team ?? row.id.toUpperCase(), opponent: "X", home: true, status: "scheduled" as const }] as const))).values()];
  return { id: "s", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: day(0), endDate: day(2), timeZone: "UTC", asOf }, players,
    roster: players.filter(player => player.availability === "rostered").map(player => ({ playerId: player.id, position: "active" })), games,
    forecasts: rows.flatMap((row, order) => row.starts.map(([index, chance, points]) => ({ playerId: row.id, gameId: id(row, index), ...fixtureRsoBound("fixture", cutoffAt, ["pts"]), stats: { pts: points }, conditioning: "unconditional" as const,
      sourceKind: "detailed" as const, sourceWatermark: "f", cutoffAt, issuedAt: cutoffAt, expiresAt: at(index), modelVersion: "fixture", revisionId: "r", issuedContext: { version: "forge-issued-context-v1" as const, playerId: row.id, gameId: id(row, index), nhlPlayerId: order + 1,
        teamId: order + 1, seasonId: 20262027, scheduledAt: at(index), scheduleRevision: "s", rosterRevision: "r", observedAt: cutoffAt, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: chance === "confirmed" ? 1 : chance, confirmedStart: chance === "confirmed", limitations: [] }))),
    rules: { lineupMode: weekly ? "weekly" : "daily", rosterSlots: slots, lineupPeriods: weekly ? [{ id: "w", start: "2026-10-05T00:00:00Z", end: "2026-10-12T00:00:00Z", lockAt: "2026-10-05T20:00:00Z" }] : [], acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "p", start: "2026-10-04T00:00:00Z", end: "2026-10-12T00:00:00Z", remaining: 1, source: "manager" }], scoring: { mode: "points", weights: { pts: 1 }, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none", ...minimum }, unsupported: [] },
    lockedAssignments: locks.map(([index, playerId, slotId]) => ({ date: day(index), playerId, slotId })), realized: { pts: 0 }, opponent: null,
    evidence: { schedule: { source: "s", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } };
}
const ROUNDS = Number(process.env.ROUNDS ?? 40);
const asked = (goal: LineupGoal) => ({ ...intent, objective: goal === "points" ? "outcome" as const : "agp" as const });
const valueOf = (data: PlanningSnapshot, row: { playerId: string; gameId: string }) => data.forecasts.find(item => item.playerId === row.playerId && item.gameId === row.gameId)?.stats.pts ?? null;
const unknownKeys = (data: PlanningSnapshot) => data.forecasts.filter(row => row.startProbability === null && !row.confirmedStart && data.players.find(p => p.id === row.playerId)!.playerClass === "goalie").map(row => `${row.playerId}|${row.gameId}`);
function worstGain(data: PlanningSnapshot, steps: PlanStep[], goal: LineupGoal, day?: string) {
  const { objective } = asked(goal);
  const keys = unknownKeys(data), goalies = data.forecasts.filter(row => data.players.find(p => p.id === row.playerId)!.playerClass === "goalie");
  const values = keys.map(key => { const game = key.split("|")[1], left = Math.max(0, 1 - goalies.filter(row => row.gameId === game).reduce((sum, row) => sum + (row.startProbability ?? 0), 0)); // With few unknowns, also the splits at which one goalie's total overtakes another's: that is where the best lineup changes, and
    // where the worst case can sit (Astra D17).
    const total = (id: string) => goalies.filter(row => row.playerId === id).reduce((sum, row) => sum + (row.confirmedStart ? 1 : row.startProbability ?? 0), 0), mine = total(key.split("|")[0]);
    const turns = keys.length > 2 ? [] : [...new Set(goalies.map(row => row.playerId))].flatMap(id => [total(id) - mine, (total(id) - mine + left) / 2]).flatMap(value => [value, left - value]).filter(value => value >= 0);
    return [...new Set([0, 0.5, 1, left, left / 2, ...turns])].filter(value => value <= left + 1e-9); });
  let worst = Infinity;
  const walk = (index: number, x: Record<string, number>) => {
    if (index < keys.length) { for (const value of values[index]) walk(index + 1, { ...x, [keys[index]]: value }); return; }
    const next = { ...data, forecasts: data.forecasts.map(row => { const key = `${row.playerId}|${row.gameId}`; return key in x ? { ...row, startProbability: x[key] } : row; }) };
    const mass: Record<string, number> = {}; for (const row of next.forecasts) if (goalies.some(goalie => goalie.playerId === row.playerId)) mass[row.gameId] = (mass[row.gameId] ?? 0) + (row.startProbability ?? 0);
    if (Object.values(mass).some(value => value > 1 + 1e-9)) return;
    const plan = evaluatePlan(next, asked(goal), objective, steps, false), hold = evaluatePlan(next, asked(goal), objective, [], false);
    const starts = (evaluation: PlanEvaluation) => evaluation.assignments.filter(row => row.date === day).reduce((sum, row) => sum + (row.slotId.startsWith("G#") ? next.forecasts.find(item => item.playerId === row.playerId && item.gameId === row.gameId)?.startProbability ?? 0 : 1), 0);
    const gained = day ? starts(plan) - starts(hold) : netStarts(plan, hold).value;
    if (goal === "games") { worst = Math.min(worst, gained); return; }
    // On one day, a goalie with no projection who plays in both lineups cancels out; in only one, the day's points aren't known.
    const rows = (evaluation: PlanEvaluation) => evaluation.assignments.filter(row => row.date === day), total = (evaluation: PlanEvaluation) => rows(evaluation).reduce((sum, row) => sum + (valueOf(next, row) ?? 0), 0);
    const unpriced = (evaluation: PlanEvaluation) => rows(evaluation).filter(row => valueOf(next, row) === null).map(row => row.playerId).sort().join();
    const points = day ? unpriced(plan) !== unpriced(hold) ? null : total(plan) - total(hold) : comparablePointsDelta(plan, hold), complete = day ? points !== null : totalsComplete(plan, hold);
    worst = Math.min(worst, points === null ? 0 : Math.abs(points) > 1e-9 ? points : complete ? gained : 0);
  };
  walk(0, {}); return worst;
}
type Shown = { where: string; steps: PlanStep[]; verdict: string; goal: LineupGoal; day?: string };
/** Every move the page judges, with the verdict it shows: the plan, Today (by matchup and tonight) and each Best Fit card. */
function shown(data: PlanningSnapshot, goal: LineupGoal): Shown[] {
  const intent = asked(goal), { objective } = intent, result = planRoster(data, intent), today = todayRankings(data, intent, result), out: Shown[] = [];
  // When not even part of the points can be priced, the plan and Today rank by starts instead, so they are judged on starts.
  const ranked: LineupGoal = result.baseline.objective === "outcome" ? "points" : "games";
  if (result.streaming?.chains[0]) out.push({ where: "Suggested plan", steps: result.streaming.chains[0].steps, verdict: "better", goal: ranked });
  for (const day of [today.today, today.next]) { for (const move of day?.matchup ?? []) out.push({ where: "Today", steps: move.steps, verdict: "better", goal: ranked });
    if (data.rules.lineupMode === "daily") for (const move of day?.tonight ?? []) out.push({ where: "Tonight", steps: move.steps, verdict: "better", goal: ranked, day: day!.day }); }
  for (const row of candidatePlanMetrics(data, intent).candidates) for (const sort of goal === "points" ? ["points", "schedule"] as const : ["schedule"] as const) { const plan = candidatePlanForSort(row.plans, sort, goal); if (plan) out.push({ where: "Best Fit card", steps: plan.steps, goal, verdict: againstHold(goal, plan.starts ?? plan.netAGP, plan.netPoints, !plan.pointsIncomplete) }); }
  // Weekly searches offer few moves here, so every legal single add before the lineup lock is judged as well.
  if (data.rules.lineupMode === "weekly") for (const added of data.players.filter(player => player.availability === "free_agent")) for (const drop of [undefined, ...data.roster.map(row => row.playerId)]) {
    const at = data.context.asOf, steps: PlanStep[] = [{ id: "add", type: "add", playerId: added.id, ...(drop ? { dropPlayerId: drop } : {}), at, effectiveAt: at, conditional: true, dependsOn: [] }], plan = evaluatePlan(data, intent, objective, steps, false), hold = evaluatePlan(data, intent, objective, [], false);
    if (plan.legal) out.push({ where: "Weekly add", steps, goal, verdict: againstHold(goal, netStarts(plan, hold), goal === "points" ? comparablePointsDelta(plan, hold) : null, goal === "points" && totalsComplete(plan, hold)) });
  }
  return out;
}
const named: Array<[string, Row[], Record<string, number>]> = [
  ["must drop an unknown goalie", [{ id: "own", starts: [[0, null, 5], [1, null, 5]] }, { id: "fa", owned: false, starts: [[0, 0.05, 1], [1, 0.05, 1]] }], { G: 1 }],
  ["a benched unknown goalie may move in", [{ id: "a", starts: [[0, 0.3, 2]] }, { id: "b", starts: [[0, null, 2]] }, { id: "fa", owned: false, starts: [[0, 0.6, 2]] }], { G: 1, BN: 1 }],
  ["same team: known 0.7 caps his unknown partner at 0.3", [{ id: "a", team: "T", starts: [[0, 0.7, 3]] }, { id: "b", team: "T", starts: [[0, null, 3]] }, { id: "fa", owned: false, starts: [[1, 0.4, 2]] }], { G: 1, BN: 1 }],
  ["an unknown incoming goalie", [{ id: "a", starts: [[0, 0.3, 2]] }, { id: "fa", owned: false, starts: [[0, null, 2], [1, null, 2]] }], { G: 1, BN: 1 }],
  ["common unknown goalie, clear gain elsewhere", [{ id: "a", starts: [[0, null, 2]] }, { id: "fa", owned: false, starts: [[1, 0.8, 2]] }], { G: 1, BN: 2 }],
  ["unknown goalie, but a whole skater game more", [{ id: "a", starts: [[0, null, 2]] }, { id: "sk", at: "C", owned: false, starts: [[1, null, 2]] }], { G: 1, C: 1, BN: 1 }]];
const count = { better: 0, uncertain: 0, clear: 0 };
/** Unproven gains shown as gains, and clear gains (a tenth of a start or more at worst) not shown as one. */
function faults(label: string, data: PlanningSnapshot, goal: LineupGoal = "games") {
  return shown(data, goal).flatMap(({ where, steps, verdict, goal: ranked, day }) => { const worst = worstGain(data, steps, ranked, day); if (verdict === "better") count.better++; if (verdict === "unknown") count.uncertain++; if (Number.isFinite(worst) && worst > 0.1) count.clear++;
    return verdict === "better" && worst <= 1e-9 || verdict !== "better" && Number.isFinite(worst) && worst > 0.1 ? [`${label} | ${where} | ${verdict} | ${steps.map(step => `${step.playerId}${step.dropPlayerId ? ` for ${step.dropPlayerId}` : ""}`).join(", ")} | worst ${worst.toFixed(3)}`] : []; });
}
it.each(named)("%s", (label, rows, slots) => { expect(faults(label, week(rows, { slots }))).toEqual([]); });
it("finds the split of two unknown teammates at which an added goalie gains nothing (Astra D17)", () => {
  // a has 0.05 and b 0.45 beside one shared unknown game. At 0.7 against 0.3 both reach 0.75, exactly what c brings, so adding c surely gains 0.
  const tandem = (c: number) => week([{ id: "a", team: "T", starts: [[1, null, 1], [2, 0.05, 1]] }, { id: "b", team: "T", starts: [[1, null, 1], [2, 0.45, 1]] }, { id: "c", team: "U", owned: false, starts: [[1, 0.3, 1], [2, c, 1]] }], { weekly: true, slots: { G: 2, BN: 1 } });
  const at = tandem(0.45).context.asOf, steps: PlanStep[] = [{ id: "add", type: "add", playerId: "c", at, effectiveAt: at, conditional: true, dependsOn: [] }];
  expect(worstGain(tandem(0.45), steps, "games")).toBeCloseTo(0, 6); expect(faults("tandem", tandem(0.45))).toEqual([]);
  expect(worstGain(tandem(0.6), steps, "games")).toBeCloseTo(0.15, 6); expect(faults("tandem", tandem(0.6))).toEqual([]);
});
it("points goal: level points are a gain only when complete and the starts are proven", () => {
  // Swapping "own" (3 points) for "fa" (3 points) is level on points, so only the starts can settle it.
  const verdicts = (own: number | null, points: number | null = 3) => { const data = week([{ id: "own", starts: [[0, own, 3]] }, { id: "fa", owned: false, starts: [[0, 0.6, points]] }], { slots: { G: 1 } }); expect(faults("level", data, "points")).toEqual([]); return shown(data, "points").filter(row => row.where === "Best Fit card").map(row => row.verdict); };
  expect(new Set(verdicts(0.3))).toEqual(new Set(["better"])); expect(new Set(verdicts(null))).toEqual(new Set(["unknown"])); expect(verdicts(0.3, null)).not.toContain("better");
});
it.each([["daily", false, false, "games"], ["daily, one goalie locked", false, true, "games"], ["weekly", true, false, "games"],
  ["points goal, daily", false, false, "points"], ["points goal, one goalie locked", false, true, "points"], ["points goal, weekly", true, false, "points"]] as const)("random small rosters: %s", (_name, weekly, lock, goal) => {
  let seed = 20261222; const r = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)];
  const found: string[] = []; Object.assign(count, { better: 0, uncertain: 0, clear: 0 });
  for (let made = 0, tried = 0; made < ROUNDS && tried < 40 * ROUNDS; tried++) {
    const rows: Row[] = Array.from({ length: 2 + Math.floor(r() * 3) }, (_, i) => ({ id: `g${i}`, owned: i < 1 + Math.floor(r() * 2), team: pick(["T", "U", `V${i}`]), starts: [0, 1, 2].filter(() => r() < 0.55).map(day => [day, pick([null, 0.05, 0.3, 0.45]), goal === "points" ? pick([1, 1, 1, 2, null]) : 1 + Math.floor(r() * 5)] as Row["starts"][number]) }));
    // A goalie whose team plays but who has no chance listed is unknown too: list him, so the oracle tries his values.
    for (const row of rows) for (const day of [0, 1, 2]) if (!row.starts.some(([on]) => on === day) && rows.some(other => other.team === row.team && other.starts.some(([on]) => on === day))) row.starts.push([day, null, 1]);
    const first = rows[0].starts[0]?.[0], data = week(rows, { weekly, slots: { G: 1 + Math.floor(r() * 2), BN: Math.floor(r() * 3) }, ...(lock && first !== undefined ? { locks: [[first, "g0", "G#1"]] as Array<[number, string, string | null]> } : {}) }), unknown = unknownKeys(data).length;
    if (unknown < 1 || unknown > 5 || data.roster.length > 4) continue;
    made++; found.push(...faults(`random ${made}`, data, goal));
  }
  if (process.env.SHOW) console.log("COUNT", _name, JSON.stringify(count), "faults", found.length);
  expect(found).toEqual([]); expect(Math.min(count.better, count.uncertain)).toBeGreaterThan(5);
}, 60_000);
