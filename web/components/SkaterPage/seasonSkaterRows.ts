import { seasonDateWindow } from "components/PlayerStats/playerStatsContract";
import type { SkaterGameRow } from "./skaterTypes";

export const SKATER_SELECT_FIELDS = [
  "player_id",
  "player_name",
  "team_abbrev",
  "current_team_abbreviation",
  "position_code",
  "date",
  "season_id",
  "games_played",
  "points",
  "points_per_game",
  "goals",
  "assists",
  "shots",
  "shooting_percentage",
  "plus_minus",
  "pp_points",
  "pp_goals",
  "pp_assists",
  "pp_toi",
  "pp_toi_per_game",
  "sh_points",
  "sh_goals",
  "sh_assists",
  "hits",
  "blocked_shots",
  "penalty_minutes",
  "toi_per_game",
  "individual_sat_for_per_60",
  "toi_per_game_5v5"
].join(",");

/** A continuation is local to one date; playerId 0 begins that date. */
export type SkaterRowsCursor = { date: string; playerId: number };

export type SeasonSkaterRowsPage = {
  rows: SkaterGameRow[];
  count: number;
  hasMore: boolean;
  nextCursor: SkaterRowsCursor | null;
};

type SeasonSkaterRowsClient = { from: (table: string) => any };
export const SKATER_DAY_PAGE_SIZE = 900;
export const SKATER_DAY_CONCURRENCY = 4;
const MAX_RETRIED_DAYS = 3;
const RETRY_DELAY_MS = 1000;
export type SkaterDaysProgress = { daysDone: number; totalDays: number };
type LoadOptions = {
  onProgress?: (progress: SkaterDaysProgress) => void;
  isCancelled?: () => boolean;
  signal?: AbortSignal;
};

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function incomplete(): never {
  throw new Error("Incomplete skater season data");
}

// Mark ONLY transport/timeout/server failures at the request boundary. A
// validation error (e.g. counts, keys or dates disagree) never has this marker.
class RetryableSkaterReadError extends Error {
  constructor(readonly original: unknown) {
    super("Temporary skater data read failure");
  }
}

function isRetryableRead(error: unknown, status?: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const detail = error as {name?: unknown;code?: unknown;message?: unknown};
  const name = typeof detail.name === "string" ? detail.name : "";
  const code = String(detail.code ?? "");
  const message = typeof detail.message === "string" ? detail.message : "";
  if (name === "AbortError" || code === "ABORT_ERR" || /\b(?:AbortError|aborted)\b/i.test(message)) return false;
  if (code === "57014" || name === "TimeoutError" || status === 408) return true;
  if (typeof status === "number" && status >= 500 && status < 600) return true;
  if (["ETIMEDOUT","ECONNRESET","ECONNREFUSED","EHOSTUNREACH","EPIPE","ERR_NETWORK","UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_SOCKET"].includes(code)) return true;
  return (status === 0 || name === "TypeError" || name === "NetworkError") &&
    /failed to fetch|fetch failed|networkerror|network request failed|load failed/i.test(message);
}

function withAbortSignal(query: any, signal?: AbortSignal) {
  // The actual Supabase/PostgREST client exposes abortSignal; older minimal
  // test adapters may not. The load still checks cancellation before publish.
  return signal && typeof query.abortSignal === "function" ? query.abortSignal(signal) : query;
}

function waitBeforeRetry(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error("Skater load stopped")); return; }
    const stop = () => { clearTimeout(timer); reject(new Error("Skater load stopped")); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, RETRY_DELAY_MS);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Only one date at a time: no broad date/player OR or cross-date continuation. */
export async function fetchSeasonSkaterRowsPage(
  client: SeasonSkaterRowsClient,
  seasonId: number,
  cursor: SkaterRowsCursor | null,
  pageSize: number = SKATER_DAY_PAGE_SIZE,
  signal?: AbortSignal
): Promise<SeasonSkaterRowsPage> {
  const window = seasonDateWindow(seasonId);
  if (!window) return { rows: [], count: 0, hasMore: false, nextCursor: null };
  if (!cursor || !isCalendarDate(cursor.date) || cursor.date < window.start ||
      cursor.date > window.end || !Number.isSafeInteger(cursor.playerId) ||
      cursor.playerId < 0 || !Number.isSafeInteger(pageSize) ||
      pageSize < 1 || pageSize > SKATER_DAY_PAGE_SIZE) incomplete();

  let query = client
    .from("wgo_skater_stats")
    .select(SKATER_SELECT_FIELDS, { count: "exact" })
    .eq("season_id", seasonId)
    .gt("games_played", 0)
    .eq("date", cursor.date);
  if (cursor.playerId > 0) query = query.gt("player_id", cursor.playerId);
  let reply;
  try {
    reply = await withAbortSignal(query.order("player_id", { ascending: true }).limit(pageSize), signal);
  } catch (error) {
    if (isRetryableRead(error)) throw new RetryableSkaterReadError(error);
    throw error;
  }
  const { data, count, error, status } = reply;
  if (error) {
    if (data == null && isRetryableRead(error, status)) throw new RetryableSkaterReadError(error);
    throw error;
  }
  if (typeof status === "number" && (status < 200 || status >= 300)) incomplete();
  if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0 ||
      data.length !== Math.min(count, pageSize)) incomplete();

  const rows = data as SkaterGameRow[];
  let lastId = cursor.playerId;
  for (const row of rows) {
    // The database promises a unique player/date key. Verify both predicates
    // and monotonic progress before admitting any of these rows.
    if (!row || row.date !== cursor.date || row.season_id !== seasonId ||
        typeof row.games_played !== "number" || !Number.isSafeInteger(row.games_played) || row.games_played <= 0 ||
        typeof row.player_id !== "number" || !Number.isSafeInteger(row.player_id) ||
        row.player_id <= lastId) incomplete();
    lastId = row.player_id;
  }
  const hasMore = count > rows.length;
  return { rows, count, hasMore, nextCursor: hasMore ? { date: cursor.date, playerId: lastId } : null };
}

