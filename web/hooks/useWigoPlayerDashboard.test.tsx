import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor, act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Player, TableAggregateData } from "components/WiGO/types";
import useWigoPlayerDashboard, { getPlayerIdFromQueryValue } from "./useWigoPlayerDashboard";

const {
  mockReplace,
  mockRouter,
  singleMock,
  eqMock,
  selectMock,
  fromMock,
  mockFetchPlayerAggregatedStats,
  mockGetCurrentSeason
} = vi.hoisted(() => {
  const mockReplace = vi.fn().mockResolvedValue(true);
  const mockRouter = {
    query: {} as Record<string, string>,
    pathname: "/wigoCharts",
    replace: mockReplace
  };

  const singleMock = vi.fn();
  const eqMock = vi.fn(() => ({
    single: singleMock
  }));
  const selectMock = vi.fn(() => ({
    eq: eqMock
  }));
  const fromMock = vi.fn((_table?: string) => ({
    select: selectMock
  }) as any);

  return {
    mockReplace,
    mockRouter,
    singleMock,
    eqMock,
    selectMock,
    fromMock,
    mockFetchPlayerAggregatedStats: vi.fn(),
    mockGetCurrentSeason: vi.fn()
  };
});

vi.mock("next/router", () => ({
  useRouter: () => mockRouter
}));

vi.mock("lib/supabase", () => ({
  default: {
    from: fromMock
  }
}));

// The mocked sources are already the built result, so building passes them through.
const { mockGameLog, mockTotals, mockBuildAggregate } = vi.hoisted(() => ({
  mockGameLog: vi.fn(),
  mockTotals: vi.fn(),
  mockBuildAggregate: vi.fn((sources: unknown, _totals: unknown, _season: number) => sources)
}));
vi.mock("utils/fetchWigoPlayerStats", () => ({
  fetchPlayerAggregateSources: mockFetchPlayerAggregatedStats,
  buildWigoAggregatedStatsResult: mockBuildAggregate,
  fetchPlayerPerGameTotals: mockTotals,
  fetchPlayerGameLogConsistencyData: mockGameLog
}));

vi.mock("lib/NHL/client", () => ({
  getCurrentSeason: mockGetCurrentSeason
}));

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false
      }
    }
  });
}

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

