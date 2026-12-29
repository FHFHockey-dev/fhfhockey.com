import type { RosterPlanningOptions } from "hooks/useRosterPlanning";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCandidateMetrics } from "hooks/useCandidateMetrics";
import { normalizeEligibility } from "lib/rosterScheduleOptimizer/eligibility";
import { candidateAlternativeForSort, candidatePlanForSort, levelPointsOrder, type CandidateComparison, type CandidateDiagnostic, type CandidatePlan } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import { byProvenStarts, signedStarts } from "lib/rosterScheduleOptimizer/startCounts";
import { categoryUncertain, rankForCategory } from "lib/rosterScheduleOptimizer/categoryGuidance";
import { categoryLabel } from "lib/rosterScheduleOptimizer/categoryFormat";
import { unprojectedNames } from "lib/rosterScheduleOptimizer/missingValues";
import { IF_MINIMUM_REACHED, againstHold, type LineupGoal } from "lib/rosterScheduleOptimizer/pointsComparison";
import type { PlanIntent, PlanningPlayer, PlanningResult, PlanningSnapshot, PlanStep, ScoringCategory } from "lib/rosterScheduleOptimizer/planningTypes";
import type { InjuredOutWeek, PlayerRangeProjection } from "lib/rosterScheduleOptimizer/planning";
import { knownOwnership, providerListsOut } from "lib/rosterScheduleOptimizer/retention";
import { gamesMissed } from "lib/rosterScheduleOptimizer/ruledOut";
import { planningDayEnd, planningDayStart } from "lib/rosterScheduleOptimizer/planningDates";
import { weeklyLockNote } from "lib/rosterScheduleOptimizer/turnTimes";
import styles from "./RosterScheduleOptimizer.module.scss";
import cardStyles from "./CandidateCard.module.scss";
import CandidateCard from "./CandidateCard";
import { isChosen } from "./ChosenMoves";
import TodayMoves, { gamesOn } from "./TodayMoves";
import { todayWindow, windowChangesAt } from "lib/rosterScheduleOptimizer/todayWindow";
import type { CanonicalSchedule } from "./canonicalSchedule";

type Candidate = { player: PlanningPlayer; activeGames: number | null; points: number | null; activePoints: number | null;
  projection?: PlayerRangeProjection;
  eligibilityKnown?: boolean; availabilityKnown?: boolean;
  plan?: CandidatePlan; comparison?: CandidateComparison;
  /** The best plan with a different drop (VORP S1): shown under the card, never ranked. */
  alternative?: CandidatePlan; diagnostic?: CandidateDiagnostic; upcomingGames?: number | null;
  /** His best swap loses to holding on the lineup goal: listed for reference after every other plan, never ranked (TJ #308). */
  losing?: boolean;
  /** Place among swaps that improve the chosen category; null when his best one doesn't, or its change is unknown (TJ #344). */
  focusRank?: number | null;
  /** Its change in that category turns on an unknown goalie start chance: listed, never ranked as a gain. */
  focusUncertain?: boolean;
  /** That category's change isn't known at all. */
  focusUnknown?: boolean };
type Props = {
  /** Category leagues (TJ #344): the category the manager is working on, who to compare first for it, and what was compared. */
  categoryFocus?: Pick<ScoringCategory, "key" | "direction"> | null;
  onCategoryFocus?: (key: string | null) => void;
  categoryRequests?: string[];
  /** Counts "Rank swaps" presses in the matchup guide: each one brings Full Week back, where the category ranking is. */
  categoryAsks?: number;
  onCompared?: (comparisons: CandidateComparison[]) => void;
  executionOptions?: RosterPlanningOptions;
  /** Follows the lineup goal (most starts → schedule, best projected points → points); the manager can still switch. */
  preferredSort?: "points" | "schedule";
  searchQuery?: string;
  changeSearch?: (query: string) => void;
  calendar?: CanonicalSchedule;
  players: PlanningPlayer[];
  rosterIds: Set<string>;
  /** No roster yet: one "add your roster" prompt instead of the loading copy. */
  emptyRoster?: boolean;
  /** Phones: where the sort tabs and filter control render (the panel head); null keeps them in the browser. */
  toolbarSlot?: HTMLElement | null;
  /** Planner Setup's Filters tab: the find & filter fields render there; the toolbar keeps sort and one button that opens it. */
  /** Wide screens show the filters over the list; narrower ones fold them behind Find & filter. */
  filtersInSight?: boolean; showCount?: ReactNode;
  /** The player detail's metrics slot and its player: a candidate's projection, Net Pts and Net AGP render there. */
  detailSlot?: HTMLElement | null;
  selectedId?: string | null;
  /** The current read's projections have arrived (the planning snapshot passed here never carries them for a manual roster). */
  projectionsLoaded?: boolean;
  projections?: ReadonlyMap<string, PlayerRangeProjection>;
  /** Phones show the planner's alternatives count inside Filters (TJ 2026-11-23); the panel header keeps it on desktop. */
  alternativeCount?: 5 | 10 | 20;
  onAlternativeCount?: (count: 5 | 10 | 20) => void;
  snapshot: PlanningSnapshot | null;
  /** Every game of the planning dates, today's included even when the plan starts tomorrow; without it there is no Today. */
  scheduleGames?: PlanningSnapshot["games"];
  /** Asks for the goalie starts so far, beside gains that depend on them (V-08). */
  askStarts?: ReactNode;
  /** The planning dates have all been played: no pickup can help them, so no card is ranked or shown. */
  weekOver?: boolean;
  intent: PlanIntent;
  fits: PlanningResult["scheduleFits"];
  manual: boolean;
  select: (id: string) => void;
  add: (player: PlanningPlayer) => void;
  selectPlan?: (steps: PlanStep[]) => void;
  /** Shows a swap in the week without choosing it (TJ #497). */
  tryPlan?: (steps: PlanStep[], canUse: boolean, later?: boolean) => void; triedSteps?: PlanStep[]; /** The moves already chosen. */ chosenSteps?: PlanStep[];
  canSelectPlan?: boolean;
  planningExpired?: boolean;
  readOnly?: boolean;
  /** Element explaining why Preview swap is disabled. */
  selectPlanReasonId?: string;
  markAvailable: (player: PlanningPlayer) => void;
  /** An Out player's week from the display snapshot (TJ, 2026-11-16): shown greyed on his card, never counted. */
  injuredWeekOf?: (playerId: string) => InjuredOutWeek | null;
};
const byName = (a: Candidate, b: Candidate) => a.player.name.localeCompare(b.player.name) || a.player.id.localeCompare(b.player.id);
const byFit = (a: Candidate, b: Candidate) => byProvenStarts(a.plan?.starts ?? a.activeGames, b.plan?.starts ?? b.activeGames) || byName(a, b);
const signed = (value: number | null) => value === null ? "unknown" : `${value > 0 ? "+" : ""}${Number.isInteger(value) ? value : value.toFixed(1)}`;
const knownInputs = (row: Candidate) => row.eligibilityKnown === true && row.availabilityKnown === true;
const compareDiscovery = (a: Candidate, b: Candidate) => Number(knownInputs(b)) - Number(knownInputs(a))
  || (b.upcomingGames ?? -Infinity) - (a.upcomingGames ?? -Infinity) || byName(a, b);
