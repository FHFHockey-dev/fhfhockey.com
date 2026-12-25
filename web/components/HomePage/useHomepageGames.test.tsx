import { act, renderHook, waitFor } from "@testing-library/react";
import moment from "moment";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Fetch from "lib/cors-fetch";
import { useHomepageGames } from "./useHomepageGames";


vi.mock("lib/cors-fetch", () => ({ default: vi.fn() }));

// 10:00 a.m. in New York and midnight in Tokyo: the same day for every visitor these tests may run as.
const NOW = new Date("2026-12-23T15:00:00Z"), TODAY = "2026-12-23";

describe("useHomepageGames", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("preserves selected-date navigation and exposes schedule errors", async () => {
    const today = TODAY;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: "Schedule temporarily unavailable." }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useHomepageGames({
        initialGames: [],
        nextGameDate: today,
      }),
    );

    expect(result.current.currentDate).toBe(today);
    expect(result.current.gamesHeaderText).toBe("Today's");

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBe("Schedule temporarily unavailable.");
    });

    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/games?date=${today}`);

    act(() => result.current.changeDate(1));

    expect(result.current.currentDate).toBe(
      moment(today).add(1, "day").format("YYYY-MM-DD"),
    );
    expect(result.current.gamesHeaderText).toBe("Tomorrow's");
  });

  it.each([
    [-7, "Past"],
    [-2, "Past"],
    [-1, "Yesterday's"],
    [0, "Today's"],
    [1, "Tomorrow's"],
    [2, "Upcoming"],
    [9, "Upcoming"],
  ])("titles the day %i from today %s", (days, title) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    const { result } = renderHook(() => useHomepageGames({ initialGames: [], nextGameDate: TODAY }));
    if (days) act(() => result.current.changeDate(days));
    expect(result.current.gamesHeaderText).toBe(title);
  });

  it("keeps the server-rendered slate visible during same-date refresh but blocks a different date", async () => {
    const today = TODAY;
    const tomorrow = moment(today).add(1, "day").format("YYYY-MM-DD");
    let finishRefresh!: (response: Response) => void;
    const refresh = new Promise<Response>((resolve) => { finishRefresh = resolve; });
    const fetchMock = vi.fn()
      .mockReturnValueOnce(refresh)
      .mockImplementationOnce(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(Fetch).mockResolvedValue({
      json: async () => ({ standings: [] }),
    } as Response);

    const { result } = renderHook(() =>
      useHomepageGames({ initialGames: [{ id: 1 }], nextGameDate: today }),
    );

    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/games?date=${today}`);
    expect(result.current.games.map(({ id }) => id)).toEqual([1]);
    expect(result.current.loading).toBe(false);

    await act(async () => {
      finishRefresh({ ok: true, json: async () => [{ id: 2 }] } as Response);
    });
    expect(result.current.games.map(({ id }) => id)).toEqual([2]);

    act(() => result.current.changeDate(1));
    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/games?date=${tomorrow}`);
    expect(result.current.loading).toBe(true);
  });

  describe("after a failed refresh", () => {
    const today = TODAY;
    const builtAt = "2026-12-23T14:59:00.000Z";
    const mount = (...answers: Array<() => Promise<unknown>>) => {
      const fetchMock = vi.fn();
      answers.forEach((answer) => fetchMock.mockImplementationOnce(answer));
      vi.stubGlobal("fetch", fetchMock);
      vi.mocked(Fetch).mockResolvedValue({ json: async () => ({ standings: [] }) } as Response);
      return renderHook(() => useHomepageGames({
        initialGames: [{ id: 1 }], nextGameDate: today, initialUpdatedAt: builtAt,
      }));
    };
    const ok = (body: unknown) => async () => ({ ok: true, json: async () => body });
    const down = async () => ({ ok: false, status: 502, json: async () => ({ error: "Error fetching games" }) });

    it.each([
      ["an error response", down],
      ["a network failure", async () => { throw new Error("offline"); }],
      ["a body that is not a list", ok({ error: "upstream" })],
      ["an empty list for a date that has games", ok([])],
    ])("keeps the last good list and its own time after %s", async (_, answer) => {
      const { result } = mount(answer);
      await waitFor(() => expect(result.current.notUpdated).toBe(true));
      expect(result.current.games).toEqual([{ id: 1 }]);
      expect(result.current.lastUpdatedAt).toBe(builtAt);
      expect(result.current.error).toBeNull();
      expect(result.current.loading).toBe(false);
    });

    it("clears the notice when a retry succeeds", async () => {
      const { result } = mount(down, ok([{ id: 2 }]));
      await waitFor(() => expect(result.current.notUpdated).toBe(true));
      act(() => result.current.retry());
      expect(result.current.games).toEqual([{ id: 1 }]);
      expect(result.current.notUpdated).toBe(true);
      await waitFor(() => expect(result.current.notUpdated).toBe(false));
      expect(result.current.games.map(({ id }) => id)).toEqual([2]);
      expect(result.current.lastUpdatedAt).not.toBe(builtAt);
    });

    it("never carries the kept list to another date", async () => {
      const { result } = mount(down, down);
      await waitFor(() => expect(result.current.notUpdated).toBe(true));
      act(() => result.current.changeDate(1));
      expect(result.current.games).toEqual([]);
      expect(result.current.notUpdated).toBe(false);
      await waitFor(() => expect(result.current.error).toBe("Error fetching games"));
      expect(result.current.games).toEqual([]);
      expect(result.current.lastUpdatedAt).toBeNull();
    });

    it("stops calling the kept list Today's once the day turns", async () => {
      const { result, rerender } = mount(down);
      await waitFor(() => expect(result.current.notUpdated).toBe(true));
      vi.spyOn(Date, "now").mockReturnValue(moment().add(1, "day").valueOf());
      rerender();
      expect(result.current.currentDate).toBe(today);
      expect(result.current.gamesHeaderText).toBe("Yesterday's");
    });

    it("still reports a date that truly has no games", async () => {
      const fetchMock = vi.fn().mockImplementation(ok([]));
      vi.stubGlobal("fetch", fetchMock);
      vi.mocked(Fetch).mockResolvedValue({ json: async () => ({ standings: [] }) } as Response);
      const { result } = renderHook(() => useHomepageGames({ initialGames: [], nextGameDate: today }));
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current).toMatchObject({ games: [], error: null, notUpdated: false });
    });
  });

  describe("opening on the visitor's own day (TJ #480)", () => {
    // Every draw, in order, so a day's games can never appear under another day's date even for a moment.
    const Page = ({ builtAt, draws }: { builtAt: string; draws: string[] }) => {
      const { currentDate, gamesHeaderText, games, loading, changeDate } = useHomepageGames({ initialGames: [{ id: 7 }], nextGameDate: "2026-12-23", initialUpdatedAt: builtAt });
      const text = `${gamesHeaderText} ${currentDate} ${games.map(({ id }) => id).join() || (loading ? "loading" : "none")}`;
      draws.push(text);
      return <button onClick={() => changeDate(1)}>{text}</button>;
    };
    const open = async (openedAt: Date, press = false) => {
      const builtAt = "2026-12-23T17:00:00Z", draws: string[] = [], asked: string[] = [];
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(builtAt) });
      vi.stubGlobal("fetch", vi.fn((url: string) => { asked.push(url.slice(-10)); return new Promise(() => {}); }));
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined), recovered = vi.fn();
      const box = document.createElement("div");
      document.body.append(box);
      box.innerHTML = renderToString(<Page builtAt={builtAt} draws={[]} />);
      const served = box.textContent;
      vi.setSystemTime(openedAt);
      let root!: ReturnType<typeof hydrateRoot>;
      await act(async () => { root = hydrateRoot(box, <Page builtAt={builtAt} draws={draws} />, { onRecoverableError: recovered }); });
      if (press) act(() => box.querySelector("button")!.click());
      const faults = recovered.mock.calls.length + errors.mock.calls.length;
      act(() => root.unmount());
      box.remove();
      vi.useRealTimers();
      return { served, draws: [...new Set(draws)], asked, faults };
    };
    const tonight = "Today's 2026-12-23 7";
    it.each([["in the evening", new Date(2026, 11, 23, 19, 30)], ["at 2:59 a.m.", new Date(2026, 11, 24, 2, 59)]])("moves nothing %s, when the visitor's day is the server's", async (_time, at) => {
      expect(await open(at)).toEqual({ served: tonight, draws: [tonight], asked: ["2026-12-23"], faults: 0 });
    });
    it("switches after the first draw when the visitor's day is another, and shows no games until its own arrive", async () => {
      expect(await open(new Date(2026, 11, 24, 3, 0))).toEqual({ served: tonight, draws: [tonight, "Today's 2026-12-24 loading"], asked: ["2026-12-24"], faults: 0 });
    });
    it.each([
      ["says so while it checks again, when the server found none", true, ["none"], "none"],
      ["is loading, when the server could not tell", false, ["none", "loading"], "none"],
    ])("a day without games %s", async (_name, noGamesOnServedDay, seen, last) => {
      vi.setSystemTime(new Date("2026-12-24T17:00:00Z"));
      let answer!: () => void;
      vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { answer = () => resolve({ ok: true, json: async () => [] }); })));
      vi.mocked(Fetch).mockResolvedValue({ json: async () => ({ standings: [] }) } as Response);
      const draws: string[] = [];
      const { result } = renderHook(() => {
        const view = useHomepageGames({ initialGames: [{ id: 9 }], nextGameDate: "2026-12-26", initialUpdatedAt: "2026-12-24T16:59:00Z", noGamesOnServedDay });
        draws.push(view.games.length ? "games" : view.loading ? "loading" : "none");
        return view;
      });
      expect([...new Set(draws)]).toEqual(seen);
      await act(async () => answer());
      expect(draws.at(-1)).toBe(last);
      // The server spoke only for its own day: any other day, and a return to this one, loads as usual.
      act(() => result.current.changeDate(1));
      expect(result.current.loading).toBe(true);
      act(() => result.current.changeDate(-1));
      expect(result.current.loading).toBe(true);
    });
    it("keeps the day the visitor picks", async () => {
      const { draws, asked } = await open(new Date(2026, 11, 24, 3, 0), true);
      expect(draws.at(-1)).toBe("Tomorrow's 2026-12-25 loading");
      expect(asked).toEqual(["2026-12-24", "2026-12-25"]);
    });
  });

  it("does not render a server slate for a different selected date", () => {
    const today = TODAY;
    const yesterday = moment(today).subtract(1, "day").format("YYYY-MM-DD");
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);

    const { result } = renderHook(() =>
      useHomepageGames({ initialGames: [{ id: 1 }], nextGameDate: yesterday }),
    );

    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/games?date=${today}`);
    expect(result.current.games).toEqual([]);
    expect(result.current.loading).toBe(true);
  });

  it("keeps a late error for the original date from overwriting the newly selected date", async () => {
    const today = TODAY;
    const tomorrow = moment(today).add(1, "day").format("YYYY-MM-DD");
    let finishOriginal!: (response: Response) => void;
    const original = new Promise<Response>((resolve) => { finishOriginal = resolve; });
    const fetchMock = vi.fn()
      .mockReturnValueOnce(original)
      .mockResolvedValueOnce({ ok: true, json: async () => [{ id: 2 }] });
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(Fetch).mockResolvedValue({
      json: async () => ({ standings: [] }),
    } as Response);

    const { result } = renderHook(() =>
      useHomepageGames({ initialGames: [{ id: 1 }], nextGameDate: today }),
    );
    act(() => result.current.changeDate(1));
    await waitFor(() => expect(result.current.games.map(({ id }) => id)).toEqual([2]));
    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/games?date=${tomorrow}`);

    await act(async () => {
      finishOriginal({
        ok: false,
        status: 503,
        json: async () => ({ error: "Original date failed." }),
      } as Response);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.games.map(({ id }) => id)).toEqual([2]);
  });

  // W3-3 D5 / rule 23: official live SOG replaces the stored pair only as a
  // pair; one official side never sits beside one stored side.
  it.each([
    ["only the home side is official", { homeTeam: { sog: 30 }, awayTeam: {} }, { home: 24, away: 20 }],
    ["both sides are official", { homeTeam: { sog: 31 }, awayTeam: { sog: 29 } }, { home: 31, away: 29 }],
  ])("overlays live SOG as a pair when %s", async (_label, landing, expected) => {
    const today = TODAY;
    const storedAt = new Date().toISOString();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => [
          {
            id: 7,
            gameState: "LIVE",
            homeTeam: { abbrev: "BOS" },
            awayTeam: { abbrev: "NYR" },
            analytics: {
              gameId: 7,
              homeShotsOnGoal: 24,
              awayShotsOnGoal: 20,
              shotsUpdatedAt: storedAt,
            },
          },
        ],
      }),
    );
    vi.mocked(Fetch).mockImplementation((async (url: string) => ({
      json: async () => (url.includes("/landing") ? landing : { standings: [] }),
    })) as any);

    const { result } = renderHook(() =>
      useHomepageGames({ initialGames: [], nextGameDate: today }),
    );

    await waitFor(() => expect(result.current.games).toHaveLength(1));
    const analytics = result.current.games[0].analytics;
    expect(analytics.homeShotsOnGoal).toBe(expected.home);
    expect(analytics.awayShotsOnGoal).toBe(expected.away);
  });
});
