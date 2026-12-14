// Offline acceptance harness: an in-memory, fail-closed stand-in for the
// Supabase query builder. Unknown tables throw so a reproduction can never
// silently read a source it did not declare. Nothing here touches the network.

import { PAIRED_RANKING_WINDOWS } from "../rankingPublications";

export function completeRankingMarkers(season: number, date: string, count: number, strength = "5v5") {
  const windows = strength === "5v5" ? PAIRED_RANKING_WINDOWS : [PAIRED_RANKING_WINDOWS[0]];
  const common = {
    season_id: season, snapshot_date: date, strength_state: strength, peer_group_type: "all_skaters",
    peer_group_key: "all", status: "complete", min_gp: 1, min_toi_seconds: 300,
    expected_entities: count, written_entities: count, expected_rows: count, db_written_rows: count,
    started_at: date + "T12:00:00Z", completed_at: date + "T12:00:00Z",
  };
  return [...windows.map(window => ({ ...common, ...window, surface: "entity_metric_rankings" })),
    { ...common, ...PAIRED_RANKING_WINDOWS[0], surface: "skater_composite_ratings" }];
}

export type FakeDb = {
  tables: Record<string, Array<Record<string, unknown>>>;
  calls: Array<{ table: string; filters: Array<[string, string, unknown]> }>;
};

type Filter = [method: string, key: string, value: unknown];

function compare(left: unknown, right: unknown) {
  if (left === right) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  return (left as number) < (right as number) ? -1 : 1;
}

export function createFakeSupabase(db: FakeDb) {
  function from(table: string) {
    if (!(table in db.tables)) {
      throw new Error(`fakeSupabase: undeclared table "${table}" (fail closed)`);
    }
    const filters: Filter[] = [];
    const orders: Array<{ key: string; ascending: boolean }> = [];
    let rangeFrom: number | null = null;
    let rangeTo: number | null = null;
    let limitCount: number | null = null;
    db.calls.push({ table, filters });

    function resolveRows(paginate = true) {
      let rows = [...(db.tables[table] ?? [])].filter((row) =>
        filters.every(([method, key, value]) => {
          const field = row[key];
          if (method === "eq") return field === value;
          if (method === "neq") return field !== value;
          if (method === "gte") return field != null && (field as number) >= (value as number);
          if (method === "gt") return field != null && (field as number) > (value as number);
          if (method === "lte") return field != null && (field as number) <= (value as number);
          if (method === "lt") return field != null && (field as number) < (value as number);
          if (method === "in") return (value as unknown[]).includes(field);
          if (method === "is") return field === value;
          if (method === "or") {
            // Supports PostgREST `and(a.eq.1,b.eq.x),and(...)` groups and a
            // flat `a.eq.1,b.eq.x` list, eq only.
            const clauseMatches = (clause: string) => {
              const [column, op, ...rest] = clause.split(".");
              if (op !== "eq") throw new Error(`fakeSupabase: unsupported or-op ${op}`);
              return String(row[column]) === rest.join(".");
            };
            const expression = value as string;
            const groups = expression.match(/and\(([^)]*)\)/g);
            if (groups) {
              return groups.some((group) => group.slice(4, -1).split(",").every(clauseMatches));
            }
            return expression.split(",").some(clauseMatches);
          }
          throw new Error(`fakeSupabase: unsupported filter ${method}`);
        }),
      );
      if (orders.length > 0) {
        rows.sort((a, b) => {
          for (const { key, ascending } of orders) {
            const result = compare(a[key], b[key]);
            if (result !== 0) return ascending ? result : -result;
          }
          return 0;
        });
      }
      if (!paginate) return rows;
      if (rangeFrom != null) rows = rows.slice(rangeFrom, (rangeTo ?? rows.length - 1) + 1);
      if (limitCount != null) rows = rows.slice(0, limitCount);
      return rows;
    }

    const query: Record<string, unknown> = {};
    let countRequested = false;
    let head = false;
    query.select = (_fields?: string, options?: { count?: string; head?: boolean }) => {
      countRequested = options?.count === "exact";
      head = options?.head === true;
      return query;
    };
    query.match = (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) filters.push(["eq", key, value]);
      return query;
    };
    query.upsert = async (rows: Array<Record<string, unknown>>, options: { onConflict: string; count?: string }) => {
      const keys = options.onConflict.split(",");
      for (const row of rows) {
        const stored = db.tables[table].find(other => keys.every(key => row[key] === other[key]));
        if (stored) Object.assign(stored, row);
        else db.tables[table].push({ ...row });
      }
      return { error: null, count: options.count === "exact" ? rows.length : null };
    };
    for (const method of ["eq", "neq", "gte", "gt", "lte", "lt", "in", "is"]) {
      query[method] = (key: string, value: unknown) => {
        filters.push([method, key, value]);
        return query;
      };
    }
    query.or = (expression: string) => {
      filters.push(["or", "", expression]);
      return query;
    };
    query.abortSignal = () => query;
    query.order = (key: string, options?: { ascending?: boolean }) => {
      orders.push({ key, ascending: options?.ascending ?? true });
      return query;
    };
    query.range = (fromIndex: number, toIndex: number) => {
      rangeFrom = fromIndex;
      rangeTo = toIndex;
      return query;
    };
    query.limit = (count: number) => {
      limitCount = count;
      return query;
    };
    query.maybeSingle = () =>
      Promise.resolve({ data: resolveRows()[0] ?? null, error: null });
    query.single = () =>
      Promise.resolve({ data: resolveRows()[0] ?? null, error: null });
    query.then = (
      resolve: (value: { data: unknown; error: null }) => unknown,
      reject?: (reason: unknown) => unknown,
    ) => Promise.resolve({ data: head ? null : resolveRows(), error: null, count: countRequested ? resolveRows(false).length : null }).then(resolve, reject);
    return query as any;
  }
  function rpc(name: string, args: { p_season: number; p_through: string }) {
    if (name !== "latest_ranking_publication_cutoff") throw new Error(`Unexpected fixture RPC: ${name}`);
    const eligible = db.tables.ranking_publications.filter(row =>
      row.season_id === args.p_season && String(row.snapshot_date) <= args.p_through &&
      row.strength_state === "5v5" && row.peer_group_type === "all_skaters" && row.peer_group_key === "all" &&
      row.status === "complete" && row.min_gp === 1 && row.min_toi_seconds === 300 && row.completed_at != null &&
      Number(row.expected_entities) > 0 && row.written_entities === row.expected_entities &&
      Number(row.expected_rows) >= Number(row.expected_entities) && row.db_written_rows === row.expected_rows);
    const dates = eligible.filter(c => c.surface === "skater_composite_ratings" && c.window_type === "season" &&
      c.window_size === 0 && PAIRED_RANKING_WINDOWS.every(w => eligible.some(r =>
        r.surface === "entity_metric_rankings" && r.snapshot_date === c.snapshot_date &&
        r.window_type === w.window_type && r.window_size === w.window_size &&
        r.expected_entities === c.expected_entities && Date.parse(String(r.completed_at)) <= Date.parse(String(c.started_at)))));
    return { data: dates.map(row => String(row.snapshot_date)).sort().at(-1) ?? null, error: null };
  }
  return { from, rpc };
}

/** Fetch must never be reached by these offline reproductions. */
export function failClosedFetch() {
  return () => {
    throw new Error("network blocked in offline acceptance tests");
  };
}
