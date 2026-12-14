import { assignPlayersToActiveSlots } from "lib/rosterScheduleOptimizer/matching";
import type { Result } from "lib/tradeValue/contracts";
import { comparisonMetrics, metricApplies, sampleValue } from "../production";
import type { OfficePlayer, OfficeSample } from "../types";
import type { League, Scope } from "./league";

/** Conditional production if started. Never infer these rates from ownership or recent box scores. */
export type Scenario = Scope & Pick<OfficeSample, "source" | "from" | "through"> & {
  asOf: string;
  perStart: Record<string, OfficeSample["stats"]>;
};
type Totals = Record<string, number>;
type Start = { playerId: string; slotId: string; stats: Totals };
export type Lineup = {
  scheduled: number;
  usable: number;
  totals: Totals;
  days: { date: string; starters: Start[]; benched: string[] }[];
};

export function unavailable(...reasons: string[]) {
  return { status: "unavailable", reasons } as const;
}

export function playable(player: OfficePlayer) {
  return player.status === "active" || player.status === "bench";
}

function contributions(player: OfficePlayer, league: League, scenario: Scenario): Totals | null {
  const { rules } = league;
  const stats = scenario.perStart[player.id];
  const sample = stats && { from: scenario.from, through: scenario.through, games: 1, source: scenario.source, stats };
  const line: Totals = {};
  const keys = rules.metrics.map(m => m.key);
  if (rules.scoring === "points") keys.push("FP");
  for (const key of keys) {
    if (metricApplies(rules, player, key) === false) continue;
    const value = sampleValue(player, sample, key, rules);
    if (value === null || !Number.isFinite(value)) return null;
    line[key] = value;
  }
  return line;
}

/** All alternatives share the same calendar and rate card. Only assignments change. */
export function lineupEvaluator(league: League, scenario: Scenario) {
  const calendar = new Map<string, Set<string>>();
  const rates = new Map<string, Totals>();
  for (const { date, team } of league.schedule.games) {
    if (!calendar.has(date)) calendar.set(date, new Set());
    calendar.get(date)!.add(team);
  }
  const keys = league.rules.metrics.map(m => m.key);
  if (league.rules.scoring === "points") keys.push("FP");
  const metrics = comparisonMetrics(league.rules);

  return (roster: OfficePlayer[], priority: string): Result<Lineup> => {
    const objective = metrics.find(m => m.key === priority);
    if (!objective) return unavailable("invalid_lineup_priority");
    const totals: Totals = Object.fromEntries(keys.map(key => [key, 0]));
    const result: Lineup = { scheduled: 0, usable: 0, days: [], totals };
    for (const [date, teams] of calendar) {
      const scheduled = roster.filter(p => playable(p) && teams.has(p.team));
      if (!scheduled.length) continue;
      const candidates = [];
      for (const p of scheduled) {
        const line = rates.get(p.id) ?? contributions(p, league, scenario);
        if (!line) return unavailable("missing_per_start_stats", p.id);
        rates.set(p.id, line);
        // Inapplicable metrics (e.g. skater goals for a goalie) cannot contribute.
        const value = (line[priority] ?? 0) * (objective.direction === "higher" ? 1 : -1);
        // RSO maximizes cardinality first. A negative points start is worse than an empty slot.
        if (priority === "FP" && value < 0) continue;
        candidates.push({ id: p.id, name: p.name, teamAbbreviation: p.team, eligiblePositions: p.eligibility, value });
      }
      const { assignment, diagnostics } = assignPlayersToActiveSlots(candidates, league.slots, date);
      if (diagnostics.length) return unavailable("invalid_assignment", date);
      const starters = assignment.assignments.map(({ playerId, slotId }) => {
        const stats = rates.get(playerId)!;
        for (const [key, amount] of Object.entries(stats)) totals[key] += amount;
        return { playerId, slotId, stats };
      });
      const started = new Set(starters.map(p => p.playerId));
      result.scheduled += scheduled.length;
      result.usable += starters.length;
      result.days.push({ date, starters, benched: scheduled.map(p => p.id).filter(id => !started.has(id)).sort() });
    }
    if (!Object.values(totals).every(Number.isFinite)) return unavailable("invalid_lineup_total");
    return { status: "available", value: result };
  };
}

export type EvaluateLineup = ReturnType<typeof lineupEvaluator>;
