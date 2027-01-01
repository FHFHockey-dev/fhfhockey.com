import React from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameLogEntry, PlayerInfo } from "components/PlayerStats/types";

const { fromMock } = vi.hoisted(() => ({ fromMock: vi.fn() }));
vi.mock("lib/supabase", () => ({ default: { from: fromMock } }));
vi.mock("hooks/useMissedGames", () => ({
  useMissedGames: () => ({ missedGames: [], isLoading: false, error: null }),
}));
vi.mock("next/router", () => ({ useRouter: () => ({ query: { playerId: "123" } }) }));
vi.mock("next-seo", () => ({ NextSeo: () => null }));
vi.mock("components/StatsPage/PlayerSearchBar", () => ({ default: () => null }));
vi.mock("components/PlayerStats/PlayerRadarChart", () => ({ PlayerRadarChart: () => null }));
vi.mock("components/PlayerStats/PlayerContextualStats", () => ({ PlayerContextualStats: () => null }));

import { getServerSideProps } from "pages/stats/player/[playerId]";
import { PlayerStatsTable } from "components/PlayerStats/PlayerStatsTable";
import { PlayerPerformanceHeatmap } from "components/PlayerStats/PlayerPerformanceHeatmap";

const row = { date: "2024-11-12", game_id: 1234, games_played: 1, points: 2, goals: 1, assists: 1, team_abbrev: "BOS" } as unknown as GameLogEntry;
const player = { id: 123, fullName: "Invented Skater", position: "C", team_id: null } as unknown as PlayerInfo;
const debugCalls = (calls: unknown[][]) => calls.filter(([label]) => typeof label === "string" && /^(\[SSR\]|\[PlayerStatsPage\]|\[PlayerStatsTable\]|\[PlayerPerformanceHeatmap\]|\[ContributionGraph\])/.test(label));

function configureQueries(withFailures = false) {
  const trace: unknown[][] = [];
  fromMock.mockReset().mockImplementation((table: string) => {
    trace.push(["from", table]);
    const answer = table === "players" ? { data: player, error: null }
      : table === "seasons" ? { data: { id: 20242025, startDate: "2024-10-01", endDate: "2025-06-30" }, error: null }
      : table === "wgo_skater_stats_totals" ? { data: [{ season: 20242025, games_played: 1 }], error: null }
      : table === "wgo_skater_stats" ? { data: [row], error: null }
      : table === "nst_gamelog_as_counts" && withFailures ? { data: null, error: { message: "invented NST warning" } }
      : { data: [], error: null };
    let rangeFailed = false;
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "gte", "lte", "lt", "or", "limit", "range"]) {
      query[method] = (...args: unknown[]) => {
        trace.push([table, method, ...args]);
        if (method === "range" && table === "wgo_skater_stats" && withFailures) rangeFailed = true;
        return query;
      };
    }
    const getAnswer = () => rangeFailed ? { data: null, error: new Error("invented WGO error") } : answer;
    query.maybeSingle = async () => getAnswer();
    query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(getAnswer()).then(resolve,reject);
    return query;
  });
  return trace;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fromMock.mockReset();
});

describe("quieter player server logging", () => {
  it.each(["production", "test"] as const)("suppresses player row and NST diagnostic logs in %s without changing query trace or props", async env => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "development");
    const devTrace = configureQueries();
    const dev = await getServerSideProps({ query: { playerId: "123", season: "20242025" } } as any);
    const devCalls = debugCalls(log.mock.calls);
    expect(devCalls.some(([name]) => String(name).includes("First row"))).toBe(true);
    expect(devCalls.some(([name]) => String(name).includes("Successfully merged NST data"))).toBe(true);
    log.mockClear();
    vi.stubEnv("NODE_ENV", env);
    const trace = configureQueries();
    const result = await getServerSideProps({ query: { playerId: "123", season: "20242025" } } as any);
    expect(result).toEqual(dev);
    expect(trace).toEqual(devTrace);
    expect(debugCalls(log.mock.calls)).toEqual([]);
  });

  it("preserves actual warning and error logging in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    configureQueries(true);
    const result = await getServerSideProps({ query: { playerId: "123", season: "20242025" } } as any);
    expect(result).toMatchObject({ props: { usedGameLogFallback: true } });
    expect(warn).toHaveBeenCalledWith("[SSR] Error fetching NST counts:", "invented NST warning");
    expect(error).toHaveBeenCalledWith("Error fetching data from wgo_skater_stats:", expect.any(Error));
    expect(debugCalls(log.mock.calls)).toEqual([]);
  });

  it.each(["production", "test"] as const)("suppresses direct route-only component diagnostics in %s without changing SSR markup", env => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const props = { gameLog: [row], playoffGameLog: [], selectedStats: ["points"], isGoalie: false, seasonId: 20242025, missedGames: [], asOfDate: "2024-11-15" };
    const renderPageParts = () => renderToString(<><PlayerStatsTable {...props}/><PlayerPerformanceHeatmap {...props} player={player} selectedStat="points" availableSeasonsFormatted={[{value:20242025,label:"2024-25",displayName:"2024-25 Season"}]}/></>);
    vi.stubEnv("NODE_ENV", "development");
    const dev = renderPageParts();
    const devCalls = debugCalls(log.mock.calls);
    expect(devCalls.some(([name]) => String(name).includes("[PlayerStatsTable] Combining games"))).toBe(true);
    expect(devCalls.some(([name]) => String(name).includes("[PlayerPerformanceHeatmap] Enhanced Debug data"))).toBe(true);
    log.mockClear();
    vi.stubEnv("NODE_ENV", env);
    const result = renderPageParts();
    expect(result).toEqual(dev);
    expect(debugCalls(log.mock.calls)).toEqual([]);
  });
});
