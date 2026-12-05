import { Client } from "pg";
import type { NextApiRequest } from "next";
import { expect, it, vi } from "vitest";
import { canonicalSustainabilityConfigSeed } from "./config";
import { runNaturalScoreCyclePage } from "./naturalScoreCycle";
import { SUSTAINABILITY_SCORE_WINDOW_CODES as windows } from "./runtimeContract";

const routes = vi.hoisted(() => ({ public: {} as object, service: {} as object }));
vi.mock("lib/supabase/public-client", () => ({ default: { from: (table: string) => Reflect.get(routes.public, "from")(table) } }));
vi.mock("lib/supabase/server", () => ({ default: { from: (table: string) => Reflect.get(routes.service, "from")(table) } }));
vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: (req: unknown, res: unknown) => unknown) => (req: NextApiRequest, res: unknown) =>
    handler({ ...req, supabase: routes.service }, res),
}));

import player from "../../pages/api/v1/sustainability/player/[playerId]";
import leaderboard from "../../pages/api/v1/sustainability/leaderboard";
import entityScores from "../../pages/api/v1/sustainability/entity-scores";

type Row = Record<string, unknown>;
const allowedRelations = ["sustainability_scores", "sustainability_score_cycles", "sustainability_score_cycle_pages",
  "player_totals_unified", "sustainability_trend_bands", "sustainability_projections", "players", "player_baselines"];

