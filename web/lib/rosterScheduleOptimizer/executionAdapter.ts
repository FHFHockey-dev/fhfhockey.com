import { currentRsoUsePolicy, resolveRsoTargetUse } from "../player-forecasts/rsoUsePolicy";
import { resolvePlanningContributions } from "../player-forecasts/planningContributions";
import { candidatePlanMetrics, type CandidatePlanOptions } from "./candidatePlanMetrics";
import { forecastAllows, planRoster, sanitizeForecastInputs, withPreparedEvaluations } from "./planning";
import { capacityPlanningSnapshot, currentPlanningTime, currentPrivatePlanningDeadline, forecastInputExpiry, planningMonotonicNow, withCurrentPlanningRead, type CurrentPlanningOptions, type CurrentPlanningReadSession } from "./currentPlanningRead";
import { healthyReserves } from "./healthyReserves";
import { todayRankings, type TodayRankings } from "./todayMoves";
import type { StreamingChainDetail, StreamingPlanWithAlternatives } from "./streamingChain";
import { byProvenStarts } from "./startCounts";
import { planningDay, planningDayEnd } from "./planningDates";
import type { PlanIntent, PlanningData, PlanningResult, PlanningSnapshot } from "./planningTypes";
import { PLAN_SEARCH_DELIVERY_MS, PLAN_SEARCH_LIMIT_MS } from "./planSearch";
import { cachedYahooPlayer, yahooEligibilityCycle } from "./yahooEligibility";

/** The part of the time left that comparing plans may use; the rest is Best Fit's. */
const PLAN_SHARE = .7;
/** The least the first stage may use, so the 15-second stop never costs the manager the first plan. */
const FIRST_ANSWER_MS = 3_000;

export type PlanBoundary = "lock" | "day";
/** When a plan made at the snapshot's as-of stops being usable, whatever evidence it has (TJ #309): the next puck drop,
 * lineup lock or add-period change, or 3:00 a.m. New York time, when RSO's day (and on Monday its week) turns. It ends a
 * minute early, because the planner times a move due now a minute before the same boundary (latestEquivalentActionAt). */
export function planBoundaryAfter(snapshot: PlanningSnapshot): { at: number; kind: PlanBoundary } | null {
  const asOf = Date.parse(snapshot.context.asOf);
  if (!Number.isFinite(asOf)) return null;
  const { startDate, endDate } = snapshot.context, { periods, lineupPeriods } = snapshot.rules;
  const locks = [...snapshot.games.filter(game => game.status === "scheduled" && game.date >= startDate && game.date <= endDate).map(game => game.startsAt ?? ""),
    ...periods.flatMap(period => [period.start, period.end]), ...(lineupPeriods ?? []).flatMap(period => [period.start, period.end, period.lockAt ?? ""])]
    .map(value => Date.parse(value)).filter(value => value > asOf);
  const day = Date.parse(planningDayEnd(planningDay(snapshot.context.asOf))), lock = Math.min(...locks);
  const at = Math.min(day, lock);
  return { at: at - 60_000 > asOf ? at - 60_000 : at, kind: lock < day ? "lock" : "day" };
}

/** How a staged run reports: `first` is Hold and the best one-spot plan, `plan` the full comparison of plans, `done` adds Best Fit. */
export type PlanningStage = "first" | "plan" | "done";
export type PlanningProgress = {
  /** When the plan was asked for, on `planningMonotonicNow`: the time limit counts from here, reads included. */
  startedAt: number;
  /** Best Fit alone, beside a plan another run is searching for: no plan search, no Today. */
  fitOnly?: boolean;
  /** Receives each earlier stage. Without it the run is one stage, still within the limit. */
  onStage?: (execution: RosterPlanningExecution) => void };
export type RosterPlanningExecution = {
  result: PlanningResult;
  /** Undefined until Best Fit has been compared. */
  metrics: ReturnType<typeof candidatePlanMetrics> | undefined;
  /** Today's moves and the next day's (blueprint D2, D3); undefined until ranked. */
  today: TodayRankings | undefined;
  displaySnapshot: PlanningSnapshot; healthyReserves: ReturnType<typeof healthyReserves>;
  stage: PlanningStage;
  /** The time limit ended the search. */
  stopped: boolean;
  data: PlanningData | null; readError: string | null; readExpired: boolean; privateLapsesFirst: boolean;
  /** What ends this plan first: a lock, RSO's day turn, or (null) its evidence. */
  boundary: PlanBoundary | null; expiresAt: number | null; expiresAtMonotonic: number | null;
};

/** One current read feeds the plan, bounded candidate search and display view. With `progress.onStage`, each stage is its
 * own synchronous pass over the same admitted read (its projections are authorized only inside a pass), and the pauses
 * between passes let the worker hear a cancellation. */
