import { contributionLedger, startsLeft } from "./contributionLedger";
import { normalizeEligibility } from "./eligibility";
import { candidateAcquisitionSteps, candidateHorizonPoints, dropAllowed, evaluatePlan, hasKnownPointsComparison, unprojectedStats, scheduleAdmissionProblem, swapCategoryBreakdown, type CategorySwapRow } from "./planning";
import { againstHold, comparablePointsDelta, gainIsConditional, totalsComplete, unknownStartChanges, type LineupGoal } from "./pointsComparison";
import { gamesMissed, ruledOutGames } from "./ruledOut";
import { dropContribution, droppedOwnership, knownDropOrder, providerListsOut } from "./retention";
import { expandActiveSlots } from "./slots";
import { byProvenStarts, goalieNet, netStarts, provenStarts, startCounts, START_TOLERANCE, type NetStarts } from "./startCounts";
import { planningDayEnd, planningDayStart } from "./planningDates";
import type { PlanEvaluation, PlanIntent, PlanningPlayer, PlanningSnapshot, PlanStep } from "./planningTypes";

export type CandidatePlan = {
  objective: "agp" | "outcome"; steps: PlanStep[];
  /** Starts gained: whole skater games plus projected goalie starts (TJ #342). It ranks; show `starts` when present. */
  netAGP: number | null; netPoints: number | null;
  /** The two parts of `netAGP`, when goalies are part of it: never shown as one number. */
  starts?: NetStarts;
  /** `netPoints` holds only if the goalie minimum is reached (V-08). */
  conditional?: true;
  /** Players without a projection whose starts this plan changes: `netPoints` is of supported points only (TJ #334, #336). */
  partialPlayerIds?: string[];
  /** A projection is missing from the plan's points total or Hold's, so starts can't settle a level `netPoints` (TJ #336). */
  pointsIncomplete?: true;
  /** Expected goalie starts added against the original roster; null when a start probability is missing. */
  netGoalieStarts?: number | null;
  categoryComparisonVerified?: boolean;
  /** False when ranked under an unknown add allowance (F-24): the card shows it, but the swap can't be used yet. */
  budgetVerified?: false;
  /** Rostered players with no confirmed NHL team: their games are in neither side of `netAGP`, so it is the known part (TJ #331). */
  uncountedPlayerIds?: string[];
  dropped: Array<{ playerId: string; lostAGP: number | null; lostPoints: number | null }>;
  displacedPlayerIds: string[];
  /** Highest known fresh ownership among dropped players; null when nobody is dropped or any drop's ownership is unknown. */
  droppedOwnership?: number | null;
  /** Category leagues: the whole swap's per-category gains and sacrifices against the same-objective no-move lineup (R8). */
  categoryBreakdown?: CategorySwapRow[] | null;
};
export type CandidateComparison = { playerId: string; plans: CandidatePlan[]; complete: boolean;
  /** The best legal plan for each of the leading dropped-player sets (MAX_DROP_VARIANTS per sort) that `plans` does not
   * already hold, typically because a plan with a different drop won the selected window. Shown only as alternatives:
   * never ranked against `plans` or used for the representative. */
  alternatives?: CandidatePlan[];
  /** Further evaluated dropped-player sets past that cap (not returned). */
  alternativesTruncated?: number };
export type CandidateDiagnostic = {
  playerId: string;
  status: "filtered" | "not_selected" | "no_proposals" | "rejected" | "partial" | "evaluated";
  stopReason: "filtered" | "candidate_limit" | "exhausted" | "proposal_limit" | "evaluation_limit";
  generated: number; skipped: number; evaluated: number; illegal: number; unverifiedBudget: number; retained: number;
  reasons: string[];
};
export type CandidatePlanOptions = { maxCandidates?: number; maxEvaluations?: number; maxProposalsPerCandidate?: number;
  /** Manager-requested comparisons lead the bounded set; checks and caps are unchanged. */
  requestedPlayerIds?: string[];
  /** Epoch ms after which no further swap is tried; the candidates left read as not fully compared. */
  deadline?: number };

