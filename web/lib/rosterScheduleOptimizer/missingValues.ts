import { reserveCodeOf, type ReserveCode } from "../rosterScheduleData/bridgeForecastWire";
import { calendarLeadDay, forecastCalendarPolicy } from "../player-forecasts/contributions";
import { gameForecastPointsReader, unprojectedStats } from "./planning";
import { providerListsOut } from "./retention";
import type { GameForecast, PlanEvaluation, PlanningSnapshot } from "./planningTypes";

/** Why one player-game has no counted projected points (TJ #331). It explains an unknown; it never supplies a value.
 * A known value (0 included), a day with no game and a player the provider lists Out are not missing. */
export type MissingCause = "not_in_lineup" | "status_unsettled" | "start_unknown" | "unscored_stat" | "out_of_date" | "too_far_ahead"
  | "team_changed" | "no_projection";
/** `short` fits beside a name; `text` is one full sentence for a tooltip or note. */
export type MissingValue = { cause: MissingCause; short: string; text: string };

const NOT_IN_LINEUP: ReadonlySet<ReserveCode> = new Set<ReserveCode>(["skater:no_lineup_evidence", "skater:ruled_out_at_run", "skater:projected_scratch"]);
const STAT_NAMES: Record<string, string> = { LOSSES_GOALIE: "goalie losses", OTL_GOALIE: "overtime losses", WINS_GOALIE: "goalie wins",
  PENALTY_MINUTES: "penalty minutes", PLUS_MINUS: "plus-minus", SH_GOALS: "shorthanded goals", SH_ASSISTS: "shorthanded assists",
  SH_POINTS: "shorthanded points", GAME_WINNING_GOALS: "game-winning goals", FACEOFFS_WON: "faceoffs won", FACEOFFS_LOST: "faceoffs lost",
  SHUTOUTS_GOALIE: "shutouts", PP_GOALS: "power-play goals", PP_ASSISTS: "power-play assists", PP_POINTS: "power-play points" };
const statName = (key: string) => STAT_NAMES[key] ?? (key.startsWith("YAHOO_STAT_") ? "a stat" : null) ?? key.toLowerCase().replace(/_goalie$/, "").replaceAll("_", " ");
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);

/** "without goalie losses": what a points total leaves out when nothing projects a stat the league scores; null when nothing. */
export function unprojectedStatText(snapshot: Pick<PlanningSnapshot, "rules" | "forecasts">): string | null {
  return unprojectedNames(unprojectedStats(snapshot));
}
export function unprojectedNames(keys: string[]): string | null {
  const names = [...new Set(keys.map(key => key.startsWith("YAHOO_STAT_") ? "a stat your league scores" : statName(key)))];
  return names.length ? `without ${list(names)}` : null;
}

const value = (cause: MissingCause, short: string, text: string): MissingValue => ({ cause, short, text });
const NO_PROJECTION = value("no_projection", "No projection", "No projection for this game.");
const OUT_OF_DATE = value("out_of_date", "Out of date", "The last projection for this game is out of date.");

