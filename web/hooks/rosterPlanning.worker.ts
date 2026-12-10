import { executeRosterPlanning } from "lib/rosterScheduleOptimizer/executionAdapter";
import { createCurrentPlanningReadSession, type CurrentPlanningOptions } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import type { CandidatePlanOptions } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import type { PlanIntent, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";

type WorkerRequest = { snapshot: PlanningSnapshot; intent: PlanIntent; options?: CurrentPlanningOptions;
  candidateOptions?: CandidatePlanOptions; requestId?: number };
const session = createCurrentPlanningReadSession();
const running = new Map<number, AbortController>();
let previousData: Awaited<ReturnType<typeof executeRosterPlanning>>["data"] = null;

export async function runWorkerRequest(event: MessageEvent<WorkerRequest>) {
  const { snapshot, intent, options, candidateOptions, requestId } = event.data;
  const controller = new AbortController(), reuse = requestId !== undefined;
  if (reuse) running.set(requestId, controller);
  try {
    const execution = await executeRosterPlanning(snapshot, intent, options, candidateOptions, controller.signal, event.ports?.[0], reuse ? session : undefined);
    if (!controller.signal.aborted) {
      const reuseData = Boolean(reuse && execution.data && execution.data === previousData);
      self.postMessage(reuse ? { ...execution, requestId, reuseData, data: reuseData ? null : execution.data } : execution);
      if (reuse && execution.data) previousData = execution.data;
    }
  } catch (error) {
    if (!controller.signal.aborted) self.postMessage({ requestId, error: error instanceof Error ? error.message : "Planning failed." });
  } finally {
    if (reuse) running.delete(requestId);
  }
}
self.onmessage = (event: MessageEvent<WorkerRequest | { cancelId: number }>) => {
  if (!("cancelId" in event.data)) return runWorkerRequest(event as MessageEvent<WorkerRequest>);
  const requestId = event.data.cancelId, controller = running.get(requestId);
  if (controller) { controller.abort(); self.postMessage({ requestId, cancelled: true }); }
};
