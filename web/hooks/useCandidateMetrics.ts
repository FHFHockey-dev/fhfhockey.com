import type { PlanIntent, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { useRosterPlanning, type RosterPlanningOptions } from "./useRosterPlanning";

/** Same current-read generation as the plan; new requested candidates are a new
 * bounded calculation and never reuse a saved forecast graph. */
export function useCandidateMetrics(snapshot: PlanningSnapshot | null, intent: PlanIntent, requestedPlayerIds: string[] = [],
  options: RosterPlanningOptions = {}) {
  const { result, metrics, error, loading, retained, expired, isExpired, metricsPending } = useRosterPlanning(snapshot, intent, options, requestedPlayerIds);
  return { metrics: metrics ?? expired?.metrics, weekPlan: result?.streaming?.chains[0]?.steps, error: error ?? undefined,
    // The plan can arrive before the free agents have been compared.
    loading: loading || metricsPending && !expired, retained, expired: Boolean(expired), isExpired };
}
