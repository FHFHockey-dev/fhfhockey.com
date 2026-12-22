import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PlanIntent, PlanStep, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { planningMonotonicNow, type CurrentPlanningOptions } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import type { RosterPlanningExecution } from "lib/rosterScheduleOptimizer/executionAdapter";
import { createRosterPlanningSession, requestRosterPlanning, type PlanDelivery, type RosterPlanCheck, type RosterPlanningSession } from "./rosterPlanningExecution";

export type RosterPlanningOptions = CurrentPlanningOptions & { readYahoo?: boolean; session?: RosterPlanningSession };

export function useRosterPlanningSession(scope: string) {
  // Each scope owns its worker and read evidence for as long as this workspace uses it.
  const session = useMemo(createRosterPlanningSession, [scope]);
  useEffect(() => { session.retain(); return session.release; }, [session]);
  return session;
}

const dropsOneOf = (steps: PlanStep[], ids: ReadonlySet<string>) =>
  steps.some(step => (step.type === "drop" && ids.has(step.playerId)) || (!!step.dropPlayerId && ids.has(step.dropPlayerId)));
/** Protect and Unprotect change only which players may be dropped. Until the quiet re-plan they start settles, the
 * previous plan stays on screen (TJ, 2026-11-23): same snapshot and read, an intent equal apart from the protected
 * list, and no selected move dropping a newly protected player (that one re-plans as before). */
export function protectionOnlyChange(previous: PlanIntent, next: PlanIntent): boolean {
  const before = new Set(previous.protectedPlayerIds), after = new Set(next.protectedPlayerIds);
  if (before.size === after.size && [...after].every(id => before.has(id))) return false;
  const rest = (intent: PlanIntent) => JSON.stringify({ ...intent, revision: 0, protectedPlayerIds: [] });
  return rest(previous) === rest(next) && !dropsOneOf(next.steps, new Set([...after].filter(id => !before.has(id))));
}
/** The retained plan without any suggestion that drops a now-protected player; the re-plan brings their replacements. */
export function withoutProtectedDrops(execution: RosterPlanningExecution, protectedIds: readonly string[]): RosterPlanningExecution {
  const ids = new Set(protectedIds);
  if (!ids.size) return execution;
  const allowed = <T extends { steps?: PlanStep[] }>(rows: T[] | undefined) => rows?.filter(row => !dropsOneOf(row.steps ?? [], ids));
  const { result, metrics } = execution;
  const streaming = result?.streaming && { ...result.streaming, chains: allowed(result.streaming.chains) ?? [],
    ...("alternatives" in result.streaming ? { alternatives: allowed(result.streaming.alternatives as Array<{ steps?: PlanStep[] }>) } : {}) };
  return { ...execution,
    result: result && { ...result, alternatives: allowed(result.alternatives) ?? [], ...(streaming ? { streaming } : {}) },
    metrics: metrics && { ...metrics, candidates: metrics.candidates?.map(row => ({ ...row, plans: allowed(row.plans) ?? [],
      ...(row.alternatives ? { alternatives: allowed(row.alternatives) } : {}) })) } };
}
function remainingPublicationTime(expiresAt?: number | null, expiresAtMonotonic?: number | null) {
  return Math.min(expiresAt == null ? Infinity : expiresAt - Date.now(),
    expiresAtMonotonic == null ? Infinity : expiresAtMonotonic - planningMonotonicNow());
}

function useDeadline(expiresAt: number | null | undefined, monotonic: number | null | undefined, onLapse: () => void) {
  useEffect(() => {
    if (expiresAt == null && monotonic == null) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = remainingPublicationTime(expiresAt, monotonic);
      if (remaining <= 0) onLapse();
      // Browser timers can stop while the computer sleeps with the tab in view, so look at the clock at least this often.
      else timer = setTimeout(check, Math.min(Math.ceil(remaining), 30_000));
    };
    check();
    // A background tab may resume after both the publication window and its timer.
    const visible = () => { if (document.visibilityState === "visible") { clearTimeout(timer); check(); } };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible); window.addEventListener("pageshow", visible);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible); window.removeEventListener("pageshow", visible); };
  }, [expiresAt, monotonic, onLapse]);
}

