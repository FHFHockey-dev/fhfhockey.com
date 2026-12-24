import type { LedgerForecastBasis } from "lib/player-forecasts/servedForecastLedger";
import { ACCOUNTABILITY_CALIBRATION_MIN, ACCOUNTABILITY_FEW_GAMES, addDays, daysBetween, DRIFT_LEAD_DAYS, etDate, MIN_LISTED, ROLLING_DAYS, ROLLING_MIN_DAYS, SETTLE_WINDOW_DAYS, STATS,
  type BiasLabel, type CalibrationBin, type Coverage, type DailyPoint, type DriftPoint, type ErrorSummary, type Evidence, type GameRow, type Num, type OutcomeCounts,
  type PairedSummary, type PlayerClass, type RowStatus, type StatError, type TotalRow, type VarianceBin } from "./accountabilityContract";

/** Every number on the FORGE accountability page. Pure: no reads, no clock.
 * Projected minus actual throughout, so a positive bias means FORGE projected too much. */
export type AccountabilitySource = "bridge_exact" | "bridge_reaimed" | "naive_last5";
export type LedgerFact = { servedDate: string; gameId: number; playerId: number; playerClass: PlayerClass; teamId: number; opponentId: number; home: boolean;
  scheduledAt: string; source: AccountabilitySource; projected: Num; actual: Num; expected: Record<string, Num>; observed: Record<string, Num>;
  dressed: boolean | null; settled: boolean; /** FORGE saved it with no chance to play: he was reported out. */ reportedOut: boolean; basis: LedgerForecastBasis; issuedAt: string | null };
export type UniverseFact = { servedDate: string; gameId: number; playerId: number; playerClass: PlayerClass; teamId: number };
export type ScheduleFact = { gameId: number; date: string; homeTeamId: number; awayTeamId: number };
/** The date each game is on now, by game id; null when it was called off. A game missing from it is taken as played on its saved date. */
export type GameDates = ReadonlyMap<number, string | null>;
export type PlayerFact = { name: string | null; position: string | null };
export type Shown = LedgerFact & { status: RowStatus; baseline: Num; baselineBasis: LedgerForecastBasis | null; savedAtInferred: string | null; twoNumbers: boolean };

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const round = (value: Num, places = 4): Num => value === null ? null : Math.round((value + Number.EPSILON) * 10 ** places) / 10 ** places + 0;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: number[]): Num => values.length ? sum(values) / values.length : null;
const keyOf = (row: { servedDate: string; gameId: number; playerId: number }) => `${row.servedDate}:${row.gameId}:${row.playerId}`;

/** The game was moved or called off after this save: it is graded only on the date it was played, from that day's save. */
export const isMoved = (row: { gameId: number; servedDate: string }, gameDates: GameDates) => gameDates.has(row.gameId) && gameDates.get(row.gameId) !== row.servedDate;
/** Players without a position are left out of the figures. */
export const positionKnown = (position: string | null | undefined, playerClass: PlayerClass) => playerClass === "goalie" ? position === "G" : !!position && position !== "G";

/** The saved chance to play comes first, because a player reported out can have empty points. If he dressed anyway, his 0 is graded. A row
 * without a FORGE number is never graded, covered or counted as projected, whoever dressed. After that `dressed` decides, never the
 * presence of a result: since scoring v2 a proven sit-out is stored as 0 points on a FORGE row. */
export function rowStatus(row: Pick<LedgerFact, "servedDate" | "settled" | "dressed" | "projected" | "actual" | "reportedOut">, today: string): RowStatus {
  if (row.reportedOut && !(row.settled && row.dressed === true)) return "reported_out";
  if (!finite(row.projected)) return "no_number";
  if (!row.settled || row.dressed === null) return daysBetween(row.servedDate, today) <= SETTLE_WINDOW_DAYS ? "waiting" : "no_result";
  if (!row.dressed) return "sat_out";
  return finite(row.actual) ? "graded" : "incomplete";
}

/** One FORGE row per player-game, on its own game day, beside its last-five baseline. A same-day rerun can leave both an
 * exact and a re-aimed number; exact is the one built for that game, so it is always the one graded, never by result. */
