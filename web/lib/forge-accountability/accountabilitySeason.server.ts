import type { SupabaseClient } from "@supabase/supabase-js";
import { pages } from "lib/rosterScheduleData/planningInputs";
import { ACCOUNTABILITY_EPOCH, ACCOUNTABILITY_FEW_GAMES, addDays, daysBetween, ROLLING_DAYS, ROLLING_MIN_DAYS, SETTLE_WINDOW_DAYS,
  type Coverage, type DailyPoint, type ErrorSummary, type Num, type PairedSummary, type SeasonCounts, type TotalRow } from "./accountabilityContract";
import { playersOf } from "./accountabilityData.server";
import { biasLabel, round, type PlayerFact } from "./accountabilityMetrics";

/** The season range of the FORGE accountability page. The database adds the rows up (forge_accountability_daily, _coverage and _totals);
 * this file only divides those sums, so an average is never an average of averages. Skaters only: the functions hold nobody else.
 * The functions may not be installed. Then the season range is unavailable and the rest of the page is untouched. */
const READ_BUDGET_MS = 25000, READY_WAIT_MS = 2000, ANSWER_TTL_MS = 60000, NO_ANSWER_TTL_MS = 300000, PLAYER_CAP = 5000, DAY_CAP = 400;
/** The functions refuse a longer range. */
const LONGEST = 300;
type Row = Record<string, any>;
export type SeasonRange = { start: string; end: string };
export type SeasonDay = { date: string; games: number; projected: number; actual: number; error: number; absolute: number; squared: number; matched: number; sameBasis: number; matchedForge: number; matchedBaseline: number;
  satOut: number; open: number; incomplete: number; noNumber: number; reportedOut: number; reportedOutPlayed: number; moved: number; positionUnknown: number };
export type SeasonList = { date: string; state: Coverage["state"]; eligible: number; forecast: number; /** Listed players that aren't in `eligible`. */ positionUnknown: number };
export type SeasonPlayer = { playerId: number; teamIds: number[]; games: number; projected: Num; actual: Num; mae: Num; bias: Num; rmse: Num; matched: number; matchedForgeMae: Num; matchedBaselineMae: Num; satOut: number; open: number; incomplete: number };
export type SeasonData = SeasonRange & { days: SeasonDay[]; lists: SeasonList[]; totals: SeasonPlayer[]; players: Map<number, PlayerFact>; /** When this was read. */ readAt: string };

/** The database has no season functions (yet, or any more). */
export class SeasonUnavailableError extends Error { constructor() { super("The season functions are not installed"); } }
/** PostgREST's answer for a function it does not know. */
const MISSING_FUNCTION = "PGRST202";

/** The first tracked date to yesterday, Eastern. Never today: a date that isn't over has no saved list yet and would read as missing. */
export function seasonRange(today: string): SeasonRange {
  const end = addDays(today, -1), last = addDays(ACCOUNTABILITY_EPOCH, LONGEST);
  return { start: ACCOUNTABILITY_EPOCH, end: end > last ? last : end };
}
/** Number(null) is 0, and an empty count is not a count of 0. */
const count = (value: unknown) => { const n = value === null ? NaN : Number(value); if (!Number.isSafeInteger(n) || n < 0) throw new Error("Unexpected season count"); return n; };
const known = (value: unknown) => { const n = Number(value); if (value === null || value === undefined || !Number.isFinite(n)) throw new Error("Unexpected season sum"); return n; };
const maybe = (value: unknown): Num => value === null ? null : known(value);
const STATES: Coverage["state"][] = ["known", "incomplete", "missing"];

export type SeasonAnswer = "yes" | "missing" | "no answer";
/** Does the database have the functions? Asks for one day, and stops waiting after `waitMs`. */
async function probe(db: SupabaseClient<any>, waitMs: number): Promise<SeasonAnswer> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), waitMs);
  try {
    const { error } = await db.rpc("forge_accountability_coverage", { p_start: ACCOUNTABILITY_EPOCH, p_end: ACCOUNTABILITY_EPOCH }, { get: true }).limit(1).abortSignal(stop.signal);
    return !error ? "yes" : error.code === MISSING_FUNCTION ? "missing" : "no answer";
  } catch { return "no answer"; } finally { clearTimeout(timer); }
}

