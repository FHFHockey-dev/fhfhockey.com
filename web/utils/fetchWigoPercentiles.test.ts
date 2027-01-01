import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

type QueryResponse = {
  data: any;
  error: null | { message: string };
};

const {
  mockSupabase,
  fromMock,
  offenseRangeMock,
  offenseSelectMock,
  offenseEqMock,
  defenseRangeMock,
  totalsMaybeSingleMock
} = vi.hoisted(() => {
  const offenseRangeMock = vi.fn();
  const defenseRangeMock = vi.fn();
  const totalsMaybeSingleMock = vi.fn();

  const offenseGtMock = vi.fn(() => ({
    range: offenseRangeMock
  }));
  const offenseOrderMock = vi.fn(() => ({
    gt: offenseGtMock
  }));
  const offenseEqMock = vi.fn((_column: string, _value: number) => ({
    order: offenseOrderMock
  }));

  const offenseSelectMock = vi.fn((_columns: string) => ({ eq: offenseEqMock }));

  const defenseOrderMock = vi.fn(() => ({
    range: defenseRangeMock
  }));
  const defenseEqMock = vi.fn(() => ({
    order: defenseOrderMock
  }));

  const fromMock = vi.fn((table: string) => {
    if (table.includes("_offense")) {
      return {
        select: offenseSelectMock
      };
    }

    if (table.includes("_defense")) {
      return {
        select: vi.fn(() => ({
          eq: defenseEqMock
        }))
      };
    }

    if (table === "wgo_skater_stats_totals") {
      const totalsLimitMock = vi.fn(() => ({
        maybeSingle: totalsMaybeSingleMock
      }));
      const totalsOrderMock = vi.fn(() => ({
        limit: totalsLimitMock,
        maybeSingle: totalsMaybeSingleMock
      }));
      const totalsEqMock = vi.fn((column: string) => {
        if (column === "player_id") {
          return {
            eq: totalsEqMock,
            // The shared per-game totals query: order, limit, then the season.
            order: vi.fn(() => ({
              limit: vi.fn(() => ({ eq: totalsEqMock }))
            }))
          };
        }

        if (column === "season") {
          return {
            order: totalsOrderMock,
            maybeSingle: totalsMaybeSingleMock
          };
        }

        throw new Error(`Unexpected totals eq column ${column}`);
      });

      return {
        select: vi.fn(() => ({
          eq: totalsEqMock
        }))
      };
    }

    throw new Error(`Unexpected table ${table}`);
  });

  return {
    mockSupabase: { from: fromMock },
    fromMock,
    offenseRangeMock,
    offenseSelectMock,
    offenseEqMock,
    defenseRangeMock,
    totalsMaybeSingleMock
  };
});

vi.mock("lib/supabase", () => ({
  default: mockSupabase
}));

import {
  fetchAllPlayerStatsForStrength,
  fetchPercentileCohortForPlayer,
  sanitizePercentileCohortGp
} from "./fetchWigoPercentiles";