export function shownRows(facts: LedgerFact[], today: string, gameDates: GameDates = new Map()): Shown[] {
  const forge = new Map<string, LedgerFact>(), baseline = new Map<string, LedgerFact>(), twice = new Set<string>();
  for (const row of facts) {
    if (row.servedDate !== etDate(row.scheduledAt)) continue;
    if (row.source === "naive_last5") baseline.set(keyOf(row), row);
    else {
      const other = forge.get(keyOf(row));
      if (other && finite(other.projected) && finite(row.projected)) twice.add(keyOf(row));
      const rank = (item: LedgerFact) => (finite(item.projected) ? 2 : 0) + (item.source === "bridge_exact" ? 1 : 0);
      if (!other || rank(row) > rank(other)) forge.set(keyOf(row), row);
    }
  }
  const rows = [...forge.entries()].map(([key, row]): Shown => {
    const match = baseline.get(key);
    // Two rows that disagree about the result cannot be compared.
    const conflict = match && finite(match.actual) && finite(row.actual) && match.actual !== row.actual;
    return { ...row, status: isMoved(row, gameDates) ? "moved" : rowStatus(row, today), baseline: match && !conflict ? match.projected : null, baselineBasis: match && !conflict ? match.basis : null,
      savedAtInferred: match?.issuedAt ?? null, twoNumbers: twice.has(key) };
  });
  // Nobody plays twice in a day. A player traded between two saves has a row for each team: keep the game he dressed for, else the later game id.
  const once = new Map<string, Shown>(), rank = (row: Shown) => (row.settled && row.dressed === true ? 1 : 0);
  for (const row of rows) {
    const key = `${row.servedDate}:${row.playerId}`, other = once.get(key);
    if (row.status !== "moved" && (!other || rank(row) > rank(other) || (rank(row) === rank(other) && row.gameId > other.gameId))) once.set(key, row);
  }
  return rows.filter(row => row.status === "moved" || once.get(`${row.servedDate}:${row.playerId}`) === row);
}

/** Rows that hold a FORGE projection for a game on their own date. Decided without any result. */
const numbered = (rows: Shown[]) => rows.filter(row => finite(row.projected) && !row.reportedOut && row.status !== "moved");
export const graded = <T extends { status: RowStatus }>(rows: T[]) => rows.filter(row => row.status === "graded");
/** Judged on the printed figure: a lean that prints as less than 0.05 is not called over or under. */
export const biasLabel = (bias: Num): BiasLabel | null => bias === null ? null : Math.round(Math.abs(bias) * 100) < 5 ? "even" : bias > 0 ? "over" : "under";

function summarize(pairs: Array<[number, number]>): ErrorSummary {
  const errors = pairs.map(([projected, actual]) => projected - actual), bias = mean(errors), square = mean(errors.map(error => error ** 2));
  return { n: pairs.length, mae: round(mean(errors.map(Math.abs))), rmse: round(square === null ? null : Math.sqrt(square)), bias: round(bias), biasLabel: biasLabel(round(bias)),
    meanProjected: round(mean(pairs.map(([projected]) => projected))), meanActual: round(mean(pairs.map(([, actual]) => actual))) };
}
const points = (rows: Shown[]) => graded(rows).map(row => [row.projected!, row.actual!] as [number, number]);
export const errorSummary = (rows: Shown[]) => summarize(points(rows));

/** FORGE and the last-five average on the same player-games; games without a baseline leave both sides. */
export function pairedSummary(rows: Shown[]): PairedSummary {
  const both = graded(rows).filter(row => finite(row.baseline));
  const forge = mean(both.map(row => Math.abs(row.projected! - row.actual!))), baseline = mean(both.map(row => Math.abs(row.baseline! - row.actual!)));
  const sameTarget = both.length > 0 && both.every(row => row.basis === row.baselineBasis), difference = forge === null || baseline === null ? null : baseline - forge;
  return { n: both.length, forgeMae: round(forge), baselineMae: round(baseline), sameTarget,
    closer: difference === null || !sameTarget ? null : Math.abs(difference) < 0.005 ? "even" : difference > 0 ? "forge" : "baseline" };
}

