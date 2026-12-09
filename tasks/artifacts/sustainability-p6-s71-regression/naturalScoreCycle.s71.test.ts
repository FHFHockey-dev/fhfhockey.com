// S-71 rehearsal (lane file, copied into a disposable R' export only). 971 skaters on the dated baseline snapshot,
// 158 of them carrying last season's baseline season_id, as production did on Dec 9. Each skater has all 16
// current-season Window Z rows. All four pages must complete and the cycle must finalize; one missing Window Z row,
// or one Window Z row on last season, must stop the cycle at the first page with zero scores and keep later pages blocked.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { canonicalSustainabilityConfigSeed } from "./config";
import { buildNaturalScorePageOutcomes, runNaturalScoreCyclePage } from "./naturalScoreCycle";
import { SUSTAINABILITY_SCORE_WINDOW_CODES as windows } from "./runtimeContract";

// The route's own service client is replaced by a delegate over the disposable cluster; season "current" is pinned
// (fetchCurrentSeason would call the NHL API). Everything else in the route runs unmodified.
const holder = vi.hoisted(() => ({ impl: null as any, season: 0 }));
vi.mock("lib/supabase/server", () => ({ default: {
  rpc: (...args: any[]) => holder.impl.rpc(...args), from: (...args: any[]) => holder.impl.from(...args) } }));
vi.mock("utils/fetchCurrentSeason", () => ({ fetchCurrentSeason: async () => ({ id: holder.season }) }));

const canonical = canonicalSustainabilityConfigSeed();
const config = {
  model_version: canonical.configRevision, score_model_version: canonical.modelVersion,
  config_hash: canonical.configHash, weights_json: canonical.weights, toggles_json: canonical.toggles,
  constants_json: canonical.constants, sd_mode: canonical.sdMode, freshness_days: canonical.freshnessDays,
};
const release = "a".repeat(40);
const season = 20992100;
const prior = season - 10001;          // 20982099, "last season"
const ROSTER = 971, PRIOR = 158;
const fixtureSocket = process.env.SUSTAINABILITY_FIXTURE_SOCKET ?? "";
const integration = /^\/tmp\/fhfh-natural-pg\.[a-zA-Z0-9]+$/.test(fixtureSocket) ? it : it.skip;