/** Reads the snapshot the page displays. Null when the points are known or nothing is missing. */
export function missingValueReader(snapshot: PlanningSnapshot): (playerId: string, gameId: string) => MissingValue | null {
  const points = gameForecastPointsReader(snapshot), asOf = Date.parse(snapshot.context.asOf);
  const players = new Map(snapshot.players.map(player => [player.id, player]));
  const forecasts = new Map(snapshot.forecasts.map(row => [`${row.playerId}:${row.gameId}`, row]));
  const policy = snapshot.forecastManifest?.calendarPolicy ?? forecastCalendarPolicy();
  const editions = new Map((snapshot.evidence.forecasts?.editions ?? []).map(edition => [edition.date, edition.state]));
  // A scored stat no projection carries at all is a gap for everyone; a row that lists it blank is a gap for that player.
  const weights = Object.entries(snapshot.rules.scoring.weights).filter(([, weight]) => weight !== 0).map(([key]) => key);
  const carried = new Set(snapshot.forecasts.flatMap(row => weights.filter(key => finite(row.stats[key]))));
  const gapsIn = (forecast: GameForecast) => weights.filter(key => !finite(forecast.stats[key]) && (key in forecast.stats || !carried.has(key)));
  return (playerId, gameId) => {
    const player = players.get(playerId);
    if (!player || snapshot.rules.scoring.mode !== "points" || providerListsOut(player)) return null;
    if (points(playerId, gameId).expected !== null) return null;
    if (!player.teamAbbreviation) return value("team_changed", "Team not known", "Current NHL team not confirmed, so these games can't be counted.");
    const game = snapshot.games.find(row => row.id === gameId && row.teamAbbreviation === player.teamAbbreviation);
    // A game already under way is no longer projected; its lock and result are other surfaces' facts.
    if (!game || game.status !== "scheduled" || game.startsAt && Date.parse(game.startsAt) <= asOf) return null;
    const forecast = forecasts.get(`${playerId}:${gameId}`);
    if (!forecast) {
      if (game.startsAt && calendarLeadDay(game.startsAt, snapshot.context.asOf, policy, game.date) >= policy.calendarDays)
        return value("too_far_ahead", "Too far ahead", "This game is too far ahead to project.");
      return editions.get(game.date) === "unavailable" ? value("out_of_date", "No current forecast", "There is no current forecast for this date.") : NO_PROJECTION;
    }
    if (forecast.expiresAt && Date.parse(forecast.expiresAt) <= asOf || forecast.limitations.some(text => text.startsWith("Forecast source is stale"))) return OUT_OF_DATE;
    if (forecast.limitations.some(text => text.startsWith("Issued forecast context is absent or conflicts")))
      return value("team_changed", "Details changed", "The team or schedule changed after this projection was made.");
    const code = reserveCodeOf(forecast);
    if (code === "goalie:start_unknown" || code === "goalie:start_unknown_team_line") return value("start_unknown", "Start not known", "We don't know who starts this game.");
    if (code && NOT_IN_LINEUP.has(code)) return value("not_in_lineup", "Not in projected lineup", "Not in the team's projected lineup, so points aren't counted.");
    if (code && !code.endsWith("no_forge_line") && code !== "goalie:team_line") return value("status_unsettled", "Status not settled", "Playing status isn't settled for this game, so points aren't counted.");
    const known = weights.some(key => finite(forecast.stats[key])), gaps = gapsIn(forecast);
    if (known && gaps.length) return value("unscored_stat", gaps[0].startsWith("YAHOO_STAT_") ? "Stat not projected" : `No ${statName(gaps[0])}`,
      `We don't project ${list([...new Set(gaps.map(statName))])}${gaps[0].startsWith("YAHOO_STAT_") ? " your league scores" : ", which your league scores"}.`);
    return NO_PROJECTION;
  };
}

/** The active starts whose points a lineup's total leaves out, by player, with their dates and one cause. */
export type UnpricedStart = { playerId: string; dates: string[]; missing: MissingValue };
export function unpricedStarts(evaluation: Pick<PlanEvaluation, "assignments">, read: (playerId: string, gameId: string) => MissingValue | null): UnpricedStart[] {
  const rows = new Map<string, UnpricedStart>();
  for (const row of [...evaluation.assignments].sort((a, b) => a.date.localeCompare(b.date))) {
    const missing = read(row.playerId, row.gameId);
    if (!missing) continue;
    const found = rows.get(row.playerId);
    if (found) found.dates.push(row.date); else rows.set(row.playerId, { playerId: row.playerId, dates: [row.date], missing });
  }
  return [...rows.values()];
}

const PRIORITY: MissingCause[] = ["not_in_lineup", "status_unsettled", "start_unknown", "unscored_stat", "team_changed", "out_of_date", "no_projection", "too_far_ahead"];
/** One cause for a player's remaining games in the range, when any of them has no known points. */
export function playerMissingValue(snapshot: PlanningSnapshot, read: (playerId: string, gameId: string) => MissingValue | null, playerId: string): MissingValue | null {
  const team = snapshot.players.find(player => player.id === playerId)?.teamAbbreviation;
  if (!team) return read(playerId, "");
  const found = snapshot.games.flatMap(game => game.teamAbbreviation === team && game.date >= snapshot.context.startDate
    && game.date <= snapshot.context.endDate ? read(playerId, game.id) ?? [] : []);
  return PRIORITY.flatMap(cause => found.find(item => item.cause === cause) ?? [])[0] ?? null;
}