describe("fetchWigoPercentiles", () => {
  beforeEach(() => {
    fromMock.mockClear();
    offenseRangeMock.mockReset();
    defenseRangeMock.mockReset();
    totalsMaybeSingleMock.mockReset();
  });

  it("reads only the offense table for the requested season, which carries GP and TOI", async () => {
    offenseRangeMock.mockResolvedValueOnce({
      data: [
        {
          player_id: 1,
          season: 20242025,
          gp: 14,
          toi_seconds: 900,
          goals_per_60: 2.1
        }
      ],
      error: null
    } satisfies QueryResponse);

    const rows = await fetchAllPlayerStatsForStrength("as", 20242025);
    expect(fromMock.mock.calls.some(([table]) => String(table).includes("_defense"))).toBe(false);

    expect(rows).toEqual([
      expect.objectContaining({
        player_id: 1,
        gp: 14,
        toi: 900,
        goals_per_60: 2.1
      })
    ]);
  });

  it("does not treat a high-GP cohort with entirely missing selected metric coverage as complete", async () => {
    const season = 20252026;
    offenseRangeMock.mockResolvedValueOnce({data:[
      {player_id:101,season,gp:70,toi_seconds:9000,goals_per_60:null,shots_per_60:3},
      {player_id:102,season,gp:75,toi_seconds:9200,goals_per_60:null,shots_per_60:0}
    ],error:null}).mockResolvedValueOnce({data:[
      {player_id:101,season:20242025,gp:70,toi_seconds:9000,goals_per_60:2.25},
      {player_id:102,season:20242025,gp:75,toi_seconds:9200,goals_per_60:1.75}
    ],error:null});
    totalsMaybeSingleMock.mockResolvedValue({data:{games_played:75},error:null});
    const result = await fetchPercentileCohortForPlayer("as",season,101);
    // REC H608: no whole-season fallback just because a rate metric is empty.
    expect(result.appliedSeasonId).toBe(season);
    expect(result.fallbackReason).toBeNull();
    expect(result.qualificationReason).toContain("unavailable for all players");
    expect(result.stats.map(r=>r.goals_per_60)).toEqual([null,null]);
    expect(result.stats.map(r=>r.shots_per_60)).toEqual([3,0]);
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
  });

  it("does not present duplicate traded player keys as distinct cohort members", async () => {
    const season=20252026;
    offenseRangeMock.mockResolvedValue({data:[
      {player_id:101,season,gp:25,toi_seconds:900,goals_per_60:2.25},
      {player_id:101,season,gp:30,toi_seconds:1100,goals_per_60:3.25},
      {player_id:102,season,gp:42,toi_seconds:1800,goals_per_60:1.75}
    ],error:null});
    // A duplicate source key must not silently count as two qualified players; explicit refusal is also valid.
    try {
      const rows=await fetchAllPlayerStatsForStrength("as",season);
      expect(new Set(rows.map(r=>String(r.player_id)+":"+String(r.season))).size).toBe(rows.length);
    } catch(error) {
      if(error instanceof Error && /duplicate|ambigui|conflict/i.test(error.message)) return;
      throw error;
    }
  });

  it("collapses identical season-key rows without changing raw rates or counts", async () => {
    const season=20252026;
    const row={player_id:101,season,gp:42,toi_seconds:1800,goals_per_60:2.25,shots_per_60:0};
    offenseRangeMock.mockResolvedValue({data:[row,{...row},{...row,player_id:102}],error:null});
    const rows=await fetchAllPlayerStatsForStrength("as",season);
    expect(rows).toHaveLength(2);
    expect(rows.map(r=>r.player_id)).toEqual([101,102]);
    expect(rows[0]).toMatchObject({gp:42,toi:1800,goals_per_60:2.25,shots_per_60:0});
  });

  it("does not choose a conflicting traded-stint aggregate by response order", async () => {
    const season=20252026;
    const first={player_id:101,season,gp:25,toi_seconds:900,goals_per_60:2.25};
    const second={...first,gp:30,toi_seconds:1100,goals_per_60:3.25};
    offenseRangeMock.mockResolvedValueOnce({data:[first,second],error:null})
      .mockResolvedValueOnce({data:[second,first],error:null});
    expect(await fetchAllPlayerStatsForStrength("as",season)).toEqual([]);
    expect(await fetchAllPlayerStatsForStrength("as",season)).toEqual([]);
  });

  it("leaves a selected conflicting player unavailable without substitution or a whole-season switch", async () => {
    const season=20252026;
    offenseRangeMock.mockResolvedValue({data:[
      {player_id:101,season,gp:25,toi_seconds:900,goals_per_60:2.25},
      {player_id:101,season,gp:30,toi_seconds:1100,goals_per_60:3.25},
      {player_id:102,season,gp:42,toi_seconds:1800,goals_per_60:1.75}
    ],error:null});
    totalsMaybeSingleMock.mockResolvedValue({data:{games_played:75},error:null});
    const result=await fetchPercentileCohortForPlayer("as",season,101);
    expect(result.appliedSeasonId).toBe(season);
    expect(result.fallbackReason).toBeNull();
    expect(result.stats.map(r=>r.player_id)).toEqual([102]);
    expect(result.qualificationReason).toContain("1 player excluded because duplicate season rows conflict");
    expect(result.qualificationReason).not.toContain("101");
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
  });

  it("does not switch season just because the only high-GP peer key conflicts", async () => {
    const season=20252026;
    offenseRangeMock.mockResolvedValue({data:[
      {player_id:101,season,gp:8,toi_seconds:900,goals_per_60:2.25},
      {player_id:102,season,gp:10,toi_seconds:1100,goals_per_60:1.75},
      {player_id:103,season,gp:75,toi_seconds:3500,goals_per_60:1},
      {player_id:103,season,gp:78,toi_seconds:3700,goals_per_60:2}
    ],error:null});
    totalsMaybeSingleMock.mockResolvedValueOnce({data:{games_played:8},error:null})
      .mockResolvedValueOnce({data:{games_played:80},error:null});
    const result=await fetchPercentileCohortForPlayer("as",season,101);
    expect(result.appliedSeasonId).toBe(season);
    expect(result.fallbackReason).toBeNull();
    expect(result.stats.map(r=>r.player_id)).toEqual([101,102]);
    expect(result.qualificationReason).toContain("1 player excluded");
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
  });

  it("does not switch to prior season just because current selected-player exposure is unavailable", async () => {
    const season=20252026;
    offenseRangeMock.mockResolvedValueOnce({data:[
      {player_id:101,season,gp:70,toi_seconds:null,goals_per_60:2},
      {player_id:102,season,gp:75,toi_seconds:9200,goals_per_60:1}
    ],error:null}).mockResolvedValueOnce({data:[
      {player_id:101,season:20242025,gp:75,toi_seconds:9000,goals_per_60:2.5},
      {player_id:102,season:20242025,gp:75,toi_seconds:9200,goals_per_60:1}
    ],error:null});
    totalsMaybeSingleMock.mockResolvedValue({data:{games_played:75},error:null});
    const result=await fetchPercentileCohortForPlayer("as",season,101);
    expect(result.appliedSeasonId).toBe(season);
    expect(result.fallbackReason).toBeNull();
    expect(result.stats.map(r=>r.player_id)).toEqual([102]);
    expect(result.qualificationReason).toContain("1 player excluded because positive games played or ice time is unavailable");
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
  });

  it("does not switch to prior season just because the highest GP peer lacks positive exposure", async () => {
    const season=20252026;
    offenseRangeMock.mockResolvedValueOnce({data:[
      {player_id:101,season,gp:8,toi_seconds:900,goals_per_60:2},
      {player_id:102,season,gp:10,toi_seconds:1200,goals_per_60:1},
      {player_id:103,season,gp:75,toi_seconds:null,goals_per_60:3}
    ],error:null}).mockResolvedValueOnce({data:[
      {player_id:101,season:20242025,gp:75,toi_seconds:9000,goals_per_60:2.5},
      {player_id:102,season:20242025,gp:75,toi_seconds:9200,goals_per_60:1}
    ],error:null});
    totalsMaybeSingleMock.mockResolvedValueOnce({data:{games_played:8},error:null})
      .mockResolvedValueOnce({data:{games_played:80},error:null})
      .mockResolvedValue({data:{games_played:75},error:null});
    const result=await fetchPercentileCohortForPlayer("as",season,101);
    expect(result.appliedSeasonId).toBe(season);
    expect(result.fallbackReason).toBeNull();
    expect(result.stats.map(r=>r.player_id)).toEqual([101,102]);
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
  });

  it("keeps prior-season fallback when raw GP independently proves current staleness despite missing exposure", async () => {
    const season=20252026;
    offenseRangeMock.mockResolvedValueOnce({data:[
      {player_id:101,season,gp:4,toi_seconds:null,goals_per_60:2},
      {player_id:102,season,gp:75,toi_seconds:9200,goals_per_60:1}
    ],error:null}).mockResolvedValueOnce({data:[
      {player_id:101,season:20242025,gp:75,toi_seconds:9000,goals_per_60:2.5},
      {player_id:102,season:20242025,gp:75,toi_seconds:9200,goals_per_60:1}
    ],error:null});
    totalsMaybeSingleMock.mockResolvedValue({data:{games_played:75},error:null});
    const result=await fetchPercentileCohortForPlayer("as",season,101);
    expect(result.appliedSeasonId).toBe(20242025);
    expect(result.fallbackReason).toContain("Showing 2024–25");
    expect(offenseRangeMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a true zero raw rate but excludes rows without positive finite exposure", async () => {
    const season=20252026;
    const row={player_id:1,season,gp:42,toi_seconds:1800,goals_per_60:0};
    offenseRangeMock.mockResolvedValue({data:[
      row, {...row,player_id:2,gp:0}, {...row,player_id:3,toi_seconds:0},
      {...row,player_id:4,toi_seconds:null}, {...row,player_id:5,toi_seconds:Infinity}
    ],error:null});
    const rows=await fetchAllPlayerStatsForStrength("as",season);
    expect(rows.map(r=>r.player_id)).toEqual([1]);
    expect(rows[0].goals_per_60).toBe(0);
  });

  it("falls back to the prior season cohort when the requested season percentile data is stale", async () => {
    offenseRangeMock
      .mockResolvedValueOnce({
        data: [
          {
            player_id: 8476453,
            season: 20252026,
            gp: 4,
            toi_seconds: 4916,
            goals_per_60: 2.1
          }
        ],
        error: null
      } satisfies QueryResponse)
      .mockResolvedValueOnce({
        data: [
          {
            player_id: 8476453,
            season: 20242025,
            gp: 78,
            toi_seconds: 7000,
            goals_per_60: 1.9
          }
        ],
        error: null
      } satisfies QueryResponse);
    defenseRangeMock
      .mockResolvedValueOnce({
        data: [
          {
            player_id: 8476453,
            season: 20252026,
            gp: 4,
            toi_seconds: 4916
          }
        ],
        error: null
      } satisfies QueryResponse)
      .mockResolvedValueOnce({
        data: [
          {
            player_id: 8476453,
            season: 20242025,
            gp: 78,
            toi_seconds: 7000
          }
        ],
        error: null
      } satisfies QueryResponse);
    totalsMaybeSingleMock
      .mockResolvedValueOnce({
        data: { games_played: 72 },
        error: null
      } satisfies QueryResponse)
      .mockResolvedValueOnce({
        data: { games_played: 80 },
        error: null
      } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 78 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 82 }, error: null } satisfies QueryResponse);

    const result = await fetchPercentileCohortForPlayer("as", 20252026, 8476453);

    expect(result.appliedSeasonId).toBe(20242025);
    expect(result.canonicalPlayerGp).toBe(72);
    expect(result.fallbackReason).toContain("Showing 2024–25 player values and league cohort, not 2025–26");
    expect(result.stats[0]).toEqual(
      expect.objectContaining({
        player_id: 8476453,
        gp: 78
      })
    );
  });
  it("rejects a stub fallback season instead of ranking the player against themself", async () => {
    // McDavid's AS shape: no 2026-27 rows; 2025-26 is a stub with max GP 5 and his row is 3 GP.
    offenseRangeMock
      .mockResolvedValueOnce({ data: [], error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({
        data: [
          { player_id: 8478402, season: 20252026, gp: 3, toi_seconds: 4000, goals_per_60: 2 },
          { player_id: 2, season: 20252026, gp: 5, toi_seconds: 5000, goals_per_60: 1 }
        ],
        error: null
      } satisfies QueryResponse);
    defenseRangeMock.mockResolvedValue({ data: [], error: null } satisfies QueryResponse);
    totalsMaybeSingleMock
      .mockResolvedValueOnce({ data: { games_played: 14 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 15 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 82 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 82 }, error: null } satisfies QueryResponse);

    const result = await fetchPercentileCohortForPlayer("as", 20262027, 8478402);

    expect(result.appliedSeasonId).toBe(20262027);
    expect(result.stats).toEqual([]);
    expect(result.fallbackReason).toContain("no usable fallback cohort");
  });

  it("sanitizes fallback GP against the fallback season's WGO maximum", async () => {
    offenseRangeMock
      .mockResolvedValueOnce({ data: [], error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({
        data: [
          { player_id: 1, season: 20242025, gp: 78, toi_seconds: 7000 },
          // Playoff-contaminated NST row, as in 2024-25 (max GP 119).
          { player_id: 2, season: 20242025, gp: 119, toi_seconds: 9000 }
        ],
        error: null
      } satisfies QueryResponse);
    defenseRangeMock.mockResolvedValue({ data: [], error: null } satisfies QueryResponse);
    totalsMaybeSingleMock
      .mockResolvedValueOnce({ data: { games_played: 14 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 15 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 78 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 82 }, error: null } satisfies QueryResponse);

    const result = await fetchPercentileCohortForPlayer("as", 20252026, 1);

    expect(result.appliedSeasonId).toBe(20242025);
    expect(result.stats.map((row) => row.gp)).toEqual([78, null]);
  });

  it("treats NST GP above the canonical WGO GP as invalid", () => {
    const rows = [
      { player_id: 1, gp: 102, toi: 9000 },
      { player_id: 2, gp: 95, toi: 8000 },
      { player_id: 3, gp: 60, toi: 7000 },
      { player_id: 4, gp: null, toi: 10 }
    ] as any;
    expect(
      sanitizePercentileCohortGp(rows, { playerId: 1, canonicalPlayerGp: 70, canonicalSeasonMaxGp: 82 }).map((row) => row.gp)
    ).toEqual([70, null, 60, null]);
    // Without canonical coverage nothing can be judged, so rows pass through untouched.
    expect(
      sanitizePercentileCohortGp(rows, { playerId: 1, canonicalPlayerGp: null, canonicalSeasonMaxGp: 0 }).map((row) => row.gp)
    ).toEqual([102, 95, 60, null]);
  });

  it("detects a stale cohort even when one contaminated row reports an impossible GP", async () => {
    const current = [
      { player_id: 7, season: 20252026, gp: 102, toi_seconds: 5000, goals_per_60: 1 },
      { player_id: 8476453, season: 20252026, gp: 8, toi_seconds: 3000, goals_per_60: 2 },
      { player_id: 9, season: 20252026, gp: 5, toi_seconds: 2000, goals_per_60: 0.5 }
    ];
    const previous = [{ player_id: 8476453, season: 20242025, gp: 78, toi_seconds: 7000, goals_per_60: 1.9 }];
    offenseRangeMock
      .mockResolvedValueOnce({ data: current, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: previous, error: null } satisfies QueryResponse);
    defenseRangeMock
      .mockResolvedValueOnce({ data: [], error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: [], error: null } satisfies QueryResponse);
    totalsMaybeSingleMock
      .mockResolvedValueOnce({ data: { games_played: 8 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 30 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 78 }, error: null } satisfies QueryResponse)
      .mockResolvedValueOnce({ data: { games_played: 82 }, error: null } satisfies QueryResponse);

    // Player GP 8 matches WGO, so only the cohort rule (max NST GP vs WGO max 30) can flag staleness.
    const result = await fetchPercentileCohortForPlayer("es", 20252026, 8476453);

    // Before the fix the 102 inflated the cohort maximum and the incomplete season passed as complete.
    expect(result.appliedSeasonId).toBe(20242025);
    expect(result.fallbackReason).toContain("Showing 2024–25 player values");
  });

  it("propagates source failures instead of interpreting them as an incomplete season", async () => {
    const error = { message: "source unavailable" };
    offenseRangeMock.mockResolvedValue({ data: null, error });
    defenseRangeMock.mockResolvedValue({ data: [], error: null });
    totalsMaybeSingleMock.mockResolvedValue({ data: { games_played: 80 }, error: null });
    await expect(fetchPercentileCohortForPlayer("as", 20252026, 1)).rejects.toEqual(error);
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
  });

  it("propagates canonical coverage lookup failures", async () => {
    offenseRangeMock.mockResolvedValue({ data: [], error: null });
    defenseRangeMock.mockResolvedValue({ data: [], error: null });
    const error = { message: "coverage unavailable" };
    totalsMaybeSingleMock.mockResolvedValue({ data: null, error });
    await expect(fetchPercentileCohortForPlayer("as", 20252026, 1)).rejects.toEqual(error);
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
  });

  it("reuses league rows across players and coverage lookups across strengths", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    offenseRangeMock.mockResolvedValue({
      data: [1, 2].map(player_id => ({ player_id, season: 20252026, gp: 72, toi_seconds: 7000 })),
      error: null
    });
    defenseRangeMock.mockResolvedValue({ data: [], error: null });
    totalsMaybeSingleMock.mockResolvedValue({ data: { games_played: 72 }, error: null });

    await fetchPercentileCohortForPlayer("as", 20252026, 1, client);
    await fetchPercentileCohortForPlayer("as", 20252026, 2, client);
    expect(offenseRangeMock).toHaveBeenCalledTimes(1);
    expect(defenseRangeMock).not.toHaveBeenCalled();
    // The player GP lookup shares the dashboard's per-game totals key.
    expect(client.getQueryData(["wigoPerGameTotals", 1, 20252026])).toMatchObject({ games_played: 72 });
    // One season maximum and one canonical lookup for each selected player.
    expect(totalsMaybeSingleMock).toHaveBeenCalledTimes(3);

    await fetchPercentileCohortForPlayer("es", 20252026, 2, client);
    expect(offenseRangeMock).toHaveBeenCalledTimes(2);
    expect(totalsMaybeSingleMock).toHaveBeenCalledTimes(3);

    await fetchPercentileCohortForPlayer("as", 20252026, 1, client);
    expect(offenseRangeMock).toHaveBeenCalledTimes(2);
    client.clear();
  });

  it("shares requested and fallback cohorts without sharing player-specific fallback decisions", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    offenseRangeMock
      .mockResolvedValueOnce({
        data: [
          { player_id: 1, season: 20252026, gp: 4, toi_seconds: 100 },
          { player_id: 2, season: 20252026, gp: 72, toi_seconds: 7000 }
        ], error: null
      })
      .mockResolvedValueOnce({
        data: [{ player_id: 1, season: 20242025, gp: 78, toi_seconds: 8000 }], error: null
      });
    defenseRangeMock.mockResolvedValue({ data: [], error: null });
    totalsMaybeSingleMock.mockResolvedValue({ data: { games_played: 72 }, error: null });

    const first = await fetchPercentileCohortForPlayer("as", 20252026, 1, client);
    const second = await fetchPercentileCohortForPlayer("as", 20252026, 2, client);
    const revisit = await fetchPercentileCohortForPlayer("as", 20252026, 1, client);
    expect(first.appliedSeasonId).toBe(20242025);
    expect(second.appliedSeasonId).toBe(20252026);
    expect(revisit.appliedSeasonId).toBe(20242025);
    expect(offenseRangeMock).toHaveBeenCalledTimes(2);
    expect(defenseRangeMock).not.toHaveBeenCalled();
    client.clear();
  });

});

describe("every displayed percentile source field (CW13264)", () => {
  it("carries the exact requested strength/season key, seconds, GP, raw rates and share fractions without scaling or swapping", async () => {
    fromMock.mockClear();
    offenseRangeMock.mockReset();
    offenseSelectMock.mockClear();
    offenseEqMock.mockClear();
    const season = 20252026;
    // Independently named raw source fields, distinct values even within the
    // same unit. Includes ignored near-neighbor fields to catch a wrong alias.
    const stored = {
      player_id: 71, season, gp: 24, toi_seconds: 24480,
      goals_per_60: 1.7, total_assists_per_60: 2.6, total_points_per_60: 4.3,
      shots_per_60: 7.8, iscfs_per_60: 9.2, i_hdcf_per_60: 3.1,
      ixg_per_60: .81, icf_per_60: 16.4, cf_per_60: 42.3, scf_per_60: 24.7,
      oi_hdcf_per_60: 11.9, cf_pct: .51, ff_pct: .49, sf_pct: .53,
      gf_pct: .55, xgf_pct: .48, scf_pct: .57, hdcf_pct: .59
    };
    for (const strength of ["as","es","pp","pk"] as const) {
      // Reset each response to keep this proof independent of another strength.
      offenseRangeMock.mockResolvedValueOnce({ data: [stored], error: null });
      const rows = await fetchAllPlayerStatsForStrength(strength, season);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        player_id:71, season:20252026, gp:24, toi:24480,
        goals_per_60:1.7, total_assists_per_60:2.6, total_points_per_60:4.3,
        shots_per_60:7.8, iscfs_per_60:9.2, i_hdcf_per_60:3.1, ixg_per_60:.81,
        icf_per_60:16.4, scf_per_60:24.7, oi_hdcf_per_60:11.9,
        cf_pct:.51, sf_pct:.53, gf_pct:.55, scf_pct:.57, hdcf_pct:.59
      });
      expect(Number(rows[0].toi) / Number(rows[0].gp)).toBe(1020);
    }
    expect(fromMock.mock.calls.map(([table]) => table)).toEqual([
      "nst_percentile_as_offense","nst_percentile_es_offense",
      "nst_percentile_pp_offense","nst_percentile_pk_offense"
    ]);
    expect(offenseEqMock.mock.calls).toEqual(Array.from({ length:4 }, () => ["season",20252026]));
    expect(offenseSelectMock).toHaveBeenCalledTimes(4);
    for (const [columns] of offenseSelectMock.mock.calls) {
      expect(columns.split(",").map(key => key.trim())).toEqual(expect.arrayContaining(Object.keys(stored)));
    }
  });
});
