import { DAYS, EXTENDED_DAY_ABBREVIATION, TeamDataWithTotals, WeekData } from "lib/NHL/types";
import { calcTotalOffNights, getTotalGamePlayed, isRegularScheduleGame } from "./helper";
import { convertTeamRowToWinOddsList, GAME_GRID_WIN_ODDS } from "./calcWinOdds";
import calcWeekScore, { calculateSlateCrowding, calculateMatchupBonus, calculateQuietNightBonus, WEEK_SCORE_VERSION } from "./calcWeekScore";

/** Keep missing standings separate from genuine zero points percentages. */
export function getOpponentPointPct(
  opponents: { teamId: number }[],
  pointPctByTeamId: Record<number, number>
) {
  const values = opponents.map(({ teamId }) => pointPctByTeamId[teamId])
    .filter((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  return {
    value: values.length > 0 && values.length === opponents.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length : null,
    coverage: { known: values.length, expected: opponents.length }
  };
}

/** The OPP baseline is a mean of complete observed rows, not zero-filled rows. */
export function getFourWeekAverages(teams: TeamDataWithTotals[]) {
  const completeTeams = teams.filter((team) => !team.totals.scheduleCoverage ||
    team.totals.scheduleCoverage.known === team.totals.scheduleCoverage.expected);
  const opponentValues = completeTeams.map((team) => team.avgOpponentPointPct)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1);
  return {
    gamesPlayed: completeTeams.length ? completeTeams.reduce((sum, team) => sum + team.totals.gamesPlayed, 0) / completeTeams.length : null,
    offNights: completeTeams.length ? completeTeams.reduce((sum, team) => sum + team.totals.offNights, 0) / completeTeams.length : null,
    avgOpponentPointPct: opponentValues.length
      ? opponentValues.reduce((sum, value) => sum + value, 0) / opponentValues.length : null,
    score: completeTeams.length ? 0 : null
  };
}

export function getFourWeekScore(team: TeamDataWithTotals, averages: ReturnType<typeof getFourWeekAverages>) {
  if (averages.gamesPlayed == null || averages.offNights == null ||
      (team.totals.scheduleCoverage && team.totals.scheduleCoverage.known < team.totals.scheduleCoverage.expected)) return null;
  const opponentContribution = team.avgOpponentPointPct != null && Number.isFinite(team.avgOpponentPointPct) && averages.avgOpponentPointPct != null
    ? averages.avgOpponentPointPct - team.avgOpponentPointPct : 0;
  return team.totals.gamesPlayed - averages.gamesPlayed +
    team.totals.offNights - averages.offNights + opponentContribution;
}

/** Repeated opponents count once per included regular-season game. */
export function getSelectedOpponentIds(
  row: WeekData & { teamId: number },
  excludedDays: readonly EXTENDED_DAY_ABBREVIATION[] = [],
  days: readonly EXTENDED_DAY_ABBREVIATION[] = DAYS
) {
  return days.flatMap((day) => {
    const game = row[day];
    if (excludedDays.includes(day) || !isRegularScheduleGame(game)) return [];
    return [game.homeTeam.id === row.teamId ? game.awayTeam.id : game.homeTeam.id];
  });
}

/** Every score input uses the same visible horizon and included-day selection. */
export function getTeamScheduleSummary(
  row: WeekData & { teamId: number },
  regularGamesPerDay: number[],
  excludedDays: readonly EXTENDED_DAY_ABBREVIATION[] = [],
  days: readonly EXTENDED_DAY_ABBREVIATION[] = DAYS,
  coveredDays?: readonly boolean[]
) {
  const totalGamesPlayed = getTotalGamePlayed(row, excludedDays, days);
  const totalOffNights = calcTotalOffNights(row, regularGamesPerDay, excludedDays, days);
  const winOdds = convertTeamRowToWinOddsList({ ...row, weekNumber: 1 }, excludedDays, days);
  const totalLeagueGames = days.reduce((sum, day, i) =>
    sum + (excludedDays.includes(day) ? 0 : regularGamesPerDay[i] ?? 0), 0);
  const scheduleComplete = days.every((day, i) => excludedDays.includes(day) || coveredDays?.[i] === true);
  const quietNightInputsCoherent = days.every((day, i) => excludedDays.includes(day) ||
    (Number.isInteger(regularGamesPerDay[i]) && regularGamesPerDay[i] >= 0 && regularGamesPerDay[i] <= 16));
  const slateCounts = days.flatMap((day, i) =>
    excludedDays.includes(day) || !isRegularScheduleGame(row[day]) ? [] :
      [coveredDays?.[i] ? regularGamesPerDay[i] : null]);
  const crowding = calculateSlateCrowding(slateCounts, totalGamesPlayed, scheduleComplete);
  const quietNightBonus = calculateQuietNightBonus(slateCounts, totalGamesPlayed, totalOffNights, totalLeagueGames, scheduleComplete && quietNightInputsCoherent);

  return {
    totalGamesPlayed,
    totalOffNights,
    weekScore: calcWeekScore(winOdds, totalOffNights, totalLeagueGames, totalGamesPlayed, slateCounts, scheduleComplete, quietNightInputsCoherent),
    crowding,
    quietNightBonus,
    scoreDecomposition: {
      version: WEEK_SCORE_VERSION,
      games: 6 * (totalGamesPlayed - totalLeagueGames / 16),
      offNights: 4 * totalOffNights,
      matchup: calculateMatchupBonus(winOdds, totalGamesPlayed),
      /** Decision 64: odds and their matchup nudge are withheld. */
      matchupStatus: GAME_GRID_WIN_ODDS.status,
      crowding: crowding.adjustment,
      quietNights: quietNightBonus.adjustment
    }
  };
}

export const GRID_SCORE_VERSION = "schedule-v5-b-r1";
const UNRANKED = -100; // Existing grid sentinel. Never a displayed score or a rank.

/** Formula B takes only the league schedule. One integer ratio preserves exact ties and decimal boundaries. */
function gridScore(league: number, nights: number[], coverage: "complete" | "empty" | "unavailable") {
  const gamesPlayed = nights.length;
  const offNights = nights.filter(s => s <= 8).length;
  const status = coverage !== "complete" ? coverage : gamesPlayed ? "available" : "idle";
  const games = 6 * (gamesPlayed - league / 16);
  const off = 5 * offNights / (gamesPlayed + 1);
  const densitySum = nights.reduce((total, s) => total + 225 - (s - 1) ** 2, 0);
  const denominator = 225 * gamesPlayed * (gamesPlayed + 1);
  const quiet = gamesPlayed ? 5 * densitySum / denominator : 0;
  // V is a multiple of 1/8. Scale all three contributions by the same integer before division.
  const units = 8 * denominator;
  const numerator = games * units + 40 * (offNights * 225 * gamesPlayed + densitySum);
  // With no games the density term vanishes. Keep V, even though an idle row gets no public rank.
  const value = status === "available" ? numerator / units : status === "idle" ? games : null;
  const cents = units ? Math.floor((Math.abs(numerator) * 200 + units) / (2 * units)) : 0;
  const display = status === "unavailable" ? "?" : status !== "available" ? "–"
    : (numerator < 0 && cents ? "-" : "") + (cents / 100).toFixed(2);
  return { version: GRID_SCORE_VERSION, status, value, display, games, off, quiet, nights, league, offNights };
}

export type GridScore = ReturnType<typeof gridScore>;

/** Keep the old shared reader for Pickup, Four Week and the planner. Only the selected Grid adopts B. */
export function getGridScheduleSummary(
  row: WeekData & { teamId: number }, counts: number[], excluded: readonly EXTENDED_DAY_ABBREVIATION[],
  days: readonly EXTENDED_DAY_ABBREVIATION[], covered: readonly boolean[]
) {
  const pickup = getTeamScheduleSummary(row, counts, excluded, days, covered);
  const selected = days.flatMap((day, i) => excluded.includes(day) ? [] : [i]);
  const nights = selected.filter(i => isRegularScheduleGame(row[days[i]])).map(i => counts[i]);
  const complete = selected.every(i => covered[i] === true && Number.isInteger(counts[i]) &&
    counts[i] >= 0 && counts[i] <= 16) && nights.every(s => s > 0);
  const league = selected.reduce((sum, i) => sum + counts[i], 0);
  const score = gridScore(league, nights, !selected.length ? "empty" : complete ? "complete" : "unavailable");
  return { totalGamesPlayed: pickup.totalGamesPlayed, totalOffNights: pickup.totalOffNights,
    pickupWeekScore: pickup.weekScore, weekScore: score.status === "available" ? score.value! : UNRANKED,
    gridScore: score };
}

/** An equal comparison always falls through to the same full-name order, regardless of direction. */
export function compareWeekScores(a: number, b: number, ascending: boolean) {
  if (a === UNRANKED || b === UNRANKED) return Number(a === UNRANKED) - Number(b === UNRANKED);
  return ascending ? a - b : b - a;
}

export function rankWeekScores(rows: readonly { teamId: number; weekScore: number }[]) {
  const active = rows.filter(row => row.weekScore !== UNRANKED);
  return new Map(active.map(row => [row.teamId, 1 + active.filter(other => other.weekScore > row.weekScore).length]));
}
