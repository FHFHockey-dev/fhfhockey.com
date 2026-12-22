import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlanIntent, PlanningResult, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { useRosterPlanning, useRosterPlanningSession } from "./useRosterPlanning";
import { planningMonotonicNow } from "lib/rosterScheduleOptimizer/currentPlanningRead";

class MockWorker {
  static instances: MockWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { MockWorker.instances.push(this); }
  finish(result: PlanningResult) { this.onmessage?.({ data: { result } }); }
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); MockWorker.instances = []; });
const snapshot = { id: "revision-one", context: defaultWorkspace().context } as PlanningSnapshot;
const intent = defaultWorkspace().intent;
const plan = { snapshotId: snapshot.id, intentRevision: intent.revision } as PlanningResult;

it("hides previous results in the first render after revision, range, account or intent changes", async () => {
  vi.stubGlobal("Worker", MockWorker);
  const observed: ReturnType<typeof useRosterPlanning>[] = [];
  const { result, rerender } = renderHook(({ data, selected }: { data: PlanningSnapshot | null; selected: PlanIntent }) => {
    const state = useRosterPlanning(data, selected); observed.push(state); return state;
  }, { initialProps: { data: snapshot as PlanningSnapshot | null, selected: intent } });
  const first = MockWorker.instances[0];
  await act(async () => first.finish(plan));
  expect(result.current.result).toBe(plan);
  expect(first.terminate).toHaveBeenCalledOnce();
  rerender({ data: snapshot, selected: intent });
  expect(MockWorker.instances).toHaveLength(1);
  for (const { data, selected } of [
    { data: { ...snapshot, id: "revision-two" }, selected: intent },
    { data: { ...snapshot, context: { startDate: "2026-10-07" } } as PlanningSnapshot, selected: intent },
    { data: { ...snapshot, id: "other-account" }, selected: intent },
    { data: snapshot, selected: intent },
    { data: snapshot, selected: { ...intent, revision: intent.revision + 1 } },
  ]) {
    const count = observed.length;
    rerender({ data, selected });
    expect(observed[count]).toMatchObject({ result: null, error: null, loading: true });
    await act(async () => first.finish(plan));
    expect(result.current.result).toBeNull();
    const current = MockWorker.instances.at(-1)!;
    await act(async () => current.finish({ ...plan, snapshotId: data.id, intentRevision: selected.revision }));
    expect(result.current.result?.snapshotId).toBe(data.id);
  }
  const count = observed.length;
  rerender({ data: null, selected: intent });
  expect(observed[count]).toMatchObject({ result: null, error: null, loading: false });
});

it("clears obsolete errors immediately and cancels an unfinished worker", async () => {
  vi.stubGlobal("Worker", MockWorker);
  const observed: ReturnType<typeof useRosterPlanning>[] = [];
  const { result, rerender, unmount } = renderHook(({ selected }) => {
    const state = useRosterPlanning(snapshot, selected); observed.push(state); return state;
  }, { initialProps: { selected: intent } });
  await act(async () => MockWorker.instances[0].onerror?.());
  expect(result.current.error).toContain("could not complete");
  expect(result.current.loading).toBe(false);
  const count = observed.length;
  rerender({ selected: { ...intent, revision: intent.revision + 1 } });
  expect(observed[count]).toMatchObject({ result: null, error: null, loading: true });
  const unfinished = MockWorker.instances[1];
  unmount();
  expect(unfinished.terminate).toHaveBeenCalledOnce();
  await act(async () => unfinished.finish(plan));
});


it("retains a lapsed publication for display and re-reads only on refresh", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result, rerender } = renderHook(({ refreshKey }) => useRosterPlanning(snapshot, intent, { refreshKey }),
    { initialProps: { refreshKey: "initial" } });
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan,
    displaySnapshot: snapshot, data: {}, expiresAt: Date.now() + 1000 } }));
  expect(result.current.result).toBe(plan);
  const checkDeadline = result.current.isExpired;
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(result.current).toMatchObject({ result: null, displaySnapshot: null, data: null, loading: false,
    expired: { result: plan, displaySnapshot: snapshot } });
  expect(checkDeadline()).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(20 * 60_000); });
  expect(MockWorker.instances).toHaveLength(1);
  rerender({ refreshKey: "manual" });
  expect(result.current).toMatchObject({ loading: true, expired: null });
  expect(MockWorker.instances).toHaveLength(2);
  const refreshed = { ...plan, objective: "new" } as unknown as PlanningResult;
  await act(async () => MockWorker.instances[1].finish(refreshed));
  expect(result.current).toMatchObject({ result: refreshed, expired: null, loading: false });
});

