import { currentRsoUsePolicy, resolveRsoTargetUse } from "../player-forecasts/rsoUsePolicy";
import { resolvePlanningContributions } from "../player-forecasts/planningContributions";
import { candidatePlanMetrics, type CandidatePlanOptions } from "./candidatePlanMetrics";
import { forecastAllows, planRoster, sanitizeForecastInputs, withPreparedEvaluations } from "./planning";
import { capacityPlanningSnapshot, currentPlanningTime, currentPrivatePlanningDeadline, forecastInputExpiry, planningMonotonicNow, withCurrentPlanningRead, type CurrentPlanningOptions, type CurrentPlanningReadSession } from "./currentPlanningRead";
import { healthyReserves } from "./healthyReserves";
import { planningDay, planningDayEnd } from "./planningDates";
import type { PlanIntent, PlanningSnapshot } from "./planningTypes";
import { cachedYahooPlayer, yahooEligibilityCycle } from "./yahooEligibility";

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

/** One current read feeds the plan, bounded candidate search and display view. */
export async function executeRosterPlanning(snapshot: PlanningSnapshot, intent: PlanIntent,
  options: CurrentPlanningOptions = {}, candidateOptions: CandidatePlanOptions = {}, signal = new AbortController().signal,
  privatePort?: MessagePort, session?: CurrentPlanningReadSession) {
  return withCurrentPlanningRead(snapshot, options, currentRsoUsePolicy().revision, signal, (input, data, readError, readExpired) => {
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
    const evaluate = (current: PlanningSnapshot) => withPreparedEvaluations(() => {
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
      return { result: planRoster(current, intent), metrics: candidatePlanMetrics(current, intent, candidateOptions), displaySnapshot,
        healthyReserves: healthyReserves(current, intent) };
    });
    let evaluated = evaluate({ ...input, players, evidence });
    const publishedMonotonic = planningMonotonicNow(), publishedServer = currentPlanningTime();
    let remaining = deadline === null ? null : deadline - publishedServer;
    if (remaining !== null && remaining <= 0) {
      readExpired = Boolean(session);
      evaluated = evaluate(capacityPlanningSnapshot(input)); remaining = null;
    }
    // Past evidence withdraws numbers above. A passed boundary withdraws none: the plan arrives (or becomes) out of date,
    // so the page keeps showing it, marked, and refuses to use it.
    const untilBoundary = boundary && !readExpired ? boundary.at - publishedServer : null;
    const boundaryFirst = untilBoundary !== null && (remaining === null || untilBoundary < remaining);
    if (boundaryFirst) remaining = untilBoundary;
    return { ...evaluated, data: readExpired ? null : data, readError, readExpired, privateLapsesFirst: remaining !== null && !boundaryFirst && privateLapsesFirst,
      /** What ends this plan first: a lock, RSO's day turn, or (null) its evidence. */
      boundary: boundaryFirst ? boundary!.kind : null,
      expiresAt: remaining === null ? null : Date.now() + remaining,
      expiresAtMonotonic: remaining === null ? null : publishedMonotonic + remaining };
  }, privatePort, session);
}
export type RosterPlanningExecution = Awaited<ReturnType<typeof executeRosterPlanning>>;
