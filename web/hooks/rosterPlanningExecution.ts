import { capacityPlanningSnapshot, createCurrentPlanningReadSession, planningMonotonicNow, type CurrentPlanningOptions } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import { leadsBy, PLAN_SEARCH_FAILED, EARLY_PLAN_GRACE_MS, PLAN_SEARCH_LIMIT_MS, planOffer, SEARCH_STOPPED_BEFORE_DATA, type PlanSearch } from "lib/rosterScheduleOptimizer/planSearch";
import type { RosterPlanningExecution } from "lib/rosterScheduleOptimizer/executionAdapter";
import type { PlanCheckRequest } from "lib/rosterScheduleOptimizer/planCheck";
import type { PlanCheck } from "lib/rosterScheduleOptimizer/planning";
import type { PlanIntent, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import type { RepeatedPart } from "./rosterPlanning.worker";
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
/** What the page shows for one request. The suggested plan in `execution` never changes by itself once shown. */
export type PlanDelivery = { execution?: RosterPlanningExecution; error?: string; search: PlanSearch | null;
  /** Best Fit is still being compared. */
  metricsPending: boolean };
type Execution = { promise: Promise<RosterPlanningExecution>; users: number; cancel: () => void; check?: RosterPlanCheck;
  delivery: () => PlanDelivery; listeners: Set<() => void>; takeOffer: () => void; searchAgain: () => void };
type Search = { startedAt?: number; fitOnly?: boolean; onStage?: (execution: RosterPlanningExecution) => void };
type JobResult = RosterPlanningExecution & { check?: PlanCheck | null };
/** Without a worker the search runs in the page: a fault reads the same there, and an abandoned request stays one. */
const searchFault = (error: unknown): never => {
  if (error instanceof DOMException && error.name === "AbortError") throw error;
  if (process.env.NODE_ENV === "development") console.error("[rso] plan search failed", error);
  throw new Error(PLAN_SEARCH_FAILED);
};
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
  // Plan checks don't queue behind a search: the worker answers them between its stages.
  const checks = new Set<number>(), stages = new Map<number, (execution: RosterPlanningExecution) => void>();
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

  /** Loads the planning code once. Done as the page opens, so the first request goes straight to its data read. */
  const startWorker = () => {
    if (worker || scope.signal.aborted) return;
    worker = createPlanningWorker();
    let last: { requestId: number; execution: JobResult } | null = null;
    worker.onmessage = (event: MessageEvent<JobResult & { requestId: number; reuseData?: boolean; repeats?: RepeatedPart[]; partial?: boolean; cancelled?: boolean; error?: string }>) => {
      const { requestId, error, cancelled, reuseData, repeats, partial, ...execution } = event.data;
      const check = checks.has(requestId);
      if (activeJob !== requestId && !check) return;
      if (execution.data) previousData = execution.data;
      const kept = last?.requestId === requestId ? last.execution : null;
      const whole = { ...execution, data: reuseData ? previousData : execution.data, ...(kept ? Object.fromEntries((repeats ?? []).map(part => [part, kept[part]])) : {}) };
      if (partial) { last = { requestId, execution: whole }; stages.get(requestId)?.(whole); return; }
      if (check) checks.delete(requestId); else { activeJob = null; last = null; }
      if (!cancelled) jobs.get(requestId)?.(error ? undefined : whole, error ? new Error(error) : undefined);
      postNext();
    };
    worker.onerror = () => scope.abort();
  };
  const run = async (snapshot: PlanningSnapshot, intent: PlanIntent, options: CurrentPlanningOptions, ids: string[], signal: AbortSignal, planCheck?: PlanCheckRequest, search: Search = {}): Promise<JobResult> => {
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
      return executeRosterPlanning(snapshot, intent, options, candidateOptions, signal, openRead(), localRead,
        search.startedAt === undefined ? undefined : { startedAt: search.startedAt, fitOnly: search.fitOnly }).catch(searchFault);
    }
    startWorker();
    return new Promise<JobResult>((resolve, reject) => {
      const finish = (execution?: JobResult, error?: Error) => {
        signal.removeEventListener("abort", cancel);
        jobs.delete(requestId); stages.delete(requestId);
        if (execution) resolve(execution); else reject(error ?? workerFailure());
      };
      const cancel = () => {
        waiting.delete(requestId);
        if (activeJob === requestId || checks.has(requestId)) worker?.postMessage({ cancelId: requestId });
        finish(undefined, new DOMException("Obsolete planning generation", "AbortError"));
      };
      jobs.set(requestId, finish);
      signal.addEventListener("abort", cancel, { once: true });
      if (search.onStage) stages.set(requestId, search.onStage);
      const request = { snapshot, intent, options, candidateOptions, requestId, ...(planCheck ? { planCheck } : {}) };
      if (planCheck && readStarted && worker) { checks.add(requestId); worker.postMessage(request); return; }
      waiting.set(requestId, worker => {
        try {
          // Time spent so far, not a clock reading: the page's and the worker's clocks need not agree.
          const timed = search.startedAt === undefined ? request : { ...request, spentMs: planningMonotonicNow() - search.startedAt, ...(search.fitOnly ? { fitOnly: true } : {}) };
          const port = openRead(); if (port) worker.postMessage(timed, [port]); else worker.postMessage(timed);
        }
        catch (error) {
          activeJob = null; finish(undefined, error instanceof Error ? error : workerFailure()); postNext();
        }
      });
      postNext();
    });
  };

  return { entries, run,
    retain: () => { owners++; if (typeof Worker !== "undefined") try { startWorker(); } catch { /* The first request reports it. */ } },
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
    const listeners = new Set<() => void>();
    let shown: PlanDelivery = { search: null, metricsPending: true };
    /** The last plan shown for these inputs, for a search that fails before it finds one itself. */
    let lastPlan: PlanDelivery | null = null, better: RosterPlanningExecution | null = null;
    /** The best plan of the search before this one. A search that ends early may not get back to it, so it stays a candidate. */
    let previous: RosterPlanningExecution | null = null;
    const show = (next: PlanDelivery) => { shown = next; if (next.execution) lastPlan = next; for (const listener of [...listeners]) listener(); };
    /** One search, from its request to its answer or the time limit. "Search again" starts another on the same inputs. */
    const search = (): Promise<RosterPlanningExecution> => {
      const startedAt = planningMonotonicNow(), job = new AbortController();
      const stopJob = () => job.abort();
      controller.signal.addEventListener("abort", stopJob, { once: true });
      const timing: PlanSearch["timing"] = { firstMs: null, finishedMs: null };
      const record = (part: keyof typeof timing) => {
        if (timing[part] !== null) return;
        timing[part] = Math.round(planningMonotonicNow() - startedAt);
        // Also on the browser's own timeline, for performance tools; nothing is sent anywhere.
        try { performance.measure?.(part === "firstMs" ? "rso-plan-first" : "rso-plan-finished", { start: startedAt - performance.timeOrigin, duration: timing[part]! }); } catch { /* A clock change can make the span invalid. */ }
      };
      let latest: RosterPlanningExecution | null = null, grace: ReturnType<typeof setTimeout> | undefined, settled = false, late = false;
      let answer: (execution: RosterPlanningExecution, stopped: boolean) => void = () => {};
      const publish = (state: PlanSearch["state"]) => {
        if ((state === "stopped" || state === "failed") && previous?.result && (!latest!.result || leadsBy(previous.result, latest!.result)))
          latest = { ...previous, metrics: previous.metrics ?? latest!.metrics, today: previous.today ?? latest!.today };
        const execution = latest!, onScreen = shown.execution, metricsPending = state === "searching" && !execution.metrics;
        // An answer whose evidence has expired takes the old plan's numbers with it, so nothing stays beside it.
        const offer = onScreen && !execution.readExpired ? planOffer(onScreen, execution) : null;
        if (!offer) better = null;
        if (!onScreen) show({ execution, search: { state, early: execution.stage === "first", offer: null, timing: { ...timing } }, metricsPending });
        // The manager may be reading or choosing from the plan on screen: keep it, and offer the better one beside it.
        else if (offer) { better = execution; show({ execution: { ...execution, result: onScreen.result }, search: { state, early: true, offer, timing: { ...timing } }, metricsPending }); }
        else show({ execution, search: { state, early: execution.stage === "first", offer: null, timing: { ...timing } }, metricsPending });
      };
      takeOffer = () => {
        if (!better || !shown.search?.offer) return;
        const execution = better; better = null;
        show({ ...shown, execution, search: { ...shown.search, early: false, offer: null } });
      };
      const onStage = (execution: RosterPlanningExecution) => {
        if (settled) return;
        // The limit passed while the data was still loading: this first plan is the answer, and nothing further is searched.
        if (late) { answer({ ...execution, stopped: true }, true); job.abort(); return; }
        latest = execution; record("firstMs");
        // An early plan waits a moment for the full one, so a quick search shows a single answer.
        if (execution.stage === "first") grace = setTimeout(() => { if (!settled) publish("searching"); }, EARLY_PLAN_GRACE_MS);
        else { clearTimeout(grace); publish("searching"); }
      };
      return new Promise((resolve, reject) => {
        const settle = () => { settled = true; clearTimeout(grace); clearTimeout(limit); controller.signal.removeEventListener("abort", stopJob); };
        answer = (execution, stopped) => {
          settle(); latest = execution; record("firstMs"); record("finishedMs"); publish(stopped ? "stopped" : "found"); resolve(shown.execution!);
        };
        const fail = (error: Error) => {
          settle(); record("finishedMs");
          if (controller.signal.aborted) { reject(error); return; }
          // Only a failed search can be tried again: a worker that broke down has ended this whole session.
          if (error.message !== PLAN_SEARCH_FAILED) { show({ error: error.message, search: null, metricsPending: false }); reject(error); return; }
          if (latest) { publish("failed"); resolve(shown.execution!); return; }
          const early = lastPlan?.search?.early ?? false, offer = lastPlan?.search?.offer ?? null, search: PlanSearch = { state: "failed", early, offer, timing: { ...timing } };
          if (lastPlan) { show({ ...lastPlan, search, metricsPending: false }); resolve(shown.execution!); }
          else { show({ error: PLAN_SEARCH_FAILED, search, metricsPending: false }); reject(error); }
        };
        abandon = () => { settle(); job.abort(); reject(obsolete()); };
        const limit = setTimeout(() => {
          if (settled) return;
          // The read behind an unfinished search goes on, so searching again picks it up instead of asking for it twice.
          if (latest) { answer({ ...latest, stopped: true }, true); job.abort(); return; }
          late = true; record("finishedMs"); show({ error: SEARCH_STOPPED_BEFORE_DATA, search: { state: "stopped", early: false, offer: null, timing: { ...timing } }, metricsPending: false });
        }, PLAN_SEARCH_LIMIT_MS);
        controller.signal.addEventListener("abort", () => { settle(); reject(obsolete()); }, { once: true });
        // With a session the page's own run holds the plan; asked-for players only need comparing.
        compute(job.signal, { startedAt, onStage, fitOnly: !!session && ids.length > 0 }).then(execution => { if (!settled && !controller.signal.aborted) answer(execution, execution.stopped || late); },
          error => { if (!settled) fail(error instanceof Error ? error : new Error("Planning failed.")); });
      });
    };
    let takeOffer = () => {}, abandon = () => {};
    // The session's reader provides the entire forecast graph. Repeated jobs send only planning inputs.
    const compute = (signal: AbortSignal, search: Search): Promise<RosterPlanningExecution> => session?.run(capacityPlanningSnapshot(input), intent, options, ids, signal, undefined, search) ?? new Promise((resolve, reject) => {
      const broker = input.context?.provider === "yahoo" && options.yahooPrincipalId && options.allowRead !== false
        ? yahooPlanningReadBroker(input.context, options.yahooPrincipalId, controller) : null;
      let worker: Worker | null = null;
      const end = () => { worker?.terminate(); worker = null; broker?.close(); };
      signal.addEventListener("abort", end, { once: true });
      if (typeof Worker !== "undefined") {
        try {
          worker = createPlanningWorker();
          worker.onmessage = (event: MessageEvent<RosterPlanningExecution & { error?: string }>) => {
            end();
            if (!signal.aborted) event.data.error ? reject(new Error(event.data.error)) : resolve(event.data);
          };
          worker.onerror = () => { end(); reject(new Error("Planning worker could not complete. Retry after reviewing the inputs.")); };
          const request = { snapshot: input, intent, options, candidateOptions: { requestedPlayerIds: ids }, spentMs: planningMonotonicNow() - search.startedAt! };
          if (broker) worker.postMessage(request, [broker.port]); else worker.postMessage(request);
        } catch (error) { end(); reject(error); }
      } else {
        import("lib/rosterScheduleOptimizer/executionAdapter").then(({ executeRosterPlanning }) =>
          executeRosterPlanning(input, intent, options, { requestedPlayerIds: ids }, signal, broker?.port, undefined, { startedAt: search.startedAt! }).catch(searchFault))
          .then(resolve, reject).finally(() => broker?.close());
      }
    });
    // A run released while still pending rejects at once, whichever path computes it; a late fallback result is dropped.
    const promise = search();
    promise.catch(() => {}); // each consumer handles its own rejection; an unobserved released run is not an error
    execution = { promise, users: 0, cancel: () => controller.abort(), listeners, delivery: () => shown, takeOffer: () => takeOffer(),
      searchAgain: () => {
        if (shown.search?.state !== "stopped" && shown.search?.state !== "failed" || controller.signal.aborted) return;
        abandon(); previous = better ?? shown.execution ?? null;
        show({ search: null, metricsPending: true });
        search().catch(() => {});
      },
      ...(session ? { check: (request: PlanCheckRequest) => session.run(capacityPlanningSnapshot(input), intent, options, ids, controller.signal, request)
        .then(result => result.check ?? null) } : {}) };
    entries.set(key, execution);
  }
  execution.users++;
  const current = execution;
  let released = false;
  const mine = new Set<() => void>();
  return { promise: current.promise, check: current.check, delivery: current.delivery, takeOffer: current.takeOffer, searchAgain: current.searchAgain,
    /** Called whenever `delivery()` changes, until released. */
    subscribe: (listener: () => void) => { mine.add(listener); current.listeners.add(listener); },
    /** False once released: publish a delivery only while its request is still the current one. */
    isCurrent: () => !released,
    release: () => {
    if (released) return; released = true;
    for (const listener of mine) current.listeners.delete(listener);
    if (--current.users === 0) { current.cancel(); entries.delete(key); }
  } };
}
