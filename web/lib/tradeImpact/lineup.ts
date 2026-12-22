import { assignPlayersToActiveSlots } from "lib/rosterScheduleOptimizer/matching";
import type { Result } from "lib/tradeValue/contracts";
import { canonicalMetric, comparisonMetrics, metricApplies, primitive, ratioMetric, sampleValue } from "./metrics";
import type { ImpactPlayer, ImpactSample, LineupLeague } from "./types";

/** Production if started, per player. Never infer these rates from ownership or recent box scores. */
export type Rates = Pick<ImpactSample, "source" | "from" | "through"> & { perStart: Record<string, ImpactSample["stats"]>;
  /** Dated projections, by player then date, used instead of `perStart`. They already carry each goalie's chance to start. */
  perGame?: Record<string, Record<string, ImpactSample["stats"]>>;
  /** With `perGame`: a player with no projection on a date is left out of that date's lineup and named, never counted as zero.
   * Without it, one missing player withholds the whole lineup. */
  leaveOutMissing?: true };
export type Ratio = { numerator: number; denominator: number; /** Null with no shots or minutes, or when a started goalie's part is missing. */ value: number | null };
export type Totals = Record<string, number>;
type Start = { playerId: string; slotId: string; stats: Totals };
export type Lineup = {
  scheduled: number;
  usable: number;
  totals: Totals;
  days: { date: string; starters: Start[]; benched: string[] }[];
  /** Only for leagues that score a ratio: pooled parts over the lineup's own starts. */
  ratios?: Record<string, Ratio>;
  /** Only with `leaveOutMissing`: who was left out, and when. */
  unprojected?: { playerId: string; date: string }[];
};

export function unavailable(...reasons: string[]) {
  return { status: "unavailable", reasons } as const;
}

export function playable(player: ImpactPlayer) {
  return player.status === "active" || player.status === "bench";
}

type Line = { counted: Totals; parts: Record<string, { numerator: number; denominator: number } | null> };
function contributions(player: ImpactPlayer, league: LineupLeague, rates: Rates, stats: ImpactSample["stats"] | undefined): Line | null {
  const { rules } = league;
  const sample = stats && { from: rates.from, through: rates.through, games: 1, source: rates.source, stats };
  const line: Line = { counted: {}, parts: {} };
  const keys = rules.metrics.map(m => m.key);
  if (rules.scoring === "points") keys.push("FP");
  for (const key of keys) {
    if (metricApplies(rules, player, key) === false) continue;
    if (ratioMetric(key)) {
      if (!sample) return null;
      const saves = canonicalMetric(key) === "SV%";
      const numerator = primitive(sample, saves ? "SV" : "GA"), denominator = primitive(sample, saves ? "SA" : "MIN");
      line.parts[key] = numerator === null || denominator === null ? null : { numerator, denominator };
      continue;
    }
    const value = sampleValue(player, sample, key, rules);
    if (value === null || !Number.isFinite(value)) return null;
    line.counted[key] = value;
  }
  // A goalie whose every ratio part is missing has no projection at all, rather than an unknown ratio.
  if (!Object.keys(line.counted).length && Object.values(line.parts).length && Object.values(line.parts).every(part => part === null)) return null;
  return line;
}

/** All alternatives share the same calendar and rate card. Only assignments change. */
export function lineupEvaluator(league: LineupLeague, rates: Rates) {
  const calendar = new Map<string, Set<string>>();
  const lines = new Map<string, Line>();
  for (const { date, team } of league.schedule.games) {
    if (!calendar.has(date)) calendar.set(date, new Set());
    calendar.get(date)!.add(team);
  }
  const ratioKeys = league.rules.metrics.map(m => m.key).filter(ratioMetric);
  const keys = league.rules.metrics.map(m => m.key).filter(key => !ratioMetric(key));
  if (league.rules.scoring === "points") keys.push("FP");
  const metrics = comparisonMetrics(league.rules);

  return (roster: ImpactPlayer[], priority: string): Result<Lineup> => {
    const objective = metrics.find(m => m.key === priority);
    // A ratio can be measured, but it isn't a value a daily assignment can add up.
    if (!objective || ratioMetric(priority)) return unavailable("invalid_lineup_priority");
    const totals: Totals = Object.fromEntries(keys.map(key => [key, 0]));
    const result: Lineup = { scheduled: 0, usable: 0, days: [], totals };
    const unprojected: NonNullable<Lineup["unprojected"]> = [];
    const ratios = new Map(ratioKeys.map(key => [key, { numerator: 0, denominator: 0, missing: false }]));
    const lineKey = (id: string, date: string) => rates.perGame ? `${id}|${date}` : id;
    for (const [date, teams] of calendar) {
      const scheduled = roster.filter(p => playable(p) && teams.has(p.team));
      if (!scheduled.length) continue;
      const candidates = [];
      for (const p of scheduled) {
        const line = lines.get(lineKey(p.id, date)) ?? contributions(p, league, rates, rates.perGame ? rates.perGame[p.id]?.[date] : rates.perStart[p.id]);
        if (!line) {
          if (!rates.leaveOutMissing) return unavailable("missing_per_start_stats", p.id);
          unprojected.push({ playerId: p.id, date });
          continue;
        }
        lines.set(lineKey(p.id, date), line);
        // Inapplicable metrics (e.g. skater goals for a goalie) cannot contribute.
        const value = (line.counted[priority] ?? 0) * (objective.direction === "higher" ? 1 : -1);
        // RSO maximizes cardinality first. A negative points start is worse than an empty slot.
        if (priority === "FP" && value < 0) continue;
        candidates.push({ id: p.id, name: p.name, teamAbbreviation: p.team, eligiblePositions: p.eligibility, value });
      }
      const { assignment, diagnostics } = assignPlayersToActiveSlots(candidates, league.slots, date);
      if (diagnostics.length) return unavailable("invalid_assignment", date);
      const starters = assignment.assignments.map(({ playerId, slotId }) => {
        const { counted: stats, parts } = lines.get(lineKey(playerId, date))!;
        for (const [key, part] of Object.entries(parts)) {
          const pooled = ratios.get(key)!;
          if (!part) { pooled.missing = true; continue; }
          pooled.numerator += part.numerator;
          pooled.denominator += part.denominator;
        }
        for (const [key, amount] of Object.entries(stats)) totals[key] += amount;
        return { playerId, slotId, stats };
      });
      const started = new Set(starters.map(p => p.playerId));
      result.scheduled += scheduled.length;
      result.usable += starters.length;
      result.days.push({ date, starters, benched: scheduled.map(p => p.id).filter(id => !started.has(id)).sort() });
    }
    if (!Object.values(totals).every(Number.isFinite)) return unavailable("invalid_lineup_total");
    if (ratioKeys.length) result.ratios = Object.fromEntries([...ratios].map(([key, { numerator, denominator, missing }]) => [key, { numerator, denominator,
      value: missing || denominator <= 0 ? null : numerator / denominator * (canonicalMetric(key) === "GAA" ? 60 : 1) }]));
    if (rates.leaveOutMissing) result.unprojected = unprojected;
    return { status: "available", value: result };
  };
}

export type EvaluateLineup = ReturnType<typeof lineupEvaluator>;
