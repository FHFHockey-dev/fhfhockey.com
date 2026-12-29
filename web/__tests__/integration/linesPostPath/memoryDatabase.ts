// A small in-memory stand-in for supabase-js, for running the real intake and News handlers offline.
// It stores what the real writers write. An operator it doesn't know throws; it never guesses.
type Row = Record<string, any>;
type Result = { data: any; error: any };

const step = (value: any, key: string) => (value == null ? undefined : value[key]);
/** "metadata->a->>b" as PostgREST reads it. */
export function readPath(row: Row, path: string): any {
  const parts = path.split(/->>?/);
  const value = parts.slice(1).reduce(step, row[parts[0]!]);
  return value === undefined ? null : /->>/.test(path) && value !== null && typeof value !== "string" ? JSON.stringify(value) : value;
}
const splitTop = (text: string) => {
  const out: string[] = []; let depth = 0, from = 0;
  [...text].forEach((c, i) => { if (c === "(") depth++; if (c === ")") depth--; if (c === "," && !depth) { out.push(text.slice(from, i)); from = i + 1; } });
  return [...out, text.slice(from)].map(part => part.trim()).filter(Boolean);
};
const compare = (a: any, b: any) => {
  const x = typeof a === "string" && /^\d{4}-\d\d-\d\dT/.test(a) ? Date.parse(a) : a;
  const y = typeof b === "string" && /^\d{4}-\d\d-\d\dT/.test(b) ? Date.parse(b) : b;
  return x < y ? -1 : x > y ? 1 : 0;
};
const like = (pattern: string, i: boolean) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`, i ? "i" : "");

export function memoryDatabase(seed: Record<string, Row[]>, rpcs: Record<string, (args: any, db: Record<string, Row[]>) => any> = {}) {
  const tables: Record<string, Row[]> = structuredClone(seed);
  let serial = 0;
  const from = (table: string) => {
    const rows = () => (tables[table] ??= []);
    const tests: Array<(row: Row) => boolean> = [], orders: Array<{ key: string; up: boolean }> = [];
    let start = 0, end = Infinity, columns = "*", single: "no" | "one" | "maybe" = "no";
    let write: null | { kind: "insert" | "update" | "upsert" | "delete"; values?: Row[]; keys?: string[]; ignore?: boolean } = null;
    const clause = (path: string, op: string, raw: any): ((row: Row) => boolean) => {
      const get = (row: Row) => readPath(row, path);
      switch (op) {
        case "eq": return row => String(get(row)) === String(raw) && get(row) != null;
        case "neq": return row => get(row) != null && String(get(row)) !== String(raw);
        case "is": return row => (raw === "null" ? get(row) == null : get(row) === raw);
        case "gt": return row => get(row) != null && compare(get(row), raw) > 0;
        case "gte": return row => get(row) != null && compare(get(row), raw) >= 0;
        case "lt": return row => get(row) != null && compare(get(row), raw) < 0;
        case "lte": return row => get(row) != null && compare(get(row), raw) <= 0;
        case "in": return row => (Array.isArray(raw) ? raw : String(raw).replace(/^\(|\)$/g, "").split(",")).map(String).includes(String(get(row)));
        case "like": case "ilike": return row => typeof get(row) === "string" && like(String(raw), op === "ilike").test(get(row));
        default: throw new Error(`memory database: unknown operator ${op}`);
      }
    };
    const project = (row: Row) => {
      const out: Row = columns.includes("*") ? { ...row } : {};
      for (const part of splitTop(columns)) {
        const embedded = /^(\w+)!inner\((.*)\)$/.exec(part);
        if (embedded) {
          const parent = (tables[embedded[1]!] ?? []).find(p => p.id === (row.playerId ?? row.player_id));
          out[embedded[1]!] = parent ? Object.fromEntries(splitTop(embedded[2]!).map(key => [key, parent[key] ?? null])) : null;
        } else if (part !== "*") {
          const named = /^(\w+):(.+)$/.exec(part);
          out[named ? named[1]! : part] = readPath(row, named ? named[2]! : part);
        }
      }
      return structuredClone(out);
    };
    const run = (): Result => {
      let hit = rows().filter(row => tests.every(test => test(row)));
      if (write?.kind === "update") for (const row of hit) Object.assign(row, structuredClone(write.values![0]));
      if (write?.kind === "delete") tables[table] = rows().filter(row => !hit.includes(row));
      if (write?.kind === "insert" || write?.kind === "upsert") {
        hit = [];
        for (const value of write.values!) {
          const old = write.keys && rows().find(row => write!.keys!.every(key => row[key] === value[key]));
          if (old && write.ignore) continue;
          if (old) { Object.assign(old, structuredClone(value)); hit.push(old); continue; }
          const stamp = new Date().toISOString();
          const row = { id: `00000000-0000-4000-8000-${String(++serial).padStart(12, "0")}`, created_at: stamp, updated_at: stamp, ...structuredClone(value) };
          rows().push(row); hit.push(row);
        }
      }
      if (!write) {
        hit = [...hit].sort((a, b) => { for (const { key, up } of orders) { const d = compare(readPath(a, key), readPath(b, key)); if (d) return up ? d : -d; } return 0; });
        hit = hit.slice(start, end);
      }
      const data = hit.map(project);
      if (single === "no") return { data, error: null };
      if (single === "one" && data.length !== 1) return { data: null, error: { code: "PGRST116", message: `${data.length} rows` } };
      return { data: data[0] ?? null, error: null };
    };
    const q: any = {
      select: (value = "*") => { columns = value; return q; },
      order: (key: string, o?: { ascending?: boolean }) => { orders.push({ key, up: o?.ascending !== false }); return q; },
      range: (a: number, b: number) => { start = a; end = b + 1; return q; },
      limit: (n: number) => { end = n; return q; },
      abortSignal: () => q,
      single: () => { single = "one"; return q; }, maybeSingle: () => { single = "maybe"; return q; },
      or: (text: string) => {
        const any = splitTop(text).map(part => { const m = /^(.+?)\.(eq|neq|is|in|gt|gte|lt|lte|like|ilike)\.(.*)$/.exec(part)!; return clause(m[1]!, m[2]!, m[3]); });
        tests.push(row => any.some(test => test(row))); return q;
      },
      not: (path: string, op: string, value: any) => { const test = clause(path, op, value); tests.push(row => !test(row)); return q; },
      insert: (value: Row | Row[]) => { write = { kind: "insert", values: [value].flat() }; return q; },
      update: (value: Row) => { write = { kind: "update", values: [value] }; return q; },
      delete: () => { write = { kind: "delete" }; return q; },
      upsert: (value: Row | Row[], o: { onConflict: string; ignoreDuplicates?: boolean }) => {
        write = { kind: "upsert", values: [value].flat(), keys: o.onConflict.split(","), ignore: o.ignoreDuplicates }; return q;
      },
      then: (ok: any, fail: any) => new Promise<Result>((resolve) => resolve(run())).then(ok, fail),
    };
    for (const op of ["eq", "neq", "gt", "gte", "lt", "lte", "in", "like", "ilike"]) q[op] = (path: string, value: any) => { tests.push(clause(path, op, value)); return q; };
    q.is = (path: string, value: any) => { tests.push(clause(path, "is", value === null ? "null" : value)); return q; };
    return q;
  };
  const rpc = async (name: string, args: any): Promise<Result> => {
    if (!rpcs[name]) throw new Error(`memory database: unknown function ${name}`);
    return { data: rpcs[name]!(args, tables) ?? null, error: null };
  };
  return { from, rpc, tables };
}
