import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createClientMock } = vi.hoisted(() => ({
  createClientMock: vi.fn()
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: createClientMock
}));

import ownershipSnapshotsHandler from "../../../../../pages/api/v1/transactions/ownership-snapshots";
import { fetchOwnershipContextMap } from "lib/dashboard/playerOwnership";
import { clearClientFetchCache } from "lib/dashboard/clientFetchCache";
import ownershipTrendsHandler, {
  clearOwnershipTrendCache,
  buildAdpTimelines,
  calculateTrendMovement,
  fetchYahooPlayerRows,
  fetchYahooToNhlMap,
  latestOwnershipTimelineDate,
  matchesPositionFilter
} from "../../../../../pages/api/v1/transactions/ownership-trends";
import {
  formatTrendPlayerMetadata,
  normalizeTrendPositions,
  normalizeTrendTeamAbbreviation
} from "../../../../../lib/transactions/ownershipTrendMetadata";

function createMockRes() {
  return {
    statusCode: 200,
    body: null as any,
    headers: {} as Record<string, string | string[]>,
    setHeader(key: string, value: string | string[]) {
      this.headers[key] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    }
  } as any;
}

describe("ownership-trends data contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearOwnershipTrendCache();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  });

  it("paginates beyond the 1000-row PostgREST cap with deterministic ranges", async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({
      player_id: String(index + 1),
      season: 2025
    }));
    const ranges: Array<[number, number]> = [];
    const seasons: number[] = [];
    const supabase = {
      from(table: string) {
        expect(table).toBe("yahoo_players_with_normalized_history");
        return {
          from: 0,
          to: 0,
          select() {
            return this;
          },
          order() {
            return this;
          },
          range(from: number, to: number) {
            this.from = from;
            this.to = to;
            ranges.push([from, to]);
            return this;
          },
          eq(column: string, value: number) {
            expect(column).toBe("season");
            seasons.push(value);
            return this;
          },
          then(resolve: (value: { data: unknown[]; error: null }) => unknown) {
            return Promise.resolve(
              resolve({ data: rows.slice(this.from, this.to + 1), error: null })
            );
          }
        };
      }
    };

    const result = await fetchYahooPlayerRows({
      supabase,
      select: "player_id,season",
      season: 2025
    });

    expect(result).toHaveLength(1001);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999]
    ]);
    expect(seasons).toEqual([2025, 2025]);
  });

  it("hydrates each history once without OFFSET aggregates and preserves page order", async () => {
    const rows = Array.from({ length: 4438 }, (_, index) => ({
      player_key: `477.p.${index}`, player_id: String(index), season: 2026,
      ownership_timeline: [{ date: "2025-01-01", value: 10 }, { date: "2026-11-10", value: 20 }],
    }));
    let historyRowsRead = 0;
    const historyOffsets: number[] = [];
    const historySizes: number[] = [];
    const client = { from() {
      let select = "", from = 0, to = 999, keys: string[] | null = null;
      const query = {
        select(value: string) { select = value; return query; },
        order: () => query,
        eq(column: string, value: number) { expect([column, value]).toEqual(["season", 2026]); return query; },
        range(start: number, end: number) { from = start; to = end; return query; },
        in(column: string, values: string[]) { expect(column).toBe("player_key"); keys = values; return query; },
        then(resolve: (value: unknown) => unknown) {
          if (select === "player_key") return Promise.resolve({ data: rows.slice(from, to + 1).map(({ player_key }) => ({ player_key })), error: null }).then(resolve);
          expect(keys).not.toBeNull();
          const selected = rows.filter(row => keys!.includes(row.player_key)).reverse();
          historyRowsRead += selected.length;
          historyOffsets.push(from); historySizes.push(keys!.length);
          return Promise.resolve({ data: selected.slice(from, to + 1), error: null }).then(resolve);
        },
      };
      return query;
    } };
    const result = await fetchYahooPlayerRows({ supabase: client, select: "player_key,player_id,ownership_timeline:normalized_ownership_timeline", season: 2026 });
    expect(result).toEqual(rows);
    expect(historyRowsRead).toBe(4438);
    expect(historyOffsets).toEqual(Array(9).fill(0));
    expect(Math.max(...historySizes)).toBe(500);
  });

  it("rejects a truncated history chunk instead of silently dropping players", async () => {
    const client = { from() {
      let select = "";
      const query = {
        select(value: string) { select = value; return query; },
        order: () => query, range: () => query, in: () => query,
        then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: select === "player_key" ? [{ player_key: "477.p.1" }] : [], error: null }).then(resolve); },
      };
      return query;
    } };
    await expect(fetchYahooPlayerRows({ supabase: client, select: "player_key,ownership_timeline:normalized_ownership_timeline" })).rejects.toThrow("Incomplete ownership history page");
  });

  it("uses exact seasonal mapping keys and rejects ambiguous or malformed identities", async () => {
    const query = { select: () => query, in: vi.fn(async () => ({ error: null, data: [
      { yahoo_player_id: "477.p.112", nhl_player_id: "12" },
      { yahoo_player_id: "465.p.112", nhl_player_id: "13" },
      { yahoo_player_id: "477.p.113", nhl_player_id: "14" },
      { yahoo_player_id: "477.p.113", nhl_player_id: "15" },
      { yahoo_player_id: "477.p.114", nhl_player_id: null },
      { yahoo_player_id: "112", nhl_player_id: "99" },
    ] })) };
    const result = await fetchYahooToNhlMap({ from: () => query }, ["477.p.112", "465.p.112", "477.p.113", "477.p.114", "112", ""]);
    expect(query.in).toHaveBeenCalledWith("yahoo_player_id", ["477.p.112", "465.p.112", "477.p.113", "477.p.114"]);
    expect([...result]).toEqual([["477.p.112", 12], ["465.p.112", 13]]);
  });

  it("treats Yahoo forward eligibility as C/LW/RW/F rather than exact F only", () => {
    expect(matchesPositionFilter("F", ["C", "LW"], [])).toBe(true);
    expect(matchesPositionFilter("F", null, ["RW"])).toBe(true);
    expect(matchesPositionFilter("F", ["D"], ["D"])).toBe(false);
    expect(matchesPositionFilter("D", ["D"], [])).toBe(true);
  });

  it("normalizes Yahoo object metadata without implicit object coercion", () => {
    const positions = normalizeTrendPositions([
      { position: "C" },
      { position: { code: "LW" } },
      { position: "C" },
      "RW"
    ]);

    expect(positions).toEqual(["C", "LW", "RW"]);
    expect(
      normalizeTrendTeamAbbreviation({ abbreviation: "tor" })
    ).toBe("TOR");
    expect(
      formatTrendPlayerMetadata({
        teamAbbrev: { code: "NJD" },
        eligiblePositions: [{ position: "G" }]
      }).label
    ).toBe("NJD · G");
    expect(positions.join(", ")).not.toContain("[object Object]");
  });

  it("derives freshness from the latest source timeline date rather than request time", () => {
    expect(
      latestOwnershipTimelineDate([
        { ownership_timeline: [{ date: "2026-03-12" }, { date: "2026-03-10" }] },
        { ownership_timeline: [{ date: "2026-03-14" }] }
      ])
    ).toBe("2026-03-14");
  });

  it("builds daily ADP timelines and treats earlier average picks as risers", () => {
    const timelines = buildAdpTimelines([
      {
        player_key: "477.p.1",
        captured_at: "2026-08-16T00:00:00Z",
        average_draft_pick: "100"
      },
      {
        player_key: "477.p.1",
        captured_at: "2026-08-19T00:00:00Z",
        average_draft_pick: "80"
      },
      {
        player_key: "477.p.1",
        captured_at: "2026-08-19T12:00:00Z",
        average_draft_pick: "79"
      },
      {
        player_key: "477.p.2",
        captured_at: "2026-08-19T00:00:00Z",
        average_draft_pick: 0
      }
    ]);

    expect(timelines.get("477.p.1")).toEqual([
      { date: "2026-08-16", value: 100 },
      { date: "2026-08-19", value: 79 }
    ]);
    expect(timelines.has("477.p.2")).toBe(false);
    expect(calculateTrendMovement("adp", 80, 100)).toEqual({
      delta: 20,
      deltaPct: 20
    });
    expect(calculateTrendMovement("adp", 120, 100)).toEqual({
      delta: -20,
      deltaPct: -20
    });
    expect(calculateTrendMovement("ownership", 52, 50)).toEqual({
      delta: 2,
      deltaPct: 2
    });
  });

  it.each([
    [
      "ownership trends",
      ownershipTrendsHandler,
      {},
      { success: false, error: "OWNERSHIP_TRENDS_UNAVAILABLE" }
    ],
    [
      "ownership snapshots",
      ownershipSnapshotsHandler,
      { playerIds: "8478402" },
      { success: false, error: "OWNERSHIP_SNAPSHOTS_UNAVAILABLE" }
    ]
  ])(
    "returns a stable public error when %s dependencies fail",
    async (_name, handler, query, expectedBody) => {
      const internalDetail =
        "private_relation failed with Bearer internal-service-token";
      createClientMock.mockReturnValue({
        from() {
          throw new Error(internalDetail);
        }
      });
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const res = createMockRes();

      await handler({ method: "GET", query } as any, res);

      expect(res.statusCode).toBe(500);
      expect(res.body).toEqual(expectedBody);
      expect(JSON.stringify(res.body)).not.toContain(internalDetail);
      consoleError.mockRestore();
    }
  );
});