export async function executeRosterPlanning(snapshot: PlanningSnapshot, intent: PlanIntent,
  options: CurrentPlanningOptions = {}, candidateOptions: CandidatePlanOptions = {}, signal = new AbortController().signal,
  privatePort?: MessagePort, session?: CurrentPlanningReadSession, progress?: PlanningProgress): Promise<RosterPlanningExecution> {
  const run = (stage: PlanningStage, before?: RosterPlanningExecution) => withCurrentPlanningRead(snapshot, options, currentRsoUsePolicy().revision, signal,
    planningRun(intent, options, candidateOptions, session, { stage, before, startedAt: progress?.startedAt, fitOnly: progress?.fitOnly }), privatePort, session);
  // Only a session keeps its read for a second pass.
  if (!progress?.onStage || !session || progress.fitOnly) return run("done");
  const first = await run("first");
  // Evidence that lapsed was answered whole, without projections.
  if (first.readExpired) return first;
  progress.onStage(first);
  await nextTask();
  const plan = await run("plan", first);
  if (plan.readExpired || plan.stage === "done") return plan;
  progress.onStage(plan);
  await nextTask();
  return run("done", plan);
}
/** Whether `a`'s suggested plan is worth more than `b`'s on the goal; a missing plan is holding. Starts go by what each plan
 * surely gains first, as in the plan, Best Fit and Today (TJ #434, Astra D13). */
const leadsBy = (a: PlanningResult, b: PlanningResult) => {
  const worth = (result: PlanningResult) => { const plan = result.streaming?.chains[0] as StreamingChainDetail | undefined; return { points: plan ? plan.netPoints ?? -Infinity : 0, starts: plan ? plan.starts ?? plan.netGames : 0 }; };
  const [left, right] = [worth(a), worth(b)], points = left.points === right.points ? 0 : left.points > right.points ? 1 : -1, starts = -byProvenStarts(left.starts, right.starts);
  return (a.baseline.objective === "outcome" ? points || starts : starts || points) > 0;
};
const nextTask = () => new Promise<void>(resolve => { setTimeout(resolve); });