export function outcomeCounts(rows: Shown[]): OutcomeCounts {
  const count = (status: RowStatus) => rows.filter(row => row.status === status).length;
  return { graded: count("graded"), satOut: count("sat_out"), waiting: count("waiting"), noResult: count("no_result"),
    incomplete: count("incomplete"), noNumber: count("no_number"), noNumberDressed: rows.filter(row => row.status === "no_number" && row.settled && row.dressed === true).length, reportedOut: count("reported_out"), reportedOutPlayed: graded(rows).filter(row => row.reportedOut).length,
    missingStat: rows.filter(row => row.settled && row.dressed === true && (row.status === "incomplete" || (row.status === "no_number" && Object.values(row.expected).some(finite)))).length, moved: count("moved") };
}

/** One point per date with FORGE rows, and an empty one per date that was not saved, which breaks the line. The 7-day figures pool every
 * graded game of the seven calendar days ending that day (not a mean of daily means). They start once the range holds seven days, and
 * need graded games on that day and on at least ROLLING_MIN_DAYS of the seven. */
export function dailyTrend(rows: Shown[], start: string, missingDates: string[] = []): DailyPoint[] {
  const byDate = new Map<string, Array<[number, number]>>(missingDates.map(date => [date, []]));
  for (const row of rows) {
    if (row.status === "moved") continue;
    const day = byDate.get(row.servedDate) ?? [];
    day.push(...points([row]));
    byDate.set(row.servedDate, day);
  }
  return [...byDate.keys()].sort().map(date => {
    const day = summarize(byDate.get(date)!), full = daysBetween(start, date) >= ROLLING_DAYS - 1;
    const days = full && day.n ? Array.from({ length: ROLLING_DAYS }, (_, index) => byDate.get(addDays(date, -index)) ?? []).filter(list => list.length) : [];
    const pool = days.length >= ROLLING_MIN_DAYS ? summarize(days.flat()) : null;
    return { date, n: day.n, mae: day.mae, bias: day.bias, rollingMae: pool?.mae ?? null, rollingBias: pool?.bias ?? null, rollingDays: pool ? days.length : 0 };
  });
}

export function statErrors(rows: Shown[], playerClass: PlayerClass): StatError[] {
  // The headline's own games, so the two can't describe different ones.
  const games = graded(rows);
  return STATS[playerClass].map(([key, label, name]) => {
    const known = games.flatMap(row => finite(row.expected[key]) && finite(row.observed[key]) ? [[row.expected[key], row.observed[key]] as [number, number]] : []);
    const { n, meanProjected, meanActual, mae, bias } = summarize(known);
    // Per-stat values are small: over/under is judged against 5% of the average result, not 0.05 of a stat.
    const flat = bias !== null && Math.abs(bias) < 0.05 * Math.max(meanActual ?? 0, 0.01);
    return { key, label, name, n, meanProjected, meanActual, mae, bias, biasLabel: bias === null ? null : flat ? "even" : bias > 0 ? "over" : "under" };
  });
}

/** Ten equal groups ordered by projection only. Equal projections stay in one group, so a group can be missing. */
export function calibrationBins(rows: Shown[]): CalibrationBin[] {
  const ranked = points(rows).sort((a, b) => a[0] - b[0]);
  if (ranked.length < ACCOUNTABILITY_CALIBRATION_MIN) return [];
  const bins = new Map<number, Array<[number, number]>>();
  for (let from = 0; from < ranked.length;) {
    let to = from + 1;
    while (to < ranked.length && ranked[to][0] === ranked[from][0]) to++;
    const bin = Math.min(10, Math.floor((from + to) / 2 / ranked.length * 10) + 1);
    bins.set(bin, [...(bins.get(bin) ?? []), ...ranked.slice(from, to)]);
    from = to;
  }
  return [...bins].map(([bin, list]) => ({ bin, n: list.length, projected: round(mean(list.map(([p]) => p)))!, actual: round(mean(list.map(([, a]) => a)))!,
    minProjected: list[0][0], maxProjected: list.at(-1)![0] }));
}