integration("S-71: 971 skaters with 158 prior-season baselines complete all four pages and finalize; a missing or prior-season Window Z row blocks with zero scores", async () => {
  const pg = new Client({ host: fixtureSocket, port: 56220, database: "postgres", ssl: false });
  await pg.connect();
  try {
    const [{ day }] = (await pg.query("select (now() at time zone 'UTC')::date::text as day")).rows;
    const q = (query: string, args: unknown[] = []) => pg.query(query, args);
    const rpc = async (name: string, args: Record<string, unknown>) => {
      const values = Object.values(args).map(x => Array.isArray(x) ? JSON.stringify(x) : x);
      const result = await q(`select public.${name}(${values.map((_, i) => `$${i + 1}`).join(",")}) as result`, values);
      return { data: result.rows[0].result, error: null };
    };
    const client = {
      rpc,
      from: (table: string) => ({ select: (fields: string) => {
        const bind: unknown[] = [], clauses: string[] = [];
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
    holder.impl = client; holder.season = season;
    const { rebuildScoreHandler } = await import("../../pages/api/v1/sustainability/rebuild-score");
    Object.assign(process.env, { SUSTAINABILITY_QUALIFICATION_DATE: day, VERCEL_ENV: "production",
      VERCEL_GIT_COMMIT_SHA: release, CRON_SECRET: "s71-disposable-cron-secret" });
    // Exactly the scheduled cron request: GET, vercel-cron UA, cron bearer, season=current&limit=250&offset=N, no snapshot.
    const route = async (offset: number, ua = "vercel-cron/1.0") => {
      const out: { status?: number; body?: any } = {};
      const res: any = { status: (code: number) => { out.status = code; return res; }, json: (body: any) => { out.body = body; return res; } };
      await rebuildScoreHandler({ method: "GET", query: { season: "current", limit: "250", offset: String(offset) },
        headers: { "user-agent": ua, authorization: "Bearer s71-disposable-cron-secret" } } as any, res);
      return out as { status: number; body: any };
    };
    const run = async (offset: number) => {
      const { status, body } = await route(offset);
      if (status !== 200) throw new Error(`route ${status}: ${body?.message}`);
      return body;
    };
    // The route's gate: a non-cron request on the qualification date is refused before any capture.
    expect(await route(0, "curl/8")).toMatchObject({ status: 409, body: { message: "Qualification requires its scheduled score page" } });
    expect((await q("select count(*)::int n from sustainability_score_cycles")).rows[0].n).toBe(0);
    void runNaturalScoreCyclePage;

    await q(`insert into model_sustainability_config select (jsonb_populate_record(null::model_sustainability_config, $1::jsonb)).*`,
      [JSON.stringify({ ...config, active: true })]);
    // Prior-season baselines: ids 1, 7, 13, ..., 943 (exactly 158), spread over all four pages.
    await q(`insert into player_baselines (player_id,season_id,snapshot_date,position_code)
      select id, case when id % 6 = 1 and id <= 943 then $2::int else $1::int end, $3::date,
        case when id % 2 = 0 then 'D' else (array['C','L','R','LW','RW'])[1 + id % 5] end
      from generate_series(1, $4::int) id`, [season, prior, day, ROSTER]);
    await q(`insert into player_baselines (player_id,season_id,snapshot_date,position_code) values (990,$1,$2,'G'), (991,$1,$2::date-1,'C')`, [season, day]);
    const mix = (await q(`select count(*)::int as roster, count(*) filter (where season_id = $2)::int as prior
      from player_baselines where snapshot_date = $1 and position_code <> 'G'`, [day, prior])).rows[0];
    expect(mix).toEqual({ roster: ROSTER, prior: PRIOR });
    await q(`insert into sustainability_window_z select id,$1,$2,case when id%2=0 then 'D' else 'F' end,w,s,(id%31-15)/20.0
      from generate_series(1,$4::int) id cross join unnest($3::text[]) w cross join unnest(array['shp','oishp','ipp','ppshp']) s`,
      [season, day, windows, ROSTER]);
    await q(`insert into player_stats_unified select id,$1::date-g,(id%6+1)/10.0,id%9+1,id%4,900
      from generate_series(1,$2::int) id cross join generate_series(1,20) g`, [day, ROSTER]);
    // League references come from current-season totals, as in production: the 158 have last season's totals only.
    await q(`insert into player_totals_unified select id, case when id % 6 = 1 and id <= 943 then $2::int else $1::int end,
      case when id%2=0 then 'D' else 'C' end, 0.5+id%5, 8+id%7, 3+id%4 from generate_series(1,$3::int) id`, [season, prior, ROSTER]);

    const blocked = async (label: string) => {
      const stopped = await route(0);
      expect(stopped, label).toMatchObject({ status: 500, body: { success: false, message: expect.stringContaining("input coverage is incomplete"),
        score_writes_started: false } });
      const cycle = (await q("select inputs_complete, player_count from sustainability_score_cycles where snapshot_date=$1", [day])).rows[0];
      expect(cycle, label).toEqual({ inputs_complete: false, player_count: ROSTER });
      const reasons = (await q(`select outcome->>'reason' as reason, count(*)::int n from sustainability_score_cycle_pages
        cross join lateral jsonb_array_elements(outcomes) outcome where snapshot_date=$1 group by 1`, [day])).rows;
      expect(reasons, label).toEqual([{ reason: "frozen_inputs_incomplete", n: ROSTER * 4 }]);
      for (const offset of [250, 500, 750]) await expect(run(offset), `${label} page ${offset}`).rejects.toThrow("input coverage is incomplete");
      expect((await q("select count(*)::int n from sustainability_scores")).rows[0].n, label).toBe(0);
      expect((await q("select count(*)::int n from sustainability_score_cycle_pages where recorded_at is not null")).rows[0].n, label).toBe(0);
      const final = (await rpc("finalize_sustainability_score_cycle", { p_date: day,
        p_generation: (await q("select generation from sustainability_score_cycles")).rows[0].generation })).data;
      expect(final, label).toEqual({ status: "blocked", reason: "frozen_inputs_incomplete" });
      expect((await q("select count(*)::int n from sustainability_scores")).rows[0].n, label).toBe(0);
    };
    // Negative 1: one required current-season Window Z entry removed (a prior-season-baseline skater, page 500).
    await q("begin");
    await q("delete from sustainability_window_z where player_id=631 and window_code='l10' and stat_code='ipp'");
    await blocked("one Window Z row missing");
    await q("rollback");
    // Negative 2: the same entry present but on last season does not count.
    await q("begin");
    await q("update sustainability_window_z set season_id=$1 where player_id=631 and window_code='l10' and stat_code='ipp'", [prior]);
    await blocked("one Window Z row on last season");
    await q("rollback");

    // Positive: all four pages complete and the fourth finalizes.
    const receipts = [];
    for (const offset of [0, 250, 500, 750]) receipts.push(await run(offset));
    expect(receipts.map(r => [r.qualification_offset, r.processed_players, r.failed_rows, r.success]))
      .toEqual([[0, 250, 0, true], [250, 250, 0, true], [500, 250, 0, true], [750, 221, 0, true]]);
    expect(receipts.slice(0, 3).every(r => r.finalization === null)).toBe(true);
    expect(receipts[3].finalization).toMatchObject({ status: "finalized" });
    const cycle = (await q("select inputs_complete, player_count, season_id, final_receipt->>'status' as status from sustainability_score_cycles")).rows[0];
    expect(cycle).toEqual({ inputs_complete: true, player_count: ROSTER, season_id: season, status: "finalized" });
    // Nobody dropped: every roster skater is on a page, and every one has four score rows.
    const paged = (await q(`select count(distinct (input->>'player_id')::int)::int n from sustainability_score_cycle_pages
      cross join lateral jsonb_array_elements(inputs) input`)).rows[0].n;
    expect(paged).toBe(ROSTER);
    const written = (await q(`select count(*)::int rows, count(distinct player_id)::int players,
      count(*) filter (where player_id in (select player_id from player_baselines where snapshot_date=$1 and season_id=$2))::int prior_rows
      from sustainability_scores where snapshot_date=$1`, [day, prior])).rows[0];
    expect(written).toEqual({ rows: ROSTER * 4, players: ROSTER, prior_rows: PRIOR * 4 });
    // Nobody relabelled: the 158 baselines still carry last season.
    expect((await q("select count(*)::int n from player_baselines where snapshot_date=$1 and season_id=$2", [day, prior])).rows[0].n).toBe(PRIOR);
    // The D-day readback verifier, unmodified: score-cycle.sql exported read-only, checked by verify-export.cjs with a
    // full replay through the real scorer. It must accept the mixed cycle and still reject corrupted exports.
    const { generation } = (await q("select generation::text from sustainability_score_cycles where snapshot_date=$1", [day])).rows[0];
    const scope = { day, season, generation, release };
    const text = execFileSync(process.env.S71_PSQL!, ["-XqAt", "-F", "|", "-v", "ON_ERROR_STOP=1", "-h", fixtureSocket, "-p", "56220", "-d", "postgres"],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, input: "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n" +
        readFileSync(__dirname + "/score-cycle.sql", "utf8") +
        `\nEXECUTE sustainability_readback('${day}','${generation}','${release}');\nROLLBACK;\n` });
    const mod: any = await import("./verify-export.cjs");
    const { parseExport, verifyExport } = mod.default ?? mod;
    const rows = parseExport(text);
    const verdict = verifyExport(rows, scope, buildNaturalScorePageOutcomes);
    expect(verdict).toMatchObject({ cohort: ROSTER, accepted: ROSTER * 4, excludedKeys: [],
      populations: { l3: ROSTER, l5: ROSTER, l10: ROSTER, l20: ROSTER } });
    rows.push({ section: "date_key", payload: { player_id: 99999, season_id: prior, window_code: "l10" } });
    expect(() => verifyExport(rows, scope, buildNaturalScorePageOutcomes)).toThrow(/outside frozen cohort/);
    rows.pop();
    const probe = rows.find((r: any) => r.section === "physical" && r.payload.score?.player_id === 7).payload.score;
    probe.s_raw += 1;
    expect(() => verifyExport(rows, scope, buildNaturalScorePageOutcomes)).toThrow(/Physical score or provenance/);
    probe.s_raw -= 1;
    expect(verifyExport(rows, scope, buildNaturalScorePageOutcomes).accepted).toBe(ROSTER * 4);
    console.info("S-71 REHEARSAL", { readback: { accepted: verdict.accepted, excluded: verdict.excludedKeys.length,
      populations: verdict.populations, corruptExportsRejected: 2 }, roster: ROSTER, priorSeasonBaselines: PRIOR, pages: receipts.map(r => r.rows_upserted),
      finalized: receipts[3].finalization?.status, scoreRows: written.rows, priorSeasonScoreRows: written.prior_rows,
      negatives: ["missing Window Z row: blocked, 0 scores", "prior-season Window Z row: blocked, 0 scores"] });
  } finally {
    await pg.end();
  }
}, 120_000);