it("uses the monotonic publication deadline when the device wall clock moves backward", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result } = renderHook(() => useRosterPlanning(snapshot, intent));
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan,
    expiresAt: Date.now() + 1000, expiresAtMonotonic: planningMonotonicNow() + 1000 } }));
  vi.setSystemTime(new Date("2026-10-22T11:00:00Z"));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(result.current).toMatchObject({ result: null, expired: { result: plan }, loading: false });
  expect(MockWorker.instances).toHaveLength(1);
});

it("marks the plan out of date within 30 seconds of waking when the computer slept with the tab in view (TJ #309)", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T21:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result } = renderHook(() => useRosterPlanning(snapshot, intent));
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan, boundary: "lock",
    expiresAt: Date.now() + 2 * 3_600_000, expiresAtMonotonic: planningMonotonicNow() + 2 * 3_600_000 } }));
  // Asleep past the puck drop: the wall clock moved on, timers and the monotonic clock did not.
  vi.setSystemTime(new Date("2026-10-23T02:00:00Z"));
  expect(result.current.isExpired(), "refused at once, before any timer runs").toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(result.current).toMatchObject({ result: null, expired: { result: plan, boundary: "lock" } });
});
it("looks at the clock without re-rendering or re-planning, and stops when the page goes away (TJ #309)", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  let renders = 0;
  const { result, unmount } = renderHook(() => { renders++; return useRosterPlanning(snapshot, intent); });
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan, boundary: "lock", expiresAt: Date.now() + 3 * 3_600_000 } }));
  const settled = renders, shown = result.current.result;
  await act(async () => { await vi.advanceTimersByTimeAsync(2 * 3_600_000); });
  act(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  expect(renders, "240 clock checks and a focus, no render").toBe(settled);
  expect(result.current.result).toBe(shown);
  expect(MockWorker.instances).toHaveLength(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
it("turns out of date at the exact millisecond, and keeps the first reason overnight", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T20:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result } = renderHook(() => useRosterPlanning(snapshot, intent)), end = Date.parse("2026-10-22T22:59:00Z");
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan, boundary: "lock", expiresAt: end } }));
  vi.setSystemTime(end - 1); expect(result.current.isExpired()).toBe(false);
  vi.setSystemTime(end); expect(result.current.isExpired()).toBe(true);
  // Left open past the 7 p.m. puck drop and then 3:00 a.m.: what ended the plan was the lock.
  vi.setSystemTime(new Date("2026-10-23T12:00:00Z"));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(result.current.expired).toMatchObject({ boundary: "lock", result: plan });
  expect(MockWorker.instances).toHaveLength(1);
});
it.each(["focus", "pageshow"])("rechecks a boundary on %s", async event => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-23T06:58:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result } = renderHook(() => useRosterPlanning(snapshot, intent));
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan, boundary: "day", expiresAt: Date.now() + 60_000 } }));
  vi.setSystemTime(new Date("2026-10-23T07:00:00Z"));
  act(() => { window.dispatchEvent(new Event(event)); });
  expect(result.current).toMatchObject({ result: null, expired: { result: plan, boundary: "day" } });
});

it("checks the deadline on tab return and never revives an expired publication after a clock correction", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result, rerender } = renderHook(() => useRosterPlanning(snapshot, intent));
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan,
    expiresAt: Date.now() + 1000, expiresAtMonotonic: planningMonotonicNow() + 1000 } }));
  vi.setSystemTime(new Date("2026-10-22T12:01:00Z"));
  expect(result.current.isExpired()).toBe(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(result.current).toMatchObject({ result: null, expired: { result: plan }, loading: false });
  vi.setSystemTime(new Date("2026-10-22T12:00:00Z"));
  rerender();
  expect(result.current).toMatchObject({ result: null, expired: { result: plan }, loading: false });
  expect(MockWorker.instances).toHaveLength(1);
});

