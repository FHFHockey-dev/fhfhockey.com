import type { SupabaseClient } from "@supabase/supabase-js";
import { ledgerForecastBasis, LEDGER_UNIVERSE_TABLE, type LedgerForecastBasis } from "lib/player-forecasts/servedForecastLedger";
import { pages } from "lib/rosterScheduleData/planningInputs";
import { addDays, STATS, type Num, type PlayerClass } from "./accountabilityContract";
import { positionKnown, type AccountabilitySource, type GameDates, type LedgerFact, type PlayerFact, type ScheduleFact, type UniverseFact } from "./accountabilityMetrics";

/** Bounded, read-only reads for the FORGE accountability page. Without `goalies`, every query asks for
 * skaters only. */
const LEDGER = "forge_served_forecast_ledger";
export const LEDGER_COLUMNS = "served_date,game_id,player_id,source,player_class,team_id,opponent_team_id,is_home,scheduled_at,forecast_basis,issued_at,participation_probability,dressed,settled_at,"
  + "exp_goals,exp_assists,exp_pp_points,exp_shots,exp_hits,exp_blocks,exp_saves,exp_goals_against,exp_win_prob,exp_shutout_prob,exp_fantasy_points,"
  + "act_goals,act_assists,act_pp_points,act_shots,act_hits,act_blocks,act_saves,act_goals_against,act_win,act_shutout,act_fantasy_points";
/** No `dressed` and no `settled_at`: the player list is used for forecast coverage, which must not depend on results. */
const UNIVERSE_COLUMNS = "served_date,game_id,player_id,player_class,team_id";
const SOURCES: AccountabilitySource[] = ["bridge_exact", "bridge_reaimed", "naive_last5"];
/** Each read covers at most this many days; a read over its row cap fails whole instead of returning part of a range. */
const CHUNK_DAYS = 11, LEDGER_ROW_CAP = 20000, UNIVERSE_ROW_CAP = 15000, READ_BUDGET_MS = 25000, ID_CHUNK = 200;
type Row = Record<string, any>;

export type AccountabilityWindow = { facts: LedgerFact[]; universe: UniverseFact[]; schedule: ScheduleFact[]; gameDates: GameDates; players: Map<number, PlayerFact>; /** When this was read. */ readAt: string };
export type AccountabilityDrift = { facts: LedgerFact[]; gameDates: GameDates };
export type WindowRequest = { start: string; end: string; goalies: boolean };
export type DriftRequest = { playerId: number; gameId: number; goalies: boolean };

