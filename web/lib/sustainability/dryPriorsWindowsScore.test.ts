import { describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const store = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  writes: 0,
}));
vi.mock("lib/supabase/server", () => ({
  default: {
    from(table: string) {
      if (!(table in store.tables)) throw new Error("Unexpected fixture table: " + table);
      let rows = [...store.tables[table]];
      let columns: string[] | undefined;
      const result = (data: Row[]) => ({
        data: columns ? data.map(r => Object.fromEntries(columns!.map(c => [c, r[c]]))) : data,
        error: null
      });
      const query = {
        select(value: string) { columns = value.split(",").map(v => v.trim()); return query; },
        eq(k: string, v: unknown) { rows = rows.filter(r => r[k] === v); return query; },
        in(k: string, vals: unknown[]) { rows = rows.filter(r => vals.includes(r[k])); return query; },
        not(k: string, op: string, v: unknown) {
          if (op !== "is" || v !== null) throw new Error("Unexpected not filter");
          rows = rows.filter(r => r[k] != null); return query;
        },
        lte(k: string, v: string) { rows = rows.filter(r => typeof r[k] === "string" && String(r[k]) <= v); return query; },
        order(k: string, options?: { ascending?: boolean }) {
          rows.sort((a,b) => (String(a[k]).localeCompare(String(b[k]))) * (options?.ascending === false ? -1 : 1));
          return query;
        },
        range: async (first: number, last: number) => result(rows.slice(first,last+1)),
        limit: async (n: number) => result(rows.slice(0,n)),
        then: (resolve: (v: unknown) => unknown) => resolve(result(rows)),
        upsert() { store.writes++; throw new Error("dry run attempted database upsert"); },
        insert() { store.writes++; throw new Error("dry run attempted database insert"); },
        update() { store.writes++; throw new Error("dry run attempted database update"); }
      };
      return query;
    }
  }
}));

import { upsertLeaguePriors, upsertPlayerPosteriors, type StatCode } from "./priors";
import { rebuildBetaWindowZForSnapshot, type WindowCode } from "./windows";
import { buildScoreForPlayerWindow, fetchSkillLeagueRef, upsertScores, DEFAULT_WEIGHTS } from "./score";

describe("CW9649 one bounded synthetic priors → window-z → score dry chain", () => {
  it("passes the actual complete returned samples between real steps, no writes or forecast/study inputs", async () => {
    const season = 20262027;
    const snapshot = "2026-11-20";
    const player = 99001;
    const totals = (id: number, seasonId: number, position: string) => ({
      player_id: id, season_id: seasonId, position_code: position,
      goals: 10, shots: 100, nst_oi_gf: 30, nst_oi_sf: 300,
      points: 15, pp_goals: 3, pp_shots: 30,
      nst_ixg_per_60: 1, nst_icf_per_60: 6, nst_hdcf_per_60: 3,
    });
    const games = Array.from({length: 20}, (_,i) => ({
      player_id: player, date: "2026-11-"+String(i+1).padStart(2,"0"),
      goals: 1, shots: 10, nst_oi_gf: 2, nst_oi_sf: 20,
      points: 1, pp_goals: 1, pp_shots: 10, nst_toi: 600,
      nst_ixg: 1/6, nst_icf: 1, nst_hdcf: 0.5,
    }));
    // Future row must be excluded from all windows; another player must never enter the selected sample.
    const future = {...games[0], date:"2026-11-21", goals:99, shots:99};
    const other = {...games[0], player_id:99002, goals:99, shots:99};
    store.tables = {
      player_totals_unified: [totals(player, season, "C"), totals(99002, season,"D"), ...[20252026,20242025,20232024].map(s=>totals(player,s,"C"))],
      player_stats_unified: [...games, future, other],
      sustainability_priors: [], sustainability_player_priors: [], sustainability_window_z: [],
    };
    store.writes = 0;
    const k={shp:100,oishp:100,ipp:100,ppshp:100};
    const stats: StatCode[]=["shp","oishp","ipp","ppshp"];
    const leagueRows = [...await upsertLeaguePriors(season,"F",k,{dry:true}), ...await upsertLeaguePriors(season,"D",k,{dry:true})];
    expect(leagueRows).toHaveLength(8);
    expect(leagueRows.find(r=>r.position_group==="F"&&r.stat_code==="shp")).toMatchObject({league_mu:0.1,alpha0:10,beta0:90});
    const map = new Map(leagueRows.map(r=>[r.position_group+"|"+r.stat_code,{alpha0:r.alpha0,beta0:r.beta0}]));
    const post = await upsertPlayerPosteriors(season,k,true,map,{offset:0,limit:1});
    expect(post.inserted).toBe(4);
    expect(post.chunks).toBe(0);
    expect(post.sample).toHaveLength(post.inserted);
    expect(post.sample.every(r=>r.player_id===player)).toBe(true);
    expect(post.sample.find(r=>r.stat_code==="shp")).toMatchObject({successes_blend:10,trials_blend:100,post_alpha:20,post_beta:180});
    // Capture the complete returned samples in local mock read tables, not a database write.
    store.tables.sustainability_priors = leagueRows;
    store.tables.sustainability_player_priors = post.sample;
    const windows: {code:WindowCode;n:number}[] = [{code:"l3",n:3},{code:"l5",n:5},{code:"l10",n:10},{code:"l20",n:20}];
    const z: Row[]=[];
    for (const window of windows) {
      const built=await rebuildBetaWindowZForSnapshot(season,snapshot,[player],new Map([[player,"F"]]),[window],stats,true);
      expect(built.count).toBe(4);
      expect(built.chunks).toBe(0);
      expect(built.sample).toHaveLength(built.count); // no hidden truncation
      expect(built.sample.find(r=>r.stat_code==="shp")).toMatchObject({successes:window.n,trials:10*window.n,prior_alpha:20,prior_beta:180,eb_z:0});
      expect(built.sample.every(r=>r.player_id===player&&r.window_code===window.code)).toBe(true);
      z.push(...built.sample);
    }
    expect(z).toHaveLength(16);
    store.tables.sustainability_window_z = z;
    const ref=await fetchSkillLeagueRef(season,"F");
    const provenance = { modelVersion: "fixture-only-version", configHash: "fixture-only-hash" };
    const scores = await Promise.all(windows.map(w=>buildScoreForPlayerWindow(season,player,snapshot,"F",w,ref,DEFAULT_WEIGHTS,provenance)));
    expect(scores.every(s=>s.row!==null)).toBe(true);
    const prepared=scores.map(s=>s.row!);
    expect(prepared.map(r=>r.window_code)).toEqual(windows.map(w=>w.code));
    for (const r of prepared) {
      expect(r).toMatchObject({player_id:player,season_id:season,snapshot_date:snapshot,s_100:50,model_version:provenance.modelVersion,config_hash:provenance.configHash});
      expect(r.components).toMatchObject({z_shp:0,z_oishp:0,z_ipp:0,z_ppshp:0,weights:expect.any(Object)});
      expect(r.components.fallbackFlags).toEqual({missing_luck_stats:false,missing_skill_stats:false});
    }
    expect(await upsertScores(prepared,true)).toEqual({inserted:0,chunks:0});
    expect(store.writes).toBe(0);
  });
});
