// @vitest-environment node
// Task 2.0: the change-capture migration on PostgreSQL 15, and the capture-failure ladder TJ asked for in #303.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appearanceRows, GAMES, insertRows, PLAYERS, seedFixtureSeason, SEASON } from "./__fixtures__/fixtureSeason";
import { CATCHUP_MIGRATIONS, hasLocalPostgres, INPUT_TABLES, migrationSql, REPO_ROOT, startCluster, type LocalCluster, type LocalDatabase } from "./__fixtures__/localDatabase";

const upsert = (table: string, rows: Record<string, unknown>[], conflict: string) => {
  const columns = Object.keys(rows[0]).map((column) => `"${column}"`);
  return { text: `insert into public."${table}" (${columns}) select ${columns} from jsonb_populate_recordset(null::public."${table}", $1::jsonb)
    on conflict (${conflict}) do update set ${columns.map((column) => `${column} = excluded.${column}`)}`, values: [JSON.stringify(rows)] };
};

describe.skipIf(!hasLocalPostgres)("change capture", () => {
  vi.setConfig({ testTimeout: 120_000 });
  let cluster: LocalCluster, db: LocalDatabase, writer: Client, owner: Client, admin: Client;
  beforeAll(async () => { cluster = await startCluster(); }, 400_000);
  afterAll(async () => { await cluster?.stop(); });
  beforeEach(async () => {
    db = await cluster.database({ catchup: "capture" });
    owner = await db.connect("postgres");
    admin = await db.connect("supabase_admin");
    await seedFixtureSeason(owner);
    await owner.query("truncate rolling_catchup.change_log");
    // Ingestion writes arrive as service_role through PostgREST.
    writer = await db.connect("authenticator");
    await writer.query("set role service_role");
    return async () => { await Promise.all([writer.end(), owner.end(), admin.end()]); await db.drop(); };
  }, 400_000);
  const log = async (where = "true") => (await owner.query(`select source, op, player_id::int as player, game_id::int8 as game, team_id as team, other_team_id as other,
    members, season, old_date::text as old, new_date::text as new, changed, old_player_id::int as "oldPlayer", old_team_id as "oldTeam", old_other_team_id as "oldOther", old_hash = new_hash as same from rolling_catchup.change_log where ${where} order by seq`)).rows;
  const missed = async () => (await owner.query("select source, op, failure_state from rolling_catchup.missed_work order by id")).rows;
  const ticks = async () => Number((await owner.query("select case when is_called then last_value else 0 end as n from rolling_catchup.capture_double_failure_seq")).rows[0].n);
  const correct = (hits = 9) => writer.query("update public.nst_gamelog_as_counts set hits = $1 where player_id = $2 and date_scraped = '2026-10-07'", [hits, PLAYERS.ironman]);
  const hits = async () => (await owner.query("select hits from public.nst_gamelog_as_counts where player_id = $1 and date_scraped = '2026-10-07'", [PLAYERS.ironman])).rows[0]?.hits;

  it("watches all 21 input tables with four enabled triggers each", async () => {
    const { rows } = await owner.query("select table_name from rolling_catchup.watched_tables order by 1");
    expect(rows.map((row) => row.table_name).sort()).toEqual([...INPUT_TABLES].sort());
    expect((await owner.query("select rolling_catchup.capture_problems() as p")).rows[0].p).toEqual([]);
  });

  it("captures insert, update and delete on every table, and ignores an identical upsert", async () => {
    const keys: Record<string, string> = { games: "id", players: "id", lineCombinations: '"gameId", "teamId"', powerPlayCombinations: '"gameId", "playerId"', pp_team_game_clock: "game_id, team_id", wgo_skater_stats: "player_id, date" };
    const bump: Record<string, string> = { wgo_skater_stats: "hits = hits + 1", games: "date = date + 1", players: "team_id = 3", lineCombinations: "forwards = forwards[2:]",
      powerPlayCombinations: "unit = 2", pp_team_game_clock: "clock_seconds = 90" };
    for (const table of INPUT_TABLES) {
      const kind = table.replace(/^nst_gamelog_[^_]+_/, "");
      const where = table === "games" ? "id = 2026010001" : table === "players" ? `id = ${PLAYERS.goalie}` : "true";
      const { rows: [sample] } = await owner.query(`select to_jsonb(t) as row from public."${table}" t where ${where} limit 1`);
      await writer.query(upsert(table, [sample.row], keys[table] ?? "player_id, date_scraped"));
      expect(await log(`source = '${table}'`), `${table} identical upsert`).toEqual([]);
      const key = (keys[table] ?? "player_id, date_scraped").split(", ").map((column) => `${column} = ($1::jsonb->>'${column.replace(/"/g, "")}')::${/date/.test(column) ? "date" : "bigint"}`).join(" and ");
      await writer.query(`update public."${table}" set ${bump[table] ?? (kind === "rates" ? "toi_per_gp = toi_per_gp + 1" : kind === "counts" ? "shots = shots + 1" : "cf = cf + 1")} where ${key}`, [JSON.stringify(sample.row)]);
      await writer.query(`delete from public."${table}" where ${key}`, [JSON.stringify(sample.row)]);
      await writer.query(upsert(table, [sample.row], keys[table] ?? "player_id, date_scraped"));
      const entries = await log(`source = '${table}'`);
      expect(entries.map((entry) => entry.op), table).toEqual(["update", "delete", "insert"]);
      expect(entries[0].changed, table).toHaveLength(1);
      expect([entries[1].same, entries[2].same], `${table} delete and insert are not equal alone`).toEqual([null, null]);
    }
  }, 400_000);

  const RATES = INPUT_TABLES.filter((table) => table.endsWith("_rates"));

  it("logs a change to only iff_per_60 or icf_per_60 in each of the five rates tables", async () => {
    expect(RATES).toHaveLength(5);
    for (const table of RATES) for (const column of ["iff_per_60", "icf_per_60"]) {
      await owner.query("truncate rolling_catchup.change_log");
      const set = (value: string) => writer.query(`update public.${table} set ${column} = ${value} where player_id = $1 and date_scraped = '2026-10-07'`, [PLAYERS.ironman]);
      await set("null"); await owner.query("truncate rolling_catchup.change_log");
      await set("0"); await set("0"); // a dash becomes a printed 0; the same value again is no change
      const entries = await log(`source = '${table}'`);
      expect(entries.map((entry) => [entry.op, entry.changed, entry.same]), `${table}.${column}`).toEqual([["update", [column], false]]);
      // A replace writes delete and insert. Their hashes differ only if the content does: equal ones count as no change.
      const { rows: [row] } = await owner.query(`select to_jsonb(t) as row from public.${table} t where player_id = $1 and date_scraped = '2026-10-07'`, [PLAYERS.ironman]);
      for (const [value, equal] of [[row.row[column], true], [7, false]] as const) {
        await owner.query("truncate rolling_catchup.change_log");
        await writer.query("begin"); await writer.query(`delete from public.${table} where player_id = $1 and date_scraped = '2026-10-07'`, [PLAYERS.ironman]);
        await writer.query(upsert(table, [{ ...row.row, [column]: value }], "player_id, date_scraped")); await writer.query("commit");
        const { rows: hashes } = await owner.query("select op, old_hash, new_hash from rolling_catchup.change_log order by seq");
        expect(hashes.map((entry) => entry.op)).toEqual(["delete", "insert"]);
        expect(hashes[0].old_hash === hashes[1].new_hash, `${table}.${column} = ${value}`).toBe(equal);
      }
    }
  }, 60_000);

  describe("20261225100000, on top of the installed change log", () => {
    const APPLY = CATCHUP_MIGRATIONS[1], UNDO = readFileSync(join(REPO_ROOT, "supabase/tests/rolling_catchup_rates_columns_rollback.sql"), "utf8");
    const script = (name: string) => readFileSync(join(REPO_ROOT, `supabase/tests/rolling_catchup_emergency_${name}.sql`), "utf8");
    const list = async (on = owner) => (await on.query("select array_agg(distinct columns::text) as c from rolling_catchup.watched_tables where shape = 'nst_rates'")).rows[0].c;
    // Everything in the schema except the one function's text: triggers with their row versions, owners, rights and settings.
    const rest = async (on: typeof owner) => (await on.query(`select md5(string_agg(x, ',' order by x)) as m from (
      select 't' || oid || xmin::text || tgenabled::text as x from pg_trigger where tgname like 'rolling\\_catchup\\_%'
      union all select 'f' || oid || proowner || coalesce(proacl::text, '') || coalesce(proconfig::text, '') || prosecdef || case when proname = 'capture_nst_rates' then '' else md5(prosrc) end from pg_proc where pronamespace = 'rolling_catchup'::regnamespace) s`)).rows[0].m;
    const source = async (on: typeof owner) => (await on.query("select md5(prosrc) as m from pg_proc where oid = 'rolling_catchup.capture_nst_rates()'::regprocedure")).rows[0].m;
    const refused = async (text: string, why: RegExp) => { await expect(owner.query(text)).rejects.toThrow(why); await owner.query("rollback"); };

    it("changes one function and five list rows, waits for no import, and its undo restores the installed text", async () => {
      const bare = await cluster.database({ catchup: false }), on = await bare.connect("postgres"), busy = await bare.connect("postgres");
      await on.query(migrationSql(CATCHUP_MIGRATIONS[0]));
      const before = [await source(on), await list(on), await rest(on)];
      await busy.query("begin");
      for (const table of INPUT_TABLES) await busy.query(`lock table public."${table}" in row exclusive mode`);
      const started = Date.now();
      await on.query(migrationSql(APPLY));
      expect(Date.now() - started).toBeLessThan(1000);
      const after = [await source(on), await list(on), await rest(on)];
      expect(after[0]).not.toBe(before[0]); expect(after[1]).toEqual([expect.stringContaining("iff_per_60,icf_per_60")]); expect(after[2]).toBe(before[2]);
      expect((await on.query("select rolling_catchup.capture_problems() as p")).rows[0].p).toEqual([]);
      await on.query(UNDO);
      expect([await source(on), await list(on), await rest(on)]).toEqual(before);
      await expect(on.query(UNDO)).rejects.toThrow(/not the version 20261225100000 installed/); await on.query("rollback");
      await expect(on.query(script("on"))).rejects.toThrow(/20261225100000 is not installed/); await on.query("rollback");
      expect(await source(on)).toBe(before[0]);
      await busy.query("rollback"); await Promise.all([on.end(), busy.end()]); await bare.drop();
    });

    it("accepts the installed text with Windows line ends", async () => {
      await owner.query(UNDO);
      await owner.query("do $$ begin execute replace(pg_get_functiondef('rolling_catchup.capture_nst_rates()'::regprocedure), E'\\n', E'\\r\\n'); end $$");
      await owner.query(migrationSql(APPLY));
      expect(await list()).toEqual([expect.stringContaining("icf_per_60")]);
    });

    it("refuses a second run and a switched-off log, and the emergency switch brings back this version", async () => {
      await refused(migrationSql(APPLY), /switched off or already changed/);
      const good = await source(owner);
      await owner.query(script("off")); await refused(UNDO, /switched off or already changed/); await owner.query(script("on"));
      expect(await source(owner)).toBe(good); // the emergency switch brings back this version, not the older one
      await owner.query(UNDO);
      await owner.query(script("off")); await refused(migrationSql(APPLY), /switched off or already changed/);
    });

    it("refuses an unexpected list, a missing column, a disabled trigger and a seeded season, each alone", async () => {
      await owner.query(UNDO);
      const wrong = async (damage: string, repair: string, why: RegExp) => { await owner.query(damage); await refused(migrationSql(APPLY), why); await owner.query(repair); };
      await wrong("update rolling_catchup.watched_tables set columns = columns || 'x'::text where table_name = 'nst_gamelog_pk_rates'",
        "update rolling_catchup.watched_tables set columns = array_remove(columns, 'x') where table_name = 'nst_gamelog_pk_rates'", /column list of the rates tables/);
      await wrong("alter table public.nst_gamelog_pp_rates rename column iff_per_60 to other", "alter table public.nst_gamelog_pp_rates rename column other to iff_per_60", /no iff_per_60 or icf_per_60/);
      await wrong("alter table public.games disable trigger rolling_catchup_capture_update", "alter table public.games enable trigger rolling_catchup_capture_update", /not healthy/);
      await owner.query("create table rolling_catchup.settings (seeded_season int); insert into rolling_catchup.settings values (null)");
      await wrong("update rolling_catchup.settings set seeded_season = 20262027", "update rolling_catchup.settings set seeded_season = null", /already seeded/);
      await owner.query(migrationSql(APPLY)); // nothing else stands in the way
      await owner.query("update rolling_catchup.settings set seeded_season = 20262027"); await refused(UNDO, /already seeded/);
    });
  });

  it("stores keys, column names and hashes, and no input value (#250)", async () => {
    const { rows } = await owner.query("select attname as name from pg_attribute where attrelid = 'rolling_catchup.change_log'::regclass and attnum > 0 order by attnum");
    expect(rows.map((row) => row.name)).toEqual(["seq", "source", "op", "player_id", "game_id", "team_id", "other_team_id", "members", "season", "old_date", "new_date", "changed",
      "old_player_id", "old_team_id", "old_other_team_id", "old_hash", "new_hash", "writer", "xid", "captured_at", "consumed_at", "disposition"]);
  });

  it("ignores columns the producer never reads", async () => {
    await writer.query("update public.games set game_state = 'FINAL', game_state_observed_at = now()");
    await writer.query("update public.players set image_url = 'x', sweater_number = 9");
    await writer.query('update public."lineCombinations" set observed_at = now()');
    await writer.query("update public.wgo_skater_stats set giveaways = 4");
    expect(await log()).toEqual([]);
  });

  it("splits one bulk upsert into its inserts and its real updates, in one transaction id", async () => {
    const game = GAMES.find((item) => item.seasonId === SEASON && item.type === 2)!;
    const rows = PLAYERS.all.map((player) => ({ ...appearanceRows(player, { ...game, date: "2026-12-05", id: 2026020777 }).wgo }));
    await writer.query(upsert("wgo_skater_stats", rows, "player_id, date"));
    await writer.query(upsert("wgo_skater_stats", rows.map((row, index) => index < 3 ? { ...row, shots: 99 } : row).concat({ ...rows[0], date: "2026-12-06" }), "player_id, date"));
    const entries = await log();
    expect(entries.filter((entry) => entry.op === "insert")).toHaveLength(26);
    expect(entries.filter((entry) => entry.op === "update").map((entry) => entry.changed)).toEqual([["shots"], ["shots"], ["shots"]]);
    expect((await owner.query("select count(distinct xid::text)::int as n from rolling_catchup.change_log")).rows[0].n).toBe(2);
  });

  it("records both sides of a moved game and the members of an old and a new line", async () => {
    await writer.query('update public.games set date = \'2026-10-09\', "homeTeamId" = 3 where id = 2026020001');
    const { rows: [{ before }] } = await owner.query('select forwards as before from public."lineCombinations" where "gameId" = 2026020003 order by "teamId" limit 1');
    await writer.query('update public."lineCombinations" set forwards = array[1, 2]::bigint[] where "gameId" = 2026020003 and "teamId" = (select min("teamId") from public."lineCombinations" where "gameId" = 2026020003)');
    const [game, line] = await log();
    expect(game).toMatchObject({ old: "2026-10-07", new: "2026-10-09", team: 3, season: SEASON });
    expect(game).toMatchObject({ oldTeam: 10, oldOther: 8 });
    expect(line.members).toEqual(expect.arrayContaining(["1", "2", ...before.map(String)]));
  });

  it("records a truncate as one table-wide entry", async () => {
    await admin.query("truncate public.nst_gamelog_pk_rates");
    expect(await log()).toMatchObject([{ source: "nst_gamelog_pk_rates", op: "truncate", player: null }]);
  });

  it("a rolled-back import leaves no entry", async () => {
    await writer.query("begin"); await correct(); await writer.query("rollback");
    expect(await log()).toEqual([]);
  });

  describe("when the log row cannot be written (#303)", () => {
    const breakLog: [string, () => Promise<unknown>][] = [
      ["a rejected row", () => owner.query("alter table rolling_catchup.change_log add constraint broken check (false) not valid")],
      ["a dropped table", () => owner.query("drop table rolling_catchup.change_log")],
      ["a revoked privilege", () => owner.query("alter table rolling_catchup.change_log owner to supabase_admin").catch(() => admin.query("alter table rolling_catchup.change_log owner to supabase_admin"))],
    ];
    for (const [cause, damage] of breakLog) it(`${cause}: the import commits and a missed-work row survives`, async () => {
      await damage();
      await correct();
      expect(await hits()).toBe(9);
      const rows = await missed();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ source: "nst_gamelog_as_counts", op: "update" });
      expect(await ticks()).toBe(0);
    });

    it("a locked log table: the import waits 250 ms, not the statement timeout, then commits with a marker", async () => {
      await owner.query("begin"); await owner.query("lock table rolling_catchup.change_log in access exclusive mode");
      await writer.query("set statement_timeout = '3s'");
      const started = Date.now();
      await correct();
      expect(Date.now() - started).toBeLessThan(1500);
      await owner.query("commit");
      expect(await hits()).toBe(9);
      expect(await missed()).toEqual([{ source: "nst_gamelog_as_counts", op: "update", failure_state: "55P03" }]);
    });

    it("one marker covers the rest of that import, and the next import logs again", async () => {
      await owner.query("alter table rolling_catchup.change_log add constraint broken check (op <> 'update') not valid");
      await writer.query("begin");
      await correct();
      await writer.query("insert into public.players (id, \"firstName\", \"lastName\", \"fullName\", position, \"birthDate\", \"heightInCentimeters\", \"weightInKilograms\") values (1, 'a', 'b', 'c', 'C', '2000-01-01', 1, 1)");
      await writer.query("commit");
      expect(await log()).toEqual([]);
      expect(await missed()).toHaveLength(1);
      await writer.query("delete from public.players where id = 1");
      expect((await log()).map((entry) => entry.op)).toEqual(["delete"]);
    });
  });

  describe("when the marker fails too (#303)", () => {
    const breakBoth = async () => {
      for (const table of ["change_log", "missed_work"]) await owner.query(`alter table rolling_catchup.${table} add constraint broken check (false) not valid`);
    };
    it("the import result is preserved and the sequence tick survives", async () => {
      await breakBoth();
      const notices: string[] = [];
      writer.on("notice", (notice) => notices.push(notice.message ?? ""));
      await correct();
      expect(await hits()).toBe(9);
      expect(await missed()).toEqual([]);
      expect(await ticks()).toBe(1);
      expect(notices.join()).toMatch(/coverage is unknown/);
    });

    it("holds for a DELETE as well, and with both tables locked", async () => {
      await owner.query("begin"); await owner.query("lock table rolling_catchup.change_log, rolling_catchup.missed_work in access exclusive mode");
      await writer.query("delete from public.nst_gamelog_as_counts where player_id = $1 and date_scraped = '2026-10-07'", [PLAYERS.ironman]);
      await owner.query("commit");
      expect(await hits()).toBeUndefined();
      expect(await missed()).toEqual([]);
      expect(await ticks()).toBe(1);
    });

    it("the tick is visible before the import commits, and stays after the import rolls back", async () => {
      await breakBoth();
      await writer.query("begin"); await correct();
      expect(await ticks()).toBe(1); // read by another session while the import is still open
      expect(await hits()).not.toBe(9);
      await writer.query("rollback");
      expect(await ticks()).toBe(1); // a spurious tick only costs one reconciliation
    });

    it("even with the sequence gone the import commits, and the health check says so", async () => {
      await breakBoth();
      await owner.query("drop sequence rolling_catchup.capture_double_failure_seq");
      await correct();
      expect(await hits()).toBe(9);
      await expect(owner.query("select rolling_catchup.capture_problems()")).rejects.toThrow(/capture_double_failure_seq/);
    });
  });

  it("a cancelled statement aborts the import, as today: nothing changed, so nothing was missed", async () => {
    await owner.query("create function rolling_catchup.slow() returns trigger language plpgsql as $$ begin perform pg_sleep(2); return new; end $$; create trigger slow before insert on rolling_catchup.change_log for each row execute function rolling_catchup.slow()");
    await owner.query("grant execute on function rolling_catchup.slow() to public");
    await writer.query("set statement_timeout = '300ms'");
    await expect(correct()).rejects.toMatchObject({ code: "57014" });
    expect(await hits()).not.toBe(9);
    expect([await missed(), await ticks()]).toEqual([[], 0]);
  });

  it("reports a disabled or missing trigger", async () => {
    await owner.query('alter table public."lineCombinations" disable trigger rolling_catchup_capture_update');
    await owner.query("drop trigger rolling_catchup_capture_delete on public.games");
    expect((await owner.query("select rolling_catchup.capture_problems() as p")).rows[0].p).toEqual(["games:delete:missing", "lineCombinations:update:disabled"]);
  });

  it("gives the API roles nothing, even under the baseline default privileges", async () => {
    const { rows } = await owner.query(`select r.role, bool_or(has_schema_privilege(r.role, 'rolling_catchup', 'usage')) as usage,
      bool_or(has_table_privilege(r.role, c.oid, 'select,insert,update,delete,truncate')) as tables,
      (select bool_or(has_function_privilege(r.role, p.oid, 'execute')) from pg_proc p where p.pronamespace = 'rolling_catchup'::regnamespace) as functions
      from (values ('anon'), ('authenticated'), ('service_role')) r(role) cross join pg_class c where c.relnamespace = 'rolling_catchup'::regnamespace and c.relkind = 'r' group by 1`);
    for (const row of rows) expect(row).toMatchObject({ usage: false, tables: false, functions: false });
    await expect(writer.query("select * from rolling_catchup.change_log")).rejects.toMatchObject({ code: "42501" });
  });

  it("11: twenty blocked upserts in one transaction do not add up to a timeout", async () => {
    await owner.query("begin"); await owner.query("lock table rolling_catchup.change_log, rolling_catchup.missed_work in access exclusive mode");
    await writer.query("set statement_timeout = '8s'");
    const started = Date.now();
    await writer.query(`do $$ begin for i in 1..20 loop update public.nst_gamelog_as_counts set hits = 40 + i where player_id = ${PLAYERS.ironman} and date_scraped = '2026-10-07'; end loop; end $$`);
    expect(Date.now() - started).toBeLessThan(2500);
    await owner.query("commit");
    expect([await hits(), await ticks()]).toEqual([60, 1]); // one tick covers the whole transaction
    await correct(1); // the next transaction logs normally again
    expect(await log()).toHaveLength(1);
  });

  it("10: an apply that has to wait gives up quickly and stalls other imports for less than a second", async () => {
    const bare = await cluster.database({ catchup: false });
    const [apply, holder, other] = await Promise.all([bare.connect("postgres"), bare.connect("postgres"), bare.connect("postgres")]);
    await holder.query("begin; lock table public.pp_team_game_clock in row exclusive mode");
    const applying = apply.query(migrationSql(CATCHUP_MIGRATIONS[0])).then(() => "applied", (error) => error.code);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const started = Date.now();
    await other.query("update public.wgo_skater_stats set goals = goals");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await applying).toBe("55P03");
    await apply.query("rollback"); await holder.query("rollback");
    expect((await apply.query("select 1 from pg_namespace where nspname = 'rolling_catchup'")).rowCount).toBe(0);
    await Promise.all([apply.end(), holder.end(), other.end()]); await bare.drop();
  });

  it("A: a rollback that meets busy tables gives up within about a second and blocks no read for longer", async () => {
    // The worst case the reviewer built: every table has a reader, and they finish one after another.
    const order = (await owner.query("select c.oid::regclass::text as name from pg_class c where relnamespace = 'public'::regnamespace and relname = any ($1) order by c.oid::regclass", [INPUT_TABLES])).rows.map((row) => row.name);
    const readers = await Promise.all(order.map(() => db.connect("postgres")));
    const probe = await db.connect("postgres"), operator = await db.connect("postgres");
    for (const [index, reader] of readers.entries()) await reader.query(`begin; select 1 from ${order[index]} limit 1`);
    const reading = readers.map((reader, index) => new Promise<void>((resolve) => { setTimeout(() => { void reader.query("commit").then(() => resolve()); }, 250 * (index + 1)); }));
    const started = Date.now();
    const script = readFileSync(join(REPO_ROOT, "supabase/tests/rolling_catchup_change_capture_rollback.sql"), "utf8");
    const result = operator.query(script).then(() => "rolled back", (error) => error.code);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const asked = Date.now();
    await probe.query(`select count(*) from ${order[0]}`);
    expect(Date.now() - asked).toBeLessThan(1200);
    expect(["55P03", "57014"]).toContain(await result);
    expect(Date.now() - started).toBeLessThan(1500);
    await operator.query("rollback");
    expect((await owner.query("select rolling_catchup.capture_problems() as p")).rows[0].p).toEqual([]); // nothing half removed
    await Promise.all(reading);
    await operator.query(script); // and on a quiet database it works
    expect((await owner.query("select 1 from pg_namespace where nspname = 'rolling_catchup'")).rowCount).toBe(0);
    await Promise.all([...readers, probe, operator].map((client) => client.end()));
  }, 60_000);

  it("7: the emergency switch turns every trigger off and on again without waiting for any table lock", async () => {
    const script = (name: string) => readFileSync(join(REPO_ROOT, `supabase/tests/rolling_catchup_emergency_${name}.sql`), "utf8");
    const busy = await db.connect("postgres");
    await busy.query("begin");
    for (const table of INPUT_TABLES) await busy.query(`lock table public."${table}" in row exclusive mode`);
    const started = Date.now();
    await owner.query(script("off"));
    expect(Date.now() - started).toBeLessThan(1000);
    await writer.query("update public.games set date = date + 1 where id = 2026010001");
    await correct();
    expect([await hits(), await log(), await ticks()]).toEqual([9, [], 0]);
    // Off is never mistaken for healthy.
    expect((await owner.query("select cardinality(rolling_catchup.capture_problems()) as n")).rows[0].n).toBe(10);
    await owner.query(script("on"));
    await busy.query("rollback"); await busy.end();
    expect((await owner.query("select rolling_catchup.capture_problems() as p")).rows[0].p).toEqual([]);
    await correct(8);
    expect(await log()).toHaveLength(1);
  });

  it("rolls back cleanly: no trigger is left and every writer still works", async () => {
    await owner.query(readFileSync(join(REPO_ROOT, "supabase/tests/rolling_catchup_change_capture_rollback.sql"), "utf8"));
    expect((await owner.query("select count(*)::int as n from pg_trigger where tgname like 'rolling\\_catchup%'")).rows[0].n).toBe(0);
    await correct();
    expect(await hits()).toBe(9);
    await insertRows(owner, "wgo_skater_stats", [appearanceRows(PLAYERS.ironman, { ...GAMES[3], date: "2026-12-20" }).wgo]);
  });
});
