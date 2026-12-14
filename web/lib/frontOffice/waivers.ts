import { canEligibilityOccupySlot, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { calculateSchedule } from "./playoffs";
import { matchesEnteredPlayer } from "./manualInput";
import { comparisonMetrics, lineupCoverage, peerComparisons, productionWindow, sampleValue } from "./production";
import { realizableChange } from "./moveProduction";
import type { OfficeContext, OfficeInsight, OfficePeriod, OfficePlayer } from "./types";

function alreadyRostered(ctx: OfficeContext, candidate: OfficePlayer) {
  return ctx.own.players.some(p => matchesEnteredPlayer(p, candidate))
    || ctx.peers.some(team => team.players.some(p => matchesEnteredPlayer(p, candidate)));
}

export function waiverComparison(ctx: OfficeContext, incoming: OfficePlayer, drop: OfficePlayer | null, period?: OfficePeriod) {
  const owned = ctx.own.players;
  const limit = ctx.league.capacity;
  const rosterIssue = !ctx.own.reviewed ? "Review your complete roster and eligible positions."
    : !ctx.wire.some(p => p.id === incoming.id) || alreadyRostered(ctx, incoming) ? "Confirm the player is available on this wire."
    : drop && !owned.some(p => p.id === drop.id) ? "Select a drop from your roster."
    : incoming.status !== "active" && incoming.status !== "bench" ? "Confirm the target can leave reserve before allocating starts."
    : !normalizeEligibility(incoming.eligibility).valid ? "Review the target’s eligible positions."
    : limit === null && !drop ? "Enter total roster capacity to establish a vacancy, or select a drop."
    : limit !== null && owned.length + 1 - Number(!!drop) > limit ? "Select a drop to fit the acquisition under the total roster limit." : "";
  const players = [...owned.filter(p => p.id !== drop?.id), incoming];
  const coverage = (list: OfficePlayer[]) => lineupCoverage(ctx, { ...ctx.own, players: list });
  const before = !rosterIssue ? coverage(owned) : null, after = !rosterIssue ? coverage(players) : null;
  const availableSlots = before && after && !before.incomplete && !after.incomplete ? after.assignments.length - before.assignments.length : null;
  const scheduleBefore = period && !rosterIssue ? calculateSchedule(ctx, owned, period) : null;
  const scheduleAfter = period && !rosterIssue ? calculateSchedule(ctx, players, period) : null;
  const startDelta = scheduleBefore?.active != null && scheduleAfter?.active != null ? scheduleAfter.active - scheduleBefore.active : null;
  const metrics = comparisonMetrics(ctx.league);
  const values = metrics.map(rule => {
    const observed = (basis: "recent" | "season") => {
      const span = productionWindow(ctx, drop ? [incoming, drop] : [incoming], basis, rule.key);
      if (!span) return null;
      const target = sampleValue(incoming, ctx.evidence[incoming.id]?.[basis], rule.key, ctx.league, "perGame");
      const outgoing = drop ? sampleValue(drop, ctx.evidence[drop.id]?.[basis], rule.key, ctx.league, "perGame") : null;
      const sources = new Set([ctx.evidence[incoming.id]?.[basis]?.source, drop && ctx.evidence[drop.id]?.[basis]?.source].filter(Boolean));
      return target !== null ? { target, outgoing, span, sources: [...sources].join(" / ") } : null;
    };
    return { ...rule, season: observed("season"), recent: observed("recent"),
      conditional: period && !rosterIssue ? realizableChange(ctx, owned, players, period, "recent", rule.key) : null,
      forecast: period && !rosterIssue ? realizableChange(ctx, owned, players, period, "forecast", rule.key) : null };
  });
  const changes = values.map(row => row.forecast ? row.forecast.delta * (row.direction === "higher" ? 1 : -1) : null);
  const comparable = metrics.length > 0 && (ctx.league.scoring !== "categories" || metrics.length === ctx.league.metrics.length);
  const snapshotAligned = !!ctx.wireAsOf && ctx.wireAsOf === ctx.own.asOf && !!period && ctx.wireAsOf <= period.start
    && !!ctx.schedule && ctx.schedule.asOf <= period.start;
  const supported = !rosterIssue && limit !== null && snapshotAligned && comparable && changes.length > 0
    && changes.every(c => c !== null && c >= 0) && changes.some(c => c !== null && c > 0);
  const mixed = changes.some(c => c !== null && c > 0) && changes.some(c => c !== null && c < 0);
  const label = rosterIssue ? "More evidence needed" : supported ? "Supported roster upgrade" : mixed ? "Projected tradeoff"
    : (availableSlots ?? 0) > 0 || (startDelta ?? 0) > 0 ? "Utilization advantage"
    : values.some(row => row.season || row.recent) ? "Scouting lead" : !ctx.wireAsOf ? "More evidence needed" : "Speculative acquisition";
  return { rosterIssue, availableSlots, startDelta, scheduleBefore, scheduleAfter, values, label };
}

export function waiverInsights(ctx: OfficeContext): OfficeInsight[] {
  const coverage = lineupCoverage(ctx);
  if (!coverage || coverage.incomplete || !ctx.wireAsOf) return [];
  const result: OfficeInsight[] = [];
  for (const row of coverage.positions.filter(p => p.state === "short")) {
    const player = ctx.wire.find(p => (p.status === "bench" || p.status === "active")
      && canEligibilityOccupySlot(normalizeEligibility(p.eligibility), row.position) && !alreadyRostered(ctx, p));
    if (!player) continue;
    const vacant = ctx.league.capacity !== null && ctx.own.players.length < ctx.league.capacity;
    result.push({ id: "wire-" + row.position, department: "waivers", title: "Scout " + player.name + " at " + row.position,
      priority: vacant ? "now" : "opportunity", focus: { playerId: player.id, position: row.position },
      detail: `Your ${ctx.wireAsOf} waiver list has a fit for the open ${row.position} slot. `
        + (vacant ? "No drop needed." : ctx.league.capacity === null ? "Check your roster limit." : "Compare the cost of a drop.") });
  }
  // A full lineup can still be improved. Screen on comparable rates, then test the named add/drop
  // against the complete no-move lineup before calling it a supported upgrade.
  const metric = ctx.league.scoring === "points" ? { key: "FP", direction: "higher" } : peerComparisons(ctx).find(c =>
    c.ranked.find(r => r.team.id === ctx.own.id)?.rank === c.ranked.length);
  if (!metric || ctx.own.asOf !== ctx.wireAsOf) return result;
  const period = ctx.objective === "playoffs" ? ctx.periods[0] ?? ctx.outlook : ctx.outlook;
  const vacancy = ctx.league.capacity !== null && ctx.own.players.length < ctx.league.capacity;
  const sign = metric.direction === "higher" ? 1 : -1;
  for (const basis of period ? ["forecast", "season", "recent"] as const : ["season", "recent"] as const) {
    const profiles = (pool: OfficePlayer[]) => pool.flatMap(p => {
      const s = ctx.evidence[p.id]?.[basis];
      if (!s || (p.status !== "bench" && p.status !== "active")
        || (basis === "forecast" && (s.from !== period?.start || s.through !== period.end))) return [];
      const rate = sampleValue(p, s, metric.key, ctx.league, "perGame");
      if (rate === null) return [];
      const eligibility = normalizeEligibility(p.eligibility);
      const fits = coverage.positions.filter(row => row.usableSlotCount && canEligibilityOccupySlot(eligibility, row.position)).map(row => row.position);
      return [{ p, s, rate: rate * sign, fits }];
    });
    const owned = profiles(ctx.own.players).sort((a, b) => a.rate - b.rate);
    const wire = profiles(ctx.wire).sort((a, b) => b.rate - a.rate);
    const candidates = wire.flatMap(target => {
      if (!target.fits.length) return [];
      const drop = vacancy ? null : owned.find(item => item.fits.some(pos => target.fits.includes(pos))
        && item.s.from === target.s.from && item.s.through === target.s.through && (basis !== "forecast" || item.s.source === target.s.source));
      if ((!vacancy && !drop) || (drop && target.rate <= drop.rate)) return [];
      return [{ target, drop: drop?.p ?? null, edge: target.rate - (drop?.rate ?? 0) }];
    }).sort((a, b) => b.edge - a.edge);
    const tested = candidates.slice(0, 3).map(c => ({ ...c, comparison: waiverComparison(ctx, c.target.p, c.drop, period) }));
    const best = tested.find(c => c.comparison.label === "Supported roster upgrade") ?? tested.find(c => !c.comparison.rosterIssue);
    if (!best) continue;
    const gain = best.comparison.values.find(v => v.key === metric.key)?.forecast;
    const supported = best.comparison.label === "Supported roster upgrade" && gain;
    const metricLabel = metric.key === "FP" ? "fantasy points" : metric.key;
    const starts = best.comparison.startDelta;
    const startChange = starts === null ? "" : starts === 0 ? " · same usable starts"
      : ` · ${starts > 0 ? "+" : ""}${starts} usable ${Math.abs(starts) === 1 ? "start" : "starts"}`;
    result.push({ id: "waiver-comparison", department: "waivers", title: "Compare " + best.target.p.name + (best.drop ? " with " + best.drop.name : " for the vacant spot"),
      detail: supported ? `${period!.name} forecast vs. holding · ${gain.delta > 0 ? "+" : ""}${Number(gain.delta.toFixed(2))} ${metricLabel}${startChange}. Check acquisition cost.`
        : `Scouting lead based on ${basis} ${metricLabel} per game (${best.target.s.from} to ${best.target.s.through}). Check usable starts and other scoring categories.`,
      priority: supported ? "opportunity" : "review", focus: { playerId: best.target.p.id, dropId: best.drop?.id, periodId: period?.id } });
    break;
  }
  return result;
}