export async function loadAccountabilitySeason(client: unknown, { start, end }: SeasonRange, now = () => new Date()): Promise<SeasonData> {
  const db = client as SupabaseClient<any>, readAt = now().toISOString(), deadline = Date.now() + READ_BUDGET_MS, dates = { p_start: start, p_end: end };
  const read = (name: string, key: string, cap: number) => pages(() => db.rpc(name, dates, { get: true, count: "exact" }).order(key), deadline, cap, row => row[key]);
  let days: Row[], lists: Row[], totals: Row[];
  try {
    [days, lists, totals] = await Promise.all([read("forge_accountability_daily", "served_date", DAY_CAP), read("forge_accountability_coverage", "game_date", DAY_CAP), read("forge_accountability_totals", "player_id", PLAYER_CAP)]);
  } catch (error) {
    // Ask whether the functions exist.
    if (await probe(db, READY_WAIT_MS) === "missing") throw new SeasonUnavailableError();
    throw error;
  }
  return { start, end, readAt,
    days: days.map(row => ({ date: String(row.served_date), games: count(row.games), projected: known(row.projected), actual: known(row.actual), error: known(row.error_sum), absolute: known(row.absolute_error_sum), squared: known(row.squared_error_sum),
      matched: count(row.matched_games), sameBasis: count(row.same_basis_games), matchedForge: known(row.matched_forge_error_sum), matchedBaseline: known(row.matched_baseline_error_sum), satOut: count(row.sat_out), open: count(row.open_games),
      incomplete: count(row.incomplete), noNumber: count(row.no_number), reportedOut: count(row.reported_out), reportedOutPlayed: count(row.reported_out_played), moved: count(row.moved), positionUnknown: count(row.position_unknown) })),
    lists: lists.map(row => { if (!STATES.includes(row.list_state)) throw new Error("Unexpected list state"); return { date: String(row.game_date), state: row.list_state, eligible: count(row.eligible), forecast: count(row.forecast), positionUnknown: count(row.position_unknown) }; }),
    totals: totals.map(row => ({ playerId: count(row.player_id), teamIds: (row.team_ids as unknown[]).map(count), games: count(row.games), projected: maybe(row.projected), actual: maybe(row.actual), mae: maybe(row.mae), bias: maybe(row.bias), rmse: maybe(row.rmse),
      matched: count(row.matched_games), matchedForgeMae: maybe(row.matched_forge_mae), matchedBaselineMae: maybe(row.matched_baseline_mae), satOut: count(row.sat_out), open: count(row.open_games), incomplete: count(row.incomplete) })),
    players: await playersOf(db, totals.map(row => Number(row.player_id)), deadline) };
}

/** Whether to offer the season range at all. Never throws. An answer is good for a minute and is renewed
 * in the background once it is half that old. A check that is slow or fails is "no answer" and is not tried again for five minutes, so at most
 * one overview in five minutes (per server) waits for it, for two seconds at most and beside its own reads. */
export function seasonReadiness(client: unknown, { clock = Date.now, waitMs = READY_WAIT_MS } = {}) {
  let last: { at: number; answer: SeasonAnswer; keepMs: number } | null = null, asking: Promise<SeasonAnswer> | null = null;
  const ask = () => asking ??= (async () => {
    const answer = await probe(client as SupabaseClient<any>, waitMs);
    last = { at: clock(), answer, keepMs: answer === "no answer" ? NO_ANSWER_TTL_MS : ANSWER_TTL_MS };
    asking = null;
    return answer;
  })();
  return async (): Promise<SeasonAnswer> => {
    const age = last ? clock() - last.at : Infinity;
    if (!last || age >= last.keepMs) return ask();
    if (last.keepMs === ANSWER_TTL_MS && age >= last.keepMs / 2) void ask();
    return last.answer;
  };
}

/** One loaded season serves every sort, filter and page. Failures are not kept. */
export function cachedSeasonLoader(load: (range: SeasonRange) => Promise<SeasonData>, { ttlMs = 600000, clock = Date.now } = {}) {
  let entry: { key: string; at: number; value: Promise<SeasonData> } | null = null;
  return (range: SeasonRange) => {
    const key = `${range.start}:${range.end}`;
    if (entry && entry.key === key && clock() - entry.at < ttlMs) return entry.value;
    const mine = { key, at: clock(), value: load(range) };
    entry = mine;
    mine.value.catch(() => { if (entry === mine) entry = null; });
    return mine.value;
  };
}

const total = (days: SeasonDay[], key: Exclude<keyof SeasonDay, "date">) => days.reduce((sum, day) => sum + day[key], 0);
const over = (sum: number, n: number): Num => n ? sum / n : null;
function summarize(days: SeasonDay[]): ErrorSummary {
  const n = total(days, "games"), bias = round(over(total(days, "error"), n)), square = over(total(days, "squared"), n);
  return { n, mae: round(over(total(days, "absolute"), n)), rmse: round(square === null ? null : Math.sqrt(square)), bias, biasLabel: biasLabel(bias), meanProjected: round(over(total(days, "projected"), n)), meanActual: round(over(total(days, "actual"), n)) };
}
/** Skaters with a FORGE number for a game still on that date, as the page counts them. */
const numbered = (day: SeasonDay) => day.games - day.reportedOutPlayed + day.satOut + day.open + day.incomplete;
const saved = (day: SeasonDay) => day.games + day.satOut + day.open + day.incomplete + day.noNumber + day.reportedOut;

