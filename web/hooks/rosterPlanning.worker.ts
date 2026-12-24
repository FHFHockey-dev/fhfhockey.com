import { executeRosterPlanning, type RosterPlanningExecution } from "lib/rosterScheduleOptimizer/executionAdapter";
import { createCurrentPlanningReadSession, planningMonotonicNow, type CurrentPlanningOptions } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import { PLAN_SEARCH_FAILED } from "lib/rosterScheduleOptimizer/planSearch";
import type { CandidatePlanOptions } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import { executePlanCheck, type PlanCheckRequest } from "lib/rosterScheduleOptimizer/planCheck";
import type { PlanIntent, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";

type WorkerRequest = { snapshot: PlanningSnapshot; intent: PlanIntent; options?: CurrentPlanningOptions;
  candidateOptions?: CandidatePlanOptions; requestId?: number; planCheck?: PlanCheckRequest;
  /** Search time already used when this was sent. */
  spentMs?: number; fitOnly?: boolean };
const session = createCurrentPlanningReadSession();
const running = new Map<number, AbortController>();
let previousData: RosterPlanningExecution["data"] = null;
/** Large parts a later stage of the same job usually repeats; the page keeps its copy instead of receiving them again. */
const REPEATED = ["result", "today", "displaySnapshot", "healthyReserves"] as const;
export type RepeatedPart = typeof REPEATED[number];

export async function runWorkerRequest(event: MessageEvent<WorkerRequest>) {
  const { snapshot, intent, options, candidateOptions, requestId, planCheck, spentMs, fitOnly } = event.data;
  const startedAt = spentMs === undefined ? undefined : planningMonotonicNow() - spentMs;
  const controller = new AbortController(), reuse = requestId !== undefined;
  if (reuse) running.set(requestId, controller);
  try {
    // An edited plan is checked in this worker's own read; it never replaces the plan or its data.
    if (planCheck && reuse) {
      const check = await executePlanCheck(snapshot, intent, options ?? {}, planCheck, controller.signal, session);
      if (!controller.signal.aborted) self.postMessage({ requestId, check });
      return;
    }
    let sent: RosterPlanningExecution | null = null;
    const post = (execution: RosterPlanningExecution, partial: boolean) => {
      if (controller.signal.aborted) return;
      if (!reuse) { self.postMessage(execution); return; }
      const reuseData = Boolean(execution.data && execution.data === previousData), repeats = REPEATED.filter(part => sent && sent[part] === execution[part]);
      self.postMessage({ ...execution, ...Object.fromEntries(repeats.map(part => [part, null])), requestId, reuseData, data: reuseData ? null : execution.data,
        ...(partial ? { partial } : {}), ...(repeats.length ? { repeats } : {}) });
      if (execution.data) previousData = execution.data;
      sent = execution;
    };
    post(await executeRosterPlanning(snapshot, intent, options, candidateOptions, controller.signal, event.ports?.[0], reuse ? session : undefined,
      startedAt === undefined ? undefined : { startedAt, fitOnly, ...(reuse ? { onStage: execution => post(execution, true) } : {}) }), false);
  } catch (error) {
    // A failed read is part of the answer, so whatever lands here is a fault in the search.
    if (process.env.NODE_ENV === "development") console.error("[rso] plan search failed", error);
    if (!controller.signal.aborted) self.postMessage({ requestId, error: PLAN_SEARCH_FAILED });
  } finally {
    if (reuse) running.delete(requestId);
  }
}
self.onmessage = (event: MessageEvent<WorkerRequest | { cancelId: number }>) => {
  if (!("cancelId" in event.data)) return runWorkerRequest(event as MessageEvent<WorkerRequest>);
  const requestId = event.data.cancelId, controller = running.get(requestId);
  if (controller) { controller.abort(); self.postMessage({ requestId, cancelled: true }); }
};
