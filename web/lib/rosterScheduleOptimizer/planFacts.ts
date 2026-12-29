import { planningDay, planningDayEnd, undatedGameCutoff } from "./planningDates";
import { comparablePointsDelta, gainIsConditional, goaliePointsOf, partialNet, pointsDeltaOn } from "./pointsComparison";
import { netStarts, startCounts, START_TOLERANCE, type NetStarts, type WithStartCounts } from "./startCounts";
import { HIGH_DEMAND_OWNERSHIP_PCT, retentionCaution } from "./retention";
import { ruledOutGames } from "./ruledOut";
import type { PlanEvaluation, PlanningAssignment, PlanningGame, PlanningSnapshot, PlanStep } from "./planningTypes";

/** One league date of a plan against holding the roster: skater active games, projected goalie starts and projected points gained, and who the plan added
 * that plays but sits. Points are null when a game that differs has no projection and the plans can't be compared without it;
 * otherwise they count the projected games alone, and `partial` names whose starts they leave out (TJ #331). */
export type PlanDay = { date: string; netGames: number; netPoints: number | null; benched: string[];
  /** The plan's net against holding from its first day through this one. Points stay null from the first unknown day on. */
  totalGames: number; totalPoints: number | null;
  /** Projected goalie starts gained that day, never part of `netGames`, which is whole skater games only (TJ #342). Null when a
   * goalie game that differs has no known start chance; `totalGoalieStarts` runs from the first day and stays null from there on. */
  netGoalieStarts: number | null; totalGoalieStarts: number | null;
  /** The same nets in their parts, when goalies are in them: the known part, and which goalies' chances aren't known. */
  starts?: StartsNet; totalStarts?: StartsNet;
  /** Players whose changed starts have no projection, that day and through it: with any, the points are partial. */
  partial: string[]; totalPartial: string[];
  /** The points of that day, or through it, hold only if the goalie minimum is reached (V-08). */
  conditional?: true; totalConditional?: true;
  /** Starts only this plan has, and the starts it takes from holding: `gained` less `displaced` is the day's net. */
  gained: PlanStart[]; displaced: PlanStart[];
  /** Who is on the roster, outside reserve slots, once the day's moves have taken effect; in id order. */
  roster: string[] };
/** A net without its confirmed part, which only whole plans carry. */
export type StartsNet = Omit<NetStarts, "confirmedStarts">;
export type PlanStart = { playerId: string; gameId: string; points: number | null };
/** `games` are skater games; goalie starts are projected and kept apart, and `unknownStarts` names goalies whose chance isn't known.
 * `points` counts every priced start; `unpriced` names the players whose starts have no projection, so a total with any is partial. */
type PlanTotals = { games: number; goalieStarts: number; unknownStarts: string[]; points: number | null; unpriced: string[] };
/** What a step's dropped player still had to offer in the planning range, and how widely he is rostered. A player this
 * plan added earlier reads the same way as one from the roster; unknown ownership stays null, never 0. */
export type DropFacts = { playerId: string; games: number; points: number | null; addedHere: boolean; ownership: number | null; widelyRostered: boolean };
export type PlanFacts = { days: PlanDay[]; drops: Record<string, DropFacts>;
  /** The whole lineup's own totals with this plan and with no move, and the plan's lineup. */
  plan: PlanTotals; hold: PlanTotals;
  /** The players a known points net leaves out; empty when it is complete, or not known at all. */
  partial: string[]; assignments: PlanningAssignment[];
  /** The plan's points hold only if the goalie minimum is reached (V-08). */ conditional?: true };