function createPlayer(overrides: Partial<Player> = {}): Player {
  return {
    id: 123,
    firstName: "Jack",
    lastName: "Hughes",
    fullName: "Jack Hughes",
    position: "C",
    birthDate: "2001-05-14",
    birthCity: null,
    birthCountry: null,
    heightInCentimeters: 178,
    weightInKilograms: 80,
    team_id: 1,
    image_url: "https://example.com/headshot.png",
    ...overrides
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe("useWigoPlayerDashboard", () => {
  it.each([undefined, "", "abc", "123abc", "0", "-1", "1.5", "Infinity", "9007199254740992"])(
    "rejects invalid player query value %s", value => {
      expect(getPlayerIdFromQueryValue(value)).toBeNull();
    }
  );

  it("accepts positive safe player IDs and the first array query value", () => {
    expect(getPlayerIdFromQueryValue("8476453")).toBe(8476453);
    expect(getPlayerIdFromQueryValue(["8476453", "1"])).toBe(8476453);
  });
  const freshness = {
    careerUpdatedAt: "2026-11-01T08:52:00Z", recentUpdatedAt: "2026-11-01T08:52:00Z",
    stdGp: 14, totalsGp: 14, stdStale: false
  };
  beforeEach(() => {
    mockRouter.query = {};
    mockReplace.mockClear();
    fromMock.mockClear();
    selectMock.mockClear();
    eqMock.mockClear();
    singleMock.mockReset();
    mockFetchPlayerAggregatedStats.mockReset();
    mockTotals.mockReset();
    mockTotals.mockResolvedValue(null);
    mockBuildAggregate.mockClear();
    mockGameLog.mockReset();
    mockGameLog.mockResolvedValue([]);
    mockGetCurrentSeason.mockReset();
    mockGetCurrentSeason.mockResolvedValue({ seasonId: 20242025 });
  });

  it("loads selected player, branding, season, and aggregated stats from the URL query", async () => {
    const player = createPlayer();
    const aggregates = [{ label: "Goals", STD: 31 }] as TableAggregateData[];

    mockRouter.query = { playerId: String(player.id) };
    singleMock.mockResolvedValue({ data: player, error: null });
    mockFetchPlayerAggregatedStats.mockResolvedValue({ rows: aggregates, freshness });

    const queryClient = createQueryClient();
    const { result } = renderHook(() => useWigoPlayerDashboard(), {
      wrapper: createWrapper(queryClient)
    });

    await waitFor(() => {
      expect(result.current.selectedPlayer?.id).toBe(player.id);
    });

    expect(result.current.currentSeasonId).toBe(20242025);
    expect(result.current.headshotUrl).toBe(player.image_url);
    expect(result.current.teamName).toBe("New Jersey Devils");
    expect(result.current.teamAbbreviation).toBe("NJD");
    expect(result.current.teamIdForLog).toBe(1);
    expect(result.current.rawCombinedData).toEqual(aggregates);
    expect(result.current.aggFreshness).toEqual(freshness);
    expect(result.current.aggDataError).toBeNull();
    // WiGO-scoped defaults (S2): long freshness, no refetch on focus.
    for (const key of ["wigoPlayerDetails", "wigoPlayerAggregatedStats", "wigoGameLog", "wigoPerGameTotals"]) {
      // staleTime and refetchOnWindowFocus are observer options in TanStack v5;
      // the pre-season key has no observer, so take the live one.
      const options = queryClient.getQueryCache().findAll({ queryKey: [key] })
        .flatMap((query) => query.observers)[0]?.options as any;
      expect(options?.staleTime).toBe(30 * 60_000);
      expect(options?.refetchOnWindowFocus).toBe(false);
    }
  });

  it("surfaces aggregate query failures without preserving stale table data", async () => {
    const player = createPlayer();

    mockRouter.query = { playerId: String(player.id) };
    singleMock.mockResolvedValue({ data: player, error: null });
    mockFetchPlayerAggregatedStats.mockRejectedValue(
      new Error("aggregate boom")
    );

    const queryClient = createQueryClient();
    const { result } = renderHook(() => useWigoPlayerDashboard(), {
      wrapper: createWrapper(queryClient)
    });

    await waitFor(() => {
      expect(result.current.selectedPlayer?.id).toBe(player.id);
      expect(result.current.aggDataError).toBe(
        "Unable to load comparison stats right now."
      );
    });

    expect(result.current.rawCombinedData).toEqual([]);
  });

  it("clears player and aggregate state while the next player is still loading", async () => {
    const firstPlayer = createPlayer({ id: 123, fullName: "Jack Hughes" });
    const secondPlayer = createPlayer({
      id: 456,
      firstName: "Nico",
      lastName: "Hischier",
      fullName: "Nico Hischier"
    });

    const secondPlayerDeferred = createDeferred<{
      data: Player;
      error: null;
    }>();
    const secondAggregateDeferred = createDeferred<{ rows: TableAggregateData[]; freshness: typeof freshness }>();

    mockRouter.query = { playerId: String(firstPlayer.id) };
    singleMock
      .mockResolvedValueOnce({ data: firstPlayer, error: null })
      .mockImplementationOnce(() => secondPlayerDeferred.promise);
    mockFetchPlayerAggregatedStats
      .mockResolvedValueOnce({ rows: [{ label: "Goals", STD: 31 }], freshness })
      .mockImplementationOnce(() => secondAggregateDeferred.promise);

    const queryClient = createQueryClient();
    const { result, rerender } = renderHook(() => useWigoPlayerDashboard(), {
      wrapper: createWrapper(queryClient)
    });

    await waitFor(() => {
      expect(result.current.selectedPlayer?.id).toBe(firstPlayer.id);
      expect(result.current.rawCombinedData).toEqual([
        { label: "Goals", STD: 31 }
      ]);
    });
    // One aggregate read per player; it does not wait for the season (S4).
    expect(mockFetchPlayerAggregatedStats).toHaveBeenCalledTimes(1);
    expect(mockFetchPlayerAggregatedStats).toHaveBeenCalledWith(firstPlayer.id);

    mockRouter.query = { playerId: String(secondPlayer.id) };
    rerender();

    await waitFor(() => {
      expect(result.current.selectedPlayerId).toBe(secondPlayer.id);
      expect(result.current.selectedPlayer).toBeNull();
      expect(result.current.rawCombinedData).toEqual([]);
    });

    act(() => {
      secondPlayerDeferred.resolve({ data: secondPlayer, error: null });
      secondAggregateDeferred.resolve({ rows: [{ label: "Goals", STD: 27 }] as TableAggregateData[], freshness });
    });

    await waitFor(() => {
      expect(result.current.selectedPlayer?.id).toBe(secondPlayer.id);
      expect(result.current.rawCombinedData).toEqual([
        { label: "Goals", STD: 27 }
      ]);
    });
  });

  it("updates the URL and hydrates the cached player selection when a search result is chosen", async () => {
    const selectedPlayer = createPlayer({ id: 789, fullName: "Timo Meier" });
    const queryClient = createQueryClient();
    const { result, rerender } = renderHook(() => useWigoPlayerDashboard(), {
      wrapper: createWrapper(queryClient)
    });

    act(() => {
      result.current.handlePlayerSelect(
        selectedPlayer,
        "https://example.com/timo.png"
      );
    });

    expect(mockReplace).toHaveBeenCalledWith(
      {
        pathname: "/wigoCharts",
        query: { playerId: selectedPlayer.id }
      },
      undefined,
      { shallow: true }
    );

    mockRouter.query = { playerId: String(selectedPlayer.id) };
    singleMock.mockResolvedValue({ data: selectedPlayer, error: null });
    mockFetchPlayerAggregatedStats.mockResolvedValue({ rows: [], freshness });
    rerender();

    await waitFor(() => {
      expect(result.current.selectedPlayer?.id).toBe(selectedPlayer.id);
      expect(result.current.headshotUrl).toBe("https://example.com/timo.png");
    });
  });

  it("brands a traded player with the team of their latest game this season", async () => {
    // Mercer's shape: players.team_id still NJD (1), latest 2026-27 game for WPG.
    const player = createPlayer({ id: 8482110, fullName: "Dawson Mercer", team_id: 1 });
    mockGameLog.mockResolvedValue([
      { game_id: 2026020010, date: "2026-10-20", team_abbrev: "NJD" },
      { game_id: 2026020099, date: "2026-10-30", team_abbrev: "WPG" }
    ]);
    mockGetCurrentSeason.mockResolvedValue({ seasonId: 20262027 });
    mockRouter.query = { playerId: String(player.id) };
    singleMock.mockResolvedValue({ data: player, error: null });
    mockFetchPlayerAggregatedStats.mockResolvedValue({ rows: [], freshness });

    const { result } = renderHook(() => useWigoPlayerDashboard(), {
      wrapper: createWrapper(createQueryClient())
    });

    await waitFor(() => expect(result.current.teamAbbreviation).toBe("WPG"));
    expect(result.current.teamName).toBe("Winnipeg Jets");
    expect(result.current.teamIdForLog).toBe(52);
    expect(mockGameLog).toHaveBeenCalledWith(player.id, "20262027");
  });

  it("starts the aggregate read before the season resolves, and builds the table once it does", async () => {
    const player = createPlayer();
    const season = createDeferred<{ seasonId: number }>();
    mockGetCurrentSeason.mockReturnValue(season.promise);
    mockRouter.query = { playerId: String(player.id) };
    singleMock.mockResolvedValue({ data: player, error: null });
    mockFetchPlayerAggregatedStats.mockResolvedValue({ rows: [{ label: "Goals", STD: 8 }], freshness });

    const { result } = renderHook(() => useWigoPlayerDashboard(), {
      wrapper: createWrapper(createQueryClient())
    });

    await waitFor(() => expect(mockFetchPlayerAggregatedStats).toHaveBeenCalledWith(player.id));
    expect(result.current.currentSeasonId).toBeNull();
    expect(result.current.rawCombinedData).toEqual([]);
    act(() => season.resolve({ seasonId: 20262027 }));
    await waitFor(() => expect(result.current.rawCombinedData).toEqual([{ label: "Goals", STD: 8 }]));
  });
  it("keeps A's warm view and exact fetch counts when returning A→B→A before B resolves", async () => {
    const a = createPlayer({id: 900101, firstName: "Fiction", lastName: "Alpha", fullName: "Fiction Alpha", team_id: 1});
    const b = createPlayer({id: 900102, firstName: "Fiction", lastName: "Beta", fullName: "Fiction Beta", team_id: 52});
    const rowA = {rows: [{label: "Goals", STD: 12}] as TableAggregateData[], freshness};
    const rowB = {rows: [{label: "Goals", STD: 73}] as TableAggregateData[], freshness};
    const detailsB = createDeferred<{data: Player; error: null}>();
    const aggregatesB = createDeferred<typeof rowB>();
    const totalsB = createDeferred<null>();
    const logB = createDeferred<unknown[]>();
    mockRouter.query = {playerId: String(a.id)};
    singleMock.mockResolvedValueOnce({data: a, error: null}).mockImplementationOnce(() => detailsB.promise);
    mockFetchPlayerAggregatedStats.mockResolvedValueOnce(rowA).mockImplementationOnce(() => aggregatesB.promise);
    mockTotals.mockResolvedValueOnce(null).mockImplementationOnce(() => totalsB.promise);
    mockGameLog.mockResolvedValueOnce([]).mockImplementationOnce(() => logB.promise);
    const queryClient = createQueryClient();
    const {result, rerender} = renderHook(() => useWigoPlayerDashboard(), {wrapper: createWrapper(queryClient)});
    await waitFor(() => {
      expect(result.current.selectedPlayer?.id).toBe(a.id);
      expect(result.current.rawCombinedData).toEqual(rowA.rows);
      expect(queryClient.getQueryState(["wigoGameLog", a.id, 20242025])?.status).toBe("success");
    });
    expect(result.current.teamIdForLog).toBe(1);
    mockRouter.query = {playerId: String(b.id)};
    rerender();
    await waitFor(() => {
      expect(result.current.selectedPlayerId).toBe(b.id);
      expect(result.current.selectedPlayer).toBeNull();
      expect(result.current.rawCombinedData).toEqual([]);
      expect(result.current.teamIdForLog).toBeNull();
      expect(mockGameLog).toHaveBeenCalledWith(b.id, "20242025");
      expect(mockFetchPlayerAggregatedStats).toHaveBeenCalledWith(b.id);
      expect(mockTotals).toHaveBeenCalledWith(b.id, 20242025);
    });
    // Return via router query (history-like), not a new search result or a cache seed.
    mockRouter.query = {playerId: String(a.id)};
    rerender();
    const expectA = () => {
      expect(result.current.selectedPlayerId).toBe(a.id);
      expect(result.current.selectedPlayer?.id).toBe(a.id);
      expect(result.current.rawCombinedData).toEqual(rowA.rows);
      expect(result.current.teamIdForLog).toBe(1);
    };
    await waitFor(expectA);
    act(() => {
      detailsB.resolve({data: b, error: null});
      aggregatesB.resolve(rowB);
      totalsB.resolve(null);
      logB.resolve([{game_id: 1234, date: "2024-11-01", team_abbrev: "WPG"}]);
    });
    // Prove the late B replies actually settled rather than relying on sleeps.
    await waitFor(() => {
      for (const key of [["wigoPlayerDetails", b.id], ["wigoPlayerAggregatedStats", b.id], ["wigoPerGameTotals", b.id, 20242025], ["wigoGameLog", b.id, 20242025]]) {
        expect(queryClient.getQueryState(key)?.status).toBe("success");
      }
      expectA();
    });
    expect(mockGetCurrentSeason).toHaveBeenCalledTimes(1);
    expect(singleMock).toHaveBeenCalledTimes(2);
    expect(eqMock.mock.calls).toEqual([["id", a.id], ["id", b.id]]);
    expect(mockFetchPlayerAggregatedStats.mock.calls).toEqual([[a.id], [b.id]]);
    expect(mockTotals.mock.calls).toEqual([[a.id, 20242025], [b.id, 20242025]]);
    expect(mockGameLog.mock.calls).toEqual([[a.id, "20242025"], [b.id, "20242025"]]);
    // A fresh B cache also works when the user goes forward again.
    mockRouter.query = {playerId: String(b.id)};
    rerender();
    await waitFor(() => {
      expect(result.current.selectedPlayer?.id).toBe(b.id);
      expect(result.current.rawCombinedData).toEqual(rowB.rows);
      expect(result.current.teamIdForLog).toBe(52);
    });
    expect(singleMock).toHaveBeenCalledTimes(2);
    expect(mockGetCurrentSeason).toHaveBeenCalledTimes(1);
    expect(mockFetchPlayerAggregatedStats).toHaveBeenCalledTimes(2);
    expect(mockTotals).toHaveBeenCalledTimes(2);
    expect(mockGameLog).toHaveBeenCalledTimes(2);
  });

  it("leaves season-dependent values unset and makes no season-scoped calls after a failed initial lookup", async () => {
    const player = createPlayer({id: 900103, firstName: "Fiction", lastName: "Gamma", fullName: "Fiction Gamma"});
    mockRouter.query = {playerId: String(player.id)};
    singleMock.mockResolvedValue({data: player, error: null});
    mockFetchPlayerAggregatedStats.mockResolvedValue({rows: [{label: "Goals", STD: 99}], freshness});
    mockGetCurrentSeason.mockRejectedValue(new Error("invented season unavailable"));
    const queryClient = createQueryClient();
    const {result} = renderHook(() => useWigoPlayerDashboard(), {wrapper: createWrapper(queryClient)});
    await waitFor(() => {
      expect(queryClient.getQueryState(["currentSeason"])?.status).toBe("error");
      expect(queryClient.getQueryState(["wigoPlayerAggregatedStats", player.id])?.status).toBe("success");
      expect(result.current.selectedPlayer?.id).toBe(player.id);
    });
    expect(result.current.currentSeasonId).toBeNull();
    expect(result.current.rawCombinedData).toEqual([]);
    expect(result.current.aggFreshness).toBeNull();
    expect(mockBuildAggregate).not.toHaveBeenCalled();
    expect(mockTotals).not.toHaveBeenCalled();
    expect(mockGameLog).not.toHaveBeenCalled();
    expect(mockGetCurrentSeason).toHaveBeenCalledTimes(1);
    expect(mockFetchPlayerAggregatedStats.mock.calls).toEqual([[player.id]]);
  });

  it("reuses player inputs at season rollover but never builds the new season with the old totals", async () => {
    const player = createPlayer({id: 900104, firstName: "Fiction", lastName: "Delta", fullName: "Fiction Delta"});
    const source = {rows: [{label: "Goals", STD: 45}], freshness};
    const oldTotals = {fixture: "old season totals"};
    const newTotals = {fixture: "new season totals"};
    const nextTotals = createDeferred<typeof newTotals>();
    const nextSeason = createDeferred<{seasonId: number}>();
    mockRouter.query = {playerId: String(player.id)};
    singleMock.mockResolvedValue({data: player, error: null});
    mockFetchPlayerAggregatedStats.mockResolvedValue(source);
    mockGetCurrentSeason.mockResolvedValueOnce({seasonId: 20242025}).mockImplementationOnce(() => nextSeason.promise);
    mockTotals.mockResolvedValueOnce(oldTotals).mockImplementationOnce(() => nextTotals.promise);
    const queryClient = createQueryClient();
    const {result} = renderHook(() => useWigoPlayerDashboard(), {wrapper: createWrapper(queryClient)});
    await waitFor(() => {
      expect(result.current.currentSeasonId).toBe(20242025);
      expect(result.current.rawCombinedData).toEqual(source.rows);
      expect(mockBuildAggregate).toHaveBeenCalledWith(source, oldTotals, 20242025);
    });
    act(() => { void queryClient.invalidateQueries({queryKey: ["currentSeason"], exact: true}); });
    await waitFor(() => expect(mockGetCurrentSeason).toHaveBeenCalledTimes(2));
    act(() => nextSeason.resolve({seasonId: 20252026}));
    await waitFor(() => {
      expect(result.current.currentSeasonId).toBe(20252026);
      expect(result.current.rawCombinedData).toEqual([]);
      expect(mockTotals).toHaveBeenCalledWith(player.id, 20252026);
    });
    expect(mockBuildAggregate).not.toHaveBeenCalledWith(source, oldTotals, 20252026);
    act(() => nextTotals.resolve(newTotals));
    await waitFor(() => {
      expect(result.current.rawCombinedData).toEqual(source.rows);
      expect(mockBuildAggregate).toHaveBeenCalledWith(source, newTotals, 20252026);
      expect(queryClient.getQueryState(["wigoGameLog", player.id, 20252026])?.status).toBe("success");
    });
    expect(mockBuildAggregate).not.toHaveBeenCalledWith(source, oldTotals, 20252026);
    expect(singleMock).toHaveBeenCalledTimes(1);
    expect(mockFetchPlayerAggregatedStats.mock.calls).toEqual([[player.id]]);
    expect(mockTotals.mock.calls).toEqual([[player.id, 20242025], [player.id, 20252026]]);
    expect(mockGameLog.mock.calls).toEqual([[player.id, "20242025"], [player.id, "20252026"]]);
    expect(mockGetCurrentSeason).toHaveBeenCalledTimes(2);
  });

});