/** Points first. On level points, complete swaps lead and starts decide only between two of them (TJ #336). */
const comparePoints = (a: Candidate, b: Candidate) => { const points = (b.activePoints ?? -Infinity) - (a.activePoints ?? -Infinity), complete = levelPointsOrder(a.plan, b.plan);
  return points || (complete === null ? byFit(a, b) : complete || byName(a, b)); };
export const compareCandidateFits = (a: Candidate, b: Candidate, sort: "points" | "schedule") => Number(a.losing ?? false) - Number(b.losing ?? false) || (sort === "schedule"
  ? byFit(a, b) : comparePoints(a, b));
const more = (a: number | null, b: number | null) => a !== null && b !== null && a > b + 1e-9;
const atLeast = (a: number | null, b: number | null) => a !== null && b !== null && a >= b - 1e-9;
/** VORP S4: a different-drop alternative shows on the card only when it is materially relevant: more Net AGP than the
 * representative, or (points leagues with a known Net Pts) Net Pts within the larger of 1 point and 10% of the
 * representative's, under either sort. Category leagues show no Net Pts, so there only more Net AGP counts. Any other
 * alternative stays in a collapsed "Other drop" disclosure. Display only: ranking uses the representative alone. */
export function alternativeShown(plan: CandidatePlan, alternative: CandidatePlan, categories: boolean) {
  if (more(alternative.netAGP, plan.netAGP)) return true;
  return !categories && plan.netPoints !== null && atLeast(alternative.netPoints, plan.netPoints - Math.max(1, Math.abs(plan.netPoints) * 0.1));
}
/** Who to compare first. At most 40 players are compared, so the manager's own requests always keep their places. */
const COMPARED_PLAYERS = 40;
const NONE_COMPARED: CandidateComparison[] = [];
export const comparisonRequests = (manager: string[], category: string[] = []) =>
  [...manager, ...category.filter(id => !manager.includes(id)).slice(0, Math.max(0, COMPARED_PLAYERS - manager.length))];
/** True when every acquisition period from the plan start to the range end has a known allowance below one add's cost:
 * no add plan can exist, whatever loads (the streaming plan's "No adds remain this period" case). */
export function noAddsRemain(snapshot: PlanningSnapshot | null) {
  const cost = snapshot?.rules.acquisitionCost;
  if (!snapshot || cost == null || cost <= 0) return false;
  const { asOf, startDate, endDate } = snapshot.context;
  const from = Math.max(Date.parse(asOf), Date.parse(planningDayStart(startDate))), to = Date.parse(planningDayEnd(endDate));
  const periods = snapshot.rules.periods.filter(period => Date.parse(period.end) > from && Date.parse(period.start) < to);
  return periods.length > 0 && periods.every(period => period.source !== "unknown" && period.remaining !== null && Math.floor(period.remaining / cost) < 1);
}

/** F-24: the most common reason the compared candidates have no plan (else the most common filter), so an empty
 * ranking names its cause instead of implying projections are still loading. */
export function noRankingReason(diagnostics: CandidateDiagnostic[] | undefined): string | null {
  // Owned and rostered-elsewhere players are filtered too, but they were never candidates.
  const notCandidates = ["Player is already on the original roster.", "League availability is not verified for acquisition."];
  const count = (rows: CandidateDiagnostic[]) => {
    const tally = new Map<string, number>();
    for (const row of rows) for (const reason of row.reasons) if (!notCandidates.includes(reason)) tally.set(reason, (tally.get(reason) ?? 0) + 1);
    return [...tally].sort(([a, left], [b, right]) => right - left || a.localeCompare(b))[0]?.[0] ?? null;
  };
  const rows = diagnostics ?? [];
  return count(rows.filter(row => !["filtered", "not_selected"].includes(row.status))) ?? count(rows.filter(row => row.status === "filtered"));
}

