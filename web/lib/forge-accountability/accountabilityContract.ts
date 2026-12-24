/** Shared, browser-safe contract of the public FORGE accountability page: constants, dates and response shapes.
 * The page grades the served ledger only (`forge_served_forecast_ledger`). It is unrelated to the private forge-v2
 * research, to player-forecasts/accountability and to game-predictions/accountability. */
export const ACCOUNTABILITY_API = "/api/v1/forge/accountability";
/** First served date in the ledger. Nothing earlier exists, and nothing earlier is reconstructed. */
export const ACCOUNTABILITY_EPOCH = "2026-10-22";
/** A longer range is added up in the database (accountabilitySeason.server.ts); rows are never paged for a season. */
export const ACCOUNTABILITY_MAX_DAYS = 31;
export const ACCOUNTABILITY_PAGE_SIZE = 100;
/** Below this many graded player-games every headline carries a small-sample label. */
export const ACCOUNTABILITY_SMALL_SAMPLE = 500;
export const ACCOUNTABILITY_FEW_GAMES = 5;
export const ACCOUNTABILITY_CALIBRATION_MIN = 100;
export const ROLLING_DAYS = 7;
/** A 7-day average needs graded games on at least this many of its days. */
export const ROLLING_MIN_DAYS = 2;
/** First save made after FORGE stopped lowering a skater's line for his chance of playing (released 2026-11-12, after that day's save). */
export const IF_HE_PLAYS_FROM = "2026-11-13";
/** The settle job revisits a served date for three days; after that an unsettled row stays without a result. */
export const SETTLE_WINDOW_DAYS = 3;
/** The fewest players a team can list for a game: the skaters and goalies it must dress. */
export const MIN_LISTED = { skater: 18, goalie: 2 } as const;
export const DRIFT_LEAD_DAYS = [6, 3, 1, 0] as const;

export type PlayerClass = "skater" | "goalie";
export type Num = number | null;
/** `no_number`: FORGE saved a row without a number, whether or not the player dressed. `reported_out`: saved with no chance to play, and he
 * hasn't been shown to have dressed. `moved`: the game is no longer on this save's date, or was called off. */
export type RowStatus = "graded" | "sat_out" | "waiting" | "no_result" | "incomplete" | "no_number" | "reported_out" | "moved";
export type BiasLabel = "over" | "under" | "even";

export const STATS = {
  skater: [["goals", "G", "Goals"], ["assists", "A", "Assists"], ["pp_points", "PPP", "Power-play points"], ["shots", "SOG", "Shots on goal"],
    ["hits", "HIT", "Hits"], ["blocks", "BLK", "Blocked shots"]],
  goalie: [["saves", "SV", "Saves"], ["goals_against", "GA", "Goals against"], ["win", "W", "Wins"], ["shutout", "SO", "Shutouts"]],
} as const satisfies Record<PlayerClass, ReadonlyArray<readonly [string, string, string]>>;

export type ErrorSummary = { n: number; mae: Num; rmse: Num; bias: Num; biasLabel: BiasLabel | null; meanProjected: Num; meanActual: Num };
/** Both errors are measured on exactly the same player-games. `closer` is stated only when both rows were saved
 * with the same forecast basis, so skaters never get a winner. */
export type PairedSummary = { n: number; forgeMae: Num; baselineMae: Num; sameTarget: boolean; closer: "forge" | "baseline" | "even" | null };
/** Settlement of the saved FORGE player-games, kept apart from forecast coverage. `noNumberDressed`: of those without a
 * number, how many dressed. `reportedOutPlayed`: of the graded, how many had been reported out. `missingStat`: dressed, with
 * one stat missing from the projection or the result, so not graded. Every row is in exactly one of the others. */
export type OutcomeCounts = { graded: number; satOut: number; waiting: number; noResult: number; incomplete: number; noNumber: number; noNumberDressed: number; reportedOut: number; reportedOutPlayed: number; missingStat: number; moved: number };
export type DailyPoint = { date: string; n: number; mae: Num; bias: Num; rollingMae: Num; rollingBias: Num; /** Days with graded games behind the 7-day figures. */ rollingDays: number };
export type StatError = { key: string; label: string; name: string; n: number; meanProjected: Num; meanActual: Num; mae: Num; bias: Num; biasLabel: BiasLabel | null };
export type CalibrationBin = { bin: number; n: number; projected: number; actual: number; minProjected: number; maxProjected: number };
export type VarianceBin = { from: Num; to: Num; n: number };
/** Forecast coverage: eligible player-games with a FORGE projection, out of all eligible ones. A 0 for a player reported out is not one. It says nothing about results and
 * does not wait for them. Known only when the saved player list is complete for every game date in the range. */
