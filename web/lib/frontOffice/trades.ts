import { parseSlotCounts, SLOT_TYPES } from "lib/rosterAutopsy/manual";
import { compatibleActiveSlotTypes, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { assignPlayersToActiveSlots } from "lib/rosterScheduleOptimizer/matching";
import { expandActiveSlots } from "lib/rosterScheduleOptimizer/slots";
import { calculateSchedule } from "./playoffs";
import { realizableChange } from "./moveProduction";
import { canonicalMetric, comparisonMetrics, metricApplies, productionValue, productionWindow, ratioMetric, sampleValue } from "./production";
import type { OfficeContext, OfficeEvidence, OfficeInsight, OfficePeriod, OfficePlayer, OfficeTeam } from "./types";

type Window = keyof OfficeEvidence;
type Metric = ReturnType<typeof comparisonMetrics>[number];
type Span = { from: string; through: string };
const available = (player: OfficePlayer) => player.status === "active" || player.status === "bench";
const normalizedName = (p: OfficePlayer) => p.name.trim().toLowerCase();
const substitute = (players: OfficePlayer[], outgoing: OfficePlayer, incoming: OfficePlayer) =>
  players.map(p => p.id === outgoing.id ? incoming : p);
const signed = (n: number) => (n > 0 ? "+" : "") + formatTradeValue(n);
export const formatTradeValue = (n: number) => Number(n.toFixed(3)).toLocaleString("en-US", { maximumFractionDigits: 3 });
const same = (a: Span, b: Span) => a.from === b.from && a.through === b.through;

function inventoryIssue(ctx: OfficeContext, peer: OfficeTeam) {
  const roster = [...ctx.own.players, ...peer.players];
  if (peer.id === ctx.own.id || new Set(roster.map(p => p.id)).size !== roster.length ||
      new Set(roster.map(normalizedName)).size !== roster.length) return "Resolve overlapping or ambiguous ownership on these rosters.";
  if (!ctx.own.reviewed || !peer.reviewed) return "Review both complete rosters to compare their lineups.";
  if (!ctx.own.asOf || ctx.own.asOf !== peer.asOf) return "Review both rosters as of the same date to compare their lineups.";
  return null;
}

function marketComparison(ctx: OfficeContext, give: OfficePlayer, take: OfficePlayer) {
  const market = ctx.market;
  if (!market?.source.trim() || !market.scale.trim() || !market.asOf) return null;
  const outgoing = market.values[give.id], incoming = market.values[take.id];
  if (!Number.isFinite(outgoing) || !Number.isFinite(incoming)) return null;
  const favored = Math.sign((incoming - outgoing) * (market.higherIsBetter ? 1 : -1));
  return `${market.source} · ${market.asOf} · ${market.scale} (${market.higherIsBetter ? "higher" : "lower"} is favored). ${give.name} ${formatTradeValue(outgoing)}, ${take.name} ${formatTradeValue(incoming)}. ${favored ? `${favored > 0 ? take.name : give.name} leads by ${formatTradeValue(Math.abs(incoming - outgoing))} on this scale.` : "Equal on this scale."}`;
}

export type TradeLead = { peer: OfficeTeam; give: OfficePlayer; take: OfficePlayer; reason: string; mutualNeeds: string | null };
/** The shortlist screens each pair on positions and dated team-category deficits. Full lineup checks belong to the selected offer. */
export function tradeLeads(ctx: OfficeContext, period: OfficePeriod | null | undefined = ctx.objective === "playoffs" ? ctx.periods[0] ?? ctx.outlook : ctx.outlook): TradeLead[] {
  const counts = ctx.slotsReviewed ? parseSlotCounts(ctx.slots) : null;
  const slotTypes = counts ? SLOT_TYPES.filter(s => counts[s] > 0) : [];
  const profile = (team: OfficeTeam) => {
    const players = team.players.filter(available);
    const eligibility = new Map(players.map(p => [p.id, compatibleActiveSlotTypes(p.eligibility, slotTypes)]));
    const coverage = new Map(slotTypes.map(s => [s, players.filter(p => eligibility.get(p.id)?.includes(s)).length]));
    return { players, eligibility, coverage };
  };
  const own = profile(ctx.own);
  const categories = comparisonMetrics(ctx.league);
  const wire = knownWire(ctx);
  const baselines = new Map<string, { player: OfficePlayer; rate: number } | null>();
  function waiverRate(metric: Metric, span: Span, window: Window, source: string | undefined, slots: readonly string[]) {
    if (!slots.length || ratioMetric(metric.key)) return null;
    const key = JSON.stringify([metric.key, span, window, source, slots]);
    if (!baselines.has(key)) {
      let best: { player: OfficePlayer; rate: number } | null = null;
      for (const player of wire) {
        const sample = ctx.evidence[player.id]?.[window];
        if (!sample || !same(sample, span) || (window === "forecast" && sample.source.trim() !== source)) continue;
        const rate = sampleValue(player, sample, metric.key, ctx.league, "perGame");
        const fits = compatibleActiveSlotTypes(player.eligibility, slotTypes);
        if (rate === null || !slots.every(slot => fits.some(s => s === slot))) continue;
        if (!best || (metric.direction === "higher" ? rate > best.rate : rate < best.rate)) best = { player, rate };
      }
      baselines.set(key, best);
    }
    return baselines.get(key);
  }
  type Ranked = { fit: number; needs: number; marketGap: number | null; lead: TradeLead };
  const order = (a: Ranked, b: Ranked) => b.fit - a.fit || b.needs - a.needs ||
    (a.marketGap !== null && b.marketGap !== null ? a.marketGap - b.marketGap : 0);
  const candidates: Ranked[] = [];
  for (const peer of ctx.peers) {
    if (inventoryIssue(ctx, peer)) continue;
    const other = profile(peer);
    const all = [...own.players, ...other.players];
    const deficits = categories.flatMap(metric => {
      for (const window of windowsFor(period ?? undefined)) {
        const span = usableSpan(ctx, all, window, metric.key, period ?? undefined);
        if (!span) continue;
        const left = productionValue(ctx, own.players, window, metric.key), right = productionValue(ctx, other.players, window, metric.key);
        if (left === null || right === null) continue;
        if (left === right) return [];
        const source = all.find(p => metricApplies(ctx.league, p, metric.key) && ctx.evidence[p.id]?.[window]);
        const forecastSource = source ? ctx.evidence[source.id]?.[window]?.source.trim() : undefined;
        const rates = new Map(all.map(p => [p.id, sampleValue(p, ctx.evidence[p.id]?.[window], metric.key, ctx.league, "perGame")]));
        const replacements = new Map(all.map(p => [p.id, waiverRate(metric, span, window, forecastSource, own.eligibility.get(p.id) ?? other.eligibility.get(p.id) ?? [])]));
        return [{ metric, window, rates, replacements, wantHigher: left < right }];
      }
      return [];
    });
    let best: (typeof candidates)[number] | undefined;
    for (const give of own.players) for (const take of other.players) {
      const giving = own.eligibility.get(give.id)!, receiving = other.eligibility.get(take.id)!;
      // A second eligible player is not necessarily spare if flex slots compete. Verify in the selected full-lineup view.
      const want = receiving.find(s => !giving.includes(s) && own.coverage.get(s)! < counts![s] && other.coverage.get(s)! > counts![s]);
      const supply = giving.find(s => !receiving.includes(s) && other.coverage.get(s)! < counts![s] && own.coverage.get(s)! > counts![s]);
      const wins: string[] = [], costs: string[] = [], substitutes: string[] = [];
      for (const { metric, window, rates, replacements, wantHigher } of deficits) {
        const a = rates.get(give.id), b = rates.get(take.id);
        if (a == null || b == null || a === b || (b > a) !== wantHigher) continue;
        const ownGains = (b > a) === (metric.direction === "higher");
        const winner = ownGains ? take : give, rate = ownGains ? b : a;
        const alternative = replacements.get(winner.id);
        if (alternative && (metric.direction === "higher" ? alternative.rate >= rate : alternative.rate <= rate)) {
          substitutes.push(`${alternative.player.name} on the entered wire matched or beat ${winner.name}’s ${window} ${metric.key} rate with compatible slots.`);
        } else (ownGains ? wins : costs).push(`${metric.key} (${window})`);
      }
      const ownNeed = !!want || wins.length > 0;
      const peerNeed = !!supply || costs.length > 0;
      const fit = Number(ownNeed) + Number(peerNeed);
      const needs = Number(!!want) + Number(!!supply) + wins.length + costs.length;
      if (!fit) continue;
      const marketGive = ctx.market?.values[give.id], marketTake = ctx.market?.values[take.id];
      const marketGap = typeof marketGive === "number" && typeof marketTake === "number" ? Math.abs(marketGive - marketTake) : null;
      const reasons = [want && `Your roster is short at ${want} and ${peer.name} carries extra eligibility there.`,
        supply && `${peer.name} is short at ${supply} where you carry extra eligibility.`,
        wins.length > 0 && `Your roster trails this peer in ${wins.join(", ")} and the incoming player has the stronger rate in that comparison.`,
        costs.length > 0 && `${peer.name} trails in ${costs.join(", ")} and your outgoing player has the stronger rate in that comparison.`, ...substitutes];
      if (!ownNeed) reasons.push("The benefit for your roster is still unclear.");
      if (!peerNeed) reasons.push(`The benefit for ${peer.name} is still unclear.`);
      const mutualNeeds = fit === 2 ? [
        want ? `Your roster is short at ${want}.` : `You trail ${peer.name} in ${wins[0]}.`,
        supply ? `${peer.name} is short at ${supply}.` : `${peer.name} trails you in ${costs[0]}.`,
        substitutes[0],
      ].filter(Boolean).join(" ") : null;
      const candidate = { fit, needs, marketGap, lead: { peer, give, take, mutualNeeds, reason: reasons.filter(Boolean).join(" ") } };
      if (!best || order(candidate, best) < 0) best = candidate;
    }
    if (best) candidates.push(best);
  }
  return candidates.sort(order).slice(0, 5).map(c => c.lead);
}

function windowsFor(period?: OfficePeriod): Window[] { return period ? ["forecast", "season", "recent"] : ["season", "recent"]; }
function usableSpan(ctx: OfficeContext, players: OfficePlayer[], window: Window, metric: string, period?: OfficePeriod) {
  const span = productionWindow(ctx, players, window, metric);
  return span && (window !== "forecast" || (period && span.from === period.start && span.through === period.end)) ? span : null;
}
type Lineup = { total: number | null; active: number | null; players: string[] };
function evaluateLineup(ctx: OfficeContext, players: OfficePlayer[], metric: Metric, window: Window, span: Span): Lineup | null {
  const pool = players.filter(available);
  const applicable = pool.filter(p => metricApplies(ctx.league, p, metric.key) !== false);
  const current = applicable.length ? productionWindow(ctx, applicable, window, metric.key) : span;
  if (!current || !same(current, span)) return null;
  const total = applicable.length ? productionValue(ctx, applicable, window, metric.key) : ratioMetric(metric.key) ? null : 0;
  if (applicable.length && total === null) return null;
  const counts = ctx.slotsReviewed && parseSlotCounts(ctx.slots);
  if (!counts || pool.some(p => !normalizeEligibility(p.eligibility).valid)) return { total, active: null, players: [] };
  const slots = expandActiveSlots(counts).activeSlots;
  const options = pool.map(p => {
    const value = sampleValue(p, ctx.evidence[p.id]?.[window], metric.key, ctx.league) ?? 0;
    // Ratio categories use an illustrative coverage lineup; pooled ratios cannot be optimized by adding individual rates.
    return { id: p.id, name: p.name, teamAbbreviation: p.team || null, eligiblePositions: p.eligibility,
      value: ratioMetric(metric.key) ? 1 : (metric.direction === "lower" ? -value : value) };
  });
  const assigned = new Set(assignPlayersToActiveSlots(options, slots).assignment.assignments.map(a => a.playerId));
  const starters = applicable.filter(p => assigned.has(p.id));
  const active = starters.length ? productionValue(ctx, starters, window, metric.key) : ratioMetric(metric.key) ? null : 0;
  return { total, active, players: pool.filter(p => assigned.has(p.id)).map(p => p.name) };
}

function knownWire(ctx: OfficeContext) {
  if (!ctx.wireAsOf || ctx.wireAsOf !== ctx.own.asOf) return [];
  const owned = [ctx.own, ...ctx.peers].flatMap(t => t.players);
  const ids = new Set(owned.map(p => p.id)), names = new Set(owned.map(normalizedName));
  return ctx.wire.filter(p => !ids.has(p.id) && !names.has(normalizedName(p)) && available(p) && normalizeEligibility(p.eligibility).valid);
}
type Scarcity = { role: string; eligible: number; matches: string[]; complete: boolean };
/** Count dated player contributions for each usable role. Full claims require a complete wire and comparable evidence for every eligible option. */
function roleScarcity(ctx: OfficeContext, wire: OfficePlayer[], target: OfficePlayer, metric: Metric, window: Window, span: Span, source?: string): Scarcity[] {
  const counts = ctx.slotsReviewed && parseSlotCounts(ctx.slots);
  const sample = ctx.evidence[target.id]?.[window];
  const targetValue = sampleValue(target, sample, metric.key, ctx.league);
  if (!available(target) || !counts || !sample || !same(sample, span) || targetValue === null || !ctx.wireAsOf || ctx.wireAsOf !== ctx.own.asOf) return [];
  const roles = compatibleActiveSlotTypes(target.eligibility, SLOT_TYPES.filter(role => counts[role] > 0));
  const playable = ctx.wire.filter(available);
  const full = ctx.wireComplete && playable.length === wire.length && new Set(wire.map(normalizedName)).size === wire.length;
  return roles.map(role => {
    const eligible = wire.filter(p => compatibleActiveSlotTypes(p.eligibility, [role]).length > 0);
    const matches: string[] = [];
    let complete = full;
    for (const p of eligible) {
      const evidence = ctx.evidence[p.id]?.[window];
      const raw = sampleValue(p, evidence, metric.key, ctx.league);
      if (!evidence || !same(evidence, span) || (source && evidence.source.trim() !== source) || raw === null) { complete = false; continue; }
      if (metric.direction === "higher" ? raw >= targetValue : raw <= targetValue) matches.push(p.name);
    }
    return { role, eligible: eligible.length, matches, complete };
  });
}
type Alternative = { player: OfficePlayer; active: number; tested: number; comparable: number; beforeEdge: number; afterEdge: number };
type SideValues = { before: Lineup; after: Lineup; alternative: Alternative | null; scarcity: Scarcity[] };
type Comparison = { key: string; direction: Metric["direction"]; window: Window; span: Span; give: number | null; take: number | null; own: SideValues; peer: SideValues; sources: string[] };
function compareSide(ctx: OfficeContext, team: OfficeTeam, outgoing: OfficePlayer, incoming: OfficePlayer, metric: Metric, window: Window, span: Span, wire: OfficePlayer[], forecastSource?: string): SideValues | null {
  const before = evaluateLineup(ctx, team.players, metric, window, span);
  const after = evaluateLineup(ctx, substitute(team.players, outgoing, incoming), metric, window, span);
  if (!before || !after) return null;
  let best: Alternative | null = null, comparable = 0;
  if (before.active !== null && after.active !== null) {
    // With one incoming and a fixed retained roster, identical slot eligibility makes the stronger additive contributor dominate.
    const profiles = new Map<string, { p: OfficePlayer; raw: number }>();
    for (const p of wire) {
      const applicable = metricApplies(ctx.league, p, metric.key);
      const sample = ctx.evidence[p.id]?.[window];
      if (applicable === null || (applicable && (!sample || !same(sample, span) || (forecastSource && sample.source.trim() !== forecastSource)))) continue;
      const raw = applicable ? sampleValue(p, sample, metric.key, ctx.league) : 0;
      if (raw === null) continue;
      comparable++;
      const profile = ratioMetric(metric.key) ? p.id : normalizeEligibility(p.eligibility).positions.join("/");
      const previous = profiles.get(profile);
      if (!previous || (metric.direction === "higher" ? raw > previous.raw : raw < previous.raw)) profiles.set(profile, { p, raw });
    }
    // Pooled ratios depend on both primitives. Bound the inspection to 12 named candidates with the best individual ratios.
    const candidates = ratioMetric(metric.key) ? [...profiles.values()].sort((a, b) =>
      (metric.direction === "higher" ? b.raw - a.raw : a.raw - b.raw)).slice(0, 12) : [...profiles.values()];
    const tested = candidates.length;
    for (const { p } of candidates) {
      const value = evaluateLineup(ctx, substitute(team.players, outgoing, p), metric, window, span)?.active;
      if (value == null || (best && (metric.direction === "higher" ? value <= best.active : value >= best.active))) continue;
      best = { player: p, active: value, tested, comparable, beforeEdge: before.active - value, afterEdge: after.active - value };
    }
  }
  return { before, after, alternative: best, scarcity: roleScarcity(ctx, wire, incoming, metric, window, span, forecastSource) };
}

type PeriodImpact = { delta: number; source: string; alternative: { name: string; difference: number } | null };
type PeriodMetric = { key: string; window: Window; own: PeriodImpact | null; peer: PeriodImpact | null };
type SideFit = "gain" | "cost" | "tradeoff" | "unchanged" | "unknown";

function offerVerdict(ctx: OfficeContext, peer: OfficeTeam, give: OfficePlayer, take: OfficePlayer, period: OfficePeriod | undefined,
  metrics: Metric[], dated: PeriodMetric[], rows: Comparison[], issue: string | null) {
  const fullRules = metrics.length > 0 && (ctx.league.scoring !== "categories" || metrics.length === ctx.league.metrics.length);
  const allDated = fullRules && dated.length === metrics.length && dated.every(r => r.own && r.peer);
  const uniform = allDated && new Set(dated.map(r => r.window)).size === 1;
  const sameForecast = uniform && dated[0].window === "forecast" && new Set(dated.flatMap(r => [r.own!.source, r.peer!.source])).size === 1;
  const datedHistory = uniform && dated[0].window !== "forecast" && rows.length === metrics.length &&
    rows.every(r => r.window === dated[0].window && same(r.span, rows[0].span));
  const capacity = ctx.league.capacity;
  const feasible = capacity !== null && ctx.own.players.length <= capacity && peer.players.length <= capacity &&
    available(give) && available(take) && !!period && !!ctx.schedule && ctx.schedule.asOf <= period.start;
  const accepted = !issue && sameForecast && feasible;
  const validDated = !issue && (sameForecast || datedHistory);
  const side = (which: "own" | "peer") => {
    const gains: string[] = [], costs: string[] = [];
    let count = 0;
    for (const rule of metrics) {
      const row = rows.find(r => r.key === rule.key), historic = row?.[which];
      const datedDelta = dated.find(r => r.key === rule.key)?.[which]?.delta;
      const delta = validDated ? datedDelta : historic?.before.active != null && historic.after.active != null ? historic.after.active - historic.before.active : null;
      if (delta == null) continue;
      count++;
      const oriented = delta * (rule.direction === "higher" ? 1 : -1);
      if (oriented > 1e-9) gains.push(rule.key);
      if (oriented < -1e-9) costs.push(rule.key);
    }
    const fit: SideFit = !count || count !== metrics.length || !fullRules ? "unknown" : gains.length && costs.length ? "tradeoff"
      : gains.length ? "gain" : costs.length ? "cost" : "unchanged";
    const team = which === "own" ? ctx.own : peer;
    return { fit, text: `${team.name} · ${[gains.length && "gains " + gains.join(", "), costs.length && "gives up " + costs.join(", "),
      fit === "unknown" && "overall fit unknown", fit === "unchanged" && "no modeled change"].filter(Boolean).join(", ")}.` };
  };
  const own = side("own"), other = side("peer");
  const status = !accepted ? (rows.length || validDated ? "conditional" : "unknown") :
    own.fit === "gain" && other.fit === "gain" ? "mutual" :
    own.fit === "tradeoff" || other.fit === "tradeoff" ? "tradeoff" :
    own.fit === "gain" || other.fit === "gain" ? "one-sided" : "no-gain";
  const label = { mutual: "Modeled benefit for both rosters", tradeoff: "Projected category tradeoff",
    "one-sided": "Projected benefit for one roster", "no-gain": "No projected roster gain", conditional: "Conditional discussion lead", unknown: "Roster value unknown" }[status];
  const basis = accepted ? `All scored measures use ${dated[0].own!.source} for ${period!.name}, ${period!.start}–${period!.end}, with the entered daily slots and total capacity.` :
    validDated && period ? `Scenario for ${period.name} uses ${dated[0].window} evidence. ${sameForecast ? "Confirm both rosters’ capacity, availability and schedule dates." : "Rates assume each assigned game is played."}` :
    rows.length ? "Available fixed-lineup scenarios describe individual measures. A comparable, feasible forecast for both complete rosters is unavailable." :
    "Enter reviewed rosters and comparable production to assess this exchange.";
  const alternatives = (["own", "peer"] as const).flatMap(which => {
    const team = which === "own" ? ctx.own : peer;
    const candidates = metrics.flatMap(rule => {
      const r = dated.find(x => x.key === rule.key), move = r?.[which], alt = move?.alternative;
      const fixed = rows.find(x => x.key === rule.key), fallback = fixed?.[which].alternative;
      const dir = rule.direction === "higher" ? 1 : -1;
      if (alt && alt.difference * dir <= 1e-9) return [{ name: alt.name, key: rule.key, basis: r!.window + " period scenario", replacesGain: move!.delta * dir > 1e-9 }];
      if (fixed && fallback && fallback.afterEdge * dir <= 1e-9) {
        const v = fixed[which];
        return [{ name: fallback.player.name, key: rule.key, basis: fixed.window + " fixed lineup",
          replacesGain: v.before.active !== null && v.after.active !== null && (v.after.active - v.before.active) * dir > 1e-9 }];
      }
      return [];
    });
    const best = candidates.find(candidate => candidate.replacesGain) ?? candidates[0];
    return best ? [`${team.name} could match or improve ${best.key} by adding ${best.name} instead (${best.basis}).`] : [];
  });
  return { status, label, basis, own, peer: other, alternatives };
}

export const ownershipContext = "The endowment effect can raise a manager’s asking price for a player they already own. Their personal valuation, priorities and willingness to accept are unknown.";
export function evaluateTrade(ctx: OfficeContext, peer: OfficeTeam, give: OfficePlayer, take: OfficePlayer, period?: OfficePeriod) {
  const issue = inventoryIssue(ctx, peer);
  const wire = knownWire(ctx);
  const players = [...ctx.own.players, ...peer.players].filter(available);
  const metrics = comparisonMetrics(ctx.league);
  const rows: Comparison[] = [], missing: string[] = [];
  const raw: { key: string; give: number; take: number; window: Window; span: Span }[] = [];
  for (const metric of metrics) {
    let row: Comparison | null = null;
    for (const window of windowsFor(period)) {
      if (!raw.some(r => r.key === metric.key)) {
        const span = usableSpan(ctx, [give, take], window, metric.key, period);
        const g = sampleValue(give, ctx.evidence[give.id]?.[window], metric.key, ctx.league);
        const t = sampleValue(take, ctx.evidence[take.id]?.[window], metric.key, ctx.league);
        if (span && g !== null && t !== null) raw.push({ key: metric.key, give: g, take: t, window, span });
      }
      if (issue || row) continue;
      const span = usableSpan(ctx, players, window, metric.key, period);
      if (!span) continue;
      const sources = [...new Set(players.filter(p => metricApplies(ctx.league, p, metric.key))
        .map(p => ctx.evidence[p.id]?.[window]?.source.trim()).filter((s): s is string => !!s))];
      const expectedSource = window === "forecast" ? sources[0] : undefined;
      const own = compareSide(ctx, ctx.own, give, take, metric, window, span, wire, expectedSource);
      const other = compareSide(ctx, peer, take, give, metric, window, span, wire, expectedSource);
      if (own && other) row = { key: metric.key, direction: metric.direction, window, span, own, peer: other,
        give: sampleValue(give, ctx.evidence[give.id]?.[window], metric.key, ctx.league),
        take: sampleValue(take, ctx.evidence[take.id]?.[window], metric.key, ctx.league),
        sources };
    }
    if (row) rows.push(row); else missing.push(metric.key);
  }
  const schedule = (team: OfficeTeam, out: OfficePlayer, incoming: OfficePlayer) => {
    if (issue || !period) return null;
    const context = { ...ctx, own: team };
    const before = calculateSchedule(context, team.players, period);
    const after = calculateSchedule(context, substitute(team.players, out, incoming), period);
    return { before, after };
  };
  const reasons = rows.map(r => {
    const delta = (v: SideValues) => v.before.active === null || v.after.active === null ? "active change unknown" : signed(v.after.active - v.before.active);
    const alt = (v: SideValues) => v.alternative ? ` versus ${v.alternative.player.name} ${signed(v.alternative.afterEdge)}` : "; wire comparison unavailable";
    return `${r.key} · ${r.window} ${r.span.from}–${r.span.through}. Fixed lineup: ${ctx.own.name} ${delta(r.own)}${alt(r.own)}; ${peer.name} ${delta(r.peer)}${alt(r.peer)}.`;
  });
  if (ctx.league.scoring === "categories") {
    for (const rule of ctx.league.metrics) if (!canonicalMetric(rule.key)) missing.push(rule.key);
  }
  const market = marketComparison(ctx, give, take);
  const ownSchedule = schedule(ctx.own, give, take), peerSchedule = schedule(peer, take, give);
  const periodRows = metrics.map(metric => {
    const row = rows.find(r => r.key === metric.key);
    const scenario = (team: OfficeTeam, out: OfficePlayer, incoming: OfficePlayer, basis: Window, alternative?: OfficePlayer) => {
      if (issue || !period || team.asOf > period.start) return null;
      const context = { ...ctx, own: team };
      const impact = realizableChange(context, team.players, substitute(team.players, out, incoming), period, basis, metric.key);
      if (!impact) return null;
      const waiver = alternative ? realizableChange(context, team.players, substitute(team.players, out, alternative), period, basis, metric.key) : null;
      return { ...impact, basis, alternative: waiver && alternative && (basis !== "forecast" || impact.source === waiver.source) ? { name: alternative.name, value: waiver.after, difference: impact.after - waiver.after } : null };
    };
    // Both sides use the same dated basis before comparing their outcomes.
    const evaluate = (basis: Window) => ({ key: metric.key, window: basis,
      own: scenario(ctx.own, give, take, basis, row?.own.alternative?.player), peer: scenario(peer, take, give, basis, row?.peer.alternative?.player) });
    let chosen = evaluate("forecast");
    if (!chosen.own || !chosen.peer) {
      for (const basis of ["recent", "season"] as const) {
        const attempt = evaluate(basis);
        if ((attempt.own && attempt.peer) || (!chosen.own && !chosen.peer && (attempt.own || attempt.peer))) chosen = attempt;
        if (chosen.own && chosen.peer) break;
      }
    }
    return chosen;
  });
  const verdict = offerVerdict(ctx, peer, give, take, period, metrics, periodRows, rows, issue);
  return { issue, rows, raw, missing, market, reasons, verdict, wireCount: wire.length, ownSchedule, peerSchedule, periodRows };
}

export function tradeInsights(ctx: OfficeContext): OfficeInsight[] {
  const lead = tradeLeads(ctx)[0];
  if (!lead) return [];
  const { give, take, peer, reason } = lead;
  if (!lead.mutualNeeds) return [{
    id: `trade:${peer.id}`, department: "trade", priority: "review",
    title: `Check the fit with ${peer.name}`, detail: reason, focus: { peerId: peer.id },
  }];
  const market = marketComparison(ctx, give, take);
  return [{
    id: `trade:${peer.id}:${give.id}:${take.id}`, department: "trade", priority: "opportunity",
    title: `Compare ${give.name} for ${take.name}`,
    detail: lead.mutualNeeds + "\n" + (market ? `${market} Willingness to trade is unknown.`
      : "Market value and willingness to trade are unknown."),
    focus: { giveId: give.id, peerId: peer.id, playerId: take.id },
  }];
}