const time = (value: string) => Date.parse(value);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** Reads a certified evaluation; it plans and scores nothing itself. */
export function planFacts(snapshot: PlanningSnapshot, baseline: PlanEvaluation, plan: PlanEvaluation, steps: PlanStep[],
  points: (playerId: string, gameId: string) => number | null): PlanFacts {
  const { asOf, timeZone, startDate, endDate } = snapshot.context, today = planningDay(asOf), undated = undatedGameCutoff(asOf, timeZone);
  const teams = new Map(snapshot.players.map(player => [player.id, player.teamAbbreviation]));
  const open = (game: PlanningGame) => game.status === "scheduled" && (game.startsAt ? time(game.startsAt) >= time(asOf) : game.date > undated);
  const out = ruledOutGames(snapshot);
  const gamesOf = (playerId: string, from: string, until = "9999-12-31") => snapshot.games.filter(game => open(game) && game.teamAbbreviation === teams.get(playerId) && !out.has(`${playerId}:${game.id}`)
    && game.date >= startDate && game.date <= endDate && (game.startsAt ? time(game.startsAt) >= time(from) : game.date > planningDay(from))
    && (game.startsAt ? time(game.startsAt) < time(until) : game.date < planningDay(until)));
  const added = steps.filter(step => step.type === "add");
  const benched = new Map<string, string[]>();
  for (const step of added) {
    const dropped = steps.find(other => other.dropPlayerId === step.playerId && time(other.effectiveAt) >= time(step.effectiveAt));
    for (const game of gamesOf(step.playerId, step.effectiveAt, dropped?.effectiveAt))
      if (!plan.assignments.some(row => row.playerId === step.playerId && row.gameId === game.id)) benched.set(game.date, [...benched.get(game.date) ?? [], step.playerId]);
  }
  const starting = snapshot.roster.filter(entry => !["IR", "IR+", "NA"].includes(entry.position)).map(entry => entry.playerId);
  const inOrder = [...steps].sort((left, right) => time(left.effectiveAt) - time(right.effectiveAt));
  const rosterOn = (date: string) => { const held = new Set(starting), until = time(planningDayEnd(date));
    for (const step of inOrder) if (time(step.effectiveAt) < until) {
      if (step.dropPlayerId) held.delete(step.dropPlayerId);
      if (step.type === "add") held.add(step.playerId); else held.delete(step.playerId);
    }
    return [...held].sort(); };
  const comparable = comparablePointsDelta(plan, baseline) !== null;
  // Banked goalie points kept by one plan and lost by the other belong to no day, so no running total can include them (V-08).
  const bankChanges = Boolean(goaliePointsOf(plan)?.banked) && (goaliePointsOf(plan)?.state === "lost") !== (goaliePointsOf(baseline)?.state === "lost");
  // The evaluator's own counts, read for one day: each lineup's starts there, then their difference.
  const chances = [plan, baseline].map(evaluation => (evaluation as WithStartCounts).goalieGames);
  const netOn = (own: PlanningAssignment[], base: PlanningAssignment[]): StartsNet => { const [added, held] = [own, base].map((rows, side) => {
    const games = chances[side], goalies = games ? rows.filter(row => row.slotId.startsWith("G#")) : [], key = (row: PlanningAssignment) => `${row.playerId}:${row.gameId}`;
    return { activeGames: rows.length, starts: { skaterGames: rows.length - goalies.length, goalieStarts: goalies.reduce((sum, row) => sum + (games![key(row)] ?? 0), 0), confirmedStarts: 0, unknown: goalies.map(key).filter(id => games![id] === undefined) } }; });
    const { confirmedStarts: _wholePlansOnly, ...net } = netStarts(added, held); return net; };
  const addNets = (a: StartsNet, b: StartsNet): StartsNet => { const starts = a.goalieStarts + b.goalieStarts, skaterGames = a.skaterGames + b.skaterGames, goalieStarts = Math.abs(starts) <= START_TOLERANCE ? 0 : starts;
    return { value: skaterGames + goalieStarts, skaterGames, goalieStarts, unknownPlayerIds: [...new Set([...a.unknownPlayerIds, ...b.unknownPlayerIds])].sort() }; };
  const hasGoalies = (net: StartsNet) => net.goalieStarts !== 0 || net.unknownPlayerIds.length > 0;
  const known = (net: StartsNet) => net.unknownPlayerIds.length ? null : net.goalieStarts;
  const days: PlanDay[] = [], totals: StartsNet[] = [];
  for (let date = startDate > today ? startDate : today; date <= endDate; date = addDays(date, 1)) {
    const own = plan.assignments.filter(row => row.date === date), base = baseline.assignments.filter(row => row.date === date);
    const missing = (rows: typeof own, others: typeof own) => rows.filter(row => !others.some(other => other.playerId === row.playerId && other.gameId === row.gameId));
    const start = (row: PlanningAssignment): PlanStart => ({ playerId: row.playerId, gameId: row.gameId, points: points(row.playerId, row.gameId) });
    const gained = missing(own, base).map(start), displaced = missing(base, own).map(start);
    const unpriced = [...new Set([...gained, ...displaced].filter(row => row.points === null).map(row => row.playerId))].sort();
    const net = netOn(own, base), total = totals.length ? addNets(totals.at(-1)!, net) : net, netGames = net.skaterGames, netPoints = pointsDeltaOn(plan, baseline, row => row.date === date, points, comparable ? 0 : null);
    const before = days.at(-1), soFar = before ? before.totalPoints : bankChanges ? null : 0, partial = comparable ? unpriced : [], conditional = comparable && netPoints !== null && gainIsConditional(plan, baseline, row => row.date === date);
    totals.push(total);
    days.push({ date, netGames, netGoalieStarts: known(net), totalGoalieStarts: known(total), ...(hasGoalies(net) ? { starts: net } : {}), ...(hasGoalies(total) ? { totalStarts: total } : {}), netPoints, benched: benched.get(date) ?? [], gained, displaced, roster: rosterOn(date),
      ...(conditional ? { conditional: true as const } : {}), ...(conditional || before?.totalConditional ? { totalConditional: true as const } : {}), partial, totalPartial: [...new Set([...before?.totalPartial ?? [], ...partial])],
      totalGames: total.skaterGames, totalPoints: soFar === null || netPoints === null ? null : soFar + netPoints });
  }
  const drops: PlanFacts["drops"] = {};
  for (const step of steps) if (step.dropPlayerId) {
    const playerId = step.dropPlayerId, left = gamesOf(playerId, step.effectiveAt), values = left.map(game => points(playerId, game.id));
    const { ownership } = retentionCaution(snapshot.players.find(player => player.id === playerId));
    drops[step.id] = { playerId, games: left.length, points: values.every(value => value !== null) ? values.reduce<number>((sum, value) => sum + value!, 0) : null,
      addedHere: added.some(other => other.playerId === playerId), ownership, widelyRostered: ownership !== null && ownership >= HIGH_DEMAND_OWNERSHIP_PCT };
  }
  const totalsOf = (evaluation: PlanEvaluation): PlanTotals => ({ games: startCounts(evaluation).skaterGames, goalieStarts: startCounts(evaluation).goalieStarts, unknownStarts: [...new Set(startCounts(evaluation).unknown.map(id => id.slice(0, id.lastIndexOf(":"))))], points: evaluation.projectedValue ?? evaluation.knownComparison?.knownValue ?? null,
    unpriced: evaluation.projectedValue === null ? [...new Set((evaluation.knownComparison?.unknownActive ?? []).map(key => evaluation.assignments.find(row => key === `${row.playerId}:${row.gameId}`)?.playerId ?? key))] : [] });
  return { days, drops, plan: totalsOf(plan), hold: totalsOf(baseline), partial: partialNet(plan, baseline), assignments: plan.assignments, ...(comparable && gainIsConditional(plan, baseline) ? { conditional: true as const } : {}) };
}

