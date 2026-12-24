import { createClient } from "@supabase/supabase-js";
import { loadAccountabilityWindow } from "../../lib/forge-accountability/accountabilityData.server";
import { isMoved, positionKnown, shownRows, type Shown } from "../../lib/forge-accountability/accountabilityMetrics";
import type { FixtureTables } from "./forgeAccountabilityFixture";
import { postgrestFixture, type FixtureRow } from "./postgrestFixture";

/** MADE-UP DATA. A stand-in for the database's three season functions, worked out from the same rows. The real SQL is
 * proven apart, by its own script. `installed: false` answers like a database that doesn't have them. */
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0), LATE = "2030-01-01";
const off = (row: Shown) => row.projected! - row.actual!, miss = (row: Shown) => row.baseline! - row.actual!, numberOrNull = (rows: Shown[], value: number) => rows.length ? value : null;

async function answers(db: unknown, start: string, end: string): Promise<Record<string, FixtureRow[]>> {
  const window = await loadAccountabilityWindow(db, { start, end, goalies: false }), known = (row: { playerId: number }) => positionKnown(window.players.get(row.playerId)?.position, "skater"), rows = shownRows(window.facts.filter(known), LATE, window.gameDates), unknown = shownRows(window.facts.filter(row => !known(row)), LATE, window.gameDates);
  const group = <T,>(list: T[], key: (row: T) => string | number) => { const out = new Map<string | number, T[]>(); for (const row of list) out.set(key(row), [...(out.get(key(row)) ?? []), row]); return out; };
  const parts = (list: Shown[]) => { const of = (...status: string[]) => list.filter(row => status.includes(row.status)), graded = of("graded"), matched = graded.filter(row => row.baseline !== null);
    return { graded, matched, counts: { games: graded.length, matched_games: matched.length, same_basis_games: matched.filter(row => row.basis === row.baselineBasis).length, sat_out: of("sat_out").length, open_games: of("waiting", "no_result").length, incomplete: of("incomplete").length, no_number: of("no_number").length,
      reported_out: of("reported_out").length, reported_out_played: graded.filter(row => row.reportedOut).length } }; };
  const lost = group(unknown, row => row.servedDate), daily = group(rows, row => row.servedDate), here = (row: { gameId: number; servedDate: string; playerId: number }) => known(row) && !isMoved(row, window.gameDates);
  const dates = [...new Set([...window.schedule.map(game => game.date), ...window.universe.filter(row => !isMoved(row, window.gameDates)).map(row => row.servedDate), ...window.facts.filter(here).map(row => row.servedDate)])].sort();
  return {
    forge_accountability_daily: [...new Set([...daily.keys(), ...lost.keys()])].sort().map(date => { const list = daily.get(date) ?? [], { graded, matched, counts } = parts(list);
      return { served_date: date, ...counts, projected: sum(graded.map(row => row.projected!)), actual: sum(graded.map(row => row.actual!)), error_sum: sum(graded.map(off)), absolute_error_sum: sum(graded.map(row => Math.abs(off(row)))), squared_error_sum: sum(graded.map(row => off(row) ** 2)),
        matched_forge_error_sum: sum(matched.map(row => Math.abs(off(row)))), matched_baseline_error_sum: sum(matched.map(row => Math.abs(miss(row)))), moved: list.filter(row => row.status === "moved").length, position_unknown: lost.get(date)?.length ?? 0 }; }),
    forge_accountability_coverage: dates.map(date => {
      const key = (row: { gameId: number; playerId: number }) => `${row.gameId}:${row.playerId}`, list = window.universe.filter(row => row.servedDate === date && !isMoved(row, window.gameDates)), confirmed = list.filter(known), players = (found: typeof list) => new Set(found.map(row => row.playerId)).size;
      const games = window.schedule.filter(game => game.date === date), full = games.length > 0 && games.every(game => [game.homeTeamId, game.awayTeamId].every(team => players(confirmed.filter(row => row.gameId === game.gameId && row.teamId === team)) >= 18));
      const listed = new Set(list.map(key)), covered = new Set(rows.filter(row => row.servedDate === date && row.projected !== null && !row.reportedOut && row.status !== "moved").map(key));
      const complete = full && window.facts.every(row => row.servedDate !== date || !here(row) || listed.has(key(row)));
      return { game_date: date, list_state: !list.length ? "missing" : complete ? "known" : "incomplete", eligible: players(confirmed), forecast: players(confirmed.filter(row => covered.has(key(row)))), position_unknown: players(list.filter(row => !known(row))) }; }),
    forge_accountability_totals: [...group(rows.filter(row => row.status !== "moved"), row => row.playerId)].map(([player_id, list]) => { const { graded, matched, counts } = parts(list), n = graded.length, m = matched.length, square = sum(graded.map(row => off(row) ** 2)) / n;
      return { player_id, team_ids: [...new Set([...list].sort((a, b) => a.servedDate.localeCompare(b.servedDate)).map(row => row.teamId))], ...counts, projected: numberOrNull(graded, sum(graded.map(row => row.projected!))), actual: numberOrNull(graded, sum(graded.map(row => row.actual!))), mae: numberOrNull(graded, sum(graded.map(row => Math.abs(off(row)))) / n),
        bias: numberOrNull(graded, sum(graded.map(off)) / n), rmse: numberOrNull(graded, Math.sqrt(square)), matched_forge_mae: numberOrNull(matched, sum(matched.map(row => Math.abs(off(row)))) / m), matched_baseline_mae: numberOrNull(matched, sum(matched.map(row => Math.abs(miss(row)))) / m) }; }) };
}

export type SeasonFixture = { /** Every function asked for, in order. */ asked: string[]; /** The dates each was asked for. */ ranges: Array<[string, string]>; installed: boolean; failing: boolean; client: ReturnType<typeof createClient> };
export function seasonFixture(tables: Partial<FixtureTables>, { installed = true, failing = false } = {}): SeasonFixture {
  const db = postgrestFixture(tables), kept = new Map<string, Promise<Record<string, FixtureRow[]>>>(), reply = (status: number, body: unknown, range = "*/0") => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "content-range": range } });
  const state = { asked: [] as string[], ranges: [] as Array<[string, string]>, installed, failing } as SeasonFixture;
  state.client = createClient("http://fixture.invalid", "fixture", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: async (input, init) => {
    const url = new URL(String(input)), name = url.pathname.split("/").at(-1)!, params = url.searchParams;
    if (!url.pathname.includes("/rpc/")) return (db as any).rest.fetch(input, init);
    state.asked.push(name);
    state.ranges.push([params.get("p_start")!, params.get("p_end")!]);
    if (!state.installed) return reply(404, { code: "PGRST202", message: `Could not find the function public.${name}` });
    if (state.failing) return reply(500, { code: "57014", message: "canceling statement due to statement timeout" });
    const key = `${params.get("p_start")}:${params.get("p_end")}`;
    if (!kept.has(key)) kept.set(key, answers(db, params.get("p_start")!, params.get("p_end")!));
    const order = params.get("order")?.split(".")[0], found = [...(await kept.get(key)!)[name]].sort((a, b) => order ? (a[order] < b[order] ? -1 : 1) : 0), from = Number(params.get("offset") ?? 0), rows = found.slice(from, from + Math.min(1000, Number(params.get("limit") ?? 1000)));
    return reply(200, rows, `${rows.length ? `${from}-${from + rows.length - 1}` : "*"}/${found.length}`);
  } } });
  return state;
}
