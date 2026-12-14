import { calculateSchedule } from "./playoffs";
import { metricApplies, productionWindow, ratioMetric, sampleValue } from "./production";
import type { OfficeContext, OfficePeriod, OfficePlayer } from "./types";

/** One scoring basis and one legal allocation per side. Period forecasts already include expected appearances.
 * Spread their total over covered team games. Recent rates are an explicit if-the-player-appears scenario. */
export function realizableChange(ctx: OfficeContext, before: OfficePlayer[], after: OfficePlayer[], period: OfficePeriod,
  basis: "forecast" | "recent" | "season", metric: string, effectiveDate = period.start) {
  const schedule = ctx.schedule;
  if (!schedule || !ctx.own.reviewed || !ctx.slotsReviewed || ctx.league.lineupMode !== "daily") return null;
  const unique = [...new Map([...before, ...after].map(p => [p.id, p])).values()].filter(p => p.status === "active" || p.status === "bench");
  const teamGames = new Map<string, number>();
  for (const game of schedule.games) {
    if (game.date >= period.start && game.date <= period.end) teamGames.set(game.team, (teamGames.get(game.team) ?? 0) + 1);
  }
  const relevant = unique.filter(p => (teamGames.get(p.team.toUpperCase()) ?? 0) > 0 && metricApplies(ctx.league, p, metric) !== false);
  const span = productionWindow(ctx, relevant, basis, metric);
  if (!span || (basis === "forecast" ? span.from !== period.start || span.through !== period.end : span.through >= period.start)) return null;
  const weights = new Map<string, number>(), amounts = new Map<string, { num: number; den: number }>();
  const ratio = ratioMetric(metric);
  const sources = new Set<string>();
  for (const player of relevant) {
    const sample = ctx.evidence[player.id]?.[basis];
    if (!sample) return null;
    const scheduled = teamGames.get(player.team.toUpperCase())!;
    const divisor = basis === "forecast" ? scheduled : sample.games;
    if (divisor <= 0 || (basis === "forecast" && sample.games > scheduled)) return null;
    const num = sampleValue(player, sample, ratio ? metric === "GAA" ? "GA" : "SV" : metric, ctx.league);
    const den = ratio ? sampleValue(player, sample, metric === "GAA" ? "MIN" : "SA", ctx.league) : 0;
    if (num === null || den === null || (ratio && metric !== "GAA" && num > den)) return null;
    sources.add(sample.source);
    amounts.set(player.id, { num: num / divisor, den: den / divisor });
    // Category rows share one maximum-starts lineup. Optimizing every category separately would invent a composite lineup.
    if (metric === "FP") weights.set(player.id, num / divisor);
  }
  if (basis === "forecast" && sources.size !== 1) return null;
  function sum(players: OfficePlayer[], start: string, end: string) {
    if (end < start) return { num: 0, den: 0 };
    const result = calculateSchedule(ctx, players, { ...period, start, end }, [], weights);
    if (!result.starts) return null;
    let num = 0, den = 0;
    for (const [id, count] of Object.entries(result.starts)) {
      const amount = amounts.get(id);
      if (amount) { num += amount.num * count; den += amount.den * count; }
    }
    return { num, den };
  }
  const base = sum(before, period.start, period.end);
  if (!base) return null;
  const effective = effectiveDate < period.start ? period.start : effectiveDate;
  const proposed = effective > period.end ? base : sum(after, effective, period.end);
  if (!proposed) return null;
  let prefix = { num: 0, den: 0 };
  if (effective > period.start && effective <= period.end) {
    const previous = new Date(effective + "T12:00:00Z");
    previous.setUTCDate(previous.getUTCDate() - 1);
    const prior = sum(before, period.start, previous.toISOString().slice(0, 10));
    if (!prior) return null;
    prefix = prior;
  }
  const value = (n: number, d: number) => ratio ? (d > 0 ? n / d * (metric === "GAA" ? 60 : 1) : null) : n;
  const a = value(base.num, base.den), b = value(proposed.num + prefix.num, proposed.den + prefix.den);
  return a !== null && b !== null ? { before: a, after: b, delta: b - a, source: [...sources].join(", ") } : null;
}