const number = (value: number | null) => value ?? -Infinity;
/** Descending by starts, where a difference within the tolerance is a tie. */
/** Starts a swap surely gains, so an unknown goalie chance never lifts one (TJ #434). */
export const provenGames = (plan: Pick<CandidatePlan, "netAGP" | "starts">) => plan.starts ? provenStarts(plan.starts) : plan.netAGP;
const byStarts = (a: CandidatePlan, b: CandidatePlan) => byProvenStarts(a.starts ?? a.netAGP, b.starts ?? b.netAGP);
const dropped = (plan: CandidatePlan) => plan.steps.some(step => step.dropPlayerId);
/** The plan's dropped-player set; "" when it drops nobody. */
const dropKey = (plan: CandidatePlan) => plan.steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : []).sort().join("|");
/** Distinct dropped-player sets kept per sort order beside the window winner (S1 of the VORP assessment). */
const MAX_DROP_VARIANTS = 3;
/** Two swaps with the same known points under Best projected points, when a projection is missing from either: the complete
 * one leads, and between two incomplete ones starts settle nothing (TJ #336). Null when starts may decide. */
export const levelPointsOrder = (a: Pick<CandidatePlan, "netPoints" | "pointsIncomplete"> | undefined, b: Pick<CandidatePlan, "netPoints" | "pointsIncomplete"> | undefined): number | null =>
  a?.netPoints == null || b?.netPoints == null || !a.pointsIncomplete && !b.pointsIncomplete ? null : Number(!!a.pointsIncomplete) - Number(!!b.pointsIncomplete);
const byShape = (a: CandidatePlan, b: CandidatePlan) => Number(dropped(a)) - Number(dropped(b)) || a.steps.length - b.steps.length
  || a.steps.map(step => step.id).join("|").localeCompare(b.steps.map(step => step.id).join("|"));
export function compareCandidatePlans(a: CandidatePlan, b: CandidatePlan, sort: "points" | "schedule") {
  const primary = sort === "points" ? number(b.netPoints) - number(a.netPoints) : byStarts(a, b);
  if (primary && !Number.isNaN(primary)) return primary;
  if (sort === "points") { const complete = levelPointsOrder(a, b); if (complete !== null) return complete || byShape(a, b); }
  const secondary = sort === "points" ? byStarts(a, b) : number(b.netPoints) - number(a.netPoints);
  if (secondary && !Number.isNaN(secondary)) return secondary;
  return byShape(a, b);
}
/** Whether `a` makes `b` pointless for the same pickup: at least as many starts and points, and more of one. An exact tie
 * prunes only a swap dropping the same players, so the retention order can still choose between drops. A complete swap is
 * never dropped for one with a projection missing (TJ #336), and nothing is dropped on an unknown start chance (TJ #434).
 * A starts-first lineup never drops a points lineup, which speaks for the swap under the points goal. */
export const supersedesSwap = (a: CandidatePlan, b: CandidatePlan) => !(a.pointsIncomplete && !b.pointsIncomplete) && !(a.objective === "agp" && b.objective === "outcome") && !a.starts?.range && !b.starts?.range && a.netAGP != null && b.netAGP != null
  && a.netPoints != null && b.netPoints != null && a.netAGP >= b.netAGP - START_TOLERANCE && a.netPoints >= b.netPoints
  && (a.netAGP > b.netAGP + START_TOLERANCE || a.netPoints > b.netPoints || dropKey(a) === dropKey(b) && compareCandidatePlans(a, b, "points") <= 0);
/** Exact equivalents: same known net points and games, drop shape and move count (what the comparator ranks before ids).
 * By points, a complete swap and one with a projection missing are never the same result. */
const equivalenceKey = (plan: CandidatePlan, sort: "points" | "schedule") => plan.netAGP !== null && plan.netPoints !== null
  ? `${plan.netPoints}|${Math.round(plan.netAGP / START_TOLERANCE)}|${dropped(plan)}|${plan.steps.length}${sort === "points" && plan.pointsIncomplete ? "|incomplete" : ""}` : null;
/** Within each exact-equivalent group whose drops all have known ownership, the less-rostered drop leads (R7).
 * Decided per group, never per pair, so the order stays transitive; unknown ownership leaves the id order. */
