/** A player's last five games as played, from official numbers read later. For display only.
 * These games never count toward BLSH's track record: that takes evidence saved on each game's own morning
 * (`reviewedFiveGameWindow.server.ts`). Nothing that judges or counts evidence may import this file.
 * Pure: no I/O, clock or network. An unknown number stays null, never 0. */
export const LAST_FIVE_GAMES = 5;
/** Stored column behind each number, in display order. */
export const ACTUAL_COLUMNS = { goals: "goals", assists: "assists", points: "points", powerPlayPoints: "pp_points", shots: "shots",
  hits: "hits", blocks: "blocked_shots", seconds: "toi_per_game" } as const;
export type ActualStat = keyof typeof ACTUAL_COLUMNS;
export type ActualNumbers = Record<ActualStat, number | null>;
export type ActualGame = ActualNumbers & { date: string; opponent: string | null;
  /** The day, in New York, our update read this game from the NHL. Null is unknown and is shown as unknown. */
  readOn: string | null };
export type LastFiveActual =
  | { kind: "actual_games_read_later"; countsTowardTrackRecord: false; status: "available"; seasonId: number; games: ActualGame[]; totals: ActualNumbers }
  | { kind: "actual_games_read_later"; countsTowardTrackRecord: false; status: "unavailable" };

export type ReadReceipt = { job_name: string; run_time: string; status: string; url: string | null; season: unknown; startDate: unknown; endDate: unknown;
  datesProcessed: unknown; failedDates: unknown };
export const NIGHTLY_JOB = "update-all-wgo-skaters", MANUAL_JOB = "/api/v1/db/update-wgo-skaters";
export const UNAVAILABLE: LastFiveActual = Object.freeze({ kind: "actual_games_read_later", countsTowardTrackRecord: false, status: "unavailable" });

const DAY = 86_400_000;
/** A game day counts as over at 7:00 UTC the next morning (2 a.m. in New York in winter): after the last West Coast game, before the nightly run at 7:30. */
const DAY_OVER = DAY + 7 * 3_600_000;
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const list = (v: unknown): string[] | null => Array.isArray(v) && v.every(isDate) ? v : null;
const newYorkDay = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const known = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/** Did this receipt read that day's games from the NHL? Anything unclear is no. */
function covers(r: ReadReceipt, date: string, seasonId: number): boolean {
  if (r.status !== "success") return false;
  if (r.job_name === NIGHTLY_JOB) {
    const done = list(r.datesProcessed), failed = list(r.failedDates);
    return !!done && !!failed && done.includes(date) && !failed.includes(date);
  }
  if (r.job_name !== MANUAL_JOB || typeof r.url !== "string") return false;
  const query = new URLSearchParams(r.url.split("?")[1] ?? "");
  if (query.get("action") === "season") {
    const failed = list(r.failedDates);
    return !!failed && !failed.includes(date) && String(r.season) === String(seasonId)
      && isDate(r.startDate) && isDate(r.endDate) && r.startDate <= date && date <= r.endDate;
  }
  return !query.has("action") && query.get("date") === date;
}

/** The latest read of that day's games, once the day was over. */
export function readOn(date: string, receipts: readonly ReadReceipt[], seasonId: number): string | null {
  const times = receipts.filter(r => covers(r, date, seasonId)).map(r => Date.parse(r.run_time)).filter(t => t >= Date.parse(date) + DAY_OVER);
  return times.length ? newYorkDay(Math.max(...times)) : null;
}

export function lastFiveActual(rows: readonly Record<string, unknown>[], receipts: readonly ReadReceipt[], seasonId: number): LastFiveActual {
  const played = rows.filter(r => r.season_id === seasonId && Number(r.games_played) > 0);
  if (!played.every(r => isDate(r.date)) || new Set(played.map(r => r.date)).size !== played.length) return UNAVAILABLE;
  const stats = Object.keys(ACTUAL_COLUMNS) as ActualStat[];
  const games = [...played].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, LAST_FIVE_GAMES).map(r => ({
    ...Object.fromEntries(stats.map(s => [s, known(r[ACTUAL_COLUMNS[s]])])) as ActualNumbers,
    date: r.date as string, opponent: typeof r.opponent_team_abbrev === "string" && r.opponent_team_abbrev ? r.opponent_team_abbrev : null,
    readOn: readOn(r.date as string, receipts, seasonId) }));
  const totals = Object.fromEntries(stats.map(s => [s, games.some(g => g[s] === null) ? null : games.reduce((sum, g) => sum + g[s]!, 0)])) as ActualNumbers;
  return { kind: "actual_games_read_later", countsTowardTrackRecord: false, status: "available", seasonId, games, totals };
}
