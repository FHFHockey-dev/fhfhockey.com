import { createClient } from "@supabase/supabase-js";

export type FixtureRow = Record<string, any>;
export type FixtureRequest = { table: string; params: URLSearchParams; rows: FixtureRow[] };

/** A column, or a path into a JSON column (`metrics->games`, `metrics->>x`). A missing key is null, as in Postgres. */
function value(row: FixtureRow, path: string): any {
  const [column, ...keys] = path.split(/->>?/);
  if (!(column in row)) throw new Error(`Unknown fixture column ${column}`);
  return keys.reduce((found, key) => found?.[key] ?? null, row[column]);
}
const compare = (a: unknown, b: string) => /^\d{4}-\d{2}-\d{2}/.test(String(a)) ? Date.parse(String(a)) - Date.parse(b) : Number(a) - Number(b);
/** One `operator.value` filter. An operator this file does not know is an error, never a match. */
function matches(row: FixtureRow, column: string, filter: string): boolean {
  const stored = value(row, column);
  if (filter.startsWith("not.")) return stored === null && !filter.startsWith("not.is.") ? false : !matches(row, column, filter.slice(4));
  const [, operator, raw] = /^(eq|gte|gt|lte|lt|in|is|like)\.(.*)$/.exec(filter) ?? [], wanted = raw?.replace(/^"(.*)"$/, "$1");
  if (!operator) throw new Error(`Unsupported fixture filter ${column}=${filter}`);
  if (operator === "is") return wanted === "null" && stored === null;
  if (stored === null) return false;
  if (operator === "in") return wanted.slice(1, -1).split(",").some(item => String(stored) === item.replace(/^"(.*)"$/, "$1"));
  if (operator === "like") return new RegExp(`^${wanted.split(/[*%]/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(String(stored));
  const order = operator === "eq" ? 0 : compare(stored, wanted);
  return operator === "eq" ? String(stored) === wanted : operator === "gte" ? order >= 0 : operator === "gt" ? order > 0 : operator === "lte" ? order <= 0 : order < 0;
}
/** Splits on commas outside quotes and brackets. */
function parts(text: string) {
  const out = [""]; let depth = 0, quoted = false;
  for (const letter of text) { if (letter === '"') quoted = !quoted; else if (!quoted && letter === "(") depth++; else if (!quoted && letter === ")") depth--; if (letter === "," && !depth && !quoted) out.push(""); else out[out.length - 1] += letter; }
  return out;
}
/** One member of an `or(...)`: a nested group, or `column.operator.value`. */
const member = (row: FixtureRow, part: string): boolean => {
  const group = /^(and|or)\((.*)\)$/.exec(part);
  if (group) return group[1] === "and" ? parts(group[2]).every(item => member(row, item)) : parts(group[2]).some(item => member(row, item));
  const dot = part.indexOf(".");
  return matches(row, part.slice(0, dot), part.slice(dot + 1));
};
const any = (row: FixtureRow, filters: string) => parts(filters.slice(1, -1)).some(part => member(row, part));

/** The real supabase-js client over a small in-memory PostgREST, so tests exercise the query text that would be sent. */
export function postgrestFixture(tables: Record<string, FixtureRow[] | undefined>, log: FixtureRequest[] = []) {
  return createClient("http://fixture.invalid", "fixture", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: async (input, init) => {
    const url = new URL(String(input)), table = url.pathname.split("/").at(-1)!, params = url.searchParams;
    const filters = [...params].filter(([key]) => !["select", "order", "offset", "limit"].includes(key));
    const order = (params.get("order") ?? "").split(",").filter(Boolean).map(part => part.split("."));
    const found = (tables[table] ?? []).filter(row => filters.every(([column, filter]) => column === "or" ? any(row, filter) : matches(row, column, filter)))
      .sort((a, b) => { for (const [column, direction] of order) if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (direction === "desc" ? -1 : 1); return 0; });
    const offset = Number(params.get("offset") ?? 0), page = found.slice(offset, offset + Number(params.get("limit") ?? 1000)), columns = (params.get("select") ?? "*").split(",").map(part => part.trim()).filter(Boolean);
    log.push({ table, params, rows: page });
    const shape = (row: FixtureRow) => columns.includes("*") ? row : Object.fromEntries(columns.map(column => { const [alias, path] = column.includes(":") ? column.split(/:(.*)/) : [column, column]; return [alias, alias !== path && (alias in row || !(path.split("->")[0] in row)) ? row[alias] ?? null : value(row, path)]; }));
    // A single-row read asks for an object instead of a list.
    if (new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object")) return new Response(JSON.stringify(page[0] ? shape(page[0]) : null), { status: page[0] ? 200 : 406, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(page.map(shape)),
      { status: 200, headers: { "content-type": "application/json", "content-range": `${page.length ? `${offset}-${offset + page.length - 1}` : "*"}/${found.length}` } });
  } } });
}
