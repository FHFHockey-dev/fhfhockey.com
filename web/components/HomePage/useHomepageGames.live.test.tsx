import { act, cleanup, renderHook } from "@testing-library/react";
import moment from "moment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Fetch from "lib/cors-fetch";
import { useHomepageGames } from "./useHomepageGames";

vi.mock("lib/cors-fetch", () => ({ default: vi.fn() }));

const MIN = 60_000;
const NOW = new Date(2026, 11, 21, 20, 0, 0);
const today = moment(NOW).format("YYYY-MM-DD");
const tomorrow = moment(NOW).add(1, "day").format("YYYY-MM-DD");
const startsIn = (minutes: number) => new Date(NOW.getTime() + minutes * MIN).toISOString();
const game = (over: Record<string, unknown> = {}) => ({
  id: 1, gameState: "LIVE", gameScheduleState: "OK", startTimeUTC: startsIn(-60),
  homeTeam: { abbrev: "BOS", score: 0 }, awayTeam: { abbrev: "NYR", score: 0 }, ...over,
});

let slates: Record<string, any[]>;
let scores: () => unknown;
let calls: string[];
let holdFull: Promise<void> | null;
let visibility: DocumentVisibilityState;
const live = () => calls.filter((url) => url.startsWith("/api/v1/homepage/live-scores"));
const full = () => calls.filter((url) => url.startsWith("/api/v1/games"));
const row = (home: number, over: Record<string, unknown> = {}) => ({
  id: 1, gameState: "LIVE", gameScheduleState: "OK", startTimeUTC: startsIn(-60),
  clock: { timeRemaining: "05:00", inIntermission: false }, periodDescriptor: { number: 2, periodType: "REG" },
  homeTeam: { score: home, sog: 10 }, awayTeam: { score: 0, sog: 8 }, ...over,
});
const answer = (...games: unknown[]) => () => ({ ok: true, json: async () => ({ updatedAt: new Date().toISOString(), games }) });
const down = () => ({ ok: false, status: 502, json: async () => ({}) });
// In steps, because React runs the effect that sets the next timer only when act() ends.
const pass = async (ms: number) => {
  for (let left = ms; left >= 0; left -= 5_000) {
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(left, 5_000)); });
    if (left <= 5_000) break;
  }
};
const show = (state: DocumentVisibilityState) => act(async () => {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
});
const mount = async () => {
  const view = renderHook(() => useHomepageGames({ initialGames: [], nextGameDate: today }));
  await pass(0);
  return view;
};