/** Bound to stored dates, not guessed schedule dates or inferred player games. */
async function findStoredDate(
  client: SeasonSkaterRowsClient, seasonId: number,
  window: { start: string; end: string }, ascending: boolean, signal: AbortSignal
): Promise<string | null> {
  const { data, error } = await withAbortSignal(client.from("wgo_skater_stats").select("date")
    .eq("season_id", seasonId).gt("games_played", 0)
    .gte("date", window.start).lte("date", window.end)
    .order("date", { ascending }).limit(1), signal);
  if (error) throw error;
  if (!Array.isArray(data) || data.length > 1) incomplete();
  if (!data.length) return null;
  const date = data[0]?.date;
  if (!isCalendarDate(date) || date < window.start || date > window.end) incomplete();
  return date;
}

/** Complete observed season slice or throw. Date workers are bounded; only
 * publish the sorted rows after ALL dates, including legitimate empty ones. */
export async function fetchSeasonSkaterRows(
  client: SeasonSkaterRowsClient, seasonId: number, options: LoadOptions = {}
): Promise<SkaterGameRow[]> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await loadSeasonSkaterRows(client, seasonId, options, controller);
  } finally {
    options.signal?.removeEventListener("abort", cancel);
  }
}

async function loadSeasonSkaterRows(
  client: SeasonSkaterRowsClient, seasonId: number, options: LoadOptions, controller: AbortController
): Promise<SkaterGameRow[]> {
  const window = seasonDateWindow(seasonId);
  if (!window) incomplete();
  const checkCancelled = () => {
    if (options.isCancelled?.()) controller.abort();
    if (controller.signal.aborted) incomplete();
  };
  checkCancelled();
  // Sequential boundary reads are tiny and avoid starting a second after a failure.
  const first = await findStoredDate(client, seasonId, window, true, controller.signal);
  checkCancelled();
  const last = await findStoredDate(client, seasonId, window, false, controller.signal);
  checkCancelled();
  if (first === null && last === null) return [];
  if (first === null || last === null || first > last) incomplete();

  const dates: string[] = [];
  for (let day = new Date(first + "T00:00:00.000Z"); day.toISOString().slice(0,10) <= last;
    day.setUTCDate(day.getUTCDate() + 1)) {
    dates.push(day.toISOString().slice(0,10));
    if (dates.length > 366) incomplete();
  }
  options.onProgress?.({ daysDone: 0, totalDays: dates.length });
  const byDay: SkaterGameRow[][] = new Array(dates.length);
  let nextDay = 0;
  let daysDone = 0;
  let failure: { error: unknown } | null = null;
  let retriedDays = 0;
  const readDay = async (date: string): Promise<SkaterGameRow[]> => {
    let cursor: SkaterRowsCursor | null = { date, playerId: 0 };
    let remaining: number | null = null;
    const rows: SkaterGameRow[] = [];
    while (cursor) {
      checkCancelled();
      const page = await fetchSeasonSkaterRowsPage(client, seasonId, cursor, SKATER_DAY_PAGE_SIZE, controller.signal);
      checkCancelled();
      if (remaining !== null && page.count !== remaining) incomplete();
      remaining = page.count - page.rows.length;
      rows.push(...page.rows);
      cursor = page.nextCursor;
      if ((remaining > 0) !== Boolean(cursor)) incomplete();
    }
    return rows;
  };

  const worker = async () => {
    while (!failure && !controller.signal.aborted && !options.isCancelled?.()) {
      const index = nextDay++;
      if (index >= dates.length) return;
      try {
        let rows: SkaterGameRow[];
        try {
          rows = await readDay(dates[index]);
        } catch (error) {
          checkCancelled();
          if (!(error instanceof RetryableSkaterReadError) || retriedDays >= MAX_RETRIED_DAYS) throw error;
          // Reserve the shared retry budget before waiting, so concurrent
          // workers cannot each spend the last slot. A fourth demand aborts.
          retriedDays++;
          await waitBeforeRetry(controller.signal);
          checkCancelled();
          // Discard all earlier pages of this day; a single fresh attempt
          // can never mix data with the failed one.
          rows = await readDay(dates[index]);
        }
        checkCancelled();
        if (failure) return;
        byDay[index] = rows;
        daysDone++;
        options.onProgress?.({ daysDone, totalDays: dates.length });
      } catch (error) {
        if (!failure) {
          failure = { error };
          controller.abort(); // cancel in-flight requests and sleeping retries
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SKATER_DAY_CONCURRENCY, dates.length) }, () => worker()));
  if (failure) throw (failure as { error: unknown }).error;
  checkCancelled();
  if (daysDone !== dates.length) incomplete();
  return byDay.flat();
}
