import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchTeamDriverSnapshots } from "./fetchTeamDriverSnapshots";

const { from, rows, calls } = vi.hoisted(() => ({
  from: vi.fn(), rows: {} as Record<string, any[]>, calls: [] as any[][]
}));
vi.mock("lib/supabase", () => ({ default: { from } }));

describe("team driver source scope", () => {
  beforeEach(() => {
    calls.length = 0;
    rows.games = [
      { id: 1, date: "2026-01-01", homeTeamId: 1, awayTeamId: 2 },
      { id: 2, date: "2026-01-02", homeTeamId: 1, awayTeamId: 2 }
    ];
    rows.nst_team_5v5 = [{ team_abbreviation: "A", date: "2026-01-02", gp: 2, xgf: 4, xga: 3, gf: 4 }];
    const game = { team_id: 1, date: "2026-01-01", pp_opportunities: 1, power_play_goals_for: 1, times_shorthanded: 1, pp_goals_against: 0 };
    rows.wgo_team_stats = [
      { ...game, game_id: 1 },
      { ...game, game_id: 2, date: "2026-01-02", pp_opportunities: 9, power_play_goals_for: 0 },
      { ...game, game_id: 999, power_play_goals_for: 1 } // Not in regular-season game metadata.
    ];
    from.mockImplementation((table: string) => {
      let rangeStart = 0;
      let rangeEnd = 999;
      let latestFirst = false;
      const builder: any = {};
      for (const method of ["select", "eq", "gte", "lte", "order", "limit"]) {
        builder[method] = (...args: unknown[]) => {
          calls.push([table, method, ...args]);
          if (method === "order" && args[0] === "date" && (args[1] as any)?.ascending === false) latestFirst = true;
          return builder;
        };
      }
      builder.range = (start: number, end: number) => { rangeStart = start; rangeEnd = end; return builder; };
      builder.maybeSingle = () => {
        const source = latestFirst ? [...rows[table]].sort((a, b) => b.date.localeCompare(a.date)) : rows[table];
        return Promise.resolve({ data: source[0] ?? null, error: null });
      };
      builder.then = (resolve: any, reject: any) => Promise.resolve({ data: rows[table].slice(rangeStart, rangeEnd + 1), error: null }).then(resolve, reject);
      return builder;
    });
  });

  it("uses regular-season metadata, season bounds and a shared cutoff", async () => {
    const result = await fetchTeamDriverSnapshots(20252026);
    expect(result.specialTeamsRows).toEqual([{ team_id: 1, date: "2026-01-02", power_play_pct: 10, penalty_kill_pct: 100, coveredGames: 2, expectedGames: 2 }]);
    expect(calls).toContainEqual(["games", "eq", "type", 2]);
    expect(calls).toContainEqual(["games", "eq", "seasonId", 20252026]);
    expect(calls).toContainEqual(["nst_team_5v5", "gte", "date", "2025-09-01"]);
    expect(calls).toContainEqual(["wgo_team_stats", "eq", "season_id", 20252026]);
    // One parallel stage: no "latest date" probes.
    expect(calls.some(call => call[1] === "limit")).toBe(false);
  });

  it("drops preseason rows and rows past the last regular-season game", async () => {
    rows.nst_team_5v5 = [
      { team_abbreviation: "A", date: "2025-09-28", gp: 1, xgf: 9, xga: 9, gf: 9 },
      ...rows.nst_team_5v5
    ];
    rows.wgo_team_stats = [...rows.wgo_team_stats,
      { team_id: 1, game_id: 3, date: "2026-04-30", pp_opportunities: 5, power_play_goals_for: 5, times_shorthanded: 0, pp_goals_against: 0 }];
    const result = await fetchTeamDriverSnapshots(20252026);
    expect(result.specialTeamsRows).toEqual([{ team_id: 1, date: "2026-01-02", power_play_pct: 10, penalty_kill_pct: 100, coveredGames: 2, expectedGames: 2 }]);
  });

  it("keeps a team below 90% coverage incomplete (1 of 2 games before the cutoff)", async () => {
    // A missing latest game is writer lag (see the cutoff test); a gap before the cutoff still excludes the team.
    rows.wgo_team_stats = rows.wgo_team_stats.filter(row => row.game_id !== 1);
    expect((await fetchTeamDriverSnapshots(20252026)).specialTeamsRows).toEqual([]);
  });

  it("cuts both sources at the earlier latest date when the WGO team writer lags a night", async () => {
    rows.wgo_team_stats = rows.wgo_team_stats.filter(row => row.date === "2026-01-01" && row.game_id !== 999);
    const result = await fetchTeamDriverSnapshots(20252026);
    // Before: cutoff 2026-01-02 from NST alone, so game 2 counted as missing and the team was dropped.
    expect(result.specialTeamsRows).toEqual([{ team_id: 1, date: "2026-01-01", power_play_pct: 100, penalty_kill_pct: 100, coveredGames: 1, expectedGames: 1 }]);
    // The NST row on 2026-01-02 is past the shared cutoff, so it is left out.
    expect(result.fiveOnFiveRows).toEqual([]);
  });

  it("does not substitute another season when the requested season has no games", async () => {
    rows.games = [];
    expect(await fetchTeamDriverSnapshots(20262027)).toEqual({ fiveOnFiveRows: [], specialTeamsRows: [] });
  });
});