/** TJ #311 (2026-12-21): a plan may add a widely rostered player and drop him later. For each such drop, the same plan
 * with him kept to the end: that move, and any move that depends on it, left out. Listed only when it is legal. */
export type KeepOption = { steps: PlanStep[]; netGames: number; netPoints: number | null; partial?: string[];
  /** The parts of `netGames` when goalies are part of it. */ starts?: NetStarts;
  /** A projection is missing from this plan's points total or Hold's (TJ #336). */ pointsIncomplete?: true; /** As in `PlanFacts`. */ conditional?: true };
export function keepOptions(steps: PlanStep[], facts: PlanFacts, check: (steps: PlanStep[]) => { usable: boolean; netGames: number; netPoints: number | null; partial?: string[]; starts?: NetStarts; pointsIncomplete?: true; conditional?: true }): Record<string, KeepOption> {
  const options: Record<string, KeepOption> = {};
  for (const step of steps) if (facts.drops[step.id]?.addedHere && facts.drops[step.id].widelyRostered) {
    const left = new Set([step.id]);
    for (const other of steps) if (other.dependsOn.some(id => left.has(id))) left.add(other.id);
    const kept = steps.filter(other => !left.has(other.id)), verdict = check(kept);
    if (kept.length && verdict.usable) options[step.id] = { steps: kept, netGames: verdict.netGames, netPoints: verdict.netPoints, ...(verdict.partial?.length ? { partial: verdict.partial } : {}), ...(verdict.starts ? { starts: verdict.starts } : {}), ...(verdict.pointsIncomplete ? { pointsIncomplete: true as const } : {}), ...(verdict.conditional && verdict.netPoints !== null ? { conditional: true as const } : {}) };
  }
  return options;
}
