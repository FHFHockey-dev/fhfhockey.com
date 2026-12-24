import { act, renderHook, waitFor } from "@testing-library/react";
import moment from "moment";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import Fetch from "lib/cors-fetch";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import { useHomepageGames } from "./useHomepageGames";

const hockeyToday = () => planningDay(new Date().toISOString());

vi.mock("lib/cors-fetch", () => ({ default: vi.fn() }));

describe("useHomepageGames", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("preserves selected-date navigation and exposes schedule errors", async () => {
    const today = hockeyToday();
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

  it("keeps the server-rendered slate visible during same-date refresh but blocks a different date", async () => {
    const today = hockeyToday();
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
    const today = hockeyToday();
    const builtAt = new Date().toISOString();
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

  describe("on the hockey day, which turns at 3:00 a.m. New York time", () => {
    const Page = ({ builtAt, day }: { builtAt: string; day: string }) => {
      const { currentDate, gamesHeaderText, games } = useHomepageGames({ initialGames: [{ id: 7 }], nextGameDate: day, initialUpdatedAt: builtAt });
      return <p>{`${gamesHeaderText} ${currentDate} ${games.map(({ id }) => id).join()}`}</p>;
    };
    const open = async (builtAt: string, openedAt: string, day: string) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(builtAt) });
      vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const box = document.createElement("div");
      box.innerHTML = renderToString(<Page builtAt={builtAt} day={day} />);
      const served = box.textContent;
      vi.setSystemTime(new Date(openedAt));
      const recovered = vi.fn();
      let root!: ReturnType<typeof hydrateRoot>;
      await act(async () => { root = hydrateRoot(box, <Page builtAt={builtAt} day={day} />, { onRecoverableError: recovered }); });
      const shown = box.textContent, faults = recovered.mock.calls.length + errors.mock.calls.length;
      act(() => root.unmount());
      vi.useRealTimers();
      return { served, shown, faults };
    };
    it.each([
      ["7:30 p.m.", "2026-12-24T00:30:00Z"], ["11:30 p.m.", "2026-12-24T04:30:00Z"], ["2:30 a.m.", "2026-12-24T07:30:00Z"],
    ])("keeps tonight's games from the server's first draw at %s", async (_time, now) => {
      const tonight = "Today's 2026-12-23 7";
      expect(await open(now, now, "2026-12-23")).toEqual({ served: tonight, shown: tonight, faults: 0 });
    });
    it("draws what the server sent, then moves on, when a page built before the turn opens after it", async () => {
      expect(await open("2026-12-24T07:59:00Z", "2026-12-24T17:00:00Z", "2026-12-23"))
        .toEqual({ served: "Today's 2026-12-23 7", shown: "Today's 2026-12-24 ", faults: 0 });
    });
  });

  it("does not render a server slate for a different selected date", () => {
    const today = hockeyToday();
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
    const today = hockeyToday();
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
    const today = hockeyToday();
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