function pairedSummary(days: SeasonDay[]): PairedSummary {
  const n = total(days, "matched"), forge = over(total(days, "matchedForge"), n), baseline = over(total(days, "matchedBaseline"), n), sameTarget = n > 0 && total(days, "sameBasis") === n;
  const difference = forge === null || baseline === null ? null : baseline - forge;
  return { n, forgeMae: round(forge), baselineMae: round(baseline), sameTarget, closer: difference === null || !sameTarget ? null : Math.abs(difference) < 0.005 ? "even" : difference > 0 ? "forge" : "baseline" };
}
/** A date is complete when its list is known and has no player of unconfirmed position. */
function coverage(found: SeasonList[], unlisted: ReadonlySet<string>): Coverage {
  const lists = found.map(list => list.state === "known" && (list.positionUnknown > 0 || unlisted.has(list.date)) ? { ...list, state: "incomplete" as const } : list);
  const base = { completeDates: lists.filter(list => list.state === "known").length, dates: lists.length, positionUnknown: lists.reduce((sum, list) => sum + list.positionUnknown, 0) }, has = (state: Coverage["state"]) => lists.some(list => list.state === state);
  if (!lists.length || has("missing") || has("incomplete")) return { state: !lists.length || has("missing") ? "missing" : "incomplete", eligible: null, forecast: null, share: null, ...base };
  const eligible = lists.reduce((sum, list) => sum + list.eligible, 0), forecast = lists.reduce((sum, list) => sum + list.forecast, 0);
  return { state: "known", eligible, forecast, share: round(over(forecast, eligible)), ...base };
}
/** The same 7-day rule as a shorter range: every graded game of the seven days, pooled. */
function trend(days: SeasonDay[], start: string, missingDates: string[]): DailyPoint[] {
  const byDate = new Map<string, SeasonDay[]>([...missingDates.map(date => [date, []] as [string, SeasonDay[]]), ...days.filter(day => saved(day) > 0).map(day => [day.date, [day]] as [string, SeasonDay[]])]);
  return [...byDate.keys()].sort().map(date => {
    const day = summarize(byDate.get(date)!), full = daysBetween(start, date) >= ROLLING_DAYS - 1;
    const week = full && day.n ? Array.from({ length: ROLLING_DAYS }, (_, index) => byDate.get(addDays(date, -index)) ?? []).flat().filter(item => item.games > 0) : [], pool = week.length >= ROLLING_MIN_DAYS ? summarize(week) : null;
    return { date, n: day.n, mae: day.mae, bias: day.bias, rollingMae: pool?.mae ?? null, rollingBias: pool?.bias ?? null, rollingDays: pool ? week.length : 0 };
  });
}

/** The headline of a season, from sums per date. The reply holds the parts named in SeasonResponse. */
export function seasonFigures({ start, days, lists }: Pick<SeasonData, "start" | "days" | "lists">, today: string) {
  // Only dates with an eligible player, or with no unconfirmed one, can be missing.
  const withNumber = new Set(days.filter(day => numbered(day) > 0).map(day => day.date)), missingDates = lists.filter(list => list.eligible > 0 || list.positionUnknown === 0).map(list => list.date).filter(date => date < today && !withNumber.has(date)).sort();
  const late = (day: SeasonDay) => daysBetween(day.date, today) > SETTLE_WINDOW_DAYS;
  const counts: SeasonCounts = { graded: total(days, "games"), satOut: total(days, "satOut"), waiting: total(days.filter(day => !late(day)), "open"), noResult: total(days.filter(late), "open"), incomplete: total(days, "incomplete"),
    noNumber: total(days, "noNumber"), reportedOut: total(days, "reportedOut"), reportedOutPlayed: total(days, "reportedOutPlayed"), moved: total(days, "moved") };
  return { summary: summarize(days), paired: pairedSummary(days), counts, positionUnknown: total(days, "positionUnknown"), coverage: coverage(lists, new Set(days.filter(day => day.positionUnknown > 0).map(day => day.date))), evidence: { missingDates }, daily: trend(days, start, missingDates),
    /** The first date with a saved FORGE row. */ firstTracked: days.filter(day => saved(day) > 0).map(day => day.date).sort()[0] ?? null };
}
export function seasonTotalRows({ totals, players }: Pick<SeasonData, "totals" | "players">, team: (id: number) => string): TotalRow[] {
  return totals.map(row => {
    const { name, position } = players.get(row.playerId) ?? { name: null, position: null };
    return { playerId: row.playerId, player: name, position, team: [...new Set(row.teamIds.map(team))].join("/"), games: row.games, projected: round(row.projected), actual: round(row.actual),
      variance: round(row.projected === null || row.actual === null ? null : row.projected - row.actual), mae: round(row.mae), bias: round(row.bias), rmse: round(row.rmse), matchedGames: row.matched, matchedForgeMae: round(row.matchedForgeMae),
      matchedBaselineMae: round(row.matchedBaselineMae), satOut: row.satOut, unsettled: row.open + row.incomplete, fewGames: row.games > 0 && row.games < ACCOUNTABILITY_FEW_GAMES };
  });
}
