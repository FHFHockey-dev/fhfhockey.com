import { comparisonMetrics, lineupCoverage } from "../production";
import type { OfficeContext, OfficeTeam } from "../types";
import { leagueDay } from "./league";
import { compareManualTrade, eligibleTradePlayers, reviewManualTrade, type ManualComparison, type ManualOffer } from "./manualTrade";
import type { DeskContext } from "./yahooDesk";
import { evaluateTradeValuation, type Impact, type Meter } from ".";

export const MAX_SEND = 3, MAX_TARGETS = 12;
export type Target = Pick<ManualOffer, "peerId" | "playerId">;
export type Search = {
  periodId: string;
  giveIds: string[];
  targets: Target[];
  need: string;
  peerPriority: string;
  immediate: boolean;
};
export type DiscoveryRequest = { context: DeskContext; search: Search; confirmedAt: string };
type Kind = "both" | "one-sided" | "tradeoff" | "starts";
type DeskOffer = ManualOffer & { snapshotKey?: string };
export type Suggestion = { offer: DeskOffer; result: ManualComparison; kind: Kind };
type Partner = { name: string; issues: readonly string[]; fit?: string };
export type DiscoveryReport = {
  modeled: number; qualifying: number;
  suggestions: Suggestion[]; partners: Partner[]; problem?: string;
};

export function reviewDeskTrade(ctx: DeskContext, peerId: string, periodId: string, today: string) {
  if (!ctx.yahoo) return reviewManualTrade(ctx, peerId, periodId, today);
  const peer = ctx.peers.find(p => p.id === peerId);
  const period = ctx.outlook?.id === periodId ? ctx.outlook : undefined;
  return { peer, period, giving: eligibleTradePlayers(ctx, ctx.own), receiving: eligibleTradePlayers(ctx, peer),
    rates: null, wireProblem: ctx.yahoo.wireProblem,
    issues: peer && period ? [] : ["Choose the matching opponent and period for this snapshot."] };
}

export function compareDeskTrade(ctx: DeskContext, offer: DeskOffer, confirmedAt: string): ReturnType<typeof compareManualTrade> {
  if (offer.snapshotKey !== ctx.yahoo?.key) {
    return { ok: false, issues: ["This offer belongs to a different snapshot. Run discovery again."] };
  }
  if (!ctx.yahoo) return compareManualTrade(ctx, offer, confirmedAt);
  const { league, policy, scenario, wireProblem } = ctx.yahoo;
  const review = reviewDeskTrade(ctx, offer.peerId, offer.periodId, "");
  if (review.issues.length || !review.giving.some(p => p.id === offer.giveId) || !review.receiving.some(p => p.id === offer.playerId)) {
    return { ok: false, issues: ["This matchup or player is no longer available. Run discovery again."] };
  }
  const trade = { peerTeamId: offer.peerId, giveId: offer.giveId, takeId: offer.playerId,
    categoryPriority: offer.categoryPriority, policy, scenario };
  const { mine, theirs } = evaluateTradeValuation(league, trade);
  if (mine.status !== "available" || theirs.status !== "available") {
    return { ok: false, issues: ["The snapshot cannot support both lineups. Review sync evidence."] };
  }
  return { ok: true, league, trade, mine: mine.value, theirs: theirs.value, wireProblem };
}

// Match the precision of the displayed comparisons. A rounded zero is never a win.
const benefit = (m: Meter) => Number(m.delta.toFixed(3)) * (m.direction === "lower" ? -1 : 1);
const priorityGain = (side: Impact) => benefit(side.meters.find(m => m.metric === side.priority)!);
function classify({ mine, theirs }: ManualComparison, need: string) {
  const mineGain = priorityGain(mine), peerGain = priorityGain(theirs);
  const improvement = need === "starts" ? mine.usableDelta : mineGain;
  if (improvement <= 0 || mineGain < 0) return;
  const mixed = [mine, theirs].some(side => side.meters.some(m => benefit(m) > 0) && side.meters.some(m => benefit(m) < 0));
  const kind: Kind = mixed ? "tradeoff" : peerGain <= 0 ? "one-sided" : mineGain === 0 ? "starts" : "both";
  return { kind, improvement };
}