/** When waiver players clear, in leagues whose claims RSO plans. */
const priorityClears = (snapshot: PlanningSnapshot | null) => snapshot?.rules.waivers?.mode === "priority"
  ? snapshot.players.flatMap(player => player.availability === "waivers" && player.waiverClearsAt ? [player.waiverClearsAt] : []) : [];

export default function CandidateBrowser({ toolbarSlot = null, filtersInSight = false, showCount, detailSlot = null, selectedId = null, readOnly = false, emptyRoster = false, projectionsLoaded, projections, askStarts, scheduleGames, alternativeCount, onAlternativeCount, executionOptions, preferredSort, searchQuery, changeSearch, calendar, players, rosterIds, snapshot, intent, manual, select, add, selectPlan, tryPlan, triedSteps, chosenSteps, canSelectPlan, planningExpired, selectPlanReasonId, markAvailable, injuredWeekOf, weekOver = false, categoryFocus, onCategoryFocus, categoryRequests, categoryAsks = 0, onCompared }: Props) {
  const [view, setView] = useState<"team" | "all">("all");
  const [localQuery, setLocalQuery] = useState("");
  const query = searchQuery ?? localQuery;
  const setQuery = changeSearch ?? setLocalQuery;
  const [team, setTeam] = useState("");
  const [position, setPosition] = useState("");
  /** Only free agents under this share of leagues (TJ, December 28, 2026); null: any. */
  const [owned, setOwned] = useState<50 | 25 | null>(null);
  const [expansion, setExpansion] = useState({ count: intent.alternativeCount, query, extra: 0 });
  if (expansion.count !== intent.alternativeCount || expansion.query !== query) setExpansion({ count: intent.alternativeCount, query, extra: 0 });
  const extra = expansion.count === intent.alternativeCount && expansion.query === query ? expansion.extra : 0;
  const limit = intent.alternativeCount + extra;
  const resetExpansion = () => setExpansion({ count: intent.alternativeCount, query, extra: 0 });
  const showMore = () => setExpansion({ count: intent.alternativeCount, query, extra: extra + intent.alternativeCount });
  const [sort, setSort] = useState<"points" | "schedule">(preferredSort ?? "points");
  useEffect(() => { if (preferredSort) setSort(preferredSort); }, [preferredSort]);
  const categories = snapshot?.rules?.scoring.mode === "categories";
  // The lineup goal, not the list's sort, decides what beats holding (TJ #308). Category lists are judged on starts.
  const goal: LineupGoal = categories || (preferredSort ?? sort) === "schedule" ? "games" : "points";
  // Manager-requested comparisons belong to the snapshot they were requested on.
  const [requested, setRequested] = useState<{ snapshotId: string | null; ids: string[] }>({ snapshotId: null, ids: [] });
  const requestedIds = requested.snapshotId === (snapshot?.id ?? null) ? requested.ids : [];
  const compare = (id: string) => setRequested({ snapshotId: snapshot?.id ?? null, ids: [...new Set([...requestedIds, id])] });
  const { metrics, notCompared, weekPlan, weekGain, today, todayLoading, loading, error, retained, expired, isExpired } = useCandidateMetrics(snapshot, intent, comparisonRequests(requestedIds, categoryRequests), executionOptions);
  const comparisons = metrics?.candidates;
  // Settled comparisons only: a retained or expired one is rebuilt on every render, so reporting it would re-render the page forever.
  const reportable = categories && !retained && !expired;
  useEffect(() => { if (reportable) onCompared?.(comparisons ?? NONE_COMPARED); }, [reportable, comparisons, onCompared]);
  const focus = categories && categoryFocus ? categoryFocus : null;
  const focusLabel = focus && categoryLabel(focus.key);
  const actionsExpired = planningExpired || expired;
  const expiredReasonId = expired && !planningExpired ? "rso-candidate-evidence-expired" : selectPlanReasonId;
  const goalieBoost = metrics?.goalieBoost === true, holdUnknown = Boolean(metrics?.baseline?.starts?.unknown.length);
  // Net Pts is a known-part total when the no-move lineup itself can't be priced in full (decision 132.1; TJ 2026-11-23).
  const pointsPartial = !categories && metrics?.baseline != null && (metrics.baseline.projectedPoints === null || metrics.baseline.unprojectedStats?.length > 0);
  const pointsWithout = metrics?.baseline?.unprojectedStats?.length ? unprojectedNames(metrics.baseline.unprojectedStats, snapshot?.rules.scoring.weights ?? {}) : null;
  // Discovery uses this render's clock; saved planning cutoffs remain immutable.
  const discoveryAsOf = Date.now();
  // Weekly lineups with next-day adds: the last usable time is said where adds are chosen, before it passes and after.
  const addCutoff = snapshot ? weeklyLockNote(snapshot.rules, new Date(discoveryAsOf)) : null;
  // Today, or the day the plan starts from (TJ, F-042) | Full Week (blueprint D2, D3). Full Week is the list below, unchanged.
  const [horizon, setHorizon] = useState<"today" | "week">("week");
  const handledAsks = useRef(categoryAsks);
  useEffect(() => {
    if (handledAsks.current === categoryAsks) return;
    // The menu exists only in Full Week, so focus waits for that render.
    if (horizon !== "week") { setHorizon("week"); return; }
    handledAsks.current = categoryAsks;
    document.getElementById("rso-category-focus")?.focus();
  }, [categoryAsks, horizon]);
  const [, setTick] = useState(0);
  const clears = priorityClears(snapshot), todayNow = new Date(discoveryAsOf);
  const todayState = snapshot && scheduleGames && !weekOver ? todayWindow(scheduleGames, snapshot.rules, todayNow, clears, snapshot.context.startDate) : null;
  const changesAt = todayState && horizon === "today" ? windowChangesAt(todayState) : NaN;
  // Today closes, and the day turns, on the minute with nothing recalculated. A sleeping tab checks again when it wakes.
  useEffect(() => {
    if (!Number.isFinite(changesAt)) return;
    const timer = setInterval(() => { if (Date.now() >= changesAt) setTick(value => value + 1); }, 1_000);
    return () => clearInterval(timer);
  }, [changesAt]);
  const candidates = useMemo(() => {
    const diagnostics = new Map(metrics?.diagnostics?.map(row => [row.playerId, row]));
    const focused = focus ? rankForCategory(metrics?.candidates ?? [], focus, holdUnknown) : null;
    const focusPlans = new Map(focused && [...focused.ranked, ...focused.uncertain, ...focused.noGain, ...focused.unknown].map(row => [row.playerId, row]));
    const focusUnsure = new Set(focused?.uncertain.map(row => row.playerId)), focusUnknown = new Set(focused?.unknown.map(row => row.playerId));
    const focusOrder = new Map(focused?.ranked.map((row, index) => [row.playerId, index]));
    return [...new Map(players.map(player => [player.id, player])).values()]
      .filter(player => !rosterIds.has(player.id) && player.availability !== "rostered")
      .map(player => {
        const eligibility = normalizeEligibility(player.eligiblePositions);
        const eligibilityKnown = player.eligibilityVerified === true && eligibility.valid && eligibility.playerClass === player.playerClass;
        const availabilityKnown = ["free_agent", "manager_available", "waivers"].includes(player.availability);
        const comparison = metrics?.candidates?.find(row => row.playerId === player.id);
        const plan = focused ? focusPlans.get(player.id)?.plan : comparison ? candidatePlanForSort(comparison.plans, categories ? "schedule" : sort, goal) : undefined;
        const alternative = comparison && plan && !focused ? candidateAlternativeForSort(comparison, categories ? "schedule" : sort, goal) : undefined;
        const losing = focused ? focusPlans.get(player.id)?.delta != null && !focusOrder.has(player.id) && !focusUnsure.has(player.id) : !!plan && againstHold(goal, plan.starts ?? plan.netAGP, categories ? null : plan.netPoints, !plan.pointsIncomplete) === "worse";
        const teamKnown = Number.isSafeInteger(player.nhlTeamId) && player.nhlTeamId! > 0
          && (calendar?.teams.some(team => team.id === player.nhlTeamId)
            || calendar?.games.some(game => game.homeTeam.id === player.nhlTeamId || game.awayTeam.id === player.nhlTeamId));
        const teamGames = calendar?.games.filter(game => game.homeTeam.id === player.nhlTeamId || game.awayTeam.id === player.nhlTeamId) ?? [];
        const clocksKnown = teamGames.every(game => Number.isFinite(Date.parse(game.startTimeUTC ?? "")));
        const statesKnown = teamGames.every(game => typeof game.gameState === "string" && game.gameState.trim().length > 0);
        const upcomingGames = calendar?.complete && clocksKnown && statesKnown && teamKnown && Number.isFinite(discoveryAsOf)
          ? teamGames.filter(game => Date.parse(game.startTimeUTC ?? "") > discoveryAsOf && !["LIVE", "CRIT", "OFF", "FINAL", "CNCL", "POST"].includes(game.gameState ?? "")).length
            - (snapshot ? gamesMissed(snapshot, player).filter(({ game }) => game.status === "scheduled" && Date.parse(game.startsAt ?? "") > discoveryAsOf).length : 0) : null;
        return { player, projection: projections?.get(player.id), eligibilityKnown, availabilityKnown, comparison, plan, alternative, diagnostic: diagnostics.get(player.id), upcomingGames, activeGames: plan?.netAGP ?? null, points: plan?.netPoints ?? null, activePoints: plan?.netPoints ?? null, losing, ...(focused ? { focusUncertain: focusUnsure.has(player.id), focusUnknown: focusUnknown.has(player.id), focusRank: focusOrder.get(player.id) ?? null } : {}) };
      });
  }, [players, rosterIds, projections, metrics, sort, goal, categories, focus, holdUnknown, calendar, discoveryAsOf, snapshot]);
  const teams = [...new Set(candidates.map(row => row.player.teamAbbreviation).filter((value): value is string => Boolean(value)))].sort();
  const positions = [...new Set(candidates.flatMap(row => normalizeEligibility(row.player.eligiblePositions).positions))].sort();
  const listed = candidates.filter(({ player }) => (!team || player.teamAbbreviation === team)
    && (!position || normalizeEligibility(player.eligiblePositions).positions.includes(position as typeof positions[number]))
    && `${player.name} ${player.teamAbbreviation ?? ""}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  // An unknown share is not a low one: those players are left out, and the page says how many.
  const filtered = owned === null ? listed : listed.filter(({ player }) => { const share = knownOwnership(player); return share !== null && share < owned; });
  const shareUnknown = owned === null ? 0 : listed.filter(({ player }) => knownOwnership(player) === null).length;
  // On phones Filters is a dropdown over the list: picking a team or position closes it (TJ 2026-11-23).
  const filtersRef = useRef<HTMLDetailsElement>(null);
  const closePhoneFilters = () => { if (filtersRef.current && window.matchMedia?.("(max-width: 640px)").matches) filtersRef.current.open = false; };
  // So does opening a player: his details would lie under it.
  useEffect(() => { if (selectedId) closePhoneFilters(); }, [selectedId]);
  // Filters narrowing the list right now, for the phone badge.
  const activeFilters = [query.trim(), team, position].filter(Boolean).length;
  const hasEvaluatedFit = filtered.some(item => item.activeGames !== null || item.activePoints !== null);
  const compared = filtered.filter(item => item.plan && !providerListsOut(item.player));
  // Every comparison is known and none beats holding: say so, rather than leave the manager to infer it.
  const holdWins = !focus && compared.length > 0 && compared.every(({ plan }) => ["same", "worse"].includes(againstHold(goal, plan!.starts ?? plan!.netAGP, categories ? null : plan!.netPoints, !plan!.pointsIncomplete)));
  // Nothing is a sure gain and a swap turns on an unknown start chance: Hold stays the recommendation, and the page says so
  // (TJ #434). Judged on every compared swap, filtered out of view or not, and on the week's plan. Swaps stay selectable.
  const verdicts = candidates.filter(item => !providerListsOut(item.player)).flatMap(({ comparison }) => (comparison?.plans ?? []).filter(plan => goal !== "points" || plan.objective === "outcome")
    .map(plan => ({ plan, verdict: againstHold(goal, plan.starts ?? plan.netAGP, categories ? null : plan.netPoints, !plan.pointsIncomplete) })));
  const holdUntilKnown = !focus && !weekPlan?.length && verdicts.some(({ plan, verdict }) => verdict === "unknown" && plan.starts?.range && plan.starts.range[0] <= 1e-9) && !verdicts.some(({ verdict }) => verdict === "better");
  // The same for the manager's category, judged on every compared swap, filtered out of view or not.
  const playable = candidates.filter(item => !providerListsOut(item.player));
  const noSureGain = !!focus && !playable.some(item => item.focusRank != null), unknownChanges = playable.filter(item => item.focusUnknown).length;
  // FORGE leaves a goalie's line blank while his chance is unknown, so his swap has no figure at all; that is uncertain too.
  const focusHold = noSureGain && playable.some(item => item.plan && categoryUncertain(item.plan, focus!, holdUnknown));
  const inputsToVerify = filtered.filter(row => !knownInputs(row)).length;
  // Plain-language reasons, shown once in the collapsed panel footer.
  const unrankedReasons: string[] = [];
  if (!snapshot) unrankedReasons.push("Load your roster and this week's schedule to see rankings.");
  else {
    if (inputsToVerify) unrankedReasons.push(`${inputsToVerify} player${inputsToVerify === 1 ? " is" : "s are"} missing league positions or availability, so ${inputsToVerify === 1 ? "it" : "they"} can't be ranked.`);
    if (snapshot.evidence.schedule?.completeness !== "complete") unrankedReasons.push("This week's NHL schedule isn't fully loaded yet.");
    if (snapshot.rules.scoring.mode === "points" && (!Object.keys(snapshot.rules.scoring.weights).length
      || Object.values(snapshot.rules.scoring.weights).some(weight => !Number.isFinite(weight)))) unrankedReasons.push("League scoring settings are missing, so projected points can't be calculated.");
    if (snapshot.rules.acquisitionTiming === "unknown" || snapshot.rules.acquisitionCost === null
      || !snapshot.rules.periods.length || snapshot.rules.periods.some(period => period.remaining === null)) unrankedReasons.push("Your league's add rules (timing or moves left) aren't set yet.");
    const notCompared = filtered.filter(row => !row.plan && row.diagnostic?.status === "not_selected").length;
    if (notCompared) unrankedReasons.push(`${notCompared} player${notCompared === 1 ? " wasn't" : "s weren't"} compared automatically. Use "Compare this player" to check one.`);
    if (metrics && !filtered.some(item => item.comparison?.plans.length)) unrankedReasons.push("No legal add/drop was found for your roster this week.");
    const losers = filtered.filter(row => row.losing && !providerListsOut(row.player)).length;
    if (losers && focus) unrankedReasons.push(`${losers} player${losers === 1 ? "'s best swap doesn't" : "s' best swaps don't"} improve ${focusLabel}, so ${losers === 1 ? "it's" : "they're"} listed for reference only.`);
    else if (losers) unrankedReasons.push(`${losers} player${losers === 1 ? "'s best swap loses" : "s' best swaps lose"} to holding your roster, so ${losers === 1 ? "it's" : "they're"} listed for reference only.`);
    const out = filtered.filter(row => providerListsOut(row.player)).length;
    if (out) unrankedReasons.push(`${out} player${out === 1 ? " is" : "s are"} listed out (IR or O), so ${out === 1 ? "his projection isn't" : "their projections aren't"} counted or ranked. Find one to see it greyed.`);
  }
  const fullPoints = ({ projection }: Candidate) => projection && projection.knownGames === projection.games.length ? projection.total ?? -Infinity : -Infinity;
  const poolOrder = (a: Candidate, b: Candidate) => (!categories && sort === "points" ? fullPoints(b) - fullPoints(a) : 0) || compareDiscovery(a, b);
  const byFocus = (a: Candidate, b: Candidate) => (a.focusRank ?? Infinity) === (b.focusRank ?? Infinity) ? 0 : (a.focusRank ?? Infinity) - (b.focusRank ?? Infinity);
  const compareGroups = (a: Candidate, b: Candidate) => focus && (a.focusRank != null || b.focusRank != null) ? byFocus(a, b) : a.activeGames !== null || a.activePoints !== null || b.activeGames !== null || b.activePoints !== null
    ? compareCandidateFits(a, b, categories ? "schedule" : sort) : poolOrder(a, b);
  const grouped = [...new Set(filtered.map(row => row.player.teamAbbreviation ?? "Team unknown"))]
    .map(name => ({ name, rows: filtered.filter(row => (row.player.teamAbbreviation ?? "Team unknown") === name) }))
    .sort((a, b) => compareGroups([...a.rows].sort(compareGroups)[0], [...b.rows].sort(compareGroups)[0]) || a.name.localeCompare(b.name));
  const nameOf = (id: string) => players.find(player => player.id === id)?.name ?? id;
  const alternativeDrops = (plan: CandidatePlan) => plan.steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : []);
  const alternativeLoses = (plan: CandidatePlan) => againstHold(goal, plan.starts ?? plan.netAGP, categories ? null : plan.netPoints, !plan.pointsIncomplete) === "worse";
  /** Goalie starts are projected, so they never join the whole AGP number (TJ #342). */
  const netStartsText = (plan: CandidatePlan) => [...(!plan.starts || plan.starts.skaterGames !== 0 ? [`Net AGP ${signed(plan.starts ? plan.starts.skaterGames : plan.netAGP)}`] : []),
    ...(plan.starts ? [`Net proj. G starts ${signedStarts(plan.starts.goalieStarts)}${plan.starts.unknownPlayerIds.length ? " (partial)" : ""}`] : [])].join(" · ");
  const alternativeLine = (name: string, alternative: CandidatePlan) => <p className={styles.limitation} aria-label={`Alternative for ${name}`}>
    Alternative: {alternativeDrops(alternative).length ? `drop ${alternativeDrops(alternative).map(nameOf).join(", ")}` : "no drop"}
    {!categories && ` · Net Pts ${signed(alternative.netPoints)}${pointsPartial && alternative.netPoints !== null ? " (partial)" : ""}${alternative.conditional ? ` ${IF_MINIMUM_REACHED}` : ""}`} · {netStartsText(alternative)}{alternativeLoses(alternative) && " · loses to holding"}</p>;
  const row = ({ player, projection, plan, alternative, comparison, diagnostic, upcomingGames }: Candidate, index: number, ranked = true) => <Fragment key={player.id}><CandidateCard
    player={player} rank={ranked ? index + 1 : null} calendar={calendar} upcomingGames={upcomingGames} plan={plan} comparison={comparison} snapshot={snapshot} categories={categories}
    diagnostic={diagnostic} evaluationState={loading ? "loading" : error ? "error" : !snapshot ? "no_snapshot" : "completed"}
    excluded={intent.excludedPlayerIds.includes(player.id)} nameOf={nameOf} players={players} goalieBoost={goalieBoost}
    select={select} add={player => { if (!isExpired()) add(player); }}
    selectPlan={selectPlan && (steps => { if (!isExpired()) selectPlan(steps); })}
    tryPlan={tryPlan && ((steps, canUse) => { if (!isExpired()) tryPlan(steps, canUse); })} trying={Boolean(plan && triedSteps === plan.steps)} chosen={Boolean(plan && chosenSteps && isChosen(plan.steps, chosenSteps))}
    canSelectPlan={canSelectPlan && !actionsExpired} selectPlanReasonId={expiredReasonId} actionsExpired={actionsExpired || readOnly} manual={manual && !readOnly} markAvailable={markAvailable} compare={compare}
    projection={projection} injuredWeek={injuredWeekOf?.(player.id)} pointsPartial={pointsPartial} pointsWithout={pointsWithout} emphasis={sort === "schedule" ? "games" : "points"} goal={goal} weekPlan={weekPlan} focus={focus} holdUnknown={holdUnknown} />
    {alternative && plan && (alternativeShown(plan, alternative, categories) && !alternativeLoses(alternative) ? alternativeLine(player.name, alternative)
      : <details className={cardStyles.otherDrop}><summary>Other drop</summary>{alternativeLine(player.name, alternative)}</details>)}</Fragment>;
  // A goalie minimum at risk lists goalie options that add expected starts first.
  const boosted = (row: Candidate) => Number(goalieBoost && (row.plan?.netGoalieStarts ?? 0) > 0);
  const lists = (rows: Candidate[]) => {
    const pointsFirst = !categories && sort === "points";
    // TJ 2026-11-16: an Out player stays searchable and inspectable, but never ranked, so he can't take a ranked slot.
    // A swap that loses to holding on the goal isn't ranked either (TJ #308); it follows the ranked cards.
    const healthy = rows.filter(item => !providerListsOut(item.player) && !item.losing);
    const forecasted = pointsFirst ? healthy.filter(item => item.activePoints !== null).sort((a, b) => boosted(b) - boosted(a) || compareCandidateFits(a, b, "points")) : [];
    const schedule = focus ? healthy.filter(item => item.focusRank != null).sort(byFocus) : healthy.filter(item => item.activeGames !== null && (!pointsFirst || item.activePoints === null)).sort((a, b) => boosted(b) - boosted(a) || byFit(a, b));
    const ranked = new Set([...forecasted, ...schedule]);
    const unranked = rows.filter(item => !ranked.has(item))
      .sort((a, b) => Number(providerListsOut(a.player)) - Number(providerListsOut(b.player))
        || Number(b.focusUncertain ?? false) - Number(a.focusUncertain ?? false)
        || Number(b.losing ?? false) - Number(a.losing ?? false) || (a.losing && b.losing ? boosted(b) - boosted(a) || compareCandidateFits(a, b, pointsFirst ? "points" : "schedule") : poolOrder(a, b)));
    const visibleForecasted = forecasted.slice(0, limit);
    const visibleSchedule = schedule.slice(0, limit - visibleForecasted.length);
    const visibleUnranked = unranked.slice(0, limit - visibleForecasted.length - visibleSchedule.length);
    return <>{visibleForecasted.map((item, index) => row(item, index))}
      {visibleSchedule.map((item, index) => row(item, visibleForecasted.length + index))}
      {visibleUnranked.map((item, index) => row(item, index, false))}
      {rows.length > limit && <button onClick={showMore}>{`Show more recommendations (${rows.length - limit})`}</button>}</>;
  };
  // Find & filter fields: in the Filters tab when it exists (TJ 2026-12-19), else under the toolbar disclosure.
  const viewSwitch = <div className={styles.candidateViews} role="group" aria-label="Candidate views">
          <button aria-pressed={view === "team"} onClick={() => { setView("team"); closePhoneFilters(); }}>By Team</button>
          <button aria-pressed={view === "all"} onClick={() => { setView("all"); closePhoneFilters(); }}>All players</button>
        </div>;
  const filterFields = (inline: boolean) => <div className={styles.candidateFilters}>
        <label className={styles.field}>Find candidate<input id="rso-candidate-search" type="search" value={query} onChange={event => { setQuery(event.target.value); resetExpansion(); }} /></label>
        <label className={styles.field}>Team<select value={team} onChange={event => { setTeam(event.target.value); resetExpansion(); closePhoneFilters(); }}><option value="">All teams</option>{teams.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className={styles.field}>Position<select value={position} onChange={event => { setPosition(event.target.value); resetExpansion(); closePhoneFilters(); }}><option value="">All positions</option>{positions.map(value => <option key={value}>{value}</option>)}</select></label>
        {inline && alternativeCount && onAlternativeCount && <label className={`${styles.field} ${styles.phoneOnly}`}>Plans to compare<select disabled={readOnly} value={alternativeCount} onChange={event => onAlternativeCount(Number(event.target.value) as 5 | 10 | 20)}><option value="5">5</option><option value="10">10</option><option value="20">20</option></select></label>}
        </div>;
  // One toolbar (sort, then find & filter); phones portal it into the panel head.
  const toolbar = <div className={styles.candidateToolbar}>
      {!categories && <div className={`${styles.candidateViews} ${styles.tabRow}`} role="group" aria-label="Sort recommendations">
        <button aria-pressed={sort === "points"} onClick={() => setSort("points")}><span className={styles.headLong}>By projected points</span><span className={styles.headShort} aria-hidden="true">Points</span></button>
        <button aria-pressed={sort === "schedule"} onClick={() => setSort("schedule")}><span className={styles.headLong}>By more starts</span><span className={styles.headShort} aria-hidden="true">Starts</span></button>
      </div>}
      {categories && onCategoryFocus && snapshot && <label className={styles.categoryFocus}>Rank for<select id="rso-category-focus" value={focus?.key ?? ""} onChange={event => { onCategoryFocus(event.target.value || null); resetExpansion(); }}>
        <option value="">Most starts</option>{snapshot.rules.scoring.categories.map(({ key }) => <option key={key} value={key}>{categoryLabel(key)}</option>)}</select></label>}
      {!filtersInSight && <details ref={filtersRef} className={styles.candidateFilterDetails}><summary><svg className={styles.filterGlyph} aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h18l-7 8.5V19l-4 2v-7.5L3 5Z" /></svg><span className={styles.headLong}>Find & filter</span><span className={styles.headShort} aria-hidden="true">Filters</span>{activeFilters > 0 && <b className={styles.filterCount}>{activeFilters}<span className={styles.scheduleSrOnly}> active</span></b>}</summary>{filterFields(true)}{viewSwitch}{showCount}</details>}
    </div>;
  // The card shows only the metric that ranks it; the player detail shows all three (TJ 2026-12-06). A row with no plan
  // lists its projection only, never an "unknown" plan figure.
  const selected = selectedId ? candidates.find(row => row.player.id === selectedId) : undefined;
  const detailFacts = selected ? [
    selected.projection?.total != null && `Projected ${selected.projection.total.toFixed(1)} FP`,
    selected.plan && !categories && `Net Pts ${signed(selected.plan.netPoints)}${pointsPartial && selected.plan.netPoints !== null ? " (partial)" : ""}${selected.plan.conditional ? ` ${IF_MINIMUM_REACHED}` : ""}`,
    selected.plan && netStartsText(selected.plan),
  ].filter((fact): fact is string => Boolean(fact)) : [];
  const showToday = horizon === "today" && !!todayState;
  return <section aria-label="Candidate browser" aria-busy={showToday ? todayLoading : loading}>
    {todayState && <div className={`${styles.candidateViews} ${styles.tabRow} ${styles.horizonSwitch}`} role="group" aria-label="Moves for">
      <button aria-pressed={showToday} onClick={() => setHorizon("today")}>{todayState.isToday || todayState.state === "weekly" ? "Today" : gamesOn(todayState.day)}</button><button aria-pressed={!showToday} onClick={() => setHorizon("week")}>Full Week</button></div>}
    {/* One toolbar (sort, then find & filter), then one slot for status lines, then the cards. Both belong to Full Week. */}
    {!showToday && (toolbarSlot ? createPortal(toolbar, toolbarSlot) : toolbar)}
    {!showToday && <div className={styles.ownedFilter} role="group" aria-label="Owned">
      <span>Owned</span>{([[null, "Any"], [50, "Under 50%"], [25, "Under 25%"]] as const).map(([share, label]) => <button key={label} type="button" aria-pressed={owned === share} onClick={() => { setOwned(share); resetExpansion(); }}>{label}</button>)}
      {shareUnknown > 0 && <small role="status">{shareUnknown} {shareUnknown === 1 ? "player" : "players"} left out: how many leagues own them isn&apos;t known.</small>}</div>}
    {!showToday && filtersInSight && <div className={styles.filtersInSight}>{filterFields(false)}<details className={styles.moreFilters}><summary>More</summary>{viewSwitch}{showCount}</details></div>}
    {detailSlot && detailFacts.length > 0 && createPortal(<p className={styles.detailMetrics}>{detailFacts.join(" · ")}</p>, detailSlot)}
    {showToday ? <TodayMoves window={todayState!} rankings={today} loading={todayLoading} now={todayNow} endDate={snapshot!.context.endDate} categories={categories} players={new Map(players.map(player => [player.id, player]))}
      askStarts={askStarts} weekPlan={weekPlan && weekGain ? { steps: weekPlan, gain: weekGain } : undefined} outOfDate={Boolean(actionsExpired)} canUse={Boolean(canSelectPlan) && !actionsExpired && !readOnly} reasonId={expiredReasonId}
      onUse={selectPlan && (steps => { if (!isExpired()) selectPlan(steps); })}
      onPreview={tryPlan && !readOnly ? (steps, canUse, later) => { if (!isExpired()) tryPlan(steps, canUse, later); } : undefined} previewed={triedSteps} select={select} />
      : weekOver ? <p className={styles.candidateStatus} role="status">This week is over, so no pickup can help it. Go to the current week to rank free agents.</p> : <>
    <div className={styles.candidateStatus}>
      {addCutoff && <p className={styles.limitation} role="note">{addCutoff.text}</p>}
      {expired && !planningExpired && <p id="rso-candidate-evidence-expired" className={`${styles.limitation} ${styles.expiredBanner}`} role="status">Out of date. Reload the page before using a swap.</p>}
      {focus && <p className={styles.limitation}>{!loading && focusHold ? `Hold is still the best choice for ${focusLabel}. Some goalies' chances of starting aren't known yet, so no swap we compared is a sure gain.`
        : !loading && noSureGain && unknownChanges > 0 ? `The change in ${focusLabel} isn't known for ${unknownChanges} player${unknownChanges === 1 ? "" : "s"} we compared${playable.some(item => item.plan && !item.focusUnknown) ? ", and no other swap improves it" : ""}.`
        : !loading && compared.length > 0 && !filtered.some(row => row.focusRank != null) ? `No swap we compared improves ${focusLabel}.`
        : `Ranked for ${focusLabel} only, compared with making no moves. A swap can cost you starts or other categories.`}</p>}
      {categories && !focus && <p className={styles.limitation}>Ranked by more starts. Each card shows the category gains and losses for the whole swap.</p>}
      {goalieBoost && !focus && <p className={styles.limitation}>Your goalie minimum may be missed, so goalies who add starts are listed first.</p>}
      {!categories && !loading && filtered.some(({ plan, alternative }) => plan?.conditional || alternative?.conditional) && askStarts}
      {holdWins && !loading && <p className={styles.limitation}>No swap we compared beats holding your roster.</p>}
      {holdUntilKnown && !loading && <p className={styles.limitation}>Hold is still the best choice. Some goalies&apos; chances of starting aren&apos;t known yet, so no swap we compared is a sure gain.</p>}
      {retained && <p className={styles.limitation} role="status" aria-live="polite">Updating swaps for your Drop choices…</p>}
      {loading ? <p role="status" aria-live="polite">Comparing free agents…</p>
        : !hasEvaluatedFit && <p role="status" data-empty-roster={emptyRoster || undefined}>{emptyRoster ? "Add your roster to rank free agents for it." : notCompared ? "The search stopped before swaps were compared. Search again to rank them." : noAddsRemain(snapshot) ? "No adds remain this period; adds return when the period resets."
          // After load, an empty ranking usually means nobody is available yet (a manual roster marks free agents itself).
          : snapshot && (projectionsLoaded ?? snapshot.forecasts.length > 0) && !players.some(row => ["free_agent", "manager_available", "waivers"].includes(row.availability))
            ? manual ? "Showing all players: none are marked available in your league yet. Import Yahoo or use a card's ⋯ menu to mark them." : "No available players came back from your league yet."
            : snapshot && (projectionsLoaded ?? snapshot.forecasts.length > 0) && metrics
              ? `No swap could be ranked for these dates. ${noRankingReason(metrics.diagnostics) ?? "No legal add/drop was found for your roster."}`
              : "Rankings appear once projections and schedules load."}</p>}
      {error && <p aria-live="polite">{error}</p>}
    </div>
    {filtered.length === 0 ? <p>No candidates match these filters.</p> : view === "all" ? lists(filtered) : grouped.map(group => <details key={group.name} className={styles.alternative}><summary>{group.name} · {group.rows.length} players</summary>{lists(group.rows)}</details>)}
    {!loading && unrankedReasons.length > 0 && <details className={styles.unrankedDisclosure}><summary>Why some players aren&apos;t ranked</summary>
      <ul aria-label="Why some players aren't ranked">{unrankedReasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </details>}</>}
  </section>;
}