function orderCandidatePlans(plans: CandidatePlan[], sort: "points" | "schedule") {
  const ordered = [...plans].sort((a, b) => compareCandidatePlans(a, b, sort));
  const groups = new Map<string, number[]>();
  ordered.forEach((plan, index) => { const key = equivalenceKey(plan, sort); if (key) groups.set(key, [...groups.get(key) ?? [], index]); });
  for (const indices of groups.values()) {
    const group = indices.map(index => ordered[index]);
    if (group.length < 2 || !group.every(plan => plan.droppedOwnership != null)) continue;
    group.sort((a, b) => a.droppedOwnership! - b.droppedOwnership!).forEach((plan, offset) => { ordered[indices[offset]] = plan; });
  }
  return ordered;
}
const goalOf = (sort: "points" | "schedule"): LineupGoal => sort === "points" ? "points" : "games";
/** The candidate's representative plan. `sort` orders the list; `goal` is the lineup goal (the sort's own unless given). A
 * plan that loses to holding on the goal represents him only when every plan does (TJ #308). */
export function candidatePlanForSort(plans: CandidatePlan[], sort: "points" | "schedule", goal: LineupGoal = goalOf(sort)) {
  // Under the points goal the points lineup speaks for a swap, in either list, as it does on the full plan and Today; a
  // starts-first lineup of the same swap can tie on points and would give this list a verdict of its own (TJ #434).
  const byPoints = goal === "points" ? plans.filter(plan => plan.objective === "outcome") : [];
  const ordered = orderCandidatePlans(byPoints.length ? byPoints : plans, sort);
  return ordered.find(plan => againstHold(goal, plan.starts ?? plan.netAGP, plan.netPoints, !plan.pointsIncomplete) !== "worse") ?? ordered[0];
}
/** The best plan, in this sort order, that drops a different player set than the representative. It is an alternative
 * beside the representative, never a re-ranking; undefined when every evaluated plan drops the same players. */
export function candidateAlternativeForSort(comparison: CandidateComparison, sort: "points" | "schedule", goal: LineupGoal = goalOf(sort)) {
  const representative = candidatePlanForSort(comparison.plans, sort, goal);
  if (!representative) return undefined;
  const key = dropKey(representative);
  return candidatePlanForSort([...comparison.plans, ...comparison.alternatives ?? []].filter(plan => dropKey(plan) !== key), sort, goal);
}
/** True when ownership alone chose this plan over an exactly equivalent one that drops a more-rostered player. */
export function ownershipBrokeTie(plans: CandidatePlan[], plan: CandidatePlan, goal: LineupGoal = "points") {
  const sort = goal === "points" ? "points" : "schedule", key = equivalenceKey(plan, sort);
  const group = key ? plans.filter(row => equivalenceKey(row, sort) === key) : [];
  return group.length > 1 && group.every(row => row.droppedOwnership != null)
    && group.some(row => row.droppedOwnership! > plan.droppedOwnership!) && group.every(row => row.droppedOwnership! >= plan.droppedOwnership!);
}

export const RANKING_ALLOWANCE_PERIOD = "ranking-allowance-unknown";
/** Ranking only (F-24): dates the league's periods don't cover, such as a range past the current Yahoo week whose
 * counter describes only that week, fall back to one period with an unknown allowance. Plans that use it rank as
 * budget-unverified, and selecting one stays gated on the league's add rules. */
export function rankingSnapshot(snapshot: PlanningSnapshot): PlanningSnapshot {
  const { asOf, startDate, endDate } = snapshot.context;
  const start = Math.min(Date.parse(asOf), Date.parse(planningDayStart(startDate))), end = planningDayEnd(endDate);
  if (!Number.isFinite(start) || !Number.isFinite(Date.parse(end))) return snapshot;
  return { ...snapshot, rules: { ...snapshot.rules, periods: [...snapshot.rules.periods,
    { id: RANKING_ALLOWANCE_PERIOD, start: new Date(start).toISOString(), end, remaining: null, source: "unknown" }] } };
}

