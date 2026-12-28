import type { PlanIntent, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import type { StreamingChainDetail } from "lib/rosterScheduleOptimizer/streamingChain";
import { useRosterPlanning, type RosterPlanningOptions } from "./useRosterPlanning";

/** Best Fit and Today beside the page's own plan: the same current-read generation and the same calculation. Players the
 * manager asked to compare are a second, bounded one that repeats neither the plan search nor Today. */
export function useCandidateMetrics(snapshot: PlanningSnapshot | null, intent: PlanIntent, requestedPlayerIds: string[] = [],
  options: RosterPlanningOptions = {}) {
  const page = useRosterPlanning(snapshot, intent, options);
  const asked = requestedPlayerIds.length > 0, extra = useRosterPlanning(asked ? snapshot : null, intent, options, requestedPlayerIds);
  const { metrics, error, loading, retained, expired, isExpired, metricsPending } = asked ? extra : page, plan = page.result?.streaming?.chains[0];
  return { metrics: metrics ?? expired?.metrics, weekPlan: plan?.steps, weekGain: plan && { games: plan.netGames, points: plan.netPoints, starts: (plan as StreamingChainDetail).starts, ...((plan as StreamingChainDetail).facts?.conditional ? { conditional: true as const } : {}) }, error: error ?? undefined,
    /** Undefined until ranked, or when the search ran out of time first. */
    today: page.today ?? page.expired?.today, todayLoading: page.loading || !page.today && page.metricsPending && !page.expired,
    // The plan can arrive before the free agents have been compared.
    loading: loading || metricsPending && !expired,
    /** The search ended early, at 15 seconds or by a fault, before any swap was compared. */
    notCompared: !metrics && !expired && (page.search?.state === "stopped" || page.search?.state === "failed") && Boolean(page.result), retained, expired: Boolean(expired), isExpired };
}
