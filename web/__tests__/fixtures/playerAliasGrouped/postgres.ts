import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, expect } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function connectAliasFixture() {
  const host = process.env.FHFH_ALIAS_PG_FIXTURE;
  if (
    !host ||
    !host.includes("/fhfh-alias-fixture-") ||
    !host.startsWith(tmpdir().replace(/\/$/, "") + "/") ||
    !existsSync(join(host, "pgdata", "PG_VERSION"))
  )
    throw Error("A new private alias fixture cluster is required.");
  const { Pool } = require("pg") as typeof import("pg");
  return new Pool({
    host,
    port: 5432,
    user: "review_fixture",
    database: "postgres",
    max: 6,
    connectionTimeoutMillis: 3000,
  });
}

// Candidate qualification can retain the exact disposable ledger behind each assertion.
const output = process.env.FHFH_ALIAS_FIXTURE_RECEIPTS;
if (output && process.env.FHFH_ALIAS_PG_FIXTURE) {
  afterEach(async () => {
    const name = expect.getState().currentTestName ?? "unnamed fixture";
    if (name.includes("uses the spelling index")) return;
    const pool = connectAliasFixture();
    try {
      const {
        rows: [record],
      } = await pool.query(`select jsonb_build_object(
        'decisions', (select coalesce(jsonb_agg(to_jsonb(d) order by d.id),'[]') from
          (select id,actor,scope,mode,player_id,alias_id,supersedes from player_alias_review_decisions) d),
        'targets', (select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]') from
          (select id,decision_id,queue_id,target_key,state,reason,generation,attempts,correction_id from player_alias_review_targets) t),
        'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.at,e.effect_key),'[]') from
          (select effect_key,decision_id,queue_id,target_id,kind,at,
            (select jsonb_agg(jsonb_build_object('surface',w->>'surface','key',w->>'key','state',w->>'state',
              'revision',w->>'revision','correctionId',w->>'correctionId','changes',w->'changes')) from jsonb_array_elements(data->'readers') w) readers
           from player_alias_review_events) e),
        'inputs', (select coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]') from
          (select id,target_id,original->>'originalId' original_id,original->>'captureKey' capture_key,original->>'revision' revision,
            original->>'hash' sha256,original->'start' start,original->'end' "end",original->>'literal' literal
            from player_alias_review_corrections) c),
        'openQueueIds', (select coalesce(jsonb_agg(queue_id order by queue_id),'[]') from alias_review_open_at(9223372036854775807)),
        'archiveCatalogPresent', to_regclass('public.player_alias_archive_partitions') is not null
      ) receipt`);
      const receipt = record!.receipt;
      receipt.historyCoverage = null;
      if (receipt.archiveCatalogPresent) {
        const { rows: [coverage] } = await pool.query(`select coalesce(jsonb_agg(to_jsonb(p) order by p.partition),'[]') history
          from (select partition,state,expected,checked,watermark,reason from player_alias_archive_partitions) p`);
        receipt.historyCoverage = coverage.history;
      }
      if (name.includes("A8 alias progress")) {
        const { rows } =
          await pool.query(`select minute,alias_review_progress('tj',('2026-12-04T'||minute||':00Z')::timestamptz) progress
          from unnest(array['11:58','11:59','12:00','12:02','12:03','12:05']) minute order by minute`);
        receipt.windows = rows;
      }
      mkdirSync(output, { recursive: true });
      const key = createHash("sha256").update(name).digest("hex").slice(0, 16);
      writeFileSync(join(output, key + ".json"), JSON.stringify({ fixture: true, name, ...receipt }) + "\n");
    } finally {
      await pool.end();
    }
  });
}