export type Coverage = { state: "known" | "incomplete" | "missing"; eligible: Num; forecast: Num; share: Num; completeDates: number; dates: number;
  /** Listed player-games of players without a position. They count as eligible and not covered. */ positionUnknown: number };
export type Evidence = { scheduledGames: number; recordedGames: number; missingDates: string[]; partialDates: string[];
  /** Player-games saved as both an exact and a re-aimed number. The exact one is graded, whatever the result was. */ twoNumbers: number };

/** While `held`, the page has skaters only and shows `notice`. */
export type GoalieNotice = { held: boolean; notice: string | null };
type Envelope = { success: true; today: string; goalies: GoalieNotice };
/** `asOf`: when the rows behind these numbers were read. */
export type WindowScope = { start: string; end: string; playerClass: PlayerClass; asOf: string };
export type OverviewResponse = Envelope & WindowScope & { view: "overview"; summary: ErrorSummary; paired: PairedSummary; counts: OutcomeCounts; /** Player-games left out of the figures because the player has no position. */ positionUnknown: number; smallSample: boolean;
  coverage: Coverage; evidence: Evidence; daily: DailyPoint[]; stats: StatError[]; calibration: CalibrationBin[]; variance: VarianceBin[]; /** The season range can be offered. */ season: boolean };
/** What the database's season functions return. They don't say how many of those without a number dressed, or which rows miss one stat. */
export type SeasonCounts = Omit<OutcomeCounts, "noNumberDressed" | "missingStat">;
/** All three are known, or all three are null. */
export type SeasonCoverage = Pick<Coverage, "eligible" | "forecast" | "share">;
/** The first tracked date to yesterday. Skaters only. No stat table, projection groups, size of misses or single games: those need a shorter range. */
export type SeasonResponse = Envelope & WindowScope & { view: "season"; summary: ErrorSummary; paired: PairedSummary; counts: SeasonCounts; smallSample: boolean; coverage: SeasonCoverage; evidence: Pick<Evidence, "missingDates">; daily: DailyPoint[] };
export type StatLine = { key: string; label: string; projected: Num; actual: Num };
export type GameRow = { date: string; gameId: number; playerId: number; player: string | null; position: string | null; team: string; opponent: string; home: boolean;
  status: RowStatus; projected: Num; actual: Num; variance: Num; error: Num; baseline: Num; reaimed: boolean; /** Saved with no chance to play. */ reportedOut: boolean; /** Null until it is proven. */ dressed: boolean | null; issuedAt: string | null;
  /** The clock of the job that saved the last-five row beside this one. The FORGE row keeps no save time of its own. */ savedAtInferred: string | null; stats: StatLine[] };
export type GamesResponse = Envelope & WindowScope & { view: "games"; page: number; pages: number; total: number; rows: GameRow[] };
export type TotalRow = { playerId: number; player: string | null; position: string | null; team: string; games: number; projected: Num; actual: Num; variance: Num;
  mae: Num; bias: Num; rmse: Num; matchedGames: number; matchedForgeMae: Num; matchedBaselineMae: Num; satOut: number; unsettled: number; fewGames: boolean };
export type TotalsResponse = Envelope & WindowScope & { view: "totals"; page: number; pages: number; total: number; rows: TotalRow[] };
export type SeasonTotalsResponse = Omit<TotalsResponse, "view"> & { view: "season_totals" };
export type DriftPoint = { leadDays: number; projected: Num; captured: boolean };
export type DriftResponse = Envelope & { view: "drift"; playerId: number; gameId: number; date: string; points: DriftPoint[]; actual: Num; status: RowStatus | null };

export const GAME_SORTS = ["date", "player", "team", "projected", "actual", "variance", "error", "baseline"] as const;
export const TOTAL_SORTS = ["player", "team", "games", "projected", "actual", "variance", "mae", "bias", "rmse", "matchedGames", "matchedForgeMae", "matchedBaselineMae", "satOut"] as const;
export type GameSort = typeof GAME_SORTS[number];
export type TotalSort = typeof TOTAL_SORTS[number];

const DAY_MS = 86400000;
const ET_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** Hockey dates are Eastern dates. */
export const etDate = (instant: Date | string) => ET_DATE.format(typeof instant === "string" ? new Date(instant) : instant);
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS);
export const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T12:00:00Z`))
  && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
/** The last `days` finished Eastern dates, never starting before the ledger does. */
export function recentWindow(today: string, days: number) {
  const end = addDays(today, -1), start = addDays(end, 1 - days);
  return { start: start < ACCOUNTABILITY_EPOCH ? ACCOUNTABILITY_EPOCH : start, end };
}
