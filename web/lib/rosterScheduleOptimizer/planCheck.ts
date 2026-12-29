import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { withCurrentPlanningRead, type CurrentPlanningOptions, type CurrentPlanningReadSession } from "./currentPlanningRead";
import { rankingSnapshot } from "./candidatePlanMetrics";
import { nextAfter, type PreviewAsk } from "./movePreview";
import type { NextDrop } from "./nextDrop";
import { checkPlanSteps, evaluatePlan, type PlanCheck } from "./planning";
import type { PlanIntent, PlanningObjective, PlanningSnapshot, PlanStep } from "./planningTypes";

export type PlanCheckRequest = { steps: PlanStep[]; objective: PlanningObjective; /** A previewed move: also say who would be dropped next. */ preview?: PreviewAsk };
export type MoveCheck = PlanCheck & { /** Only for a previewed move that can be made. */ next?: NextDrop };
/** Checks an edited plan inside the read the suggested plan was computed from (TJ #308): only that read can price a
 * projection, so a check outside it would call every total unknown. Null, never a pass, when that read is unavailable
 * or expired, or when cached default positions fed the plan (a retained roster: the adapter applies those, not this). */
export function executePlanCheck(snapshot: PlanningSnapshot, intent: PlanIntent, options: CurrentPlanningOptions,
  { steps, objective, preview }: PlanCheckRequest, signal: AbortSignal, session: CurrentPlanningReadSession): Promise<MoveCheck | null> {
  return withCurrentPlanningRead(snapshot, options, currentRsoUsePolicy().revision, signal, (input, _data, readError, readExpired) => {
    if (readError || readExpired || options.publicContext && options.yahooEligibility) return null;
    // A preview stands on what Best Fit ranks by: where the add periods aren't known, one with an unknown allowance.
    const league = preview ? rankingSnapshot(input) : input, check = checkPlanSteps(league, intent, evaluatePlan(league, intent, objective, [], false), steps, Boolean(preview));
    return preview && check.facts ? { ...check, next: nextAfter(league, intent, objective, steps, preview, input.rules) } : check;
  }, undefined, session);
}