describe("Yahoo confirmation expiration", () => {
  it.each([true, false])("keeps the displayed plan at the deadline without a public or Yahoo read (private first %s)", async privateLapsesFirst => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker);
    const { result, rerender } = renderHook(({ data, principal }) => useRosterPlanning(data, intent, { yahooPrincipalId: principal }),
      { initialProps: { data: snapshot, principal: "manager" } });
    expect(MockWorker.instances[0].postMessage.mock.calls[0][0].options.yahooPrincipalId).toBe("manager");
    await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan, data: {}, displaySnapshot: snapshot,
      privateLapsesFirst, expiresAt: Date.now() + 120_000 } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(result.current.result).toBe(plan);
    expect(MockWorker.instances).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.current).toMatchObject({ result: null, expired: { result: plan, displaySnapshot: snapshot }, loading: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(MockWorker.instances).toHaveLength(1);
    rerender({ data: snapshot, principal: "other-account" });
    expect(result.current).toMatchObject({ result: null, expired: null, loading: true });
  });
  it("uses public data for a separate candidate comparison", () => {
    vi.stubGlobal("Worker", MockWorker);
    renderHook(() => useRosterPlanning(snapshot, intent, { yahooPrincipalId: "manager" }, ["candidate"]));
    expect(MockWorker.instances[0].postMessage.mock.calls[0][0].options.yahooPrincipalId).toBeNull();
  });
});

it("keeps cached Yahoo positions out of later generations' schedule fallback", async () => {
  vi.stubGlobal("Worker", MockWorker);
  const retainedSnapshot = { ...snapshot, players: [], games: [], evidence: {} };
  const yahooEligibility = { seasonId: snapshot.context.seasonId, source: "yahoo_players" as const,
    scope: "Yahoo default positions" as const, status: "ready" as const, expiresAt: "2026-10-23T08:40:00.000Z",
    players: [], limitations: [] };
  const displayed = { ...retainedSnapshot, players: [{ id: "provisional-candidate", eligibilityVerified: true }] };
  const { rerender } = renderHook(({ refreshKey }) => useRosterPlanning(retainedSnapshot, intent,
    { publicContext: true, yahooEligibility, refreshKey }), { initialProps: { refreshKey: "initial" } });
  await act(async () => MockWorker.instances[0].onmessage?.({ data: { result: plan, displaySnapshot: displayed, data: {} } }));
  rerender({ refreshKey: "manual" });
  // The run captures its inputs on entry: the worker gets an equal copy, never the caller's object.
  const posted = MockWorker.instances[1].postMessage.mock.calls[0][0].snapshot;
  expect(posted).not.toBe(retainedSnapshot);
  expect(posted).toStrictEqual(retainedSnapshot);
});

it("keeps the same-scope projection pool through edits, discards queued computations and refuses expired moves", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result, rerender } = renderHook(({ scope, selected }) => {
    const session = useRosterPlanningSession(scope);
    return useRosterPlanning(snapshot, selected, { session });
  }, { wrapper: StrictMode, initialProps: { scope: "first", selected: intent } });
  await act(async () => {});
  const worker = MockWorker.instances.at(-1)!;
  const posted = () => worker.postMessage.mock.calls.map(([request]) => request).filter(request => request.intent);
  const display = { ...snapshot, forecasts: [{}] } as PlanningSnapshot;
  const finish = (requestId: number) => worker.onmessage?.({ data: { requestId, result: plan,
    displaySnapshot: display, data: {}, expiresAt: Date.now() + 1000 } });
  expect(posted()).toHaveLength(1);
  await act(async () => finish(posted()[0].requestId));
  rerender({ scope: "first", selected: { ...intent, revision: 1 } });
  await act(async () => {});
  const busy = posted()[1].requestId;
  rerender({ scope: "first", selected: { ...intent, revision: 2 } });
  rerender({ scope: "first", selected: { ...intent, revision: 3 } });
  expect(result.current).toMatchObject({ result: null, loading: true, retainedDisplaySnapshot: display });
  expect(posted().map(request => request.intent.revision)).toEqual([intent.revision, 1]);
  await act(async () => finish(busy));
  expect(posted().map(request => request.intent.revision)).toEqual([intent.revision, 1, 3]);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(result.current).toMatchObject({ result: null, expired: { result: null, displaySnapshot: display } });
  await act(async () => worker.onmessage?.({ data: { requestId: posted()[2].requestId, result: plan, data: null,
    displaySnapshot: { ...snapshot, forecasts: [] }, readExpired: true, expiresAt: null } }));
  expect(result.current).toMatchObject({ result: null, expired: { result: null, displaySnapshot: display }, loading: false });
  expect(result.current.isExpired()).toBe(true);
  rerender({ scope: "other-account", selected: intent });
  expect(result.current).toMatchObject({ result: null, expired: null, retainedDisplaySnapshot: null });
  await act(async () => {});
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("keeps the previous plan on screen through a protection-only edit and hides swaps that drop the protected player", async () => {
  vi.stubGlobal("Worker", MockWorker);
  const swap = (id: string, drop: string) => ({ steps: [{ id, type: "add", playerId: id, dropPlayerId: drop }] });
  const planned = { ...plan, alternatives: [swap("a", "keep"), swap("b", "safe")] } as unknown as PlanningResult;
  const { result, rerender } = renderHook(({ selected }: { selected: PlanIntent }) => useRosterPlanning(snapshot, selected),
    { initialProps: { selected: intent } });
  await act(async () => MockWorker.instances[0].finish(planned));
  const protectedIntent = { ...intent, revision: intent.revision + 1, protectedPlayerIds: ["keep"] };
  rerender({ selected: protectedIntent });
  // The quiet re-plan has started, but the page keeps the previous plan without the now-forbidden swap.
  expect(MockWorker.instances).toHaveLength(2);
  expect(result.current).toMatchObject({ loading: false, retained: true, error: null });
  expect(result.current.result?.alternatives.map(row => row.steps[0].playerId)).toEqual(["b"]);
  await act(async () => MockWorker.instances[1].finish({ ...planned, intentRevision: protectedIntent.revision, alternatives: [] } as PlanningResult));
  expect(result.current).toMatchObject({ loading: false, retained: false });
  expect(result.current.result?.intentRevision).toBe(protectedIntent.revision);
});

