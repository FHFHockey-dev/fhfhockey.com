import { afterEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));

import {
  buildWgoTeamGameLogUrl,
  fetchAllWgoStatsPages,
  fetchCompletedWgoSeasonGameDates,
  mapWgoRowsByPlayerId,
  parseWgoSeasonId,
  resolveWgoGameIdentity,
} from "lib/cron/wgoIngestion";

describe("WGO ingestion integrity", () => {
  afterEach(() => vi.clearAllMocks());

  it("derives and validates season and game type from the NHL game ID", () => {
    expect(
      resolveWgoGameIdentity({
        row: { gameDate: "2026-01-01", gameId: 2025020001 },
        expectedDate: "2026-01-01",
        expectedSeasonId: 20252026,
        allowedGameTypes: [2],
        source: "summary",
      }),
    ).toEqual({
      gameDate: "2026-01-01",
      gameId: 2025020001,
      gameType: 2,
      seasonId: 20252026,
    });
  });

  it("rejects a season mismatch instead of persisting a mis-keyed row", () => {
    expect(() =>
      resolveWgoGameIdentity({
        row: { gameId: 2024020001 },
        expectedDate: "2026-01-01",
        expectedSeasonId: 20252026,
        allowedGameTypes: [2],
        source: "summary",
      }),
    ).toThrow("resolves to season 20242025, not 20252026");
  });

  it("fetches exactly the pages declared by the NHL response", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const start = Number(new URL(url).searchParams.get("start"));
      const rows = Array.from(
        { length: start === 0 ? 2 : 1 },
        (_, index) => start + index,
      );
      return {
        headers: { get: () => "application/json" },
        json: async () => ({ data: rows, total: 3 }),
        ok: true,
        status: 200,
        statusText: "OK",
      };
    });

    await expect(
      fetchAllWgoStatsPages<number>({
        buildUrl: (start) => `https://example.test/stats?start=${start}`,
        label: "test totals",
        pageSize: 2,
      }),
    ).resolves.toEqual([0, 1, 2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("accepts only canonical consecutive-year season IDs", () => {
    expect(parseWgoSeasonId("20252026")).toBe(20252026);
    expect(parseWgoSeasonId("20252027")).toBeNull();
    expect(parseWgoSeasonId("20252026junk")).toBeNull();
  });

  it("rejects duplicate aggregate rows for one player", () => {
    expect(() =>
      mapWgoRowsByPlayerId(
        [{ playerId: 8477492 }, { playerId: 8477492 }],
        "totals",
      ),
    ).toThrow("duplicate player row 8477492");
  });

  it("builds the team game-log URL NHL accepted on 2026-12-17 (get28: 200, 1,100 rows)", () => {
    expect(buildWgoTeamGameLogUrl(20262027, 2, 0)).toBe("https://api.nhle.com/stats/rest/en/team/summary?cayenneExp=gameTypeId%3D2+and+seasonId%3C%3D20262027+and+seasonId%3E%3D20262027&factCayenneExp=gamesPlayed%3E%3D1&isAggregate=false&isGame=true&limit=100&sort=%5B%7B%22property%22%3A%22gameDate%22%2C%22direction%22%3A%22ASC%22%7D%2C%7B%22property%22%3A%22gameId%22%2C%22direction%22%3A%22ASC%22%7D%2C%7B%22property%22%3A%22teamId%22%2C%22direction%22%3A%22ASC%22%7D%5D&start=0");
    expect(decodeURIComponent(buildWgoTeamGameLogUrl(20262027, 3, 100))).toContain("cayenneExp=gameTypeId=3+and+seasonId<=20262027+and+seasonId>=20262027");
  });

  it("returns played regular-season and playoff game dates from team game logs, never the /game report", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      expect(url).toContain("/stats/rest/en/team/summary?");
      const type = new URL(url).searchParams.get("cayenneExp")!.match(/gameTypeId=(\d)/)![1];
      const data = type === "2"
        ? [
            { gameDate: "2026-01-01", gameId: 2025020001, teamId: 1 },
            { gameDate: "2026-01-01", gameId: 2025020001, teamId: 2 },
            { gameDate: "2025-09-01", gameId: 2025020000, teamId: 1 },
          ]
        : [{ gameDate: "2026-05-01", gameId: 2025030001, teamId: 1 }];
      return { headers: { get: () => "application/json" }, json: async () => ({ data, total: data.length }), ok: true, status: 200, statusText: "OK" };
    });

    await expect(
      fetchCompletedWgoSeasonGameDates({ endDate: "2026-06-30", seasonId: 20252026, startDate: "2025-10-01" }),
    ).resolves.toEqual(["2026-01-01", "2026-05-01"]);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/stats/rest/en/game?"))).toBe(false);
  });

  it("rejects a team game row whose gameId belongs to another game type", async () => {
    fetchMock.mockResolvedValue({
      headers: { get: () => "application/json" },
      json: async () => ({ data: [{ gameDate: "2026-01-01", gameId: 2025030001, teamId: 1 }], total: 1 }),
      ok: true, status: 200, statusText: "OK",
    });
    await expect(
      fetchCompletedWgoSeasonGameDates({ endDate: "2026-06-30", seasonId: 20252026, startDate: "2025-10-01" }),
    ).rejects.toThrow("expected 2");
  });
});