function planningRun(intent: PlanIntent, options: CurrentPlanningOptions, candidateOptions: CandidatePlanOptions, session: CurrentPlanningReadSession | undefined,
  search: { stage: PlanningStage; before?: RosterPlanningExecution; startedAt?: number; fitOnly?: boolean }) {
  /** Search time left; Infinity when nobody is waiting on a limit. */
  const timeLeft = () => search.startedAt === undefined ? Infinity
    : Math.max(0, PLAN_SEARCH_LIMIT_MS - PLAN_SEARCH_DELIVERY_MS - (planningMonotonicNow() - search.startedAt));
  return (input: PlanningSnapshot, data: PlanningData | null, readError: string | null, readExpired: boolean): RosterPlanningExecution => {
    let stage = search.stage, stopped = false;
    // A later stage builds on the one before only while the read behind both is the same.
    let before = search.before && search.before.data === data && search.before.readError === readError && !readExpired ? search.before : undefined;
    const policy = currentRsoUsePolicy(), startedAt = new Date(currentPlanningTime()), startedAtIso = startedAt.toISOString();
    const { seasonId, provider } = input.context;
    const suppliedReceipt = options.yahooEligibility;
    const receipt = options.publicContext && provider === "yahoo" && suppliedReceipt?.source === "yahoo_players"
      && suppliedReceipt.scope === "Yahoo default positions" && suppliedReceipt.seasonId === seasonId
      && suppliedReceipt.expiresAt === yahooEligibilityCycle(startedAt).expiresAt ? suppliedReceipt : null;
    const players = receipt && data ? input.players.map(player => cachedYahooPlayer(player, receipt, seasonId, startedAt)) : input.players;
    const eligibilityDeadline = receipt && players.some((player, index) => player !== input.players[index]) ? Date.parse(receipt.expiresAt) : null;
    const roster = input.evidence.roster;
    const evidence = receipt?.limitations.length && roster ? { ...input.evidence, roster: { ...roster,
      limitations: [...roster.limitations, ...receipt.limitations] } } : input.evidence;
    const reviewIds = new Set(input.forecasts.flatMap(row => Object.values(row.rsoTargetBindings ?? {})
      .map(binding => resolveRsoTargetUse(binding, startedAtIso, policy).reviewId)).filter(Boolean));
    // Capture applicable deadlines before computation. An expired deadline must
    // invalidate the result, not disappear from a future-only list afterward.
    const publicDeadlines = [eligibilityDeadline, forecastInputExpiry(input), ...policy.reviews.filter(review => reviewIds.has(review.id))
      .map(review => Date.parse(review.expiresAt))].filter((value): value is number => value !== null && Number.isFinite(value));
    const privateDeadline = currentPrivatePlanningDeadline();
    const deadlines = privateDeadline === null || !Number.isFinite(privateDeadline) ? publicDeadlines : [...publicDeadlines, privateDeadline];
    const deadline = deadlines.length ? Math.min(...deadlines) : null;
    // Record when the Yahoo confirmation is the earliest evidence deadline.
    const privateLapsesFirst = deadline !== null && deadline === privateDeadline && !publicDeadlines.some(value => value <= deadline);
    // A what-if over an entered schedule isn't tied to the clock; every other plan ends at the next lock or day turn.
    const boundary = options.manualScheduleOnly ? null : planBoundaryAfter(input);
    const planOf = (current: PlanningSnapshot): PlanningResult => {
      if (before && search.stage === "done") return before.result;
      // Data that arrives late still gets its first legal plan: that stage always has a moment, whatever the clock says.
      const left = stage === "first" ? Math.max(FIRST_ANSWER_MS, timeLeft()) : timeLeft();
      if (before && left < 1) { stopped = true; return before.result; }
      const result = planRoster(current, intent, { firstAnswer: stage === "first" || search.fitOnly, ...(left === Infinity ? {} : { timeBudgetMs: left * PLAN_SHARE }) });
      if (!(result.streaming as StreamingPlanWithAlternatives | undefined)?.stopped) return result;
      stopped = true;
      // Cut short, the full comparison may not have got back to what the first stage already found.
      return before && leadsBy(before.result, result) ? before.result : result;
    };
    // Ranked with the full comparison, so it is ready before Best Fit and shares the no-move plan.
    const todayOf = (current: PlanningSnapshot, result: PlanningResult) => {
      if (stage === "first" || search.fitOnly) return undefined;
      if (before?.today) return before.today;
      const left = timeLeft();
      if (left < 1) { stopped = true; return undefined; }
      const today = todayRankings(current, intent, result, left === Infinity ? undefined : Date.now() + left);
      stopped ||= timeLeft() < 1;
      return today;
    };
    const metricsOf = (current: PlanningSnapshot) => {
      if (stage !== "done") return undefined;
      const left = timeLeft();
      if (left < 1) { stopped = true; return undefined; }
      const metrics = candidatePlanMetrics(current, intent, left === Infinity ? candidateOptions : { ...candidateOptions, deadline: Date.now() + left });
      stopped ||= timeLeft() < 1;
      return metrics;
    };
    const evaluate = (current: PlanningSnapshot) => withPreparedEvaluations(() => {
      if (before) { const result = planOf(current); return { result, today: todayOf(current, result), metrics: metricsOf(current), displaySnapshot: before.displaySnapshot, healthyReserves: before.healthyReserves }; }
      const resolved = resolvePlanningContributions(sanitizeForecastInputs(current), { consumer: "rso", usePolicy: policy });
      const displaySnapshot = { ...resolved, forecasts: resolved.forecasts.map(row => {
        const numeric = Object.keys(row.stats).some(key => ["assignment", "totals", "comparison"]
          .some(use => forecastAllows(row, key, use as "assignment" | "totals" | "comparison")));
        const independentStart = row.startParticipation?.model && row.startParticipation.allowedUses
          && Object.values(row.startParticipation.allowedUses).some(Boolean);
        return { ...row, stats: Object.fromEntries(Object.entries(row.stats).map(([key, value]) =>
          [key, forecastAllows(row, key, "totals") ? value : null])),
        ...(!numeric && !independentStart ? { startProbability: null, appearanceProbability: null,
          confirmedStart: false, startParticipation: undefined } : {}) };
      }) };
      const result = planOf(current);
      return { result, today: todayOf(current, result), metrics: metricsOf(current), displaySnapshot,
        healthyReserves: healthyReserves(current, intent) };
    });
    let evaluated = evaluate({ ...input, players, evidence });
    const publishedMonotonic = planningMonotonicNow(), publishedServer = currentPlanningTime();
    let remaining = deadline === null ? null : deadline - publishedServer;
    if (remaining !== null && remaining <= 0) {
      readExpired = Boolean(session);
      // Nothing priced from the lapsed evidence may stay, so every part is answered again without it.
      stage = "done"; before = undefined;
      evaluated = evaluate(capacityPlanningSnapshot(input)); remaining = null;
    }
    // Past evidence withdraws numbers above. A passed boundary withdraws none: the plan arrives (or becomes) out of date,
    // so the page keeps showing it, marked, and refuses to use it.
    const untilBoundary = boundary && !readExpired ? boundary.at - publishedServer : null;
    const boundaryFirst = untilBoundary !== null && (remaining === null || untilBoundary < remaining);
    if (boundaryFirst) remaining = untilBoundary;
    return { ...evaluated, stage, stopped: stopped || !!search.before?.stopped, data: readExpired ? null : data, readError, readExpired, privateLapsesFirst: remaining !== null && !boundaryFirst && privateLapsesFirst,
      boundary: boundaryFirst ? boundary!.kind : null,
      expiresAt: remaining === null ? null : Date.now() + remaining,
      expiresAtMonotonic: remaining === null ? null : publishedMonotonic + remaining };
  };
}