const ident = (name: string) => {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) throw Error("Unsupported fixture identifier " + name);
  return '"' + name + '"';
};
const sqlInput = (v: any) => (v && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v);
type Where = { col: string; op: string; value: unknown };
export function aliasFixtureAdapter(pool: any) {
  // Real SELECT/INSERT/RPC statements run with the service role. PostgreSQL supplies clocks,
  // affected rows and all locks. row_to_json retains exact timestamp precision over this wire.
  const asRole = async (sql: string, values: any[]) => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role service_role");
      const q = await c.query(sql, values);
      await c.query("commit");
      return q.rows;
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  };
  return {
    rpc: async (name: string, args: Record<string, any>) => {
      try {
        const params = Object.keys(args)
          .map((k, i) => ident(k) + " => $" + (i + 1))
          .join(",");
        const values = Object.entries(args).map(([k, v]) => (k === "p_teams" ? v : sqlInput(v)));
        const returnsSet = name === "alias_review_rules_at";
        const rows = returnsSet
          ? await asRole("select to_jsonb(r) v from public." + ident(name) + "(" + params + ") r", values)
          : await asRole("select public." + ident(name) + "(" + params + ") v", values);
        return { data: returnsSet ? rows.map((r: any) => r.v) : rows[0].v, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
    from: (name: string) => {
      let cols = "*",
        insert: any,
        one = false,
        maybe = false,
        start = 0,
        length: number | undefined,
        exact = false,
        aliasTeams: number[] | undefined;
      const where: Where[] = [],
        order: string[] = [];
      const q: any = {
        select(s = "*", options?: any) {
          cols = s;
          exact = options?.count === "exact";
          return q;
        },
        insert(v: any) {
          insert = v;
          return q;
        },
        eq(c: string, v: any) {
          where.push({ col: c, op: "=", value: v });
          return q;
        },
        gte(c: string, v: any) {
          where.push({ col: c, op: ">=", value: v });
          return q;
        },
        lte(c: string, v: any) {
          where.push({ col: c, op: "<=", value: v });
          return q;
        },
        is(c: string, v: any) {
          where.push({ col: c, op: "IS", value: v });
          return q;
        },
        in(c: string, v: any) {
          where.push({ col: c, op: "in", value: v });
          return q;
        },
        or(expression: string) {
          const match = /^team_id\.is\.null,team_id\.in\.\((\d+(?:,\d+)*)\)$/.exec(expression);
          if (name !== "lineup_player_name_aliases" || !match)
            throw Error("Unsupported fixture OR filter " + expression);
          aliasTeams = match[1]!.split(",").map(Number);
          return q;
        },
        order(c: string, o?: any) {
          order.push(ident(c) + (o?.ascending === false ? " desc" : " asc"));
          return q;
        },
        range(a: number, b: number) {
          start = a;
          length = b - a + 1;
          return q;
        },
        limit(n: number) {
          length = n;
          return q;
        },
        single() {
          one = true;
          return q;
        },
        maybeSingle() {
          maybe = true;
          return q;
        },
        then(ok: any, fail: any) {
          return (async () => {
            try {
              const vals: any[] = [];
              const arg = (v: any) => {
                vals.push(sqlInput(v));
                return "$" + vals.length;
              };
              const embedded = /(?:^|,)players!inner\(([a-zA-Z_,]+)\)$/.exec(cols);
              const plainCols = embedded ? cols.slice(0, embedded.index) : cols;
              const plain =
                plainCols === "*"
                  ? "*"
                  : plainCols
                    ? plainCols
                        .split(",")
                        .map((c) => ident(c.trim()))
                        .join(",")
                    : "";
              const playerKey =
                name === "rosters" ? "playerId" : name === "tweet_player_memberships" ? "player_id" : null;
              if (embedded && !playerKey) throw Error("Unsupported fixture player relationship " + name);
              const playerPredicate = playerKey ? "p.id=" + ident(name) + "." + ident(playerKey) : null;
              const nested = embedded
                ? "(select to_jsonb(card) from (select " +
                  embedded[1]!.split(",").map(ident).join(",") +
                  " from public.players p where " +
                  playerPredicate +
                  ") card) players"
                : null;
              const selected = [plain, nested].filter(Boolean).join(",");
              let statement: string;
              if (insert) {
                const ks = Object.keys(insert);
                statement =
                  "insert into public." +
                  ident(name) +
                  " (" +
                  ks.map(ident).join(",") +
                  ") values (" +
                  ks.map((k) => arg(insert[k])).join(",") +
                  ") returning " +
                  selected;
              } else {
                const filters = where.map((w) => {
                  if (w.op === "IS") return ident(w.col) + " is null";
                  if (w.op === "in")
                    return Array.isArray(w.value) && w.value.length
                      ? ident(w.col) + " in (" + w.value.map(arg).join(",") + ")"
                      : "false";
                  return ident(w.col) + w.op + arg(w.value);
                });
                if (embedded) filters.push("exists(select 1 from public.players p where " + playerPredicate + ")");
                if (aliasTeams)
                  filters.push('("team_id" is null or "team_id" in (' + aliasTeams.map(arg).join(",") + "))");
                statement =
                  "select " +
                  selected +
                  " from public." +
                  ident(name) +
                  (filters.length ? " where " + filters.join(" and ") : "") +
                  (order.length ? " order by " + order.join(",") : "") +
                  (length !== undefined ? " limit " + Number(length) : "") +
                  " offset " +
                  Number(start);
              }
              const rs = await asRole("with r as (" + statement + ") select to_jsonb(r) v from r", vals);
              const data = rs.map((x: any) => x.v);
              if ((one && data.length !== 1) || (maybe && data.length > 1))
                throw Error("Expected a single fixture row.");
              return {
                data: one || maybe ? (data[0] ?? null) : data,
                error: null,
                ...(exact ? { count: data.length } : {}),
              };
            } catch (error) {
              return { data: null, error };
            }
          })().then(ok, fail);
        },
      };
      return q;
    },
  };
}
