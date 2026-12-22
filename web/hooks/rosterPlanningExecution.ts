import { capacityPlanningSnapshot, createCurrentPlanningReadSession, type CurrentPlanningOptions } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import type { RosterPlanningExecution } from "lib/rosterScheduleOptimizer/executionAdapter";
import type { PlanCheckRequest } from "lib/rosterScheduleOptimizer/planCheck";
import type { PlanCheck } from "lib/rosterScheduleOptimizer/planning";
import type { PlanIntent, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { yahooPlanningReadBroker } from "./yahooPlanningReadBroker";

declare const __webpack_require__: unknown;
declare let __webpack_base_uri__: string | undefined;

function createPlanningWorker() {
  // The first page in a client navigation may load a runtime without a worker base URI.
  if (typeof __webpack_require__ === "function" && typeof document !== "undefined") {
    __webpack_base_uri__ ??= document.baseURI;
  }
  return new Worker(new URL("./rosterPlanning.worker.ts", import.meta.url));
}

/** The verdict on an edited plan, from the same snapshot, intent and read as the plan it edits; null when it can't be given. */
export type RosterPlanCheck = (request: PlanCheckRequest) => Promise<PlanCheck | null>;
type Execution = { promise: Promise<RosterPlanningExecution>; users: number; cancel: () => void; check?: RosterPlanCheck };
type JobResult = RosterPlanningExecution & { check?: PlanCheck | null };
const obsolete = () => new DOMException("Obsolete planning generation", "AbortError");
const generations = new WeakMap<PlanningSnapshot, Map<string, Execution>>();

/** Gives the mounted workspace one realm-local reader and independent, cancellable computations. */
export function createRosterPlanningSession() {
  const entries = new WeakMap<PlanningSnapshot, Map<string, Execution>>();
  const scope = new AbortController();
  const localRead = createCurrentPlanningReadSession();
  let worker: Worker | null = null, broker: ReturnType<typeof yahooPlanningReadBroker> | null = null;
  let owners = 0, nextJob = 0, readStarted = false;
  let activeJob: number | null = null, previousData: RosterPlanningExecution["data"] = null;
  const waiting = new Map<number, (worker: Worker) => void>();
  const jobs = new Map<number, (execution?: JobResult, error?: Error) => void>();
  const postNext = () => queueMicrotask(() => {
    if (!worker || activeJob !== null || !waiting.size) return;
    const [id, post] = waiting.entries().next().value!;
    waiting.delete(id); activeJob = id; post(worker);
  });
  const workerFailure = () => new Error("Planning worker could not complete. Retry after reviewing the inputs.");
  scope.signal.addEventListener("abort", () => {
    worker?.terminate(); worker = null;
    broker?.close(); broker = null;
    localRead.close();
    waiting.clear(); previousData = null;
    for (const finish of jobs.values()) finish(undefined, workerFailure());
  }, { once: true });

  const run = async (snapshot: PlanningSnapshot, intent: PlanIntent, options: CurrentPlanningOptions, ids: string[], signal: AbortSignal, planCheck?: PlanCheckRequest): Promise<JobResult> => {
    if (scope.signal.aborted || signal.aborted) throw new DOMException("Obsolete planning generation", "AbortError");
    const requestId = ++nextJob;
    const openRead = () => {
      if (readStarted) return undefined;
      readStarted = true;
      if (snapshot.context?.provider === "yahoo" && options.yahooPrincipalId && options.allowRead !== false)
        broker = yahooPlanningReadBroker(snapshot.context, options.yahooPrincipalId, scope);
      return broker?.port;
    };
    const candidateOptions = { requestedPlayerIds: ids };
    if (typeof Worker === "undefined" && planCheck) {
      const { executePlanCheck } = await import("lib/rosterScheduleOptimizer/planCheck");
      return { check: await executePlanCheck(snapshot, intent, options, planCheck, signal, localRead) } as JobResult;
    }
    if (typeof Worker === "undefined") {
      const { executeRosterPlanning } = await import("lib/rosterScheduleOptimizer/executionAdapter");
      if (scope.signal.aborted || signal.aborted) throw new DOMException("Obsolete planning generation", "AbortError");
      return executeRosterPlanning(snapshot, intent, options, candidateOptions, signal, openRead(), localRead);
    }
    if (!worker) {
      worker = createPlanningWorker();
      worker.onmessage = (event: MessageEvent<JobResult & { requestId: number; reuseData?: boolean; cancelled?: boolean; error?: string }>) => {
        const { requestId, error, cancelled, reuseData, ...execution } = event.data;
        if (activeJob !== requestId) return;
        activeJob = null;
        if (execution.data) previousData = execution.data;
        if (!cancelled) jobs.get(requestId)?.(error ? undefined : { ...execution, data: reuseData ? previousData : execution.data }, error ? new Error(error) : undefined);
        postNext();
      };
      worker.onerror = () => scope.abort();
    }
    return new Promise<JobResult>((resolve, reject) => {
      const finish = (execution?: JobResult, error?: Error) => {
        signal.removeEventListener("abort", cancel);
        jobs.delete(requestId);
        if (execution) resolve(execution); else reject(error ?? workerFailure());
      };
      const cancel = () => {
        waiting.delete(requestId);
        if (activeJob === requestId) worker?.postMessage({ cancelId: requestId });
        finish(undefined, new DOMException("Obsolete planning generation", "AbortError"));
      };
      jobs.set(requestId, finish);
      signal.addEventListener("abort", cancel, { once: true });
      const request = { snapshot, intent, options, candidateOptions, requestId, ...(planCheck ? { planCheck } : {}) };
      waiting.set(requestId, worker => {
        try { const port = openRead(); if (port) worker.postMessage(request, [port]); else worker.postMessage(request); }
        catch (error) {
          activeJob = null; finish(undefined, error instanceof Error ? error : workerFailure()); postNext();
        }
      });
      postNext();
    });
  };

  return { entries, run,
    retain: () => { owners++; },
    release: () => { owners--; queueMicrotask(() => { if (owners === 0) scope.abort(); }); },
  };
}
export type RosterPlanningSession = ReturnType<typeof createRosterPlanningSession>;

/** Both hooks share one worker/read for identical current input generations.
 * No response or authority is accepted from snapshots or worker request options. */
export function requestRosterPlanning(snapshot: PlanningSnapshot, intent: PlanIntent,
  options: CurrentPlanningOptions, requestedPlayerIds: string[] = [], previousView?: PlanningSnapshot, session?: RosterPlanningSession) {
  const ids = [...new Set(requestedPlayerIds)].sort();
  const key = JSON.stringify([intent, options, ids]);
  const scope = session?.entries ?? generations;
  const entries = scope.get(snapshot) ?? new Map<string, Execution>();
  scope.set(snapshot, entries);
  let execution = entries.get(key);
  if (!execution) {
    const sameRange = previousView && (["seasonId", "startDate", "endDate", "timeZone", "provider", "leagueId", "teamId"] as const)
      .every(field => previousView.context[field] === snapshot.context[field]);
    // Retain schedule capacity across a failed subsequent read. This carries no
    // forecast authority; the adapter replaces/clears the whole numeric graph.
    // Capture the inputs once, on entry, including nested rows: later in-place edits to the caller's objects never
    // reach this run or its delivered view. The run stays bound to the caller's snapshot (its input revision).
    const input = structuredClone(options.publicContext && sameRange ? { ...snapshot,
      players: [...new Map([...previousView!.players, ...snapshot.players].map(row => [row.id, row])).values()],
      games: previousView!.games, evidence: { ...previousView!.evidence, ...snapshot.evidence } } : snapshot);
    const controller = new AbortController();
    const broker = !session && input.context?.provider === "yahoo" && options.yahooPrincipalId && options.allowRead !== false
      ? yahooPlanningReadBroker(input.context, options.yahooPrincipalId, controller) : null;
    let worker: Worker | null = null;
    controller.signal.addEventListener("abort", () => { worker?.terminate(); worker = null; }, { once: true });
    // The session's reader provides the entire forecast graph. Repeated jobs send only planning inputs.
    const computed = session?.run(capacityPlanningSnapshot(input), intent, options, ids, controller.signal) ?? new Promise<RosterPlanningExecution>((resolve, reject) => {
      if (typeof Worker !== "undefined") {
        try {
          worker = createPlanningWorker();
          worker.onmessage = (event: MessageEvent<RosterPlanningExecution & { error?: string }>) => {
            worker?.terminate(); worker = null; broker?.close();
            if (!controller.signal.aborted) event.data.error ? reject(new Error(event.data.error)) : resolve(event.data);
          };
          worker.onerror = () => { worker?.terminate(); worker = null; broker?.close(); reject(new Error("Planning worker could not complete. Retry after reviewing the inputs.")); };
          const request = { snapshot: input, intent, options, candidateOptions: { requestedPlayerIds: ids } };
          if (broker) worker.postMessage(request, [broker.port]); else worker.postMessage(request);
        } catch (error) { worker?.terminate(); worker = null; broker?.close(); reject(error); }
      } else {
        import("lib/rosterScheduleOptimizer/executionAdapter").then(({ executeRosterPlanning }) =>
          executeRosterPlanning(input, intent, options, { requestedPlayerIds: ids }, controller.signal, broker?.port))
          .then(resolve, reject).finally(() => broker?.close());
      }
    });
    // A run released while still pending rejects at once, whichever path computes it; a late fallback result is dropped.
    const promise = new Promise<RosterPlanningExecution>((resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(obsolete()), { once: true });
      computed.then(value => controller.signal.aborted ? reject(obsolete()) : resolve(value), reject);
    });
    promise.catch(() => {}); // each consumer handles its own rejection; an unobserved released run is not an error
    execution = { promise, users: 0, cancel: () => { controller.abort(); broker?.close(); worker?.terminate(); worker = null; },
      ...(session ? { check: (request: PlanCheckRequest) => session.run(capacityPlanningSnapshot(input), intent, options, ids, controller.signal, request)
        .then(result => result.check ?? null) } : {}) };
    entries.set(key, execution);
  }
  execution.users++;
  const current = execution;
  let released = false;
  return { promise: current.promise, check: current.check,
    /** False once released: publish a delivery only while its request is still the current one. */
    isCurrent: () => !released,
    release: () => {
    if (released) return; released = true;
    if (--current.users === 0) { current.cancel(); entries.delete(key); }
  } };
}
