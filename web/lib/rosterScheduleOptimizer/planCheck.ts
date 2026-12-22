import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { withCurrentPlanningRead, type CurrentPlanningOptions, type CurrentPlanningReadSession } from "./currentPlanningRead";
import { checkPlanSteps, evaluatePlan, type PlanCheck } from "./planning";
import type { PlanIntent, PlanningObjective, PlanningSnapshot, PlanStep } from "./planningTypes";

export type PlanCheckRequest = { steps: PlanStep[]; objective: PlanningObjective };
/** Checks an edited plan inside the read the suggested plan was computed from (TJ #308): only that read can price a
 * projection, so a check outside it would call every total unknown. Null, never a pass, when that read is unavailable
 * or expired, or when cached default positions fed the plan (a retained roster: the adapter applies those, not this). */
export function executePlanCheck(snapshot: PlanningSnapshot, intent: PlanIntent, options: CurrentPlanningOptions,
  { steps, objective }: PlanCheckRequest, signal: AbortSignal, session: CurrentPlanningReadSession): Promise<PlanCheck | null> {
  return withCurrentPlanningRead(snapshot, options, currentRsoUsePolicy().revision, signal, (input, _data, readError, readExpired) =>
    readError || readExpired || options.publicContext && options.yahooEligibility ? null
      : checkPlanSteps(input, intent, evaluatePlan(input, intent, objective, [], false), steps), undefined, session);
}