it("re-plans as before when a selected move drops the newly protected player or another intent field changes", async () => {
  vi.stubGlobal("Worker", MockWorker);
  const { result, rerender } = renderHook(({ selected }: { selected: PlanIntent }) => useRosterPlanning(snapshot, selected),
    { initialProps: { selected: intent } });
  await act(async () => MockWorker.instances[0].finish({ ...plan, alternatives: [] } as unknown as PlanningResult));
  const step = { id: "s", type: "drop", playerId: "keep", at: "", effectiveAt: "", conditional: false } as PlanIntent["steps"][number];
  for (const selected of [{ ...intent, revision: 9, protectedPlayerIds: ["keep"], steps: [step] },
    { ...intent, revision: 10, protectedPlayerIds: ["keep"], alternativeCount: 20 as const }]) {
    rerender({ selected });
    expect(result.current).toMatchObject({ result: null, loading: true, retained: false });
  }
});

it("checks an edited plan in the plan's worker, queued behind planning, and offers no check once inputs change (TJ #308)", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker);
  const { result, rerender } = renderHook(({ selected }) => useRosterPlanning(snapshot, selected, { session: useRosterPlanningSession("scope") }), { initialProps: { selected: intent } });
  await act(async () => {});
  const worker = MockWorker.instances.at(-1)!, posted = () => worker.postMessage.mock.calls.map(([request]) => request).filter(request => request.intent);
  const finish = (requestId: number) => worker.onmessage?.({ data: { requestId, result: plan, displaySnapshot: { ...snapshot, forecasts: [] }, data: {}, expiresAt: Date.now() + 1000 } });
  expect(result.current.checkPlan).toBeUndefined();
  await act(async () => finish(posted()[0].requestId));
  const check = result.current.checkPlan!, request = { steps: [], objective: "agp" as const }, verdict = { usable: true };
  let answer: unknown = "pending";
  await act(async () => { void check(request).then(value => { answer = value; }); });
  expect(posted()[1]).toMatchObject({ planCheck: request, intent, snapshot: { id: snapshot.id } });
  await act(async () => worker.onmessage?.({ data: { requestId: posted()[1].requestId, check: verdict } }));
  expect(answer).toBe(verdict);
  // The plan on screen is untouched by a check.
  expect(result.current.result).toBe(plan);
  rerender({ selected: { ...intent, revision: 9 } });
  expect(result.current.checkPlan).toBeUndefined();
  await expect(check(request)).rejects.toThrow("Obsolete planning generation");
  await act(async () => finish(posted().at(-1)!.requestId));
  expect(result.current.checkPlan).toBeTypeOf("function");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(result.current.checkPlan).toBeUndefined();
});