/** Projected minus actual in equal steps centred on 0; the first and last groups are open-ended. */
export function varianceBins(rows: Shown[], playerClass: PlayerClass): VarianceBin[] {
  const width = playerClass === "skater" ? 1 : 2, reach = 8, counts = Array.from({ length: reach * 2 + 1 }, () => 0);
  const errors = points(rows).map(([projected, actual]) => projected - actual);
  for (const error of errors) counts[Math.max(-reach, Math.min(reach, Math.floor(error / width + 0.5))) + reach]++;
  return errors.length ? counts.map((n, index) => ({ n, from: index ? (index - reach - 0.5) * width : null, to: index === reach * 2 ? null : (index - reach + 0.5) * width })) : [];
}

/** Is the saved player list complete for one date? Decided without any result:
 *  1. the schedule has games that date, and the list has every one of them, and every listed player's
 *     game and team are on that schedule;
 *  2. both teams of each game list at least the number of players a team must dress, counting only
 *     players with a position;
 *  3. every player-game that has a saved forecast or last-five number is on the list. */
function listState(date: string, universe: UniverseFact[], saved: LedgerFact[], schedule: ScheduleFact[], playerClass: PlayerClass, unknown: ReadonlySet<number>): Coverage["state"] {
  const members = universe.filter(row => row.servedDate === date), games = schedule.filter(game => game.date === date);
  if (!members.length) return "missing";
  const listed = new Set(members.map(keyOf)), size = (gameId: number, teamId: number) => new Set(members.filter(row => row.gameId === gameId && row.teamId === teamId && !unknown.has(row.playerId)).map(row => row.playerId)).size;
  const full = games.length > 0 && games.every(game => [game.homeTeamId, game.awayTeamId].every(team => size(game.gameId, team) >= MIN_LISTED[playerClass]));
  const onSchedule = new Set(games.flatMap(game => [game.homeTeamId, game.awayTeamId].map(team => `${game.gameId}:${team}`)));
  return full && members.every(row => onSchedule.has(`${row.gameId}:${row.teamId}`)) && saved.every(row => row.servedDate !== date || listed.has(keyOf(row))) ? "known" : "incomplete";
}
/** `saved` is every ledger row of the range. The ledger can show that a list is short; it can never stand in for one. Leave moved games out
 * of `universe` and `saved`: they belong to the date they were played. Only a row with a number is covered. `unknown` are the players
 * without a position: they are in `universe` and `saved`, not in `rows`, and count as eligible and not covered. */
export function coverageOf(universe: UniverseFact[], rows: Shown[], saved: LedgerFact[], schedule: ScheduleFact[], playerClass: PlayerClass, unknown: ReadonlySet<number> = new Set()): Coverage {
  const dates = [...new Set([...schedule.map(game => game.date), ...saved.map(row => row.servedDate), ...universe.map(row => row.servedDate)])];
  const who = (row: UniverseFact) => `${row.servedDate}:${row.playerId}`, states = dates.map(date => listState(date, universe, saved, schedule, playerClass, unknown));
  const base = { completeDates: states.filter(state => state === "known").length, dates: dates.length, positionUnknown: new Set(universe.filter(row => unknown.has(row.playerId)).map(who)).size };
  if (!dates.length || states.includes("missing")) return { state: "missing", eligible: null, forecast: null, share: null, ...base };
  if (states.includes("incomplete")) return { state: "incomplete", eligible: null, forecast: null, share: null, ...base };
  // A player traded between two saves is on both teams' lists: one player, one game that day.
  const shown = new Set(numbered(rows).map(keyOf));
  const eligible = new Set(universe.map(who)).size, forecast = new Set(universe.filter(row => shown.has(keyOf(row))).map(who)).size;
  return { state: "known", eligible, forecast, share: round(forecast / eligible), ...base };
}

/** Finished game dates with no FORGE number at all, or with numbers for only some games, are named, never filled in. */
export function evidenceOf(schedule: ScheduleFact[], rows: Shown[], today: string): Evidence {
  const past = schedule.filter(game => game.date < today), saved = numbered(rows), recorded = new Set(saved.map(row => row.gameId)), dates = new Set(saved.map(row => row.servedDate));
  return { scheduledGames: past.length, recordedGames: past.filter(game => recorded.has(game.gameId)).length,
    missingDates: [...new Set(past.map(game => game.date))].filter(date => !dates.has(date)).sort(),
    partialDates: [...new Set(past.filter(game => dates.has(game.date) && !recorded.has(game.gameId)).map(game => game.date))].sort(),
    twoNumbers: saved.filter(row => row.twoNumbers).length };
}