export function useRosterPlanning(snapshot: PlanningSnapshot | null, intent: PlanIntent,
  options: RosterPlanningOptions = {}, requestedPlayerIds: string[] = []) {
  const previousView = useRef<{ session?: RosterPlanningSession; snapshot: PlanningSnapshot }>();
  const { session } = options;
  const ids = [...new Set(requestedPlayerIds)].sort();
  const key = JSON.stringify([options.allowRead, options.publicContext, options.refreshKey,
    ids, options.yahooEligibility, options.yahooPrincipalId, options.yahooReusePrincipalId, options.manualScheduleOnly]);
  const readYahoo = Boolean(options.yahooPrincipalId) && (Boolean(session) || !ids.length) && options.readYahoo !== false;
  const [state, setState] = useState<{ snapshot: PlanningSnapshot; intent: PlanIntent; key: string;
    session?: RosterPlanningSession; readYahoo: boolean; delivery: PlanDelivery; execution?: RosterPlanningExecution; check?: RosterPlanCheck; error?: string;
    takeOffer: () => void; searchAgain: () => void } | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!snapshot || previousView.current?.session !== session) previousView.current = undefined;
    if (!snapshot) return;
    let cancelled = false;
    const [allowRead, publicContext, refreshKey, ids, yahooEligibility, yahooPrincipalId, yahooReusePrincipalId, manualScheduleOnly] = JSON.parse(key);
    const request = requestRosterPlanning(snapshot, intent, { allowRead: allowRead ?? undefined,
      publicContext: publicContext ?? undefined, refreshKey: refreshKey ?? undefined, manualScheduleOnly: manualScheduleOnly ?? undefined,
      yahooEligibility, yahooPrincipalId: readYahoo ? yahooPrincipalId : null, yahooReusePrincipalId }, ids, previousView.current?.snapshot, session);
    const deliver = () => {
      if (cancelled) return;
      const delivery = request.delivery(), { execution, error } = delivery;
      if (!execution && !error) { setState(null); return; }
      if (execution?.data && !(readYahoo && yahooPrincipalId) && !yahooReusePrincipalId && !yahooEligibility)
        previousView.current = { snapshot: execution.displaySnapshot, session };
      setState({ snapshot, intent, key, session, readYahoo, delivery, execution, error, check: request.check, takeOffer: request.takeOffer, searchAgain: request.searchAgain });
    };
    request.subscribe(deliver);
    // Another view of the same plan may already have its answer.
    if (request.delivery().execution || request.delivery().error) deliver();
    return () => { cancelled = true; request.release(); };
  }, [snapshot, intent, key, session, readYahoo]);
  const current = state?.snapshot === snapshot && state?.intent === intent && state?.key === key && state.session === session && state.readYahoo === readYahoo ? state : null;
  // The last settled plan, kept only to bridge a protection-only edit (see protectionOnlyChange).
  const settled = useRef<{ snapshot: PlanningSnapshot; intent: PlanIntent; key: string; session?: RosterPlanningSession; execution: RosterPlanningExecution } | null>(null);
  if (current?.execution) settled.current = { snapshot: current.snapshot, intent: current.intent, key: current.key, session, execution: current.execution };
  else if (current?.error || !snapshot) settled.current = null;
  const kept = !current && snapshot && settled.current && settled.current.key === key && settled.current.session === session && settled.current.snapshot.id === snapshot.id
    && protectionOnlyChange(settled.current.intent, intent) ? settled.current.execution : undefined;
  const publication = current?.execution ?? kept;
  const displayed = current?.execution ?? (kept && withoutProtectedDrops(kept, intent.protectedPlayerIds));
  const retainedPool = useRef<{ session: RosterPlanningSession; publication: RosterPlanningExecution; yahooPrincipalId: string | null | undefined }>();
  const allowedPrincipal = readYahoo ? options.yahooPrincipalId : options.yahooReusePrincipalId;
  if (!snapshot || options.allowRead === false || retainedPool.current?.session !== session || retainedPool.current?.yahooPrincipalId !== allowedPrincipal)
    retainedPool.current = undefined;
  const priorRead = retainedPool.current?.publication;
  const [expiredPublications] = useState(() => new WeakSet<RosterPlanningExecution>());
  const expiredRead = useCallback((run?: RosterPlanningExecution) => {
    if (!run) return false;
    if (run.readExpired || remainingPublicationTime(run.expiresAt, run.expiresAtMonotonic) <= 0) expiredPublications.add(run);
    return expiredPublications.has(run);
  }, [expiredPublications]);
  const isExpired = () => expiredRead(publication) || expiredRead(priorRead);
  const expired = isExpired();
  const deadline = remainingPublicationTime(priorRead?.expiresAt, priorRead?.expiresAtMonotonic)
    < remainingPublicationTime(publication?.expiresAt, publication?.expiresAtMonotonic) ? priorRead : publication;
  const onDeadline = useCallback(() => { if (deadline) expiredPublications.add(deadline); setTick(value => value + 1); }, [deadline, expiredPublications]);
  useDeadline(expired ? null : deadline?.expiresAt, expired ? null : deadline?.expiresAtMonotonic, onDeadline);
  const execution = expired ? undefined : displayed;
  if (session && execution?.data && (execution.displaySnapshot.forecasts.length || !retainedPool.current)) {
    retainedPool.current = { session, publication: execution, yahooPrincipalId: allowedPrincipal };
  }
  const retainedDisplaySnapshot = retainedPool.current?.publication.displaySnapshot ?? null;
  const staleResult = expired && expiredRead(publication) && !displayed?.readExpired ? displayed : undefined;
  return { result: execution?.result ?? null, metrics: execution?.metrics, today: execution?.today, healthyReserves: execution?.healthyReserves ?? [],
    displaySnapshot: execution?.displaySnapshot ?? null, data: execution?.data ?? null,
    retainedDisplaySnapshot,
    /** How far the search behind the plan on screen has got, and any better plan it found (TJ #322); null while loading. */
    search: expired ? null : current?.delivery.search ?? null,
    /** Shows the offered plan as the suggested one. A plan the manager selected stays selected. */
    takeOffer: current?.takeOffer, searchAgain: current?.searchAgain,
    metricsPending: Boolean(current?.delivery.metricsPending),
    error: current?.error ?? displayed?.readError ?? null, loading: Boolean(snapshot && !current && !kept),
    // Keep the same range and intent visible after expiry. Consumers must use the live fields for decisions.
    expired: expired ? { boundary: (expiredRead(publication) ? publication : priorRead)?.boundary ?? null, result: staleResult?.result ?? null,
      displaySnapshot: retainedDisplaySnapshot ?? displayed?.displaySnapshot ?? null,
      metrics: staleResult?.metrics, today: staleResult?.today, healthyReserves: staleResult?.healthyReserves ?? [] } : null,
    isExpired,
    /** Checks an edited plan against the inputs of the plan on screen (TJ #308); absent once those are superseded or expired. */
    checkPlan: expired ? undefined : current?.check,
    /** True while a protection-only edit shows the previous plan and its quiet re-plan runs. */
    retained: Boolean(kept) };
}
