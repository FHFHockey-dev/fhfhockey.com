// @vitest-environment node
// Task 3.6 and 2.9: installed state, and both rollbacks in order, on PostgreSQL 15.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SEASON } from "./__fixtures__/fixtureSeason";
import { hasLocalPostgres, REPO_ROOT, startCluster, type LocalCluster } from "./__fixtures__/localDatabase";

const rollback = (name: string) => readFileSync(join(REPO_ROOT, "supabase/tests", `rolling_catchup_${name}_rollback.sql`), "utf8");

describe.skipIf(!hasLocalPostgres)("the queue migration", () => {
  vi.setConfig({ testTimeout: 60_000 });
  let cluster: LocalCluster;
  beforeAll(async () => { cluster = await startCluster(); }, 400_000);
  afterAll(async () => { await cluster?.stop(); });

  it("installs switched off, unseeded and with coverage unknown", async () => {
    const db = await cluster.database();
    const one = async (text: string) => (await db.owner.query(text)).rows[0];
    expect(await one("select mode, seeded_season from rolling_catchup.settings")).toEqual({ mode: "off", seeded_season: null });
    const { c } = await one(`select public.rolling_catchup_status(${SEASON}) as c`);
    expect(c).toMatchObject({ mode: "off", caught_up: false, coverage: { status: "unknown", reasons: ["season_not_seeded"] } });
    const { t } = await one(`select public.rolling_catchup_begin_tick(gen_random_uuid(), 'write', ${SEASON}, 60, 'x', 'y') as t`);
    expect(t).toMatchObject({ started: false, reason: "mode_off" });
    await db.drop();
  });

  it("sets only the save timeout to 12 s and an empty search path", async () => {
    const db = await cluster.database();
    const { rows } = await db.owner.query("select proname, proconfig, prosecdef from pg_proc where pronamespace = 'public'::regnamespace and starts_with(proname, 'rolling_catchup_')");
    expect(rows).toHaveLength(13);
    for (const row of rows) expect(row, row.proname).toMatchObject({ prosecdef: true, proconfig: expect.arrayContaining(['search_path=""', row.proname === "rolling_catchup_commit" ? "statement_timeout=12s" : "statement_timeout=30s"]) });
    await db.drop();
  });

  it("adds no policy, and row security is on for every table", async () => {
    const db = await cluster.database();
    const { rows } = await db.owner.query("select relname, relrowsecurity from pg_class where relnamespace = 'rolling_catchup'::regnamespace and relkind = 'r'");
    expect(rows.length).toBe(14);
    expect(rows.filter((row) => !row.relrowsecurity)).toEqual([]);
    expect((await db.owner.query("select 1 from pg_policies where schemaname = 'rolling_catchup'")).rowCount).toBe(0);
    await db.drop();
  });

  it("rolls back to the schema it found, and refuses while unrestored preimages exist", async () => {
    const bare = await cluster.database({ catchup: false });
    const db = await cluster.database();
    const objects = async (target: typeof db) => (await target.owner.query(`select 'r ' || c.oid::regclass as o from pg_class c where relnamespace::regnamespace::text in ('public', 'rolling_catchup')
      union all select 'f ' || p.oid::regprocedure from pg_proc p where pronamespace::regnamespace::text in ('public', 'rolling_catchup')
      union all select 't ' || tgrelid::regclass || tgname from pg_trigger where not tgisinternal order by 1`)).rows.map((row) => row.o);
    await db.owner.query("insert into rolling_catchup.preimages (run_id, unit_id, lease_token, player_id, game_date, strength_state, action, written_at) values (gen_random_uuid(), 1, 1, 1, '2026-11-01', 'all', 'delete', now())");
    const client = await db.connect("postgres");
    // 6: the capture rollback would take the queue's preimages with it, so it refuses while the queue is installed.
    await expect(client.query(rollback("change_capture"))).rejects.toThrow(/queue rollback first/);
    await client.query("rollback");
    expect((await client.query("select count(*)::int as n from rolling_catchup.preimages")).rows[0].n).toBe(1);
    await expect(client.query(rollback("queue"))).rejects.toThrow(/Unrestored preimages/);
    await client.query("rollback");
    await client.query("delete from rolling_catchup.preimages");
    await client.query(rollback("queue"));
    expect((await client.query("select rolling_catchup.capture_problems() as p")).rows[0].p).toEqual([]); // capture still stands alone
    await client.query(rollback("change_capture"));
    await client.end();
    expect(await objects(db)).toEqual(await objects(bare));
    await db.drop(); await bare.drop();
  });
});
