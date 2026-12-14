import { parseSlotCounts, SLOT_TYPES } from "lib/rosterAutopsy/manual";
import { compatibleActiveSlotTypes, normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { canonicalMetric, comparisonMetrics, metricApplies, ratioMetric, sampleValue } from "../production";
import type { OfficeContext, OfficePeriod, OfficePlayer, OfficeSchedule, OfficeTeam } from "../types";
import { evaluateTradeValuation, normalizeManualLeague, type Scenario, type TradeRequest } from ".";
import { leagueDay } from "./league";
import { playable } from "./lineup";

export type ManualOffer = {
  peerId: string; periodId: string; giveId: string; playerId: string;
  categoryPriority?: TradeRequest["categoryPriority"];
  immediate: boolean;
};
export type ManualComparison = Extract<ReturnType<typeof compareManualTrade>, { ok: true }>;

export function eligibleTradePlayers(ctx: OfficeContext, team?: OfficeTeam) {
  const counts = ctx.slotsReviewed && parseSlotCounts(ctx.slots);
  if (!counts || !team) return [];
  const slots = SLOT_TYPES.filter(s => counts[s] > 0);
  return team.players.filter(p => playable(p) && compatibleActiveSlotTypes(p.eligibility, slots).length > 0);
}

export function tradePeriods(ctx: OfficeContext): OfficePeriod[] {
  const periods = ctx.outlook ? [ctx.outlook, ...ctx.periods] : ctx.periods;
  if (periods.length || !ctx.schedule) return periods;
  return [{ id: "schedule", name: "Full schedule", start: ctx.schedule.from, end: ctx.schedule.through }];
}

export function rosterProblem(team: OfficeTeam, today: string) {
  if (!team.players.length) return `Add players to ${team.name} under Rosters.`;
  if (!team.reviewed) return `Review the complete roster and eligibility for ${team.name}.`;
  if (team.asOf !== today) return `${team.name} roster is ${team.asOf ? "dated " + team.asOf : "undated"}. Review it for ${today}.`;
  const invalid = team.players.find(p => playable(p) && (!p.team.trim() || !normalizeEligibility(p.eligibility).valid));
  if (invalid) return `Check the NHL team and eligibility for ${invalid.name}.`;
}

// As in moveProduction, period totals already account for projected appearances.
// Divide by covered team games, not projected GP, before assigning daily slots.
function forecastRates(ctx: OfficeContext, participants: OfficePlayer[], period: OfficePeriod, games: OfficeSchedule["games"], includeWire: boolean) {
  const counts = new Map<string, number>();
  for (const game of games) {
    const team = game.team.trim().toUpperCase();
    counts.set(team, (counts.get(team) ?? 0) + 1);
  }
  const perStart: Scenario["perStart"] = {};
  const issues: string[] = [];
  const missing: string[] = [];
  const metrics = ctx.league.metrics.filter(m => ctx.league.scoring !== "points" || m.weight !== 0)
    .map(m => canonicalMetric(m.key)!);
  let source = "";
  function add(player: OfficePlayer, wire: boolean) {
    const scheduled = counts.get(player.team.trim().toUpperCase());
    if (!scheduled || !playable(player)) return;
    const keys = metrics.filter(key => metricApplies(ctx.league, player, key));
    if (!keys.length) return;
    const sample = ctx.evidence[player.id]?.forecast;
    if (!sample || !sample.source.trim() || sample.from !== period.start || sample.through !== period.end) {
      if (!wire) missing.push(player.name);
      return;
    }
    if (sample.games < 1 || sample.games > scheduled) {
      return `Check projected GP for ${player.name}. The schedule has ${scheduled} team games.`;
    }
    if (!wire && !source) source = sample.source.trim();
    if (sample.source.trim() !== source) return `Use one projection edition for both teams. Check ${player.name} against ${source}.`;
    const stats: Scenario["perStart"][string] = {};
    for (const key of keys) {
      const total = sampleValue(player, sample, key, ctx.league);
      if (total === null) return `Complete the ${key} projection for ${player.name}.`;
      stats[key] = total / scheduled;
    }
    perStart[player.id] = stats;
  }
  for (const player of participants) {
    const issue = add(player, false);
    if (issue) issues.push(issue);
  }
  if (missing.length) issues.push(`Add a dated projection for ${missing.join(", ")} covering ${period.start} to ${period.end}.`);
  if (!issues.length && !source) issues.push("Neither lineup has a scheduled player contributing to the selected scoring rules.");
  // A wire identity conflict must never overwrite a roster rate. Missing alternative
  // rates are handled by the engine only for the affected replacement positions.
  if (!issues.length && includeWire) {
    const owned = new Set(participants.map(p => p.id));
    for (const player of ctx.wire) if (!owned.has(player.id)) add(player, true);
  }
  return { source, perStart, issues };
}

export function reviewManualTrade(ctx: OfficeContext, peerId: string, periodId: string, today: string, immediate = false) {
  const peer = ctx.peers.find(t => t.id === peerId);
  const period = tradePeriods(ctx).find(p => p.id === periodId);
  const { league, own, schedule } = ctx;
  const slots = ctx.slotsReviewed && parseSlotCounts(ctx.slots);
  const giving = eligibleTradePlayers(ctx, own), receiving = eligibleTradePlayers(ctx, peer);
  const issues: string[] = [];
  if (!today) issues.push("Check the league time zone.");
  if (league.lineupMode !== "daily") issues.push(league.lineupMode === "weekly"
    ? "Weekly locks are unsupported. Trade Desk needs daily lineup changes." : "Confirm daily lineup rules under League.");
  if (!slots) issues.push("Review starting slots in Edit roster & slots.");
  const rules = league.metrics.filter(m => league.scoring !== "points" || m.weight !== 0);
  if (rules.some(m => ratioMetric(m.key))) issues.push("Ratio scoring is unsupported. Trade Desk handles additive stats only.");
  else if (league.scoring === "unknown" || !rules.length || rules.some(m => !canonicalMetric(m.key))
    || new Set(rules.map(m => canonicalMetric(m.key))).size !== rules.length) {
    issues.push("Enter supported, unique counting categories or point weights under League.");
  }
  if (!peer) issues.push("Add a named opponent and review their complete roster under Rosters.");
  for (const team of peer ? [own, peer] : [own]) {
    const issue = rosterProblem(team, today);
    if (issue) issues.push(issue);
    else if (league.capacity !== null && team.players.length > league.capacity) issues.push(`${team.name} exceeds the league roster limit.`);
    else if (slots && !(team === own ? giving : receiving).length) issues.push(`${team.name} has no active or bench player eligible for these slots.`);
  }
  if (!period || !schedule) issues.push("Add a future matchup or round and a reviewed schedule under Schedule.");
  else if (period.start <= today) issues.push("Select a future period. Games already underway and locked lineups are unsupported.");
  else if (schedule.asOf !== today) issues.push(`The schedule was checked on ${schedule.asOf}. Review it for ${today}.`);
  else if (schedule.from > period.start || schedule.through < period.end) issues.push("The reviewed schedule must cover the entire period.");

  const window = schedule && period ? { ...schedule, from: period.start, through: period.end,
    games: schedule.games.filter(g => g.date >= period.start && g.date <= period.end) } : null;
  const participants = [...own.players, ...(peer?.players ?? [])];
  if (!issues.length && window) {
    const covered = new Set(window.teams.map(t => t.trim().toUpperCase()));
    const missing = participants.find(p => playable(p) && !covered.has(p.team.trim().toUpperCase()));
    if (missing) issues.push(`Add schedule coverage for ${missing.team} (${missing.name}).`);
  }
  const wireProblem = !ctx.wireComplete ? "The waiver list is partial."
    : ctx.wireAsOf !== today ? `Review the waiver list for ${today}.`
    : !ctx.wire.length ? "No free agents were entered."
    : league.teamCount !== ctx.peers.length + 1 || ctx.peers.some(t => rosterProblem(t, today))
      ? "Confirm league size and review every league roster for today." : null;
  const rates = !issues.length && window && period ? forecastRates(ctx, participants, period, window.games, immediate && !wireProblem) : null;
  if (rates) issues.push(...rates.issues);
  return { peer, period, today, giving, receiving, issues, rates, window, wireProblem };
}

// Only an explicit comparison confirms the reviewed inputs. Opening a saved workspace
// never refreshes its dates or converts a shortlist into immediately available players.
export function compareManualTrade(ctx: OfficeContext, offer: ManualOffer, confirmedAt: string) {
  const review = reviewManualTrade(ctx, offer.peerId, offer.periodId, leagueDay(confirmedAt, ctx.league.timeZone) ?? "", offer.immediate);
  const { period, rates, window, issues, giving, receiving, wireProblem } = review;
  if (issues.length || !period || !rates || !window) return { ok: false, issues } as const;
  if (!giving.some(p => p.id === offer.giveId) || !receiving.some(p => p.id === offer.playerId)) {
    return { ok: false, issues: ["Select one eligible active or bench player from each roster."] } as const;
  }
  const metrics = comparisonMetrics(ctx.league);
  if (ctx.league.scoring === "categories" && (!metrics.some(m => m.key === offer.categoryPriority?.mine)
    || !metrics.some(m => m.key === offer.categoryPriority?.theirs))) {
    return { ok: false, issues: ["Select a lineup priority for each manager."] } as const;
  }
  const year = Number(period.start.slice(0, 4)) - (Number(period.start.slice(5, 7)) < 8 ? 1 : 0);
  const scope = { leagueId: ctx.league.name || "Front Office", seasonId: year * 10000 + year + 1, asOf: confirmedAt };
  const league = normalizeManualLeague({ ...scope, office: { ...ctx, schedule: window },
    availability: !wireProblem && offer.immediate ? Object.fromEntries(ctx.wire.map(p => [p.id, "available" as const])) : {} });
  const trade: TradeRequest = {
    peerTeamId: offer.peerId, giveId: offer.giveId, takeId: offer.playerId, categoryPriority: offer.categoryPriority,
    scenario: { ...scope, from: period.start, through: period.end, source: rates.source, perStart: rates.perStart },
    policy: { decisionAt: confirmedAt, maxAgeMs: 0, marketMaxAgeMs: 0 },
  };
  const { mine, theirs } = evaluateTradeValuation(league, trade);
  if (mine.status !== "available" || theirs.status !== "available") {
    const reasons = [mine, theirs].flatMap(s => s.status === "unavailable" ? s.reasons : []);
    const message = reasons.includes("unverified_or_stale_rules") ? "Review the scoring rules and legal starting slots."
      : "Check overlapping ownership, roster eligibility and schedule coverage for both teams.";
    return { ok: false, issues: [message] } as const;
  }
  return { ok: true, league, trade, mine: mine.value, theirs: theirs.value,
    wireProblem: wireProblem ?? (!offer.immediate ? "Immediate free-agent availability is unconfirmed." : null) } as const;
}
