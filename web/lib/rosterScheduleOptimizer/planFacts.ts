import { planningDay, undatedGameCutoff } from "./planningDates";
import { HIGH_DEMAND_OWNERSHIP_PCT, retentionCaution } from "./retention";
import type { PlanEvaluation, PlanningGame, PlanningSnapshot, PlanStep } from "./planningTypes";

/** One league date of a plan against holding the roster: active games and projected points gained, and who the plan added
 * that plays but sits. Points are null when a game that differs has no projection. */
export type PlanDay = { date: string; netGames: number; netPoints: number | null; benched: string[] };
/** What a step's dropped player still had to offer in the planning range, and how widely he is rostered. A player this
 * plan added earlier reads the same way as one from the roster; unknown ownership stays null, never 0. */
export type DropFacts = { playerId: string; games: number; points: number | null; addedHere: boolean; ownership: number | null; widelyRostered: boolean };
export type PlanFacts = { days: PlanDay[]; drops: Record<string, DropFacts> };

const time = (value: string) => Date.parse(value);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** Reads a certified evaluation; it plans and scores nothing itself. */
export function planFacts(snapshot: PlanningSnapshot, baseline: PlanEvaluation, plan: PlanEvaluation, steps: PlanStep[],
  points: (playerId: string, gameId: string) => number | null): PlanFacts {
  const { asOf, timeZone, startDate, endDate } = snapshot.context, today = planningDay(asOf), undated = undatedGameCutoff(asOf, timeZone);
  const teams = new Map(snapshot.players.map(player => [player.id, player.teamAbbreviation]));
  const open = (game: PlanningGame) => game.status === "scheduled" && (game.startsAt ? time(game.startsAt) >= time(asOf) : game.date > undated);
  const gamesOf = (playerId: string, from: string, until = "9999-12-31") => snapshot.games.filter(game => open(game) && game.teamAbbreviation === teams.get(playerId)
    && game.date >= startDate && game.date <= endDate && (game.startsAt ? time(game.startsAt) >= time(from) : game.date > planningDay(from))
    && (game.startsAt ? time(game.startsAt) < time(until) : game.date < planningDay(until)));
  const added = steps.filter(step => step.type === "add");
  const benched = new Map<string, string[]>();
  for (const step of added) {
    const dropped = steps.find(other => other.dropPlayerId === step.playerId && time(other.effectiveAt) >= time(step.effectiveAt));
    for (const game of gamesOf(step.playerId, step.effectiveAt, dropped?.effectiveAt))
      if (!plan.assignments.some(row => row.playerId === step.playerId && row.gameId === game.id)) benched.set(game.date, [...benched.get(game.date) ?? [], step.playerId]);
  }
  const days: PlanDay[] = [];
  for (let date = startDate > today ? startDate : today; date <= endDate; date = addDays(date, 1)) {
    const own = plan.assignments.filter(row => row.date === date), base = baseline.assignments.filter(row => row.date === date);
    const missing = (rows: typeof own, others: typeof own) => rows.filter(row => !others.some(other => other.playerId === row.playerId && other.gameId === row.gameId));
    const values = [...missing(own, base).map(row => points(row.playerId, row.gameId)), ...missing(base, own).map(row => { const value = points(row.playerId, row.gameId); return value === null ? null : -value; })];
    days.push({ date, netGames: own.length - base.length, benched: benched.get(date) ?? [],
      netPoints: values.every(value => value !== null) ? values.reduce<number>((sum, value) => sum + value!, 0) : null });
  }
  const drops: PlanFacts["drops"] = {};
  for (const step of steps) if (step.dropPlayerId) {
    const playerId = step.dropPlayerId, left = gamesOf(playerId, step.effectiveAt), values = left.map(game => points(playerId, game.id));
    const { ownership } = retentionCaution(snapshot.players.find(player => player.id === playerId));
    drops[step.id] = { playerId, games: left.length, points: values.every(value => value !== null) ? values.reduce<number>((sum, value) => sum + value!, 0) : null,
      addedHere: added.some(other => other.playerId === playerId), ownership, widelyRostered: ownership !== null && ownership >= HIGH_DEMAND_OWNERSHIP_PCT };
  }
  return { days, drops };
}

/** TJ #311 (2026-12-21): a plan may add a widely rostered player and drop him later. For each such drop, the same plan
 * with him kept to the end: that move, and any move that depends on it, left out. Listed only when it is legal. */
export type KeepOption = { steps: PlanStep[]; netGames: number; netPoints: number | null };
export function keepOptions(steps: PlanStep[], facts: PlanFacts, check: (steps: PlanStep[]) => { usable: boolean; netGames: number; netPoints: number | null }): Record<string, KeepOption> {
  const options: Record<string, KeepOption> = {};
  for (const step of steps) if (facts.drops[step.id]?.addedHere && facts.drops[step.id].widelyRostered) {
    const left = new Set([step.id]);
    for (const other of steps) if (other.dependsOn.some(id => left.has(id))) left.add(other.id);
    const kept = steps.filter(other => !left.has(other.id)), verdict = check(kept);
    if (kept.length && verdict.usable) options[step.id] = { steps: kept, netGames: verdict.netGames, netPoints: verdict.netPoints };
  }
  return options;
}