type Names = { team: (id: number) => string; player: (id: number) => PlayerFact };
export function gameRow(row: Shown, names: Names): GameRow {
  const { name, position } = names.player(row.playerId), scored = row.status === "graded", variance = scored ? row.projected! - row.actual! : null;
  // A stored 0 for a player who sat out is a scoring convention, not a result: show no actual.
  const result = row.settled && row.dressed === true && row.status !== "moved";
  return { date: row.servedDate, gameId: row.gameId, playerId: row.playerId, player: name, position, team: names.team(row.teamId), opponent: names.team(row.opponentId),
    home: row.home, status: row.status, projected: row.projected, actual: result ? row.actual : null, variance: round(variance), error: round(variance === null ? null : Math.abs(variance)),
    baseline: row.baseline, reaimed: row.source === "bridge_reaimed", reportedOut: row.reportedOut, dressed: row.settled ? row.dressed : null, issuedAt: row.issuedAt, savedAtInferred: row.savedAtInferred,
    stats: STATS[row.playerClass].map(([key, label]) => ({ key, label, projected: row.expected[key] ?? null, actual: result ? row.observed[key] ?? null : null })) };
}

export function totalRows(rows: Shown[], names: Names): TotalRow[] {
  const groups = new Map<number, Shown[]>();
  for (const row of rows) { if (row.status === "moved") continue; const list = groups.get(row.playerId); if (list) list.push(row); else groups.set(row.playerId, [row]); }
  return [...groups].map(([playerId, list]) => {
    const { name, position } = names.player(playerId), summary = errorSummary(list), pairs = points(list), paired = pairedSummary(list), counts = outcomeCounts(list);
    const teams = [...new Set([...list].sort((a, b) => a.servedDate.localeCompare(b.servedDate)).map(row => names.team(row.teamId)))];
    const projected = pairs.length ? sum(pairs.map(([p]) => p)) : null, actual = pairs.length ? sum(pairs.map(([, a]) => a)) : null;
    return { playerId, player: name, position, team: teams.join("/"), games: summary.n, projected: round(projected), actual: round(actual),
      variance: round(projected === null || actual === null ? null : projected - actual), mae: summary.mae, bias: summary.bias, rmse: summary.rmse,
      matchedGames: paired.n, matchedForgeMae: paired.forgeMae, matchedBaselineMae: paired.baselineMae, satOut: counts.satOut, unsettled: counts.waiting + counts.noResult + counts.incomplete,
      fewGames: summary.n > 0 && summary.n < ACCOUNTABILITY_FEW_GAMES };
  });
}

/** Checkpoints that were really recorded for one player-game on `date`. Anything else is "not captured", never estimated. A save made
 * while the game was set for another date is not one of its checkpoints. */
export function driftPoints(facts: LedgerFact[], date: string): DriftPoint[] {
  const forge = facts.filter(row => row.source !== "naive_last5" && etDate(row.scheduledAt) === date);
  return DRIFT_LEAD_DAYS.map(leadDays => {
    const at = forge.filter(row => daysBetween(row.servedDate, date) === leadDays && finite(row.projected));
    const row = at.find(candidate => candidate.source === "bridge_exact") ?? at[0];
    return { leadDays, projected: row?.projected ?? null, captured: finite(row?.projected) };
  });
}

/** Unknown values sort last in both directions; ties keep a stable, documented order. */
export function sortRows<T extends Record<string, any>>(rows: T[], key: string, direction: "asc" | "desc", tie: (a: T, b: T) => number): T[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (x === null || y === null) return x === y ? tie(a, b) : x === null ? 1 : -1;
    return (typeof x === "string" ? x.localeCompare(y) : x - y) * sign || tie(a, b);
  });
}

/** Neighbouring recorded checkpoints, for drawing. A missing checkpoint breaks the line: nothing is joined across it. */
export function driftSegments(points: DriftPoint[]): Array<[DriftPoint, DriftPoint]> {
  return points.slice(1).flatMap((point, index) => point.captured && points[index].captured ? [[points[index], point] as [DriftPoint, DriftPoint]] : []);
}
