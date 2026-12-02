import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { canonicalSustainabilityConfigSeed } from "./config";
import { assignSustainabilityQuintiles, buildSustainabilityDistributionSnapshot } from "./distribution";
import { loadSustainabilityHealth } from "./health";
import { buildNaturalScorePageOutcomes, runNaturalScoreCyclePage } from "./naturalScoreCycle";
import { getPlayerSustainabilitySummaryPayload } from "./read";
import { SUSTAINABILITY_SCORE_WINDOW_CODES as windows } from "./runtimeContract";

vi.mock("lib/supabase/server", () => ({ default: null }));

const canonical = canonicalSustainabilityConfigSeed();
const config = {
  model_version: canonical.configRevision, score_model_version: canonical.modelVersion,
  config_hash: canonical.configHash, weights_json: canonical.weights, toggles_json: canonical.toggles,
  constants_json: canonical.constants, sd_mode: canonical.sdMode, freshness_days: canonical.freshnessDays,
};
const release = "a".repeat(40);
const season = 20992100;

it("keeps known zero distinct from missing and does not write a partially failed page", () => {
  const snapshot = "2099-11-30";
  const cycle = { generation: "fixture", config, season_id: season, release_sha: release, league_inputs: [], player_count: 2, inputs_complete: true };
  const player = {
    player_id: 1, position_group: "F" as const,
    games: [{ date: snapshot, nst_ixg: 0, nst_icf: null, nst_hdcf: null, nst_toi: 60 }],
    luck: windows.map(window_code => ({ window_code, stat_code: "shp", eb_z: 0 })),
  };
  const eligible = buildNaturalScorePageOutcomes(snapshot, cycle, [player]);
  expect(eligible.every(outcome => outcome.status === "written")).toBe(true);
  const excluded = buildNaturalScorePageOutcomes(snapshot, cycle, [{ ...player, games: [] }]);
  expect(excluded.map(outcome => "reason" in outcome && outcome.reason)).toEqual(Array(4).fill("missing_skill"));
  const failed = buildNaturalScorePageOutcomes(snapshot, cycle, [player, { ...player, player_id: 2, games: null! }]);
  expect(failed.map(outcome => "reason" in outcome && outcome.reason))
    .toEqual([...Array(4).fill("page_aborted"), ...Array(4).fill("score_computation_failed")]);
});

// Only the disposable Unix socket opened by the local fixture launcher is accepted.
const fixtureSocket = process.env.SUSTAINABILITY_FIXTURE_SOCKET ?? "";
const integration = /^\/tmp\/fhfh-natural-pg\.[a-zA-Z0-9]+$/.test(fixtureSocket) ? it : it.skip;

