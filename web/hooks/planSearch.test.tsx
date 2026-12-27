// TJ #322, blueprint B05/B06: an early legal plan, a better one offered beside it, and a stop at 15 seconds.
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_SEARCH_FAILED } from "lib/rosterScheduleOptimizer/planSearch";
import PlanSearchStatus, { offerText } from "components/RosterScheduleOptimizer/PlanSearchStatus";
import type { PlanIntent, PlanningResult, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { useCandidateMetrics } from "./useCandidateMetrics";
import { createRosterPlanningSession, requestRosterPlanning } from "./rosterPlanningExecution";
import { useRosterPlanning, useRosterPlanningSession } from "./useRosterPlanning";

class MockWorker {
  static last: MockWorker; static made = 0;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage = vi.fn(); terminate = vi.fn();
  constructor() { MockWorker.last = this; MockWorker.made++; }
}
const snapshot = { id: "week", context: defaultWorkspace().context } as PlanningSnapshot, intent = defaultWorkspace().intent;
const chain = (player: string, netGames: number, netPoints: number | null, addsUsed = 1) => ({ netGames, netPoints, addsUsed,
  steps: [{ id: player, type: "add", playerId: player, dropPlayerId: "out", at: "2026-10-23T12:00:00Z", effectiveAt: "2026-10-23T12:00:00Z", conditional: false, dependsOn: [] }] });
const planWith = (...chains: ReturnType<typeof chain>[]) => ({ snapshotId: "week", intentRevision: intent.revision, baseline: { objective: "agp" }, streaming: { chains }, alternatives: [] }) as unknown as PlanningResult;
const EARLY = planWith(chain("early", 1, 2)), BETTER = planWith(chain("better", 3, 5), chain("early", 1, 2)), METRICS = { candidates: [] }, DATA = {}, SHOWN = { ...snapshot, forecasts: [{}] };
const jobs = () => MockWorker.last.postMessage.mock.calls.map(([message]) => message).filter(message => message.intent);
const cancelled = () => MockWorker.last.postMessage.mock.calls.flatMap(([message]) => message.cancelId ?? []);
const say = (requestId: number, message: object) => act(async () => MockWorker.last.onmessage?.({ data: { requestId, data: DATA, displaySnapshot: SHOWN, stopped: false, ...message } }));
const first = (id: number, result = EARLY) => say(id, { stage: "first", partial: true, result });
const planned = (id: number, result = BETTER) => say(id, { stage: "plan", partial: true, result, displaySnapshot: null, data: null, reuseData: true, repeats: ["displaySnapshot"] });
const done = (id: number, extra: object = {}) => say(id, { stage: "done", result: null, displaySnapshot: null, data: null, reuseData: true, repeats: ["result", "displaySnapshot"], metrics: METRICS, ...extra });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = () => renderHook(({ selected }: { selected: PlanIntent }) => {
  const session = useRosterPlanningSession("scope");
  return { page: useRosterPlanning(snapshot, selected, { session }), fits: useCandidateMetrics(snapshot, selected, [], { session }) };
}, { initialProps: { selected: intent } });
beforeEach(() => { MockWorker.made = 0; vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-22T12:00:00Z")); vi.stubGlobal("Worker", MockWorker); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("loads the planning code as the page opens, before there is anything to plan", async () => {
  renderHook(() => useRosterPlanning(null, intent, { session: useRosterPlanningSession("opening") })); await wait(0);
  expect(MockWorker.last.postMessage).not.toHaveBeenCalled();
  expect(MockWorker.made).toBe(1);
});

it("shows one answer when the full comparison is quick", async () => {
  const { result } = open(); await wait(0);
  await first(1); await wait(900);
  expect(result.current.page).toMatchObject({ result: null, loading: true, search: null });
  await planned(1);
  expect(result.current.page).toMatchObject({ result: BETTER, loading: false, metricsPending: true, search: { state: "searching", early: false, offer: null } });
  expect(result.current.fits).toMatchObject({ loading: true, metrics: undefined });
  await done(1);
  expect(result.current.page).toMatchObject({ result: BETTER, metrics: METRICS, displaySnapshot: SHOWN, metricsPending: false, search: { state: "found", offer: null } });
  expect(result.current.page.data).toBe(DATA);
  expect(result.current.fits).toMatchObject({ loading: false, metrics: METRICS });
});

it("shows an early plan while the search goes on, then offers the better one without swapping it in", async () => {
  const { result } = open(); await wait(0);
  await first(1); await wait(1_000);
  expect(result.current.page).toMatchObject({ result: EARLY, loading: false, search: { state: "searching", early: true, offer: null } });
  await planned(1);
  expect(result.current.page.result).toBe(EARLY);
  expect(result.current.page.search).toEqual({ state: "searching", early: true, offer: { games: 2, points: 3, adds: 0 }, timing: { firstMs: 0, finishedMs: null } });
  await done(1);
  expect(result.current.page).toMatchObject({ result: EARLY, metrics: METRICS, search: { state: "found", offer: { games: 2, points: 3, adds: 0 } } });
  await act(async () => result.current.page.takeOffer!());
  expect(result.current.page).toMatchObject({ result: BETTER, metrics: METRICS, search: { state: "found", early: false, offer: null } });
  // Best Fit marks the plan on screen, so it follows the same choice.
  expect(result.current.fits.weekPlan).toBe(BETTER.streaming!.chains[0].steps);
});

it("offers a plan against holding, and nothing for the same plan or an even trade", async () => {
  for (const [shown, later, offer] of [[planWith(), BETTER, { games: 3, points: 5, adds: 1 }], [EARLY, planWith(chain("early", 1, 2), chain("other", 1, 1)), null],
    [EARLY, planWith(chain("other", 1, 2)), null], [planWith(chain("a", 2, 4, 2)), planWith(chain("b", 2, 4)), { games: 0, points: 0, adds: -1 }],
    [planWith(chain("a", 1, null)), planWith(chain("b", 2, null)), { games: 1, points: null, adds: 0 }]] as const) {
    const { result, unmount } = open(); await wait(0);
    const id = jobs().at(-1)!.requestId;
    await first(id, shown); await wait(1_000); await planned(id, later); await done(id);
    expect(result.current.page.search!.offer).toEqual(offer);
    expect(result.current.page.result).toBe(offer ? shown : later);
    unmount(); await wait(0);
  }
});

it("stops 15 seconds after the request with the best plan found, reads included, and can search again on the same read", async () => {
  const { result } = open(); await wait(0);
  expect(jobs()[0].spentMs).toBeCloseTo(0, 0);
  await wait(12_000); await first(1); await wait(1_000); await planned(1);
  await wait(1_999);
  expect(result.current.page.search!.state).toBe("searching");
  await wait(1);
  expect(result.current.page).toMatchObject({ result: EARLY, metricsPending: false, search: { state: "stopped", offer: { games: 2 } } });
  // First answer and finish are recorded apart, both from the request.
  expect(result.current.page.search!.timing).toEqual({ firstMs: 12_000, finishedMs: 15_000 });
  expect(cancelled()).toEqual([1]);
  // A late answer from the stopped search is ignored.
  await say(1, { cancelled: true });
  await done(1);
  expect(result.current.page.metrics).toBeUndefined();
  expect(result.current.fits).toMatchObject({ loading: false, notCompared: true });
  await act(async () => result.current.page.searchAgain!());
  expect(result.current.page).toMatchObject({ result: null, loading: true });
  // The new search has its own 15 seconds.
  expect(jobs()[1].spentMs).toBeCloseTo(0, 0);
  const next = jobs()[1].requestId;
  await say(next, { stage: "plan", partial: true, result: BETTER }); await done(next);
  expect(result.current.page).toMatchObject({ result: BETTER, metrics: METRICS, search: { state: "found", offer: null } });
});

it("says so when the data itself takes 15 seconds, without a plan it can't support", async () => {
  const { result } = open(); await wait(15_000);
  expect(result.current.page).toMatchObject({ result: null, loading: false, search: { state: "stopped", offer: null } });
  expect(result.current.page.error).toContain("A first plan shows as soon as they arrive");
  expect(result.current.page.search!.timing).toEqual({ firstMs: null, finishedMs: 15_000 });
  // The data lands at 31 seconds: its first legal plan is shown, marked stopped, and nothing more is searched.
  await wait(16_000); expect(jobs()).toHaveLength(1); expect(cancelled()).toEqual([]);
  await first(1);
  expect(result.current.page).toMatchObject({ result: EARLY, error: null, loading: false, metricsPending: false, search: { state: "stopped", early: true, offer: null, timing: { firstMs: 31_000, finishedMs: 15_000 } } });
  expect(cancelled()).toEqual([1]);
  await planned(1); await done(1);
  expect(result.current.page).toMatchObject({ result: EARLY, metrics: undefined });
});

it("drops the late search when the manager searches again first", async () => {
  const { result } = open(); await wait(16_000);
  await act(async () => result.current.page.searchAgain!());
  expect(cancelled()).toEqual([1]);
  await first(1); expect(result.current.page).toMatchObject({ result: null, loading: true });
  await say(1, { cancelled: true });
  const next = jobs()[1].requestId; await first(next); await planned(next); await done(next);
  expect(result.current.page).toMatchObject({ result: BETTER, search: { state: "found" } });
});

it("marks a search the worker had to cut short as stopped", async () => {
  const { result } = open(); await wait(0);
  await first(1); await done(1, { stopped: true, repeats: ["displaySnapshot"], result: BETTER });
  expect(result.current.page).toMatchObject({ result: BETTER, search: { state: "stopped", early: false } });
});

it("keeps the manager's selected plan: choosing one starts a new search and drops the old one's late answers", async () => {
  const { result, rerender } = open(); await wait(0);
  await first(1); await wait(1_000);
  const chosen = { ...intent, revision: intent.revision + 1, steps: EARLY.streaming!.chains[0].steps };
  rerender({ selected: chosen }); await wait(0);
  expect(cancelled()).toEqual([1]);
  await planned(1);
  expect(result.current.page).toMatchObject({ result: null, loading: true });
  await say(1, { cancelled: true });
  const id = jobs().at(-1)!.requestId, selected = { steps: chosen.steps }, own = { ...EARLY, intentRevision: chosen.revision, selected } as unknown as PlanningResult;
  await first(id, own); await wait(1_000);
  await planned(id, { ...BETTER, intentRevision: chosen.revision, selected } as unknown as PlanningResult); await done(id);
  expect(result.current.page.result?.selected.steps).toBe(chosen.steps);
  expect(result.current.page.search!.offer).toMatchObject({ games: 2 });
  await act(async () => result.current.page.takeOffer!());
  expect(result.current.page.result?.selected.steps).toBe(chosen.steps);
  expect(result.current.page.result?.streaming!.chains[0].netGames).toBe(3);
});

it("checks an edited early plan at once instead of behind the rest of the search", async () => {
  const { result } = open(); await wait(0);
  await first(1); await wait(1_000);
  let verdict: unknown;
  await act(async () => { void result.current.page.checkPlan!({ steps: [], objective: "agp" }).then(value => { verdict = value; }); });
  const check = jobs().find(job => job.planCheck)!;
  await say(check.requestId, { check: { usable: true }, data: undefined, displaySnapshot: undefined });
  expect(verdict).toEqual({ usable: true });
  await planned(1); await done(1);
  expect(result.current.page.search).toMatchObject({ state: "found", offer: { games: 2 } });
});

it("keeps the plan it has when the search fails, and searches again on request", async () => {
  const { result } = open(); await wait(0);
  await first(1); await wait(1_000); await planned(1);
  await say(1, { error: PLAN_SEARCH_FAILED });
  // The better plan it had found stays on offer beside the one on screen.
  expect(result.current.page).toMatchObject({ result: EARLY, error: null, loading: false, metricsPending: false, displaySnapshot: SHOWN, search: { state: "failed", offer: { games: 2 } } });
  expect(result.current.fits).toMatchObject({ loading: false, notCompared: true });
  await act(async () => result.current.page.takeOffer!()); expect(result.current.page).toMatchObject({ result: BETTER, search: { state: "failed", offer: null } });
  // Asked again it runs again, and failing at once it goes back to the plan it had.
  await act(async () => result.current.page.searchAgain!()); expect(result.current.page).toMatchObject({ loading: true });
  await say(jobs()[1].requestId, { error: PLAN_SEARCH_FAILED }); expect(result.current.page).toMatchObject({ result: BETTER, error: null, search: { state: "failed" } });
  await act(async () => result.current.page.searchAgain!()); const next = jobs()[2].requestId; await say(next, { stage: "plan", partial: true, result: BETTER }); await say(next, { stage: "done", result: BETTER, metrics: METRICS });
  expect(result.current.page).toMatchObject({ result: BETTER, metrics: METRICS, search: { state: "found" } });
});
it("still shows the better plan it had offered after a second search fails", async () => {
  const { result } = open(); await wait(0); await first(1); await wait(1_000); await planned(1); await say(1, { error: PLAN_SEARCH_FAILED });
  await act(async () => result.current.page.searchAgain!()); await say(jobs()[1].requestId, { error: PLAN_SEARCH_FAILED });
  expect(result.current.page).toMatchObject({ result: EARLY, search: { state: "failed", offer: { games: 2 } } });
  await act(async () => result.current.page.takeOffer!()); expect(result.current.page).toMatchObject({ result: BETTER, search: { offer: null } });
});
it("never lets a search that ends early lose a better plan found before it", async () => {
  for (const drawn of [true, false]) for (const end of ["failed", "stopped"] as const) {
    const { result, unmount } = open(); await wait(0); const id = jobs().at(-1)!.requestId;
    await say(id, { stage: "plan", partial: true, result: BETTER }); await say(id, { error: PLAN_SEARCH_FAILED }); expect(result.current.page.result).toBe(BETTER);
    await act(async () => result.current.page.searchAgain!()); const again = jobs().at(-1)!.requestId;
    if (!drawn && end === "stopped") await wait(14_500);
    await first(again); if (drawn) { await wait(1_000); expect(result.current.page.result).toBe(EARLY); }
    if (end === "failed") await say(again, { error: PLAN_SEARCH_FAILED }); else await wait(drawn ? 14_000 : 500);
    // On screen, the plan stays and the better one is offered; before that, the better one is simply shown.
    expect(result.current.page).toMatchObject(drawn ? { result: EARLY, search: { state: end, offer: { games: 2 } } } : { result: BETTER, search: { state: end, offer: null } });
    if (drawn) { await act(async () => result.current.page.takeOffer!()); expect(result.current.page.result).toBe(BETTER); }
    unmount(); await wait(0);
  }
});
it("keeps a first plan that had not been drawn yet when the search fails", async () => {
  const { result } = open(); await wait(0); await first(1); await say(1, { error: PLAN_SEARCH_FAILED });
  expect(result.current.page).toMatchObject({ result: EARLY, error: null, search: { state: "failed", early: true, offer: null } });
});
it("says in plain words that there is no plan when the search fails before one, and can try again", async () => {
  const { result } = open(); await wait(0); await say(1, { error: PLAN_SEARCH_FAILED });
  expect(result.current.page).toMatchObject({ result: null, error: PLAN_SEARCH_FAILED, loading: false, search: { state: "failed", offer: null } });
  await act(async () => result.current.page.searchAgain!()); expect(result.current.page).toMatchObject({ error: null, loading: true });
  const next = jobs()[1].requestId; await say(next, { stage: "plan", partial: true, result: BETTER }); await done(next);
  expect(result.current.page).toMatchObject({ result: BETTER, error: null, search: { state: "found" } });
});
/** One request as the page's hook makes it, with its delivery and its promise in view. */
const ask = async () => {
  const session = createRosterPlanningSession(); session.retain();
  const request = requestRosterPlanning(snapshot, intent, {}, [], undefined, session), ended: unknown[] = [];
  request.promise.then(answer => ended.push(answer), error => ended.push((error as Error).name)); await wait(0);
  return { request, ended, id: jobs().at(-1)!.requestId as number, close: async () => { request.release(); session.release(); await wait(0); } };
};
describe("an answer whose evidence has expired (J06)", () => {
  // Without the lapsed evidence the same week gives other moves, and no points.
  const UNPRICED = planWith(chain("better", 3, null)), SAME = planWith(chain("early", 1, null)), LAPSED = { result: UNPRICED, displaySnapshot: { ...snapshot, forecasts: [] }, repeats: [], data: null, reuseData: false, readExpired: true, expiresAt: null };
  it("changed: replaces the plan on screen whole, with no old number and no offer", async () => {
    const { request, ended, id, close } = await ask(); await first(id); await wait(1_000); expect(request.delivery().execution!.result).toBe(EARLY);
    await done(id, LAPSED); const shown = request.delivery();
    expect(shown).toMatchObject({ execution: { result: UNPRICED, readExpired: true, data: null }, search: { state: "found", offer: null }, metricsPending: false });
    expect(shown.execution!.result!.streaming!.chains.map(row => row.netPoints)).toEqual([null]); expect(ended).toEqual([shown.execution]);
    request.takeOffer(); expect(request.delivery()).toBe(shown); await close();
  });
  it("unchanged: is withdrawn as before for the same moves, or with nothing on screen", async () => {
    for (const drawn of [true, false]) {
      const { request, id, close } = await ask(); if (drawn) { await first(id); await wait(1_000); } await done(id, { ...LAPSED, result: drawn ? SAME : UNPRICED });
      expect(request.delivery()).toMatchObject({ execution: { result: drawn ? SAME : UNPRICED, readExpired: true }, search: { offer: null } }); await close();
    }
  });
  it.each([["a puck drop", "lock"], ["the day turn", "day"]])("unchanged: a plan past %s stays, with the better one beside it", async (_label, boundary) => {
    const { request, id, close } = await ask(); await first(id); await wait(1_000);
    // The boundary passed while it was computed: out of date at once, but no evidence has lapsed.
    await done(id, { result: BETTER, repeats: ["displaySnapshot"], readExpired: false, boundary, expiresAt: Date.now() });
    expect(request.delivery()).toMatchObject({ execution: { result: EARLY, boundary, readExpired: false }, search: { offer: { games: 2, points: 3 } } });
    request.takeOffer(); expect(request.delivery()).toMatchObject({ execution: { result: BETTER }, search: { offer: null } }); await close();
  });
  it("unchanged: the page shows no number from either", async () => {
    const { result } = open(); await wait(0); await first(1); await wait(1_000); await done(1, LAPSED);
    expect(result.current.page).toMatchObject({ result: null, search: null, expired: { result: null } });
  });
});
describe("a request replaced by \"Search again\" (R04)", () => {
  it("changed: ends once as obsolete, and the new plan arrives", async () => {
    const { request, ended, id, close } = await ask(); await wait(15_000); expect(request.delivery()).toMatchObject({ search: { state: "stopped" } }); expect(ended).toEqual([]);
    await act(async () => request.searchAgain()); expect(ended).toEqual(["AbortError"]);
    // The old search's late answers change nothing.
    await first(id); await say(id, { cancelled: true }); const again = jobs().at(-1)!.requestId; await say(again, { stage: "plan", partial: true, result: BETTER }); await done(again);
    expect(request.delivery()).toMatchObject({ execution: { result: BETTER, metrics: METRICS }, search: { state: "found" } }); expect(ended).toEqual(["AbortError"]); await close(); expect(ended).toHaveLength(1);
  });
  it("unchanged: a first plan at the limit still answers, and searching again leaves that answer alone", async () => {
    const { request, ended, id, close } = await ask(); await first(id); await wait(15_000);
    expect(ended).toHaveLength(1); expect(ended[0]).toMatchObject({ result: EARLY, stopped: true });
    await say(id, { cancelled: true }); await act(async () => request.searchAgain()); const again = jobs().at(-1)!.requestId; await say(again, { stage: "plan", partial: true, result: BETTER }); await done(again);
    expect(request.delivery()).toMatchObject({ execution: { result: BETTER } }); expect(ended).toHaveLength(1); await close();
  });
  it("unchanged: a plan that comes after the limit still answers the first request", async () => {
    const { ended, id, close } = await ask(); await wait(16_000); await first(id); expect(ended).toHaveLength(1); expect(ended[0]).toMatchObject({ result: EARLY, stopped: true }); await close();
  });
  it("unchanged: leaving the page ends everything", async () => {
    const { ended, id, close } = await ask(); await wait(15_000); await close(); expect(ended).toEqual(["AbortError"]); expect(cancelled()).toContain(id);
  });
  it("unchanged: one job at a time for both views, and the second view gets the new plan too", async () => {
    const { result } = open(); await wait(15_000); expect(result.current.page.search!.state).toBe("stopped"); expect(jobs()).toHaveLength(1);
    await act(async () => result.current.page.searchAgain!()); expect(cancelled()).toEqual([1]); await say(1, { cancelled: true }); expect(jobs()).toHaveLength(2);
    const again = jobs().at(-1)!.requestId; await say(again, { stage: "plan", partial: true, result: BETTER }); await done(again);
    expect(result.current.page.result).toBe(BETTER); expect(result.current.fits).toMatchObject({ loading: false, metrics: METRICS });
  });
});
it("never sends the page the text of a programming error", async () => {
  const post = vi.fn(); vi.stubGlobal("self", { postMessage: post }); vi.resetModules();
  vi.doMock("lib/rosterScheduleOptimizer/executionAdapter", () => ({ executeRosterPlanning: async () => { throw new TypeError("Cannot read properties of undefined (reading 'start')"); } }));
  const { runWorkerRequest } = await import("./rosterPlanning.worker");
  await runWorkerRequest({ data: { snapshot, intent, requestId: 7 }, ports: [] } as never);
  expect(post.mock.calls).toEqual([[{ requestId: 7, error: PLAN_SEARCH_FAILED }]]); expect(PLAN_SEARCH_FAILED).not.toMatch(/undefined|error/i);
  vi.doUnmock("lib/rosterScheduleOptimizer/executionAdapter");
});

it("reads plainly in the status strip", () => {
  const take = vi.fn(), again = vi.fn(), base = { goal: "games" as const, loaded: true, hasPlan: true, hasSelectedPlan: false, takeOffer: take, searchAgain: again }, timing = { firstMs: null, finishedMs: null };
  const { rerender } = render(<PlanSearchStatus {...base} search={null} />), strip = () => screen.getByRole("status").textContent;
  expect(strip()).toBe("");
  rerender(<PlanSearchStatus {...base} search={{ state: "searching", early: true, offer: null, timing }} />);
  expect(strip()).toBe("Still searching. The suggested plan already works, but a better one may turn up.");
  rerender(<PlanSearchStatus {...base} hasSelectedPlan search={{ state: "stopped", early: true, offer: { games: 2, points: 3.04, adds: 1 }, timing }} />);
  expect(strip()).toBe("Better plan found: +2 active games, +3 projected points, 1 more add. Your chosen plan won't change. Show better planSearch stopped at 15 seconds, before every better plan was checked. The better plan above is the best found. Search again");
  screen.getByRole("button", { name: "Show better plan" }).click(); screen.getByRole("button", { name: "Search again" }).click();
  expect([take, again].map(spy => spy.mock.calls.length)).toEqual([1, 1]);
  const stopped = { state: "stopped" as const, early: false, offer: null, timing };
  rerender(<PlanSearchStatus {...base} hasPlan={false} search={stopped} />);
  expect(strip()).toBe("Search stopped at 15 seconds, before every better plan was checked. None of the plans checked beats holding your roster. Search again");
  rerender(<PlanSearchStatus {...base} loaded={false} hasPlan={false} search={stopped} />);
  expect(strip()).toBe("Still loading your schedule and projections, which is taking longer than 15 seconds. A first plan shows as soon as they arrive. Search again");
  const failed = { ...stopped, state: "failed" as const };
  rerender(<PlanSearchStatus {...base} search={failed} />);
  expect(strip()).toBe("The search ran into a problem and stopped early. The suggested plan is the best found before that. Search again");
  rerender(<PlanSearchStatus {...base} hasPlan={false} search={failed} />);
  expect(strip()).toBe("The search ran into a problem and stopped early. None of the plans checked before that beats holding your roster. Search again");
  rerender(<PlanSearchStatus {...base} loaded={false} hasPlan={false} search={failed} />);
  expect(strip()).toBe("No plan to show: the search ran into a problem. If it happens again, switch the goal or change a player. Search again");
  rerender(<PlanSearchStatus {...base} search={{ state: "found", early: false, offer: null, timing }} />);
  expect(strip()).toBe("");
  expect(offerText({ games: -1, points: 4, adds: 0 }, "points")).toBe("+4 projected points, 1 fewer active game");
  expect(offerText({ games: 0, points: 0, adds: -1 }, "games")).toBe("1 fewer add");
  expect(offerText({ games: 1, points: null, adds: 0 }, "games")).toBe("+1 active game, points unknown");
  // Projected goalie starts never read as active games (TJ #342).
  expect(offerText({ games: 1.95, points: 4, adds: 0, starts: { skaterGames: 1, goalieStarts: 0.95, unknownPlayerIds: [] } }, "games")).toBe("+1 active game, +0.95 projected goalie starts, +4 projected points");
  expect(offerText({ games: -0.3, points: 2, adds: 0, starts: { skaterGames: 0, goalieStarts: -0.3, unknownPlayerIds: [] } }, "points")).toBe("+2 projected points, −0.3 projected goalie starts");
  expect(offerText({ games: 1, points: 4, adds: 0, starts: { skaterGames: 1, goalieStarts: 0, unknownPlayerIds: ["g"] } }, "games")).toBe("+1 active game, a goalie start chance not known, +4 projected points");
});