describe("ownership snapshot provenance", () => {
  const request = (playerIds: string) => ({ method: "GET", query: { playerIds, season: "2026" } }) as any;
  function database(tables: Record<string, Array<Record<string, unknown>>>) {
    const reads: string[] = [];
    createClientMock.mockReturnValue({ from(table: string) {
      reads.push(table);
      // These small fixture histories fit in both the full and bounded views.
      const fixtureTable = table === "yahoo_players_with_trend_history" ? "yahoo_players_with_normalized_history" : table;
      let rows = tables[fixtureTable] ?? [];
      let range = [0, 999];
      const orders: Array<{ key: string; direction: number; nulls: number }> = [];
      const compare = (left: Record<string, unknown>, right: Record<string, unknown>) => {
        for (const { key, direction, nulls } of orders) {
          const a = left[key] ?? null, b = right[key] ?? null;
          if (a === b) continue;
          if (a === null || b === null) return a === null ? nulls : -nulls;
          return (a < b ? -1 : 1) * direction;
        }
        return 0;
      };
      const query = {
        select: () => query,
        order: (key: string, options: { ascending?: boolean; nullsFirst?: boolean } = {}) => {
          const ascending = options.ascending !== false;
          orders.push({ key, direction: ascending ? 1 : -1, nulls: (options.nullsFirst ?? !ascending) ? -1 : 1 });
          return query;
        },
        range: (from: number, to: number) => { range = [from, to]; return query; },
        gte: () => query, gt: () => query,
        in: (key: string, ids: unknown[]) => { rows = rows.filter(row => ids.map(String).includes(String(row[key]))); return query; },
        eq: (key: string, value: unknown) => { rows = rows.filter(row => row[key] === value); return query; },
        then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: [...rows].sort(compare).slice(range[0], range[1] + 1), count: rows.length, error: null }).then(resolve)
      };
      return query;
    } });
    return reads;
  }
  beforeEach(() => {
    vi.clearAllMocks();
    clearOwnershipTrendCache();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-tests.supabase.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-service-role-key";
  });

  it("shares source scans across concurrent windows without sharing their result filters", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    const reads = database({
      yahoo_players_with_normalized_history: [{ player_id: "112", player_key: "477.p.112", season: 2026,
        ownership_timeline: [{ date: "2026-11-05", value: 30 }, { date: "2026-11-07", value: 45 }, { date: "2026-11-10", value: 50 }] }],
      yahoo_nhl_player_map_read: [{ nhl_player_id: 12, yahoo_player_id: "477.p.112" }],
    });
    try {
      const three = createMockRes();
      const five = createMockRes();
      await Promise.all([
        ownershipTrendsHandler({ method: "GET", query: { window: "3", season: "2026" } } as any, three),
        ownershipTrendsHandler({ method: "GET", query: { window: "5", season: "2026" } } as any, five),
      ]);
      expect(three.body.risers[0]).toMatchObject({ playerId: 12, delta: 5 });
      expect(three.body).toMatchObject({ mappedPlayerCount: 1, unmappedPlayerCount: 0 });
      expect(five.body.risers[0]).toMatchObject({ playerId: 12, delta: 20 });
      expect(reads).toEqual(["yahoo_players_with_normalized_history", "yahoo_players_with_trend_history", "yahoo_nhl_player_map_read"]);
      const again = createMockRes();
      await ownershipTrendsHandler({ method: "GET", query: { window: "3", season: "2026" } } as any, again);
      expect(again.body.sourceDate).toBe("2026-11-10");
      expect(reads).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  it("counts only current-season source identities, independently of trend eligibility and result filters", async () => {
    // Synthetic census: the retained 2,065-unmapped smoke is an aggregate,
    // not evidence that each row is a distinct missing NHL player or mover.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    const timeline = [{ date: "2026-11-07", value: 10 }, { date: "2026-11-10", value: 20 }];
    const reads = database({
      yahoo_players_with_normalized_history: [
        { player_key: "477.p.112", player_id: "112", season: 2026, display_position: "C", ownership_timeline: timeline },
        { player_key: "465.p.112", player_id: "112", season: 2025, ownership_timeline: [] },
        { player_key: "477.p.113", player_id: "113", season: 2026, display_position: "C", ownership_timeline: timeline },
        { player_key: "477.p.114", player_id: "114", season: 2026, ownership_timeline: [] },
        { player_key: "477.p.115", player_id: "115", season: 2026, ownership_timeline: timeline.map(point => ({ ...point, value: 10 })) },
        { player_key: "465.p.116", player_id: "116", season: 2025, ownership_timeline: [] },
      ],
      yahoo_nhl_player_map_read: [
        { yahoo_player_id: "477.p.112", nhl_player_id: 12 },
        { yahoo_player_id: "465.p.112", nhl_player_id: 12 },
      ],
    });
    try {
      const response = createMockRes();
      await ownershipTrendsHandler({ method: "GET", query: { window: "3", playerIds: "12" } } as any, response);
      expect(response.body).toMatchObject({
        requestedSeason: null, servedSeason: 2026, seasonFallbackApplied: false,
        mappedPlayerCount: 1, unmappedPlayerCount: 3, totalRisers: 2, totalFallers: 0,
      });
      expect(response.body.risers.map(({ playerKey, playerId }: any) => ({ playerKey, playerId }))).toEqual([
        { playerKey: "477.p.112", playerId: 12 },
        { playerKey: "477.p.113", playerId: null },
      ]);
      expect(response.body.selectedPlayers.map((player: any) => player.playerKey)).toEqual(["477.p.112"]);

      const filtered = createMockRes();
      await ownershipTrendsHandler({ method: "GET", query: { window: "3", pos: "D", limit: "1", offset: "20" } } as any, filtered);
      expect(filtered.body).toMatchObject({ mappedPlayerCount: 1, unmappedPlayerCount: 3, totalRisers: 0, totalFallers: 0, risers: [], fallers: [] });
      expect(reads).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  it("keeps a trend unmapped when only another seasonal key or a numeric legacy mapping exists", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
    const reads = database({
      yahoo_players_with_normalized_history: [{
        player_key: "477.p.112", player_id: "112", full_name: "Synthetic Player", season: 2026,
        ownership_timeline: [{ date: "2026-11-07", value: 10 }, { date: "2026-11-10", value: 20 }],
      }],
      yahoo_nhl_player_map_read: [
        { yahoo_player_id: "465.p.112", nhl_player_id: 12 },
        { yahoo_player_id: "112", nhl_player_id: 12 },
      ],
    });
    try {
      const response = createMockRes();
      await ownershipTrendsHandler({ method: "GET", query: { window: "3", season: "2026", playerIds: "12" } } as any, response);
      expect(response.body).toMatchObject({ mappedPlayerCount: 0, unmappedPlayerCount: 1, totalRisers: 1, selectedPlayers: [] });
      expect(response.body.risers[0]).toMatchObject({ playerKey: "477.p.112", playerId: null, delta: 10 });
      expect(reads).toEqual(["yahoo_players_with_normalized_history", "yahoo_players_with_trend_history", "yahoo_nhl_player_map_read"]);
    } finally { vi.useRealTimers(); }
  });

  it("falls back to the newest stored season only, and names it", async () => {
    database({
      yahoo_players_with_normalized_history: [
        { player_key: "477.p.112", player_id: "112", season: 2026, ownership_timeline: [] },
        { player_key: "465.p.113", player_id: "113", season: 2025, ownership_timeline: [] },
        { player_key: "453.p.114", player_id: "114", season: null, ownership_timeline: [] },
      ],
      yahoo_nhl_player_map_read: [{ yahoo_player_id: "477.p.112", nhl_player_id: 12 }],
    });
    const seasonal = createMockRes();
    await ownershipTrendsHandler({ method: "GET", query: { season: "2026" } } as any, seasonal);
    expect(seasonal.body).toMatchObject({ requestedSeason: 2026, servedSeason: 2026, seasonFallbackApplied: false, mappedPlayerCount: 1, unmappedPlayerCount: 0 });

    const fallback = createMockRes();
    await ownershipTrendsHandler({ method: "GET", query: { season: "2027" } } as any, fallback);
    expect(fallback.body).toMatchObject({ requestedSeason: 2027, servedSeason: 2026, seasonFallbackApplied: true, mappedPlayerCount: 1, unmappedPlayerCount: 0 });
  });

  describe("season scope", () => {
    const ends = (end: string, values: number[]) => values.map((value, index) => ({
      date: new Date(Date.parse(end) - (values.length - 1 - index) * 86_400_000).toISOString().slice(0, 10), value,
    }));
    const player = (game: number, id: number, season: number | null, ownership_timeline: unknown[], extra = {}) =>
      ({ player_key: `${game}.p.${id}`, player_id: String(id), season, ownership_timeline, ...extra });
    const get = async (query: Record<string, string>, now: string) => {
      vi.setSystemTime(new Date(now));
      const response = createMockRes();
      await ownershipTrendsHandler({ method: "GET", query } as any, response);
      return response;
    };
    const keys = (rows: Array<{ playerKey: string }>) => rows.map(({ playerKey }) => playerKey);
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
    afterEach(() => { vi.useRealTimers(); });

    it("keeps last season's final move out of today's rankings, ties and selected players", async () => {
      database({
        yahoo_players_with_normalized_history: [
          player(477, 1, 2026, ends("2026-12-21", [10, 11, 12, 13])),
          player(465, 1, 2025, ends("2026-08-25", [80, 80, 90])),
          player(453, 1, null, ends("2025-08-26", [10, 13])),
          player(465, 9, 2025, ends("2026-08-25", [30, 12])),
        ],
        yahoo_nhl_player_map_read: [
          { yahoo_player_id: "477.p.1", nhl_player_id: 11 }, { yahoo_player_id: "465.p.1", nhl_player_id: 11 },
        ],
      });
      const { body } = await get({ window: "3", playerIds: "11" }, "2026-12-21T12:00:00Z");
      expect(keys(body.risers)).toEqual(["477.p.1"]);
      expect(body.fallers).toEqual([]);
      expect(keys(body.selectedPlayers)).toEqual(["477.p.1"]);
      expect(body).toMatchObject({ servedSeason: 2026, seasonFallbackApplied: false });
    });

    it("stays empty early in the season rather than filling the window with last season", async () => {
      database({ yahoo_players_with_normalized_history: [
        player(477, 1, 2026, ends("2026-09-02", [40, 44])), player(465, 1, 2025, ends("2026-08-25", [80, 90])),
      ] });
      const { body } = await get({ window: "10" }, "2026-09-02T12:00:00Z");
      expect(body).toMatchObject({ servedSeason: 2026, seasonFallbackApplied: false, risers: [], fallers: [] });
    });

    it.each([
      ["2026-07-31T23:59:00Z", 2025, false], // the Yahoo season rolls over on Aug 1 UTC
      ["2026-08-01T00:01:00Z", 2025, true], // Yahoo has not opened the new game yet
    ])("at %s serves %s only (fallback %s)", async (now, servedSeason, seasonFallbackApplied) => {
      database({ yahoo_players_with_normalized_history: [
        player(465, 1, 2025, ends("2026-08-01", [80, 81, 82, 83, 90])), player(453, 1, 2024, ends("2025-08-26", [10, 30])),
      ] });
      const { body } = await get({ window: "3" }, now);
      expect(keys(body.risers)).toEqual(["465.p.1"]);
      expect(body).toMatchObject({ requestedSeason: null, servedSeason, seasonFallbackApplied });
    });

    it.each(["2026-09-30T23:59:00Z", "2026-10-01T00:01:00Z"])("does not change season around opening night (%s)", async (now) => {
      database({ yahoo_players_with_normalized_history: [
        player(477, 1, 2026, ends("2026-10-01", [40, 41, 42, 43, 44])), player(465, 1, 2025, ends("2026-08-25", [80, 90])),
      ] });
      const { body } = await get({ window: "3" }, now);
      expect(keys(body.risers)).toEqual(["477.p.1"]);
      expect(body.servedSeason).toBe(2026);
    });

    it("keeps an explicit season, and never shares its cached rows with the default", async () => {
      const reads = database({ yahoo_players_with_normalized_history: [
        player(477, 1, 2026, ends("2026-12-21", [10, 11, 12, 13])), player(465, 1, 2025, ends("2026-08-25", [80, 90])),
      ] });
      const now = "2026-12-21T12:00:00Z";
      expect(keys((await get({ window: "3" }, now)).body.risers)).toEqual(["477.p.1"]);
      const old = await get({ window: "3", season: "2025" }, now);
      expect(keys(old.body.risers)).toEqual(["465.p.1"]);
      expect(old.body).toMatchObject({ requestedSeason: 2025, servedSeason: 2025, seasonFallbackApplied: false, sourceDate: "2026-08-25" });
      const count = reads.length;
      expect((await get({ window: "3", season: "2026" }, now)).body.requestedSeason).toBe(2026);
      expect(reads).toHaveLength(count); // the default and explicit 2026 are the same snapshot
    });

    it.each(["abc", "2026.5", "-1", "0"])("rejects season=%s before reading", async (season) => {
      const reads = database({});
      const response = await get({ season }, "2026-12-21T12:00:00Z");
      expect(response.statusCode).toBe(400);
      expect(response.body).toEqual({ success: false, error: "Invalid season" });
      expect(reads).toEqual([]);
    });

    it("dates each comparison, so a player whose observations stopped is not read as current", async () => {
      database({ yahoo_players_with_normalized_history: [
        player(477, 1, 2026, ends("2026-12-21", [10, 11, 12, 13])), player(477, 7, 2026, ends("2026-11-20", [20, 26])),
      ] });
      const { body } = await get({ window: "3" }, "2026-12-21T12:00:00Z");
      expect(body.risers).toMatchObject([
        { playerKey: "477.p.7", movementStartDate: "2026-11-19", movementEndDate: "2026-11-20" },
        { playerKey: "477.p.1", movementStartDate: "2026-12-18", movementEndDate: "2026-12-21" },
      ]);
    });

    it("dates ADP from the served season's captures", async () => {
      const captures = (player_key: string, points: Array<{ date: string; value: number }>) =>
        points.map(({ date, value }) => ({ player_key, captured_at: `${date}T08:40:00Z`, average_draft_pick: value }));
      database({
        yahoo_players_with_normalized_history: [
          player(477, 1, 2026, [], { average_draft_pick: 50 }), player(465, 1, 2025, [], { average_draft_pick: 9 }),
        ],
        yahoo_player_draft_analysis_history: [
          ...captures("477.p.1", ends("2026-09-05", [60, 58, 55, 52, 50])), ...captures("465.p.1", ends("2026-08-27", [20, 18, 15, 12, 9])),
        ],
      });
      const now = "2026-09-05T12:00:00Z";
      const current = await get({ window: "3", metric: "adp" }, now);
      expect(keys(current.body.risers)).toEqual(["477.p.1"]);
      expect(current.body.sourceDate).toBe("2026-09-05");
      const old = await get({ window: "3", metric: "adp", season: "2025" }, now);
      expect(old.body.sourceDate).toBe("2026-08-27");
    });
  });

  it("does not substitute another season with the same numeric Yahoo id", async () => {
    database({ yahoo_nhl_player_map_read: [{ nhl_player_id: 12, yahoo_player_id: "477.p.112" }],
      yahoo_players_with_normalized_history: [
        { player_key: "477.p.112", player_id: "112", season: 2026, percent_ownership: 25 },
        { player_key: "465.p.112", player_id: "112", season: 2026, percent_ownership: 99 },
      ] });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request("12"), response);
    expect(response.body.players[0].ownership).toBe(25);
  });

  it("retains numeric legacy-reader compatibility without confusing it with a seasonal key", async () => {
    database({ yahoo_nhl_player_map_read: [{ nhl_player_id: 12, yahoo_player_id: "112" }],
      yahoo_players_with_normalized_history: [{ player_key: "477.p.112", player_id: "112", season: 2026, percent_ownership: 25 }] });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request("12"), response);
    expect(response.body.players[0].ownership).toBe(25);
  });

  it.each([
    [0, 0], [44, 44], ["0", 0], ["44.5", 44.5], [null, null], [undefined, null],
    ["", null], ["   ", null], [false, null], [true, null], ["invalid", null],
    ["1e1", null], ["0x10", null], [[], null], [{}, null], [-1, null], [101, null], [Infinity, null]
  ])("keeps malformed ownership unknown and actual zero known (%j)", async (value, expected) => {
    database({ yahoo_nhl_player_map_read: [{ nhl_player_id: 12, yahoo_player_id: "477.p.112" }],
      yahoo_players_with_normalized_history: [{ player_key: "477.p.112", player_id: "112", season: 2026, percent_ownership: value }] });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request("12"), response);
    expect(response.statusCode).toBe(200);
    expect(response.body.players[0].ownership).toBe(expected);
  });

  it("keeps each last valid observation's own date rather than another player's or an invalid newer point", async () => {
    database({ yahoo_nhl_player_map_read: [{ nhl_player_id: 12, yahoo_player_id: "477.p.112" }, { nhl_player_id: 13, yahoo_player_id: "477.p.113" }],
      yahoo_players_with_normalized_history: [
        { player_key: "477.p.112", player_id: "112", season: 2026, percent_ownership: 75, ownership_timeline: [{ date: "2026-10-18", value: 0 }, { date: "2026-10-22", value: "" }] },
        { player_key: "477.p.113", player_id: "113", season: 2026, ownership_timeline: [{ date: "2026-10-21", value: "45" }] }
      ] });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request("12,13"), response);
    expect(response.body.players).toEqual([
      { playerId: 12, ownership: 0, observedOn: "2026-10-18" },
      { playerId: 13, ownership: 45, observedOn: "2026-10-21" }
    ]);
    expect(response.body.sourceDate).toBe("2026-10-21");
  });

  it("does not equate an unresolved NHL id to a Yahoo id", async () => {
    const reads = database({ yahoo_players_with_normalized_history: [{ player_id: "12", season: 2026, percent_ownership: 99 }] });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request("12"), response);
    expect(response.body.players).toEqual([{ playerId: 12, ownership: null, observedOn: null }]);
    expect(reads).not.toContain("yahoo_players_with_normalized_history");
  });

  it.each(["mapping", "name"])("does not choose one of conflicting %s identities", async mode => {
    database({ yahoo_nhl_player_map_read: mode === "mapping" ? [{ nhl_player_id: 12, yahoo_player_id: "477.p.112" }, { nhl_player_id: 12, yahoo_player_id: "477.p.113" }] : [],
      players: [{ id: 12, fullName: "Same Name" }],
      yahoo_players_with_normalized_history: [
        { player_id: "112", full_name: "Same Name", season: 2026, ownership_timeline: [{ date: "2026-10-20", value: 15 }] },
        { player_id: "113", full_name: "Same Name", season: 2026, ownership_timeline: [{ date: "2026-10-21", value: 85 }] }
      ] });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request("12"), response);
    expect(response.body.players).toEqual([{ playerId: 12, ownership: null, observedOn: null, unavailableReason: "ambiguous_identity" }]);
  });

  it("fails closed on a truncated ownership response", async () => {
    database({ yahoo_nhl_player_map_read: [{ nhl_player_id: 12, yahoo_player_id: "477.p.112" }],
      yahoo_players_with_normalized_history: Array.from({ length: 1001 }, () => ({ player_key: "477.p.112", player_id: "112", season: 2026, percent_ownership: 50 })) });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = createMockRes();
      await ownershipSnapshotsHandler(request("12"), response);
      expect(response.statusCode).toBe(500);
      expect(response.body).toEqual({ success: false, error: "OWNERSHIP_SNAPSHOTS_UNAVAILABLE" });
    } finally { log.mockRestore(); }
  });

  it("bounds the whole request before any database reads", async () => {
    const reads = database({});
    const response = createMockRes();
    await ownershipSnapshotsHandler(request(Array.from({ length: 501 }, (_, index) => index + 1).join(",")), response);
    expect(response.statusCode).toBe(400);
    expect(reads).toEqual([]);
  });

  it("deduplicates requests and retains an unambiguous name fallback without treating request time as source time", async () => {
    const reads = database({ players: [{ id: 12, fullName: "Only Match" }],
      yahoo_players_with_normalized_history: [{ player_id: "112", full_name: "Only Match", season: 2026,
        ownership_timeline: [{ date: "2026-10-18", value: 0 }] }] });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request("12,12"), response);
    expect(response.statusCode).toBe(200);
    expect(response.body.players).toEqual([{ playerId: 12, ownership: 0, observedOn: "2026-10-18" }]);
    expect(reads).toHaveLength(4);
  });

  it("accepts the 500-player bound with one mapping and one ownership query", async () => {
    const ids = Array.from({ length: 500 }, (_, index) => index + 1);
    const reads = database({ yahoo_nhl_player_map_read: ids.map(id => ({ nhl_player_id: id, yahoo_player_id: `477.p.${id + 1000}` })),
      yahoo_players_with_normalized_history: ids.map(id => ({ player_key: `477.p.${id + 1000}`, player_id: String(id + 1000), season: 2026,
        ownership_timeline: [{ date: "2026-10-21", value: 0 }] })) });
    const response = createMockRes();
    await ownershipSnapshotsHandler(request(ids.join(",")), response);
    expect(response.statusCode).toBe(200);
    expect(response.body.players).toHaveLength(500);
    expect(reads).toHaveLength(2);
    expect(response.body.players.every((row: any) => row.ownership === 0 && row.observedOn === "2026-10-21")).toBe(true);
  });

  it.each([true, false])("keeps identity authority through both real handlers and the client (ambiguous=%s)", async ambiguous => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-22T12:00:00Z"));
    clearClientFetchCache();
    database({ yahoo_nhl_player_map_read: [{ nhl_player_id: 12, yahoo_player_id: "477.p.112" },
      ...(ambiguous ? [{ nhl_player_id: 12, yahoo_player_id: "477.p.113" }] : [])],
      yahoo_players_with_normalized_history: [
        { player_key: "477.p.112", player_id: "112", season: 2026, ownership_timeline: [{ date: "2026-10-17", value: 50 }, { date: "2026-10-22", value: 60 }] },
        { player_key: "477.p.113", player_id: "113", season: 2026, ownership_timeline: [{ date: "2026-10-22", value: 20 }] }
      ] });
    const responses: Record<string, any> = {};
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://fixture.invalid");
      const response = createMockRes();
      const handler = url.pathname.endsWith("ownership-snapshots") ? ownershipSnapshotsHandler : ownershipTrendsHandler;
      await handler({ method: "GET", query: Object.fromEntries(url.searchParams) } as any, response);
      responses[url.pathname] = response.body;
      return { ok: response.statusCode === 200, status: response.statusCode, json: async () => response.body } as Response;
    }));
    try {
      const context = await fetchOwnershipContextMap([12], "2026-10-22");
      expect(responses["/api/v1/transactions/ownership-trends"].selectedPlayers).toHaveLength(1);
      expect(responses["/api/v1/transactions/ownership-trends"].selectedPlayers[0]).toMatchObject({ playerId: 12, latest: 60, delta: 10 });
      expect(responses["/api/v1/transactions/ownership-snapshots"].players[0].ownership).toBe(ambiguous ? null : 60);
      expect(context[12].ownership).toBe(ambiguous ? null : 60);
      expect(context[12].delta).toBe(ambiguous ? null : 10);
      if (ambiguous) expect(context[12]).toMatchObject({ ownershipEvidence: null, unavailableReason: "ambiguous_identity", sparkline: [] });
    } finally {
      vi.useRealTimers(); vi.unstubAllGlobals(); clearClientFetchCache();
    }
  });
});