function postgresClient(pg: Client) {
  return {
    from: (table: string) => {
      if (!allowedRelations.includes(table)) throw new Error(`Unexpected fixture relation ${table}`);
      let fields = "*";
      let cap: number | null = null;
      let skip = 0;
      const where: string[] = [];
      const order: string[] = [];
      const values: unknown[] = [];
      const bind = (value: unknown) => { values.push(value); return `$${values.length}`; };
      const filter = (column: string, operator: string, value: unknown) => {
        where.push(`${column} ${operator} ${bind(value)}`);
        return query;
      };
      const execute = async () => {
        const statement = `select row_to_json(row) as value from (select ${fields} from public.${table}` +
          (where.length ? ` where ${where.join(" and ")}` : "") +
          (order.length ? ` order by ${order.join(", ")}` : "") +
          (cap === null ? "" : ` limit ${bind(cap)}`) + ` offset ${bind(skip)}) row`;
        const result = await pg.query<{ value: Row }>(statement, values);
        return result.rows.map(row => row.value);
      };
      const query = {
        select: (columns: string) => { fields = columns; return query; },
        eq: (column: string, value: unknown) => filter(column, "=", value),
        gte: (column: string, value: unknown) => filter(column, ">=", value),
        lte: (column: string, value: unknown) => filter(column, "<=", value),
        in: (column: string, members: unknown[]) => { where.push(`${column} = any(${bind(members)})`); return query; },
        order: (column: string, opts: { ascending: boolean }) => { order.push(`${column} ${opts.ascending ? "asc" : "desc"}`); return query; },
        limit: (n: number) => { cap = n; return query; },
        range: (from: number, to: number) => { skip = from; cap = to - from + 1; return query; },
        single: async () => ({ data: (await execute())[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: (await execute())[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
          execute().then(data => ({ data, count: data.length, error: null })).then(resolve, reject),
      };
      return query;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      expect(["capture_sustainability_score_cycle", "record_sustainability_score_cycle_page", "finalize_sustainability_score_cycle"]).toContain(name);
      const values = Object.values(args).map(v => Array.isArray(v) ? JSON.stringify(v) : v);
      const { rows } = await pg.query(`select public.${name}(${values.map((_, i) => `$${i + 1}`).join(",")}) as result`, values);
      return { data: rows[0].result, error: null };
    },
  };
}

async function latestResponses(entityDate?: string) {
  async function request(handler: typeof player, query: NextApiRequest["query"]) {
    const response = {
      statusCode: 0, body: {} as Row,
      setHeader: () => {},
      status(n: number) { this.statusCode = n; return this; },
      json(value: Row) { this.body = value; return this; },
    };
    await handler({ method: "GET", query, headers: {} } as NextApiRequest, response as never);
    expect(response.statusCode, JSON.stringify(response.body)).toBe(200);
    return response.body;
  }
  const summary = await request(player, { playerId: "1", summary: "1" });
  const detail = await request(player, { playerId: "1" });
  const ranking = await request(leaderboard, {});
  const components = await request(leaderboard, { include: "components" });
  const entity = await request(entityScores, { entityId: "1", windowCode: "l10", ...(entityDate ? { date: entityDate } : {}) });
  return { summary, detail, ranking, components, entity: { ...entity, snapshot_date: entity.snapshotDate } };
}

const socket = process.env.SUSTAINABILITY_FIXTURE_SOCKET ?? "";
const integration = /^\/tmp\/fhfh-natural-pg\.[a-zA-Z0-9]+$/.test(socket) ? it : it.skip;

integration("keeps a committed qualification page available to operations and out of the latest-score readers", async () => {
  const options = { host: socket, port: 56220, database: "postgres", ssl: false };
  const admin = new Client(options);
  const anon = new Client({ ...options, user: "anon" });
  const authenticated = new Client({ ...options, user: "authenticated" });
  const service = new Client({ ...options, user: "service_role" });
  await Promise.all([admin.connect(), anon.connect(), authenticated.connect(), service.connect()]);
  try {
    routes.public = postgresClient(anon);
    routes.service = postgresClient(service);
    const q = (sql: string, params?: unknown[]) => admin.query(sql, params);
    const [{ day, previous, ordinary }] = (await q("select utc::text as day, (utc-1)::text as previous, (utc+1)::text as ordinary from (select (now() at time zone 'UTC')::date as utc) t")).rows;
    const config = canonicalSustainabilityConfigSeed();
    const season = 20992100;
    const release = "c".repeat(40);
    await q(`insert into model_sustainability_config (model_version,score_model_version,config_hash,weights_json,toggles_json,constants_json,sd_mode,freshness_days,active)
      values ($1,$2,$3,$4,$5,$6,$7,$8,true)`, [config.configRevision, config.modelVersion, config.configHash, config.weights,
      config.toggles, config.constants, config.sdMode, config.freshnessDays]);
    await q(`insert into player_baselines(player_id,season_id,snapshot_date,position_code)
      select id,$1,$2,'C' from generate_series(1,251) id`, [season, day]);
    await q(`insert into sustainability_window_z select id,$1,$2,'F',w,s,0.1 from generate_series(1,251) id
      cross join unnest($3::text[]) w cross join unnest(array['shp','oishp','ipp','ppshp']) s`, [season, day, windows]);
    await q(`insert into player_stats_unified select id,$1::date-1,1,2,1,900 from generate_series(1,251) id`, [day]);
    await q(`insert into player_totals_unified(player_id,season_id,position_code,nst_ixg_per_60,nst_icf_per_60,nst_hdcf_per_60,player_name,games_played)
      select id,$1,'C',1,2,1,'Skater ' || id,20 from generate_series(1,251) id`, [season]);
    const ordinaryScores = (date: string) => q(`insert into sustainability_scores
      (player_id,season_id,snapshot_date,position_group,window_code,s_raw,s_100,components,model_version,config_hash,sustainability_quintile)
      select id,$1,$2,'F',w,0,40+(id%10),jsonb_build_object('modelVersion',$4::text,'configHash',$5::text),$4,$5,2
      from unnest(array[1,251]) id cross join unnest($3::text[]) w`, [season, date, windows, config.modelVersion, config.configHash]);
    await ordinaryScores(previous);
    const client = postgresClient(service);
    const run = (offset: number) => runNaturalScoreCyclePage({ client, snapshot: day, season, offset, release,
      onWriteAttempt: () => {}, onPageRecorded: () => {} });
    const first = await run(0);
    expect(first).toMatchObject({ success: true, rows_upserted: 1000, finalization: null });
    const physical = await service.query("select count(*)::int as n from sustainability_scores where snapshot_date=$1", [day]);
    expect(physical.rows[0].n).toBe(1000);
    const pageEvidence = await service.query("select jsonb_array_length(outcomes) as n, recorded_at from sustainability_score_cycle_pages where snapshot_date=$1 and page_offset=0", [day]);
    expect(pageEvidence.rows[0]).toMatchObject({ n: 1000, recorded_at: expect.any(Date) });
    const partial = await latestResponses();
    const partialDates = Object.fromEntries(Object.entries(partial).map(([name, payload]) => [name, payload.snapshot_date]));
    console.info("partial-page latest reader dates", { day, previous, physical: physical.rows[0].n, ...partialDates });
    expect(Object.values(partialDates)).toEqual(Array(5).fill(previous));
    expect(partial.ranking.pagination).toMatchObject({ total: 2 });
    expect(partial.summary.windows).toEqual(expect.arrayContaining(windows.map(window_code => expect.objectContaining({ window_code, snapshot_date: previous, sustainability_quintile: 2 }))));
    const [visibility] = (await authenticated.query("select count(*)::int as n from sustainability_scores where snapshot_date=$1", [day])).rows;
    expect(visibility.n).toBe(0);
    const plan = await anon.query(`explain (format json) select snapshot_date from sustainability_scores
      where player_id=1 and window_code='l10' order by snapshot_date desc limit 1`);
    expect(JSON.stringify(plan.rows[0])).toContain('"Parent Relationship":"InitPlan"');
    await expect(anon.query("select outcomes from sustainability_score_cycle_pages where snapshot_date=$1", [day]))
      .rejects.toThrow("permission denied");

    // Keep the recorded page and leave the date hidden through an interrupted writer.
    const blocked = await client.rpc("finalize_sustainability_score_cycle", { p_date: day, p_generation: first.qualification_generation });
    expect(blocked.data).toMatchObject({ status: "blocked", issues: { unexplained: 4 } });
    expect((await latestResponses()).ranking.snapshot_date).toBe(previous);
    expect((await service.query("select count(*)::int as n from sustainability_scores where snapshot_date=$1", [day])).rows[0].n).toBe(1000);

    for (const offset of [250, 500]) expect((await run(offset)).success).toBe(true);
    let finalResult: unknown;
    // Serve the last score-page write normally, but observe the real finalizer before its separate commit.
    const finalClient = { ...client, rpc: async (name: string, args: Record<string, unknown>) => {
      if (name !== "finalize_sustainability_score_cycle") return client.rpc(name, args);
      await service.query("begin");
      try {
        const done = await client.rpc(name, args);
        expect(done.data).toMatchObject({ status: "finalized" });
        expect(Object.values(await latestResponses()).map(payload => payload.snapshot_date)).toEqual(Array(5).fill(previous));
        await service.query("rollback");
        expect(Object.values(await latestResponses()).map(payload => payload.snapshot_date)).toEqual(Array(5).fill(previous));
        await service.query("begin");
        const committed = await client.rpc(name, args);
        finalResult = committed.data;
        await service.query("commit");
        return committed;
      } catch (error) {
        await service.query("rollback");
        throw error;
      }
    } };
    expect((await runNaturalScoreCyclePage({ client: finalClient, snapshot: day, season, offset: 750, release,
      onWriteAttempt: () => {}, onPageRecorded: () => {} })).success).toBe(true);
    expect(finalResult).toMatchObject({ status: "finalized", scoreRows: 1004, snapshotRows: 4,
      drift: { status: "unavailable", reason: "no_complete_compatible_l10_history" } });
    const complete = await latestResponses();
    expect(Object.values(complete).map(payload => payload.snapshot_date)).toEqual(Array(5).fill(day));
    expect(complete.ranking.pagination).toMatchObject({ total: 251 });
    await ordinaryScores(ordinary);
    expect(Object.values(await latestResponses(ordinary)).map(payload => payload.snapshot_date)).toEqual(Array(5).fill(ordinary));
    console.info("publication boundary", { priorPopulation: 2, finalPopulation: 251, published: day, ordinary });
  } finally {
    await Promise.all([admin.end(), anon.end(), authenticated.end(), service.end()]);
  }
}, 60000);
