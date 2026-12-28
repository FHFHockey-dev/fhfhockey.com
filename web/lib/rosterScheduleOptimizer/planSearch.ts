import type { RosterPlanningExecution } from "./executionAdapter";
import { planningDay } from "./planningDates";
import type { PlanningResult, StreamingChain } from "./planningTypes";
import type { StreamingChainDetail } from "./streamingChain";
import { byProvenStarts, START_TOLERANCE, unknownBetween, type NetStarts } from "./startCounts";

/** Blueprint B06 (TJ #322): a search stops this long after it was asked for, reads and queueing included. */
export const PLAN_SEARCH_LIMIT_MS = 15_000;
/** The worker stops searching this much sooner, so its last answer arrives inside the limit. */
export const PLAN_SEARCH_DELIVERY_MS = 1_000;
/** An early plan is drawn only when the full comparison takes longer than this after it, so a quick search shows one answer. */
export const EARLY_PLAN_GRACE_MS = 1_000;
export const SEARCH_STOPPED_BEFORE_DATA = "Your schedule and projections are taking longer than 15 seconds. A first plan shows as soon as they arrive.";

/** Said instead of a plan when the search itself failed. The cause's own text is for developers and never reaches the page. */
export const PLAN_SEARCH_FAILED = "We couldn't work out a plan. Your roster, moves and settings are unchanged.";

/** The better plan minus the plan on screen. */
export type PlanOffer = { games: number; points: number | null; adds: number;
  /** The parts of `games` when goalies are part of either plan (TJ #342). */
  starts?: Pick<NetStarts, "skaterGames" | "goalieStarts" | "unknownPlayerIds">; /** `points` hold only if the goalie minimum is reached (V-08). */ conditional?: true };
export type PlanSearch = {
  /** "found": the search ended by itself. "stopped": the time limit ended it. "failed": a fault ended it. None claims
   * every plan was checked. */
  state: "searching" | "found" | "stopped" | "failed";
  /** The suggested plan on screen came before the full comparison. */
  early: boolean;
  /** A better plan, waiting for the manager to show it; the plan on screen never changes by itself. */
  offer: PlanOffer | null;
  /** Milliseconds from the request (blueprint B06), kept apart: when the first legal answer was ready, and when the whole
   * search ended. Null until then; a search stopped before any answer has no first time. */
  timing: { firstMs: number | null; finishedMs: number | null };
};
type Suggested = Pick<StreamingChain, "steps" | "netGames" | "netPoints" | "addsUsed"> & { starts?: NetStarts; facts?: StreamingChainDetail["facts"] };
const suggestedOf = (execution: RosterPlanningExecution): Suggested | null => execution.result?.streaming?.chains[0] ?? null;
const movesOf = (plan: Suggested | null) => (plan?.steps ?? []).map(step =>
  `${step.type}:${step.playerId}:${step.dropPlayerId ?? ""}:${step.reservePosition ?? ""}:${planningDay(step.effectiveAt)}`).sort().join("|");
/** What a later answer's suggested plan adds to the one on screen; null when it is the same plan or an even trade. */
export function planOffer(shown: RosterPlanningExecution, later: RosterPlanningExecution): PlanOffer | null {
  const before = suggestedOf(shown), after = suggestedOf(later);
  if (!after || movesOf(before) === movesOf(after)) return null;
  // Holding is worth nothing against itself.
  const from: Omit<Suggested, "steps"> = before ?? { netGames: 0, netPoints: 0, addsUsed: 0 }, even = (value: number) => Math.abs(value) <= START_TOLERANCE ? 0 : value;
  const part = (plan: Omit<Suggested, "steps">) => plan.starts ?? { skaterGames: plan.netGames, goalieStarts: 0, unknownPlayerIds: [] as string[] }, goalieStarts = even(part(after).goalieStarts - part(from).goalieStarts), skaterGames = part(after).skaterGames - part(from).skaterGames;
  const unknownPlayerIds = unknownBetween(part(after).unknownPlayerIds, part(from).unknownPlayerIds);
  const points = from.netPoints == null || after.netPoints == null ? null : after.netPoints - from.netPoints;
  const offer: PlanOffer = { games: skaterGames + goalieStarts, points: points !== null && Math.abs(points) < 1e-9 ? 0 : points, adds: after.addsUsed - from.addsUsed,
    ...(goalieStarts || unknownPlayerIds.length ? { starts: { skaterGames, goalieStarts, unknownPlayerIds } } : {}), ...(points !== null && (before?.facts?.conditional || after.facts?.conditional) ? { conditional: true as const } : {}) };
  return offer.games === 0 && !offer.starts && !offer.points && offer.adds >= 0 ? null : offer;
}
/** Whether `a`'s suggested plan is worth more than `b`'s on the goal; a missing plan is holding. Starts go by what each plan
 * surely gains first, as in the plan, Best Fit and Today (TJ #434, Astra D13). Ahead of both, a plan
 * that reaches a goalie minimum the manager covers leads one that misses it, or a held roster that does (TJ #542). */
export const leadsBy = (a: PlanningResult, b: PlanningResult) => {
  const [mine, other] = [a, b].map(result => result.streaming?.chains[0]), minimum = a.streaming?.goalieMinimum;
  const reaches = (plan: StreamingChain | undefined) => !!plan && !plan.evaluation.goalie.risk;
  if (minimum?.cover && (mine && other || !minimum.met) && reaches(mine) !== reaches(other)) return reaches(mine);
  const worth = (result: PlanningResult) => { const plan = result.streaming?.chains[0] as (StreamingChain & StreamingChainDetail) | undefined; return { points: plan ? plan.netPoints ?? -Infinity : 0, starts: plan ? plan.starts ?? plan.netGames : 0 }; };
  const [left, right] = [worth(a), worth(b)], points = left.points === right.points ? 0 : left.points > right.points ? 1 : -1, starts = -byProvenStarts(left.starts, right.starts);
  return (a.baseline.objective === "outcome" ? points || starts : starts || points) > 0;
};