integration("reconciles four immutable pages, rejects invalid stores, and verifies distribution, drift and readers", async () => {
  const pg = new Client({ host: fixtureSocket, port: 56220, database: "postgres", ssl: false });
  await pg.connect();
  try {
    const [{ day }] = (await pg.query("select (now() at time zone 'UTC')::date::text as day")).rows;
    const q = (query: string, args: unknown[] = []) => pg.query(query, args);
    const [privileges] = (await q(`select
      has_table_privilege('service_role', 'sustainability_score_cycle_pages', 'select') as service_read,
      has_table_privilege('service_role', 'sustainability_score_cycle_pages', 'update') as service_mutation,
      has_function_privilege('anon', 'finalize_sustainability_score_cycle(date,uuid)', 'execute') as anon_finalize`)).rows;
    expect(privileges).toEqual({ service_read: true, service_mutation: false, anon_finalize: false });
    const rpc = async (name: string, args: Record<string, unknown>) => {
      expect(["capture_sustainability_score_cycle", "record_sustainability_score_cycle_page", "finalize_sustainability_score_cycle"]).toContain(name);
      const values = Object.values(args).map(x => Array.isArray(x) ? JSON.stringify(x) : x);
      const result = await q(`select public.${name}(${values.map((_, i) => `$${i+1}`).join(",")}) as result`, values);
      return { data: result.rows[0].result, error: null };
    };
    const fixtureClient = {
      rpc,
      from: (table: string) => ({ select: (fields: string) => {
        expect(["sustainability_score_cycles","sustainability_score_cycle_pages"]).toContain(table);
        const bind: unknown[] = [];
        const clauses: string[] = [];
        const builder = {
          eq: (column: string, value: unknown) => { bind.push(value); clauses.push(`${column} = $${bind.length}`); return builder; },
          single: async () => {
            const result = await q(`select ${fields} from public.${table} where ${clauses.join(" and ")}`, bind);
            expect(result.rows).toHaveLength(1);
            return { data: result.rows[0], error: null };
          },
        };
        return builder;
      } }),
    };
    await q(`insert into model_sustainability_config select (jsonb_populate_record(null::model_sustainability_config, $1::jsonb)).*`,
      [JSON.stringify({ ...config, active: true })]);
    await q(`insert into player_baselines (player_id,season_id,snapshot_date,position_code)
      select id,$1,$2,case when id%2=0 then 'D' else 'C' end from generate_series(755,1,-1) id`, [season, day]);
    await q(`insert into player_baselines (player_id,season_id,snapshot_date,position_code) values (990,$1,$2,'G')`, [season, day]);
    await q(`insert into sustainability_window_z select id,$1,$2,case when id%2=0 then 'D' else 'F' end,w,s,(id%31-15)/20.0
      from generate_series(1,755) id cross join unnest($3::text[]) w cross join unnest(array['shp','oishp','ipp','ppshp']) s
      where (id,w,s) <> (1,'l3','shp')`, [season, day, windows]);
    await q(`insert into player_stats_unified select id,$1::date-g, (id%6+1)/10.0, id%9+1, id%4,
      case when id=755 or (id=251 and g<=3) then null else 900 end
      from generate_series(1,755) id cross join generate_series(1,20) g`, [day]);
    await q(`insert into player_totals_unified select id,$1,case when id%2=0 then 'D' else 'C' end,
      0.5+id%5, 8+id%7, 3+id%4 from generate_series(1,755) id`, [season]);
    const run = (offset: number, pinnedRelease = release) => runNaturalScoreCyclePage({ client: fixtureClient, snapshot: day,
      season, offset, release: pinnedRelease, onWriteAttempt: () => {}, onPageRecorded: () => {} });
    await q("begin; insert into player_baselines (player_id,season_id,snapshot_date,position_code) select id,20992100,(now() at time zone 'UTC')::date,'C' from generate_series(1001,1246) id");
    await expect(run(0)).rejects.toThrow("exceed capacity");
    await q("rollback");
    await q("begin");
    await expect(run(0)).rejects.toThrow("input coverage is incomplete");
    const unavailable = (await q(`select outcome ->> 'reason' as reason from sustainability_score_cycle_pages
      cross join lateral jsonb_array_elements(outcomes) outcome`)).rows;
    expect(unavailable).toHaveLength(3020);
    expect(new Set(unavailable.map(row=>row.reason))).toEqual(new Set(["frozen_inputs_incomplete"]));
    expect((await q("select * from sustainability_scores")).rowCount).toBe(0);
    await q("rollback");
    await q("insert into sustainability_window_z values (1,$1,$2,'F','l3','shp',-0.7)", [season, day]);
    for (const offset of [0, 250, 500]) {
      if (offset === 250) {
        await q("delete from player_baselines where player_id=251");
        await q("update player_stats_unified set nst_toi=900 where player_id in (251,755)");
        await q("update model_sustainability_config set active=false");
        await q("update player_totals_unified set nst_ixg_per_60=100");
        await expect(run(offset, "b".repeat(40))).rejects.toThrow("release changed");
      }
      const receipt = await run(offset);
      expect(receipt).toMatchObject({ qualification_offset: offset, success: true, rows_upserted: offset===250 ? 999 : 1000 });
    }
    const [cycle] = (await q("select generation::text,player_count from sustainability_score_cycles")).rows;
    expect(cycle.player_count).toBe(755);
    expect(await run(0)).toMatchObject({ qualification_generation: cycle.generation, rows_upserted: 0,
      qualification_page_reused: true, qualified_written_keys: 1000 });
    const finalize = () => rpc("finalize_sustainability_score_cycle", { p_date: day, p_generation: cycle.generation });
    expect((await finalize()).data).toMatchObject({ status: "blocked", issues: { unexplained: 20 } });
    await q(`insert into sustainability_scores select 999,season_id,snapshot_date,position_group,window_code,s_raw,s_100,components,computed_at,model_version,config_hash,null
      from sustainability_scores where player_id=1 and window_code='l3'`);
    const tail = await run(750);
    expect(tail).toMatchObject({ success: false, rows_upserted: 16, rows_skipped_insufficient_inputs: 4,
      finalization: { status: "blocked", issues: { extra: 1 } } });
    const pages = (await q("select inputs,outcomes from sustainability_score_cycle_pages order by page_offset")).rows;
    expect(pages.map(p=>p.inputs.length)).toEqual([250,250,250,5]);
    expect(pages.flatMap(p=>p.inputs.map((i: { player_id: number })=>i.player_id)))
      .toEqual(Array.from({ length: 755 }, (_, i) => i + 1));
    expect(pages.flatMap(p=>p.outcomes).filter(o=>o.status === "excluded")).toEqual([
      { player_id: 251, window_code: "l3", status: "excluded", reason: "missing_skill" },
      ...windows.map(window_code => ({ player_id: 755, window_code, status: "excluded", reason: "missing_skill" })),
    ]);
    await q("delete from sustainability_scores where player_id=999");
    const locker = new Client({ host: fixtureSocket, port: 56220, database: "postgres", ssl: false });
    await locker.connect();
    try {
      await locker.query("begin; update sustainability_scores set s_raw=s_raw where player_id=1 and window_code='l3'");
      await expect(finalize()).rejects.toThrow("could not obtain lock");
    } finally {
      await locker.end();
    }
    await q("begin; savepoint damaged; delete from sustainability_scores where player_id=1 and window_code='l5'");
    expect((await finalize()).data).toMatchObject({ status: "blocked", issues: { missing: 1 } });
    await q("rollback to damaged; update sustainability_scores set s_100=s_100+1 where player_id=1 and window_code='l5'");
    expect((await finalize()).data).toMatchObject({ status: "blocked", issues: { stale: 1 } });
    await q("rollback to damaged; update sustainability_score_cycle_pages set outcomes=jsonb_set(outcomes,'{0,reason}','null') where page_offset=250");
    expect((await finalize()).data).toMatchObject({ status: "blocked", issues: { unexplained: 1 } });
    expect((await q("select * from sustainability_distribution_snapshots")).rowCount).toBe(0);
    await q("rollback to damaged");
    expect((await finalize()).data).toMatchObject({ status: "finalized", scoreRows: 3015, snapshotRows: 4,
      drift: { status: "unavailable", reason: "no_complete_compatible_l10_history" } });
    await q("rollback");

    // Clone independent history receipts in the disposable fixture and qualify them before they can be used.
    for (const age of [1, 2, 3]) {
      const [{ historical }] = (await q("select ($1::date-$2::integer)::text as historical", [day,age])).rows;
      const [{ generation }] = (await q(`insert into sustainability_score_cycles(snapshot_date, season_id,release_sha,config,league_inputs,player_count,inputs_complete)
        select $2,season_id,release_sha,config,league_inputs,player_count,inputs_complete from sustainability_score_cycles where snapshot_date=$1 returning generation`, [day,historical])).rows;
      await q(`insert into sustainability_score_cycle_pages
        select $2,page_offset,inputs,input_digest,outcomes,recorded_at from sustainability_score_cycle_pages where snapshot_date=$1`, [day,historical]);
      await q(`insert into sustainability_scores select player_id,season_id,$2,position_group,window_code,s_raw,s_100,
        components || jsonb_build_object('qualificationGeneration',$3::text),computed_at,model_version,config_hash,null
        from sustainability_scores where snapshot_date=$1`, [day,historical,generation]);
      expect((await rpc("finalize_sustainability_score_cycle", { p_date: historical, p_generation: generation })).data)
        .toMatchObject({ status: "finalized" });
      if (age === 2) await q("delete from sustainability_scores where snapshot_date=$1 and player_id=1 and window_code='l10'", [historical]);
      if (age === 3) await q("update sustainability_score_cycles set config=config || '{\"config_hash\":\"incompatible\"}' where snapshot_date=$1", [historical]);
    }
    const complete = (await finalize()).data;
    expect(complete).toMatchObject({ status: "finalized", scoreRows: 3015, snapshotRows: 4,
      drift: { status: "ok", history: [{ population: 754 }] } });
    expect(complete.drift.mean_delta).toBeCloseTo(0, 10);
    expect(complete.drift.stdev_delta).toBeCloseTo(0, 10);
    expect((await finalize()).data).toEqual(complete);
    await q("begin; update sustainability_scores set s_100=s_100+1 where player_id=1 and window_code='l5' and snapshot_date=(now() at time zone 'UTC')::date");
    expect((await finalize()).data).toMatchObject({ status: "blocked", issues: { stale: 1 } });
    await q("rollback");

    const scores = (await q("select *,snapshot_date::text from sustainability_scores where snapshot_date=$1", [day])).rows;
    const distributions = (await q("select *,snapshot_date::text from sustainability_distribution_snapshots where snapshot_date=$1", [day])).rows;
    const byWindow = Object.fromEntries(windows.map(w => [w, buildSustainabilityDistributionSnapshot(scores.filter(s=>s.window_code===w).map(s=>s.s_100))]));
    expect(assignSustainabilityQuintiles(scores, byWindow).map(s=>s.sustainability_quintile)).toEqual(scores.map(s=>s.sustainability_quintile));
    for (const window of windows) {
      const expected = byWindow[window]!;
      const stored = distributions.find(row => row.window_code === window);
      expect(stored).toMatchObject({ population_count: window === "l3" ? 753 : 754, config_revision: 3, snapshot_date: day,
        season_id: season, model_version: canonical.modelVersion, config_hash: canonical.configHash, minimum: expected.minimum, maximum: expected.maximum });
      expect(stored.mean).toBeCloseTo(expected.mean, 3);
      expect(stored.stdev).toBeCloseTo(expected.stdev, 3);
      for (const [p,value] of Object.entries(expected.percentiles)) expect(stored.percentiles[p]).toBeCloseTo(value, 3);
    }
    const localReader = {
      from: (table: string) => {
        let rows = table === "sustainability_scores" ? scores : table === "sustainability_distribution_snapshots" ? distributions : [];
        let head = false;
        let cap = Infinity;
        const query = { select: (_: string, options?: { head?: boolean }) => { head = !!options?.head; return query; },
          eq: (key: string, value: unknown) => { rows = rows.filter(r=>r[key]===value); return query; },
          in: (key: string, values: unknown[]) => { rows = rows.filter(r=>values.includes(r[key])); return query; },
          is: (key: string, value: unknown) => query.eq(key,value), order: () => query,
          limit: (n: number) => { cap=n; return query; },
          maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
          then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: head ? null : rows.slice(0,cap), count: rows.length, error: null }).then(resolve),
        };
        return query;
      },
    } as unknown as Parameters<typeof loadSustainabilityHealth>[0];
    const player = await getPlayerSustainabilitySummaryPayload({ client: localReader, playerId: 1 });
    expect(player?.windows).toHaveLength(4);
    for (const seen of player!.windows) {
      const row = scores.find(s=>s.player_id===1 && s.window_code===seen.window_code);
      expect(seen).toMatchObject({ snapshot_date: day, s_100: row.s_100, model_version: row.model_version,
        config_hash: row.config_hash, sustainability_quintile: row.sustainability_quintile });
    }
    const health = await loadSustainabilityHealth(localReader);
    expect(health.snapshotDiagnostics).toMatchObject({ snapshotDate: day, scoreRowsByWindow: { l3:753,l5:754,l10:754,l20:754 },
      missingQuintileRows: 0, distributions: { rowCount: 4, rows: expect.arrayContaining(distributions.map(row=>expect.objectContaining({
        window_code: row.window_code, season_id: season, config_revision: 3, population_count: row.population_count,
        model_version: row.model_version, config_hash: row.config_hash,
      }))), truncated: false } });
    console.info("natural-score-cycle fixture", { inputs: 755, exactKeys: 3020, accepted: scores.length, excluded: 5,
      guardFailures: ["unexplained", "extra", "missing", "stale"], distributions: distributions.length,
      quintilesChecked: scores.length, driftHistoryDays: complete.drift.history.length, playerWindows: player?.windows.length,
      readerDistributions: health.snapshotDiagnostics.distributions.rowCount });
  } finally {
    await pg.end();
  }
}, 60000);