describe("useHomepageGames live refresh", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    calls = [];
    holdFull = null;
    visibility = "visible";
    slates = { [today]: [game()], [tomorrow]: [] };
    scores = answer(row(1));
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    vi.mocked(Fetch).mockReset().mockResolvedValue({ json: async () => ({ standings: [] }) } as Response);
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.startsWith("/api/v1/games")) {
        return Promise.resolve(holdFull).then(() => ({ ok: true, json: async () => slates[url.split("date=")[1]] }));
      }
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        Promise.resolve(scores()).then(resolve, reject);
      });
    }));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("refreshes only the scores, once a minute, while a game is live", async () => {
    const { result } = await mount();
    const other = vi.mocked(Fetch).mock.calls.length;
    await pass(MIN - 1);
    expect(live()).toHaveLength(0);
    await pass(1);
    expect(live()).toEqual([`/api/v1/homepage/live-scores?date=${today}`]);
    expect(result.current.games[0]).toMatchObject({ homeTeam: { abbrev: "BOS", score: 1 }, clock: { timeRemaining: "05:00" } });
    expect(result.current.loading).toBe(false);
    await pass(59 * MIN);
    expect(live()).toHaveLength(60);
    expect(full()).toHaveLength(1);
    expect(vi.mocked(Fetch).mock.calls).toHaveLength(other);
  });

  it("shows the time the scores were read, not the time they arrived", async () => {
    const readAt = startsIn(0.5);
    scores = () => ({ ok: true, json: async () => ({ updatedAt: readAt, games: [row(1)] }) });
    const { result } = await mount();
    await pass(MIN);
    expect(result.current.lastUpdatedAt).toBe(readAt);
  });

  it("stops once the last live game is final", async () => {
    const { result } = await mount();
    scores = answer(row(3, { gameState: "FINAL" }));
    await pass(MIN);
    expect(result.current.games[0]).toMatchObject({ gameState: "FINAL", homeTeam: { score: 3 } });
    await pass(180 * MIN);
    expect(live()).toHaveLength(1);
  });

  it("finds puck drop with a check five minutes after the start, then refreshes every minute", async () => {
    slates[today] = [game({ gameState: "FUT", startTimeUTC: startsIn(10) })];
    scores = answer(row(0, { gameState: "PRE", startTimeUTC: startsIn(10) }));
    const { result } = await mount();
    await pass(15 * MIN - 1);
    expect(live()).toHaveLength(0);
    await pass(1);
    expect(live()).toHaveLength(1);
    scores = answer(row(0, { startTimeUTC: startsIn(10) }));
    await pass(5 * MIN);
    expect(live()).toHaveLength(2);
    expect(result.current.games[0].gameState).toBe("LIVE");
    await pass(3 * MIN);
    expect(live()).toHaveLength(5);
  });

  it("does nothing on a slate with no live or due game", async () => {
    slates[today] = [game({ gameState: "OFF" }), game({ id: 2, gameState: "FUT", gameScheduleState: "PPD" })];
    await mount();
    await pass(300 * MIN);
    expect(live()).toHaveLength(0);
  });

  it("pauses in a hidden tab and refreshes once on return when the scores are over a minute old", async () => {
    await mount();
    await show("hidden");
    await pass(30 * MIN);
    expect(live()).toHaveLength(0);
    await show("visible");
    expect(live()).toHaveLength(1);
    await pass(MIN - 1);
    expect(live()).toHaveLength(1);
    await pass(1);
    expect(live()).toHaveLength(2);
  });

  it("does not refresh on a quick return", async () => {
    await mount();
    await pass(20_000);
    await show("hidden");
    await show("visible");
    expect(live()).toHaveLength(0);
    await pass(40_000);
    expect(live()).toHaveLength(1);
  });

  it("refreshes on return when a game should have started while the tab was hidden", async () => {
    slates[today] = [game({ gameState: "FUT", startTimeUTC: startsIn(10) })];
    await mount();
    await show("hidden");
    await pass(120 * MIN);
    await show("visible");
    expect(live()).toHaveLength(1);
  });

  it("stops on a date with no live game and never applies the old date's late answer", async () => {
    let finish!: (value: unknown) => void;
    scores = () => new Promise((resolve) => { finish = resolve; });
    const { result } = await mount();
    await pass(MIN);
    act(() => result.current.changeDate(1));
    finish(answer(row(9))());
    await pass(10 * MIN);
    expect(result.current.currentDate).toBe(tomorrow);
    expect(result.current.games).toEqual([]);
    expect(live()).toHaveLength(1);
  });

  it("keeps one request in flight and gives up on one that hangs", async () => {
    scores = () => new Promise(() => {});
    const { result } = await mount();
    await pass(MIN + 5_000);
    act(() => result.current.retry());
    await pass(5_000);
    expect(live()).toHaveLength(1);
    expect(full()).toHaveLength(1);
    await pass(5_000);
    expect(result.current.notUpdated).toBe(true);
  });

  it("never asks for scores while the full list is loading, even across a hidden spell", async () => {
    const { result } = await mount();
    let release!: () => void;
    holdFull = new Promise((resolve) => { release = resolve; });
    act(() => result.current.changeDate(1));
    await pass(2 * MIN);
    act(() => result.current.changeDate(-1));
    await pass(2 * MIN);
    await show("hidden");
    await show("visible");
    await pass(2 * MIN);
    expect(result.current.games).toHaveLength(1);
    expect(live()).toHaveLength(0);
    release();
    await pass(MIN);
    expect(live()).toHaveLength(1);
  });

  it("keeps the last scores and their time after a failure, backs off, and recovers by itself", async () => {
    const { result } = await mount();
    const loadedAt = result.current.lastUpdatedAt;
    scores = down;
    await pass(MIN);
    expect(result.current).toMatchObject({ notUpdated: true, error: null, loading: false, lastUpdatedAt: loadedAt });
    expect(result.current.games[0].homeTeam.score).toBe(0);
    await pass(12 * MIN);
    // Failures at 1, 2, 4, 8 and 13 minutes.
    expect(live()).toHaveLength(5);
    scores = answer(row(2));
    await pass(5 * MIN);
    expect(result.current.notUpdated).toBe(false);
    expect(result.current.games[0].homeTeam.score).toBe(2);
    await pass(MIN);
    expect(live()).toHaveLength(7);
  });

  it("treats an answer with no read time as a failed refresh", async () => {
    const { result } = await mount();
    scores = () => ({ ok: true, json: async () => ({ games: [row(1)] }) });
    await pass(MIN);
    expect(result.current.notUpdated).toBe(true);
    expect(result.current.games[0].homeTeam.score).toBe(0);
  });

  it("keeps a live game the answer left out, marked, while the other game updates every minute", async () => {
    slates[today] = [game({ homeTeam: { abbrev: "BOS", score: 3 } }), game({ id: 2 })];
    const { result } = await mount();
    const loadedAt = result.current.lastUpdatedAt;
    scores = answer(row(1, { id: 2 }));
    await pass(3 * MIN);
    expect(live()).toHaveLength(3);
    expect(result.current.notUpdated).toBe(false);
    expect(result.current.games).toHaveLength(2);
    expect(result.current.games[0]).toMatchObject({ gameState: "LIVE", homeTeam: { score: 3 }, scoreNotUpdatedSince: loadedAt });
    expect(result.current.games[1]).toMatchObject({ homeTeam: { score: 1 } });
    scores = answer(row(4), row(1, { id: 2 }));
    await pass(MIN);
    expect(result.current.games[0]).toMatchObject({ homeTeam: { score: 4 } });
    expect(result.current.games[0].scoreNotUpdatedSince).toBeUndefined();
  });

  it.each([
    ["has other games", answer({ ...row(5, { id: 9 }), gameState: "FINAL" })],
    ["is empty", answer()],
  ])("keeps every live game when all are left out of an answer that %s, and backs off", async (_, partial) => {
    slates[today] = [game({ homeTeam: { abbrev: "BOS", score: 3 } }), game({ id: 2 })];
    const { result } = await mount();
    const loadedAt = result.current.lastUpdatedAt;
    scores = partial;
    await pass(13 * MIN);
    // Attempts at 1, 2, 4, 8 and 13 minutes.
    expect(live()).toHaveLength(5);
    expect(result.current).toMatchObject({ notUpdated: true, lastUpdatedAt: loadedAt, error: null });
    expect(result.current.games.map((g) => [g.id, g.gameState, g.scoreNotUpdatedSince])).toEqual([
      [1, "LIVE", loadedAt], [2, "LIVE", loadedAt],
    ]);
    expect(result.current.games[0].homeTeam.score).toBe(3);
  });

  it("asks once per wait after one bad reply, then returns to every minute", async () => {
    const { result } = await mount();
    scores = down;
    await pass(MIN);
    scores = answer(row(1));
    await pass(MIN - 1);
    expect(live()).toHaveLength(1);
    await pass(1);
    expect(live()).toHaveLength(2);
    expect(result.current.notUpdated).toBe(false);
  });

  it("still finds puck drop on tomorrow's list left open overnight", async () => {
    slates[tomorrow] = [game({ gameState: "FUT", startTimeUTC: startsIn(17 * 60) })];
    const { result } = await mount();
    act(() => result.current.changeDate(1));
    await pass(0);
    await pass(17 * 60 * MIN);
    expect(live()).toHaveLength(0);
    await pass(5 * MIN);
    expect(live()).toEqual([`/api/v1/homepage/live-scores?date=${tomorrow}`]);
  });

  it("reloads the list once, not the scores, on a tab reopened days later", async () => {
    await mount();
    await show("hidden");
    await act(async () => { vi.setSystemTime(NOW.getTime() + 3 * 24 * 60 * MIN); });
    await show("visible");
    await pass(30 * MIN);
    expect(live()).toHaveLength(0);
    expect(full()).toHaveLength(2);
  });

  it("retries the scores straight away after Try again and resets the wait", async () => {
    const { result } = await mount();
    scores = down;
    await pass(8 * MIN);
    expect(live()).toHaveLength(4);
    scores = answer(row(2));
    act(() => result.current.retry());
    await pass(0);
    expect(live()).toHaveLength(5);
    expect(full()).toHaveLength(1);
    expect(result.current.notUpdated).toBe(false);
    await pass(MIN);
    expect(live()).toHaveLength(6);
  });

  it("makes no request after the page is left", async () => {
    const { unmount } = await mount();
    unmount();
    await pass(10 * MIN);
    expect(live()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