// With current, reviewed rosters but missing forecasts, only a legal slot fit
// can be described. Do not turn overlapping eligibility into projected gains.
function possibleFit(ctx: OfficeContext, peer: OfficeTeam, give: string, take: string) {
  const mine = ctx.own.players.find(p => p.id === give)!;
  const other = peer.players.find(p => p.id === take)!;
  function change(team: OfficeTeam, out: string, incoming: typeof mine) {
    const before = lineupCoverage(ctx, team);
    const after = lineupCoverage(ctx, { ...team, players: team.players.map(p => p.id === out ? incoming : p) });
    if (!before || !after || before.incomplete || after.incomplete) return null;
    return after.assignments.length - before.assignments.length;
  }
  const home = change(ctx.own, give, other), away = change(peer, take, mine);
  if (home === null || away === null || home < 0 || away < 0) return;
  if (away > 0) return `${mine.name} could fill an open slot for ${peer.name} if ${other.name} leaves.`;
  if (home > 0) return `${other.name} could fill an open slot for ${ctx.own.name} if ${mine.name} leaves.`;
}

export function discoverTrades({ context: ctx, search, confirmedAt }: DiscoveryRequest): DiscoveryReport {
  const { need, peerPriority, giveIds, targets, periodId } = search;
  const report: DiscoveryReport = { modeled: 0, qualifying: 0, suggestions: [], partners: [] };
  const targetKeys = new Set(targets.map(t => JSON.stringify([t.peerId, t.playerId])));
  if (!giveIds.length || !targets.length || giveIds.length > MAX_SEND || targets.length > MAX_TARGETS
    || new Set(giveIds).size !== giveIds.length || targetKeys.size !== targets.length) {
    return { ...report, problem: `Choose 1–${MAX_SEND} distinct players to send and 1–${MAX_TARGETS} distinct targets.` };
  }
  const categories = ctx.league.scoring === "categories";
  const metrics = comparisonMetrics(ctx.league).map(m => m.key);
  if (categories ? !metrics.includes(need) || !metrics.includes(peerPriority) : !["FP", "starts"].includes(need)) {
    return { ...report, problem: "Select a supported goal and a lineup priority for each side." };
  }
  const today = leagueDay(confirmedAt, ctx.league.timeZone) ?? "";
  const matches: { offer: DeskOffer; kind: Kind; improvement: number }[] = [];
  // A wire scan cannot affect lineup utility. Only finalists need replacement solves.
  const lineups: DeskContext = { ...ctx, wire: [], wireComplete: false };
  if (ctx.yahoo) {
    const { league } = ctx.yahoo;
    lineups.yahoo = { ...ctx.yahoo, league: { ...league, wire: [], wireEvidence: { ...league.wireEvidence, completeness: "unknown" } } };
  }
  for (const peerId of new Set(targets.map(t => t.peerId))) {
    const choices = targets.filter(t => t.peerId === peerId);
    const review = reviewDeskTrade(lineups, peerId, periodId, today);
    const { peer, giving, receiving, issues } = review;
    const legal = giveIds.every(id => giving.some(p => p.id === id)) &&
      choices.every(t => receiving.some(p => p.id === t.playerId));
    if (!peer || issues.length || !legal) {
      const partner: Partner = { name: peer?.name ?? "Opponent", issues: issues.length ? issues : ["Review the selected players and their starting eligibility."] };
      if (legal && peer && review.rates?.issues.length) {
        for (const give of giveIds) for (const target of choices) {
          partner.fit ??= possibleFit(ctx, peer, give, target.playerId);
        }
      }
      report.partners.push(partner);
      continue;
    }
    for (const giveId of giveIds) for (const { playerId } of choices) {
      const offer: DeskOffer = { peerId, periodId, giveId, playerId, immediate: false,
        ...(ctx.yahoo && { snapshotKey: ctx.yahoo.key }),
        categoryPriority: categories ? { mine: need, theirs: peerPriority } : undefined };
      const result = compareDeskTrade(lineups, offer, confirmedAt);
      if (!result.ok) {
        if (!report.partners.some(p => p.name === peer.name)) report.partners.push({ name: peer.name, issues: result.issues });
        continue;
      }
      report.modeled++;
      const match = classify(result, need);
      if (match) matches.push({ ...match, offer: { ...offer, immediate: search.immediate } });
    }
  }

  // Prefer clear two-sided gains, then explicit tradeoffs. Compare only the
  // chosen goal within a group, retaining selection order for equal changes.
  const order: Kind[] = ["both", "tradeoff", "one-sided", "starts"];
  matches.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.improvement - a.improvement);
  report.qualifying = matches.length;
  for (const { offer, kind } of matches.slice(0, 2)) {
    const result = compareDeskTrade(ctx, offer, confirmedAt);
    if (result.ok) report.suggestions.push({ kind, offer, result });
    else report.partners.push({ name: ctx.peers.find(p => p.id === offer.peerId)!.name, issues: result.issues });
  }
  return report;
}