describe("CW13202 actual team snapshot pagination, uniqueness and deterministic order", () => {
  // Reset the previous suite's fake tables and install a realistic deterministic
  // SQL-client fixture that returns the requested slice, not a hard-coded result.
  beforeEach(() => {
    calls.length = 0;
    const teams = [[1,"NJD"],[2,"NYI"],[3,"NYR"],[4,"PHI"],[5,"PIT"],[6,"BOS"],[7,"BUF"],[8,"MTL"],
      [9,"OTT"],[10,"TOR"],[12,"CAR"],[13,"FLA"],[14,"TBL"],[15,"WSH"],[16,"CHI"],[17,"DET"],
      [18,"NSH"],[19,"STL"],[20,"CGY"],[21,"COL"],[22,"EDM"],[23,"VAN"],[24,"ANA"],[25,"DAL"]] as const;
    const games: any[] = [], nst: any[] = [], wgo: any[] = [];
    for (let d = 0; d < 43; d++) {
      const date = new Date(Date.UTC(2026,0,d+1)).toISOString().slice(0,10);
      for (let n = 0; n < teams.length; n += 2) {
        const gameId = d*12 + n/2 + 1;
        games.push({ id:gameId, date, homeTeamId:teams[n][0], awayTeamId:teams[n+1][0] });
        for (const [id, abbreviation] of [teams[n],teams[n+1]]) {
          nst.push({ team_abbreviation:abbreviation, date, gp:1, xgf:d === 0 ? 9 : 2, xga:1, gf:2 });
          wgo.push({ team_id:id, game_id:gameId, date, pp_opportunities:2, power_play_goals_for:1,
            times_shorthanded:4, pp_goals_against:1 });
        }
      }
    }
    rows.games = games;
    rows.nst_team_5v5 = nst;
    rows.wgo_team_stats = wgo;
    from.mockImplementation((table: string) => {
      const orders: Array<{ column: string; descending: boolean }> = [];
      const q: any = {};
      for (const method of ["select","eq","gte","lte","order"]) {
        q[method] = (...args: unknown[]) => {
          calls.push([table,method,...args]);
          if (method === "order") orders.push({ column:String(args[0]), descending:(args[1] as any)?.ascending === false });
          return q;
        };
      }
      q.range = (start: number,end: number) => {
        if (calls.some(call => call[0] === table && call[1] === "range" && call[2] === start && call[3] === end)) {
          throw new Error("Repeated page for " + table);
        }
        calls.push([table,"range",start,end]);
        const ordered = [...rows[table]].sort((a,b) => {
          for (const { column, descending } of orders) {
            const cmp = a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0;
            if (cmp) return descending ? -cmp : cmp;
          }
          return 0;
        });
        return Promise.resolve({ data:ordered.slice(start,end+1), error:null });
      };
      return q;
    });
  });

  it("reads all 1,032 daily rows across both pages, exact order ties and complete covered-game totals", async () => {
    expect(rows.nst_team_5v5).toHaveLength(1032);
    expect(rows.wgo_team_stats).toHaveLength(1032);
    const results = await fetchTeamDriverSnapshots(20252026);
    for (const table of ["nst_team_5v5","wgo_team_stats"]) {
      expect(calls.filter(call => call[0] === table && call[1] === "range")).toEqual([
        [table,"range",0,999],[table,"range",1000,1999]
      ]);
    }
    expect(calls.filter(call => call[0] === "nst_team_5v5" && call[1] === "order")).toEqual([
      ["nst_team_5v5","order","date",{ ascending:false }],["nst_team_5v5","order","team_abbreviation"],
      ["nst_team_5v5","order","date",{ ascending:false }],["nst_team_5v5","order","team_abbreviation"]
    ]);
    expect(results.fiveOnFiveRows).toHaveLength(24);
    expect(results.specialTeamsRows).toHaveLength(24);
    // The earliest day is on page 2: 9 plus 42*2 =93, not 86.
    for (const row of results.fiveOnFiveRows) expect(row).toMatchObject({
      gp:43, coveredGames:43, expectedGames:43, date:"2026-02-12", xgf:93, xga:43, gf:86
    });
    for (const row of results.specialTeamsRows) expect(row).toMatchObject({
      coveredGames:43, expectedGames:43, date:"2026-02-12", power_play_pct:50, penalty_kill_pct:75
    });
    expect(new Set(results.fiveOnFiveRows.map(row=>row.team_abbreviation)).size).toBe(24);
    expect(new Set(results.specialTeamsRows.map(row=>row.team_id)).size).toBe(24);
  });

  it("refuses a conflicting team/date observation in the actual reader and does not silently choose a row", async () => {
    rows.nst_team_5v5.push({ ...rows.nst_team_5v5[0], xga:99 });
    await expect(fetchTeamDriverSnapshots(20252026)).rejects.toThrow("Conflicting team five-on-five rows");
  });
});
