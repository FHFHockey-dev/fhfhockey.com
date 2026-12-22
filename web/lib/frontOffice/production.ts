import { analyzeRoster, emptyWorkspace, POSITIONS, type Position } from "lib/rosterAutopsy/manual";
import { canEligibilityOccupySlot, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { validDay } from "lib/calendarDay";
import { applicable, canonicalMetric, comparisonMetrics, metricApplies, ratioMetric, sampleValue, summarize, validSample, weightedMetrics, type SampleRow, type Unit } from "lib/tradeImpact/metrics";
import type { OfficeContext, OfficeEvidence, OfficeInsight, OfficeLeague, OfficePlayer, OfficeSample, OfficeTeam } from "./types";

export { canonicalMetric, comparisonMetrics, METRIC_KEYS, metricApplies, ratioMetric, sampleValue } from "lib/tradeImpact/metrics";

type Window = keyof OfficeEvidence;
type Span = Pick<OfficeSample, "from" | "through">;

/** A counting-stat scenario at the observed rate for an explicitly supplied number of appearances. */
export function scenarioValue(player: OfficePlayer, sample: OfficeSample | undefined, games: number, metric: string, league: OfficeLeague) {
  if (!Number.isFinite(games) || games < 0 || ratioMetric(metric)) return null;
  const rate = sampleValue(player, sample, metric, league, "perGame");
  return rate === null ? null : rate * games;
}

function sampleRows(ctx: OfficeContext, players: OfficePlayer[], window: Window, metric: string): SampleRow[] | null {
  const rules = metric === "FP" ? weightedMetrics(ctx.league)?.map(rule => rule.key) : [canonicalMetric(metric)];
  if (!rules || rules.includes(null) || new Set(players.map(p => p.id)).size !== players.length) return null;
  const rows: SampleRow[] = [];
  for (const player of players) {
    if (!normalizeEligibility(player.eligibility).valid) return null;
    if (!rules.some(key => key && applicable(player, key))) continue;
    const sample = ctx.evidence[player.id]?.[window];
    if (!validSample(sample)) return null;
    const first = rows[0]?.sample;
    if (first && (!sameWindow(first, sample) || (window === "forecast" && first.source.trim() !== sample.source.trim()))) return null;
    rows.push({ player, sample });
  }
  return rows.length ? rows : null;
}
function sameWindow(a: Span, b: Span) { return a.from === b.from && a.through === b.through; }
/** Calendar span of all class-applicable inputs. Missing or differently dated evidence has no common span. */
export function productionWindow(ctx: OfficeContext, players: OfficePlayer[], window: Window, metric: string): Span | null {
  const sample = sampleRows(ctx, players, window, metric)?.[0]?.sample;
  return sample ? { from: sample.from, through: sample.through } : null;
}
export function productionValue(ctx: OfficeContext, players: OfficePlayer[], window: Window, metric: string, unit: Unit = "total") {
  const rows = sampleRows(ctx, players, window, metric);
  return rows ? summarize(rows, metric, ctx.league, unit) : null;
}

export function lineupCoverage(ctx: OfficeContext, team = ctx.own) {
  return analyzeRoster({ ...emptyWorkspace(), slots: ctx.slots, slotsReviewed: ctx.slotsReviewed,
    rosterReviewed: team.reviewed, players: team.players.map(player => ({ ...player, recent: null })) });
}
export function positionPlayers(team: OfficeTeam, position?: Position) {
  return position ? team.players.filter(p => canEligibilityOccupySlot(normalizeEligibility(p.eligibility), position)) : team.players;
}

export function recentChange(ctx: OfficeContext, players: OfficePlayer[], metric: string) {
  const season = productionWindow(ctx, players, "season", metric);
  const recent = productionWindow(ctx, players, "recent", metric);
  if (!season || !recent || recent.from <= season.from || recent.through !== season.through) return null;
  if (players.some(p => metricApplies(ctx.league, p, metric) && ctx.evidence[p.id].recent!.games > ctx.evidence[p.id].season!.games)) return null;
  const pace = productionValue(ctx, players, "season", metric, "perGame");
  const current = productionValue(ctx, players, "recent", metric, "perGame");
  return pace === null || current === null ? null : current - pace;
}

export function comparableTeams(ctx: OfficeContext) {
  const teams = [ctx.own, ...ctx.peers];
  if (!ctx.own.reviewed || !validDay(ctx.own.asOf)) return [];
  return teams.filter(team => team.reviewed && team.players.length > 0 && team.asOf === ctx.own.asOf
    && teams.filter(other => other.id === team.id).length === 1);
}
type PeerComparison = Span & { key: string; direction: OfficeLeague["metrics"][number]["direction"];
  ranked: { team: OfficeTeam; value: number; rank: number }[]; complete: boolean };

/** Cache only for this workspace snapshot. The UI requests each position/metric pair on demand. */
export function peerComparisonReader(ctx: OfficeContext) {
  const teams = comparableTeams(ctx);
  const rules = comparisonMetrics(ctx.league);
  const cache = new Map<string, PeerComparison | null>();
  const groups = new Map<Position | undefined, { team: OfficeTeam; players: OfficePlayer[] }[]>();
  function comparison(key: string, position?: Position): PeerComparison | null {
    const cacheKey = (position ?? "all") + ":" + key;
    if (cache.has(cacheKey)) return cache.get(cacheKey) ?? null;
    const rule = rules.find(m => m.key === key);
    if (!rule || !teams.includes(ctx.own)) return null;
    if (!groups.has(position)) groups.set(position, teams.flatMap(team =>
      position && team.players.some(p => !normalizeEligibility(p.eligibility).valid) ? [] : [{ team, players: positionPlayers(team, position) }]));
    const entries = (groups.get(position) ?? []).flatMap(({ team, players }) => {
      const rows = sampleRows(ctx, players, "season", key);
      if (!rows) return [];
      const value = summarize(rows, key, ctx.league, "total");
      return value === null ? [] : [{ team, value, span: rows[0].sample }];
    });
    const own = entries.find(row => row.team === ctx.own);
    const values = own ? entries.filter(row => sameWindow(own.span, row.span)) : [];
    let result: PeerComparison | null = null;
    if (own && values.length >= 2 && (ctx.league.teamCount === null || values.length <= ctx.league.teamCount)) {
      values.sort((a, b) => (a.value - b.value) * (rule.direction === "lower" ? 1 : -1));
      let rank = 1;
      result = { ...rule, from: own.span.from, through: own.span.through, complete: values.length === ctx.league.teamCount,
        ranked: values.map(({ team, value }, i) => {
          if (i && values[i - 1].value !== value) rank = i + 1;
          return { team, value, rank };
        }) };
    }
    cache.set(cacheKey, result);
    return result;
  }
  return { rules, comparison };
}
export function peerComparisons(ctx: OfficeContext, position?: Position) {
  const { rules, comparison } = peerComparisonReader(ctx);
  return rules.flatMap(rule => comparison(rule.key, position) ?? []);
}

function medianRead(comparison: PeerComparison, ownId: string) {
  const own = comparison.ranked.find(row => row.team.id === ownId)!;
  // Rankings are sorted; the median of the other teams is independent of sort direction.
  const peers = comparison.ranked.filter(row => row.team.id !== ownId);
  const middle = Math.floor(peers.length / 2);
  const median = peers.length % 2 ? peers[middle].value : (peers[middle-1].value + peers[middle].value) / 2;
  const difference = Math.sign(own.value - median) * (comparison.direction === "higher" ? 1 : -1);
  const standing = difference > 0 ? "ahead" : difference < 0 ? "behind" : "level";
  return { value: own.value, median, standing };
}

/** Compare a positional gap with the whole roster only for the very same peers and dates. */
export function positionalRead(reader: ReturnType<typeof peerComparisonReader>, ownId: string, position: Position) {
  return reader.rules.map(rule => {
    const group = reader.comparison(rule.key, position);
    if (!group) return { ...rule, group: null, positionRead: null, wholeRead: null };
    const positionRead = medianRead(group, ownId);
    const whole = positionRead.standing === "behind" ? reader.comparison(rule.key) : null;
    const ids = new Set(group.ranked.map(row => row.team.id));
    const aligned = whole && sameWindow(group, whole) && ids.size === whole.ranked.length && whole.ranked.every(row => ids.has(row.team.id));
    return { ...rule, group, positionRead, wholeRead: aligned ? medianRead(whole, ownId) : null };
  });
}

export function depthInsights(ctx: OfficeContext): OfficeInsight[] {
  const coverage = lineupCoverage(ctx);
  if (!coverage || coverage.incomplete) return [{ id: "depth-review", department: "depth", title: "Review lineup coverage",
    priority: "review", detail: "Review active slots, roster completeness and eligibility to confirm which starters can be seated." }];
  const open = coverage.totalSlots - coverage.assignments.length;
  const insights: OfficeInsight[] = [];
  if (open) {
    const position = coverage.positions.find(p => p.state === "short")?.position;
    insights.push({ id: "depth-open", department: "depth", title: `${open} open starting slot${open === 1 ? "" : "s"}`,
      detail: `${coverage.assignments.length} of ${coverage.totalSlots} slots can be filled simultaneously by the available roster.`,
      priority: "now", focus: position ? { position } : undefined });
  }
  const trailing = peerComparisons(ctx).find(comparison => comparison.ranked.find(row => row.team === ctx.own)?.rank === comparison.ranked.length);
  if (trailing) {
    const n = trailing.ranked.length;
    insights.push({ id: "depth-peer", department: "depth", title: `Review ${trailing.key === "FP" ? "points" : trailing.key} production`,
      detail: `Your season total ranks ${n} of ${n} comparable teams through ${trailing.through}. Coverage: ${n}/${ctx.league.teamCount ?? "unknown"} teams.`,
      priority: "review" });
  }
  return insights;
}
export { POSITIONS };

/** Same-class players with at least one shared legal dedicated position, or the selected position.
 * Include a team only if all its comparable players have a complete rate for the subject's season window. */
export function playerComparison(ctx: OfficeContext, player: OfficePlayer, metric: string, position?: Position) {
  const teams = comparableTeams(ctx);
  const span = productionWindow(ctx, [player], "season", metric);
  const rule = comparisonMetrics(ctx.league).find(rule => rule.key === metric);
  if (!span || !rule || !teams.includes(ctx.own)) return null;
  const eligibility = normalizeEligibility(player.eligibility);
  const positions = (position ? [position] : POSITIONS).filter(p => canEligibilityOccupySlot(eligibility, p));
  if (!positions.length) return null;
  const values = teams.flatMap(team => {
    if (team.players.some(p => !normalizeEligibility(p.eligibility).valid)) return [];
    const members = team.players.filter(p => positions.some(pos => canEligibilityOccupySlot(normalizeEligibility(p.eligibility), pos)));
    const entries = members.map(p => {
      const evidence = ctx.evidence[p.id]?.season;
      return { player: p, team, value: evidence && sameWindow(span, evidence) ? sampleValue(p, evidence, metric, ctx.league, "perGame") : null };
    });
    return entries.some(entry => entry.value === null) ? [] : entries;
  });
  const own = values.find(row => row.player.id === player.id && row.team.id === ctx.own.id);
  const teamCount = new Set(values.map(row => row.team.id)).size;
  if (!own || own.value === null || teamCount < 2 || (ctx.league.teamCount !== null && teamCount > ctx.league.teamCount)) return null;
  const ranked = values.map(row => ({ ...row, value: row.value! })).sort((a,b) => rule.direction === "lower" ? a.value - b.value : b.value - a.value);
  return { rank: ranked.findIndex(row => row.value === own.value) + 1, total: ranked.length, teamCount, positions, span, ranked };
}