const number = (value: unknown): Num => (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && Number.isFinite(Number(value)) ? Number(value) : null;
const EXPECTED: Record<string, string> = { win: "exp_win_prob", shutout: "exp_shutout_prob" };
const heads = (row: Row, playerClass: PlayerClass, column: (key: string) => string) =>
  Object.fromEntries(STATS[playerClass].map(([key]) => [key, number(row[column(key)])]));
const isClass = (value: unknown): value is PlayerClass => value === "skater" || value === "goalie";

export function toFact(row: Row): LedgerFact {
  if (!isClass(row.player_class) || !SOURCES.includes(row.source) || !Number.isFinite(Date.parse(row.scheduled_at))) throw new Error("Unexpected ledger row");
  return { servedDate: String(row.served_date), gameId: Number(row.game_id), playerId: Number(row.player_id), playerClass: row.player_class, teamId: Number(row.team_id),
    opponentId: Number(row.opponent_team_id), home: row.is_home === true, scheduledAt: row.scheduled_at, source: row.source,
    projected: number(row.exp_fantasy_points), actual: number(row.act_fantasy_points),
    expected: heads(row, row.player_class, key => EXPECTED[key] ?? `exp_${key}`), observed: heads(row, row.player_class, key => `act_${key}`),
    dressed: typeof row.dressed === "boolean" ? row.dressed : null, settled: !!row.settled_at, reportedOut: row.source !== "naive_last5" && number(row.participation_probability) === 0,
    basis: ledgerForecastBasis(row as { source: AccountabilitySource; player_class: PlayerClass; forecast_basis?: LedgerForecastBasis | null }),
    issuedAt: row.issued_at ?? null };
}
const chunks = (ids: number[]) => Array.from({ length: Math.ceil(ids.length / ID_CHUNK) }, (_, index) => ids.slice(index * ID_CHUNK, (index + 1) * ID_CHUNK));
/** Called off with no new date: the schedule job keeps the old date and marks the game. A moved game gets its new date there, within a day. */
const currentDate = (row: Row) => ["PPD", "CNCL"].includes(row.game_schedule_state) ? null : String(row.date);
/** The date these games are on now: a game saved in the range can since have moved out of it. */
const gameDatesOf = async (db: SupabaseClient<any>, ids: number[], deadline: number) => (await Promise.all(chunks(ids)
  .map(list => pages(() => db.from("games").select("id,date,game_schedule_state", { count: "exact" }).in("id", list).order("id"), deadline, ID_CHUNK)))).flat().map(row => [Number(row.id), currentDate(row)] as const);
export const playersOf = async (db: SupabaseClient<any>, ids: number[], deadline: number) => new Map((await Promise.all(chunks(ids)
  .map(list => pages(() => db.from("players").select("id,fullName,position", { count: "exact" }).in("id", list).order("id"), deadline, ID_CHUNK)))).flat()
  .map(row => [Number(row.id), { name: row.fullName || null, position: row.position || null }] as const));

/** The classes a request may read. */
const classes = (goalies: boolean): PlayerClass[] => goalies ? ["skater", "goalie"] : ["skater"];
type Range = { start: string; end: string };

function chunkDates(range: Range): Range[] {
  const out: Range[] = [];
  for (let start = range.start; start <= range.end; start = addDays(start, CHUNK_DAYS)) {
    const end = addDays(start, CHUNK_DAYS - 1);
    out.push({ start, end: end < range.end ? end : range.end });
  }
  return out;
}

export async function loadAccountabilityWindow(client: unknown, { start, end, goalies }: WindowRequest, now = () => new Date()): Promise<AccountabilityWindow> {
  const db = client as SupabaseClient<any>, readAt = now().toISOString(), deadline = Date.now() + READ_BUDGET_MS;
  const reads = classes(goalies).flatMap(playerClass => chunkDates({ start, end }).map(range => ({ playerClass, range })));
  const [ledger, universe, schedule] = await Promise.all([
    Promise.all(reads.map(({ playerClass, range }) => pages(() => db.from(LEDGER).select(LEDGER_COLUMNS, { count: "exact" }).gte("served_date", range.start).lte("served_date", range.end)
      .in("source", SOURCES).eq("player_class", playerClass).order("served_date").order("game_id").order("player_id").order("source"), deadline, LEDGER_ROW_CAP, row => [row.served_date, row.player_id, row.game_id, row.source]))),
    Promise.all(reads.map(({ playerClass, range }) => pages(() => db.from(LEDGER_UNIVERSE_TABLE).select(UNIVERSE_COLUMNS, { count: "exact" })
      .gte("served_date", range.start).lte("served_date", range.end).eq("player_class", playerClass).order("served_date").order("game_id").order("player_id"),
    deadline, UNIVERSE_ROW_CAP, row => [row.served_date, row.player_id, row.game_id]))),
    pages(() => db.from("games").select("id,date,homeTeamId,awayTeamId,game_schedule_state", { count: "exact" }).gte("date", start).lte("date", end).in("type", [2, 3]).order("id"), deadline, 1000),
  ]);
  const facts = ledger.flat().map(toFact), listed = universe.flat().map(row => ({ servedDate: String(row.served_date), gameId: Number(row.game_id), playerId: Number(row.player_id),
    playerClass: row.player_class as PlayerClass, teamId: Number(row.team_id) })), saved = [...facts, ...listed];
  const inRange = new Map(schedule.map(row => [Number(row.id), currentDate(row)])), elsewhere = [...new Set(saved.map(row => row.gameId))].filter(id => !inRange.has(id));
  const [players, moved] = await Promise.all([playersOf(db, [...new Set(saved.map(row => row.playerId))], deadline), gameDatesOf(db, elsewhere, deadline)]);
  return { facts, readAt, gameDates: new Map([...inRange, ...moved]),
    universe: listed,
    schedule: schedule.filter(row => currentDate(row) !== null).map(row => ({ gameId: Number(row.id), date: String(row.date), homeTeamId: Number(row.homeTeamId), awayTeamId: Number(row.awayTeamId) })),
    players };
}

/** Every recorded checkpoint of one player-game (at most four dates and three sources). */
export async function loadAccountabilityDrift(client: unknown, { playerId, gameId, goalies }: DriftRequest): Promise<AccountabilityDrift> {
  const db = client as SupabaseClient<any>, deadline = Date.now() + READ_BUDGET_MS;
  const [rows, dates] = await Promise.all([pages(() => db.from(LEDGER).select(LEDGER_COLUMNS, { count: "exact" }).eq("game_id", gameId).eq("player_id", playerId)
    .in("player_class", classes(goalies)).in("source", SOURCES).order("served_date").order("source"), deadline, 40, row => [row.served_date, row.source]), gameDatesOf(db, [gameId], deadline)]);
  const players = await playersOf(db, rows.length ? [playerId] : [], deadline);
  // Players without a position are left out of the figures.
  return { facts: rows.map(toFact).filter(row => positionKnown(players.get(row.playerId)?.position, row.playerClass)), gameDates: new Map(dates) };
}

/** Filters, sorting and paging all work on one loaded range, so they never add database reads. Failures are not kept. */
export function cachedWindowLoader(load: (request: WindowRequest) => Promise<AccountabilityWindow>, { ttlMs = 600000, maximum = 3, clock = Date.now } = {}) {
  const entries = new Map<string, { at: number; value: Promise<AccountabilityWindow> }>();
  return (request: WindowRequest) => {
    const key = `${request.start}:${request.end}:${request.goalies}`, hit = entries.get(key);
    if (hit && clock() - hit.at < ttlMs) return hit.value;
    const value = load(request), entry = { at: clock(), value };
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maximum) entries.delete(entries.keys().next().value!);
    value.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
    return value;
  };
}