/** One acquisition with its necessary reserve/drop, not an unbounded sequence search. */
export function candidatePlanMetrics(source: PlanningSnapshot, intent: PlanIntent, options: CandidatePlanOptions = {}) {
  const snapshot = rankingSnapshot(source);
  const bounded = (value: number | undefined, fallback: number, cap: number) =>
    Number.isFinite(value) ? Math.max(0, Math.min(cap, Math.floor(value!))) : fallback;
  const maxCandidates = bounded(options.maxCandidates, 40, 40);
  const maxEvaluations = Math.max(2, bounded(options.maxEvaluations, 160, 240));
  const maxProposals = bounded(options.maxProposalsPerCandidate, 12, 24);
  const originalIntent = { ...intent, steps: [] };
  const agpBaseline = evaluatePlan(snapshot, originalIntent, "agp", [], false);
  const outcomeBaseline = evaluatePlan(snapshot, originalIntent, "outcome", [], false);
  // A capacity-chosen outcome lineup is the AGP lineup; one chosen on at least some projections is a distinct baseline.
  const outcomeComparable = outcomeBaseline.comparisonEligible && outcomeBaseline.selectionMethod !== "schedule_capacity"
    || snapshot.rules.scoring.mode === "points" && hasKnownPointsComparison(outcomeBaseline);
  // Under Most starts, Hold and every swap are the most-starts lineups (TJ #308: the same objective). The points Hold may
  // bench a player projected below zero, so against it a swap would show a start it doesn't add.
  const pointsLineups = outcomeComparable && !(snapshot.rules.scoring.mode === "points" && intent.objective === "agp");
  const baseline = snapshot.rules.scoring.mode === "points" && pointsLineups ? outcomeBaseline : agpBaseline;
  const baselineLedger = contributionLedger(snapshot, baseline, originalIntent);
  // Only a league goalie minimum that the original roster may miss boosts goalie candidates.
  // Unknown progress counts as zero credited starts; leagues without a minimum get no boost.
  const required = snapshot.rules.goalieMinimum.required ?? 0;
  const goalieBoost = required > 0 && baseline.goalie.minimumSatisfied !== true && (baseline.goalie.expectedStarts == null
    || (snapshot.rules.goalieMinimum.credited ?? 0) + baseline.goalie.expectedStarts < required);
  const capacity = expandActiveSlots(snapshot.rules.rosterSlots);
  const vacant = snapshot.roster.filter(row => !["IR", "IR+", "NA"].includes(row.position)).length
    < capacity.activeSlots.length + capacity.benchCapacity;
  const owned = new Set(snapshot.roster.map(row => row.playerId));
  const scheduledTeams = new Set<string | null>(snapshot.games.filter(game => game.status === "scheduled"
    && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate).map(game => game.teamAbbreviation));
  const out = ruledOutGames(snapshot);
  const gameCount = (player: PlanningPlayer) => snapshot.games.filter(game => game.teamAbbreviation === player.teamAbbreviation && !out.has(`${player.id}:${game.id}`)
    && game.status === "scheduled" && game.date >= snapshot.context.startDate && game.date <= snapshot.context.endDate
    && (!game.startsAt || Date.parse(game.startsAt) >= Date.parse(snapshot.context.asOf))).length;
  const inputs = [...new Map(snapshot.players.map(player => [player.id, player])).values()].map(player => {
    const positions = normalizeEligibility(player.eligiblePositions);
    const reasons = [owned.has(player.id) && "Player is already on the original roster.",
      intent.excludedPlayerIds.includes(player.id) && "Player is excluded from suggestions.",
      player.eligibilityVerified !== true && "League positional eligibility is unverified.",
      !positions.valid && "League positions are unsupported.",
      positions.playerClass !== player.playerClass && "Positions do not match the player's skater/goalie class.",
      !["free_agent", "manager_available", "waivers"].includes(player.availability) && "League availability is not verified for acquisition.",
      !scheduledTeams.has(player.teamAbbreviation) && "No scheduled team game is in the selected range.",
      // TJ 2026-11-16: an Out player is never lined up, so he never takes a bounded evaluation slot from a healthy one.
      providerListsOut(player) && "Listed out by the provider (IR or O): his projection isn't counted, so he isn't ranked.",
      gamesMissed(snapshot, player).length > 0 && scheduledTeams.has(player.teamAbbreviation) && !gameCount(player) && "Ruled out of every game left in the selected range."]
      .filter((reason): reason is string => typeof reason === "string");
    return { player, reasons };
  }).sort((a, b) => a.player.id.localeCompare(b.player.id));
  const horizonPoints = candidateHorizonPoints(snapshot);
  // A shortlist is a heuristic, not a claim of optimality. Prefer supported
  // horizon value, then opportunities, retaining stable IDs only as a tie break.
  const eligible = inputs.filter(input => !input.reasons.length).map(input => input.player).sort((a, b) => {
    const left = horizonPoints.get(a.id), right = horizonPoints.get(b.id);
    if (left != null || right != null) {
      if (left == null) return 1;
      if (right == null) return -1;
      if (left !== right) return right - left;
    }
    return gameCount(b) - gameCount(a) || a.id.localeCompare(b.id);
  });
  const requested = new Set(options.requestedPlayerIds ?? []);
  // A boost reserves a quarter of the bounded set for the leading goalie candidates.
  const boosted = new Set(goalieBoost ? eligible.filter(player => player.playerClass === "goalie" && !requested.has(player.id))
    .slice(0, Math.ceil(maxCandidates / 4)).map(player => player.id) : []);
  const selected = [...eligible.filter(player => requested.has(player.id)), ...eligible.filter(player => boosted.has(player.id)),
    ...eligible.filter(player => !requested.has(player.id) && !boosted.has(player.id))].slice(0, maxCandidates);
  const diagnostics: CandidateDiagnostic[] = inputs.map(({ player, reasons }) => ({ playerId: player.id,
    status: reasons.length ? "filtered" : "not_selected", stopReason: reasons.length ? "filtered" : "candidate_limit",
    generated: 0, skipped: 0, evaluated: 0, illegal: 0, unverifiedBudget: 0, retained: 0,
    reasons: reasons.length ? reasons : ["Outside the bounded candidate evaluation set."] }));
  const diagnosticById = new Map(diagnostics.map(row => [row.playerId, row]));
  const states = selected.map(player => diagnosticById.get(player.id)!);
  for (const state of states) state.reasons = [];
  const addReasons = (state: CandidateDiagnostic, reasons: string[]) => {
    state.reasons = [...new Set([...state.reasons, ...reasons])].slice(0, 8);
  };
  const comparisons: CandidateComparison[] = selected.map(player => ({ playerId: player.id, plans: [], complete: false }));
  // Per candidate and dropped-player set: the best legal plan in each sort order, whichever plan wins the window.
  type Variant = { plan: CandidatePlan; evaluation: PlanEvaluation };
  const variants = selected.map(() => new Map<string, Record<"points" | "schedule", Variant>>());
  // The shared retention order (lineupGaps and the planner use the same one).
  const playersById = new Map(snapshot.players.map(player => [player.id, player]));
  // The shared evidence gate: a player whose value is unknown is never an automatic drop (decisions 3, 47).
  const dropOrder = knownDropOrder([...baselineLedger.keys()].flatMap(id => playersById.get(id) ?? []).filter(player => dropAllowed(baseline, player, intent, baseline.objective)),
    player => dropContribution(snapshot.rules.scoring.mode, baselineLedger.get(player.id)),
    // Legal no-move starts counted so far: known even when the schedule window is still partial.
    player => baselineLedger.get(player.id)?.knownActiveGames ?? null);
  const iterators = selected.map(player => candidateAcquisitionSteps(snapshot, originalIntent, player, dropOrder));
  const proposals = selected.map(() => 0);
  const finished = selected.map(() => false);
  let evaluated = 2;
  const objectives = pointsLineups ? ["agp", "outcome"] as const : ["agp"] as const;
  // A player with no team has no games on either side of a comparison, so he leaves the others' starts countable. A plan
  // that drops him has an unknown cost, and points stay unknown throughout (the evaluator prices no incomplete roster).
  const uncounted = snapshot.roster.map(row => row.playerId).filter(id => { const player = playersById.get(id); return !player?.teamAbbreviation && !player?.identityGap; });
  // Same schedule admission as the planner: an expired witness gives no net games, even after a forecast refresh.
  const scheduleProblem = scheduleAdmissionProblem(snapshot);
  const scheduleKnown = baseline.legal && !snapshot.rules.unsupported.length && !scheduleProblem;
  const retain = (index: number, evaluation: PlanEvaluation) => {
    const state = states[index];
    state.evaluated++;
    if (!evaluation.legal) state.illegal++;
    if (!evaluation.budgetVerified) state.unverifiedBudget++;
    if (!evaluation.legal) { addReasons(state, evaluation.limitations); return; }
    // An unknown allowance still ranks (F-24); the plan is marked and its selection stays gated.
    if (!evaluation.budgetVerified) addReasons(state, ["Adds left for these dates are unknown; set them in League rules before using a swap."]);
    // Difference-based (TJ, 2026-11-12): known when both are priced, or when their unknown active plays are identical.
    const agpKnown = scheduleKnown && !evaluation.steps.some(step => step.dropPlayerId && uncounted.includes(step.dropPlayerId));
    const pointsDelta = scheduleKnown && !uncounted.length && snapshot.rules.scoring.mode === "points" ? comparablePointsDelta(evaluation, baseline) : null;
    const categoryComparisonVerified = snapshot.rules.scoring.mode === "categories" && scheduleKnown && !uncounted.length
      && baseline.budgetVerified && baseline.comparisonEligible === true && evaluation.comparisonEligible === true
      && !!baseline.forecastManifestId && baseline.forecastManifestId === evaluation.forecastManifestId
      && snapshot.rules.scoring.categories.length > 0 && snapshot.rules.scoring.categories.every(category => {
        const before = baseline.categoryResults.find(row => row.key === category.key);
        const after = evaluation.categoryResults.find(row => row.key === category.key);
        return !!before && !!after && Number.isFinite(before.own) && Number.isFinite(after.own)
          && Number.isFinite(before.opponent) && before.opponent === after.opponent
          && before.result !== "unknown" && after.result !== "unknown";
      });
    const net = netStarts(evaluation, baseline);
    const plan: CandidatePlan = { objective: evaluation.objective, steps: evaluation.steps,
      ...(evaluation.budgetVerified ? {} : { budgetVerified: false as const }),
      ...(snapshot.rules.scoring.mode === "categories" ? { categoryComparisonVerified } : {}),
      netAGP: agpKnown ? net.value : null,
      ...(agpKnown && goalieNet(net) ? { starts: net } : {}),
      ...(uncounted.length && agpKnown ? { uncountedPlayerIds: uncounted } : {}),
      netPoints: pointsDelta,
      ...(pointsDelta !== null && gainIsConditional(evaluation, baseline) ? { conditional: true as const } : {}),
      ...(pointsDelta !== null && !totalsComplete(evaluation, baseline) ? { pointsIncomplete: true as const } : {}),
      ...(pointsDelta !== null && unknownStartChanges(evaluation, baseline).length ? { partialPlayerIds: unknownStartChanges(evaluation, baseline) } : {}),
      netGoalieStarts: evaluation.goalie.expectedStarts != null && baseline.goalie.expectedStarts != null
        ? evaluation.goalie.expectedStarts - baseline.goalie.expectedStarts : null,
      dropped: [], droppedOwnership: droppedOwnership(evaluation.steps, playersById), displacedPlayerIds: [...new Set(baseline.assignments.filter(row => !evaluation.assignments.some(next =>
        next.date === row.date && next.gameId === row.gameId && next.playerId === row.playerId && next.slotId === row.slotId)).map(row => row.playerId))].sort() };
    const key = dropKey(plan), best = variants[index].get(key);
    // An exact tie is the same swap evaluated again: its points lineup, which comes second, stands for it.
    variants[index].set(key, { points: !best || compareCandidatePlans(plan, best.points.plan, "points") <= 0 ? { plan, evaluation } : best.points,
      schedule: !best || compareCandidatePlans(plan, best.schedule.plan, "schedule") <= 0 ? { plan, evaluation } : best.schedule });
    const rows = comparisons[index].plans;
    if (rows.some(row => supersedesSwap(row, plan))) return;
    explain(plan, evaluation);
    comparisons[index].plans = [...rows.filter(row => !supersedesSwap(plan, row)), plan];
  };
  /** Lost contributions (and category changes) of a kept plan's drops. */
  const explain = (plan: CandidatePlan, evaluation: PlanEvaluation) => {
    const after = contributionLedger(snapshot, evaluation, originalIntent);
    plan.dropped = evaluation.steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : []).map(playerId => {
      const before = baselineLedger.get(playerId), retained = after.get(playerId);
      return { playerId, lostAGP: before && retained && startsLeft(before) !== null && startsLeft(retained) !== null ? startsLeft(before)! - startsLeft(retained)! : null,
        lostPoints: before?.projectedPoints != null && retained?.projectedPoints != null ? before.projectedPoints - retained.projectedPoints : null };
    });
    if (snapshot.rules.scoring.mode === "categories")
      plan.categoryBreakdown = swapCategoryBreakdown(snapshot, evaluation.objective === "outcome" ? outcomeBaseline : agpBaseline, evaluation);
  };
  // Round-robin work lets every selected candidate reach its first legal swap before expanding.
  const inTime = () => options.deadline === undefined || Date.now() < options.deadline;
  while (evaluated + objectives.length <= maxEvaluations && finished.some(value => !value) && inTime()) {
    for (let index = 0; index < selected.length; index++) {
      if (finished[index] || evaluated + objectives.length > maxEvaluations || !inTime()) continue;
      let next = iterators[index].next();
      if (!next.done) states[index].generated++;
      // A full roster cannot use an add-only proposal. Reserve prerequisites still compete before drops.
      while (!next.done && !vacant && next.value.length === 1 && !next.value[0].dropPlayerId) {
        states[index].skipped++;
        next = iterators[index].next();
        if (!next.done) states[index].generated++;
      }
      if (next.done) { finished[index] = true; comparisons[index].complete = true; continue; }
      if (proposals[index] >= maxProposals) { finished[index] = true; continue; }
      proposals[index]++;
      for (const objective of objectives) {
        retain(index, evaluatePlan(snapshot, originalIntent, objective, next.value, false)); evaluated++;
      }
      if (proposals[index] >= maxProposals) finished[index] = true;
    }
  }
  for (let index = 0; index < selected.length; index++) {
    const state = states[index], comparison = comparisons[index];
    state.retained = comparison.plans.length;
    state.stopReason = comparison.complete ? "exhausted" : proposals[index] >= maxProposals ? "proposal_limit" : "evaluation_limit";
    state.status = !comparison.complete ? "partial" : state.retained ? "evaluated" : !state.generated ? "no_proposals" : "rejected";
    if (!comparison.complete) addReasons(state, [state.stopReason === "proposal_limit"
      ? "Candidate proposal limit reached; other times or drops may be unevaluated."
      : "Evaluation limit reached; other candidate options may remain unevaluated."]);
    if (!state.generated && comparison.complete) addReasons(state, [snapshot.rules.acquisitionTiming === "unknown"
      ? "Acquisition effective timing is unverified."
      : selected[index].availability === "waivers" && !Number.isFinite(Date.parse(selected[index].waiverClearsAt ?? ""))
        ? "Waiver clearance time is unverified."
        : "No timed acquisition proposal reaches this candidate's games; review the planning cutoff and effective timing."]);
    if (state.generated === state.skipped && state.generated > 0) addReasons(state, ["The full roster has no generated capacity-preserving drop or reserve option."]);
    if (state.retained && (!scheduleKnown || uncounted.length)) addReasons(state, [
      ...(!baseline.legal ? ["The original roster baseline fails legal lineup or roster checks."] : []),
      ...(uncounted.length ? ["Owned-player team membership is unknown; lost contributions and net gains are indeterminate."] : []),
      ...snapshot.rules.unsupported,
      ...(scheduleProblem ? [scheduleProblem] : []),
    ]);
    // A plan beaten in the window by a different drop stays available as that drop's alternative, within the cap.
    const kept = new Set<string>(), alternatives = new Map<CandidatePlan, PlanEvaluation>();
    for (const sort of ["points", "schedule"] as const) for (const [key, best] of [...variants[index].entries()]
      .sort(([, a], [, b]) => compareCandidatePlans(a[sort].plan, b[sort].plan, sort)).slice(0, MAX_DROP_VARIANTS)) {
      kept.add(key);
      if (!comparison.plans.includes(best[sort].plan)) alternatives.set(best[sort].plan, best[sort].evaluation);
    }
    comparison.alternatives = [...alternatives].sort(([a], [b]) => compareCandidatePlans(a, b, "points"))
      .map(([plan, evaluation]) => { explain(plan, evaluation); return plan; });
    comparison.alternativesTruncated = variants[index].size - kept.size;
  }
  const representative = comparisons.map(row => ({ playerId: row.playerId, plan: candidatePlanForSort(row.plans, "points") }));
  const activePoints = representative.map(({ playerId, plan }): [string, number | null] => [playerId, plan?.netPoints ?? null]);
  return { candidates: comparisons, diagnostics, points: activePoints, activePoints, goalieBoost,
    activeGames: representative.map(({ playerId, plan }): [string, number | null] => [playerId, plan ? provenGames(plan) : null]),
    baseline: { objective: baseline.objective, activeGames: baseline.activeGames, starts: startCounts(baseline),
      projectedPoints: snapshot.rules.scoring.mode === "points" && baseline.comparisonEligible ? baseline.projectedValue : null,
      /** Scored stats every points figure here leaves out, because nothing projects them. */
      unprojectedStats: unprojectedStats(snapshot) },
    search: { evaluated, maxEvaluations, candidates: selected.length, eligibleCandidates: eligible.length, maxCandidates,
      maxProposalsPerCandidate: maxProposals, complete: selected.length === eligible.length && comparisons.every(row => row.complete) } };
}
