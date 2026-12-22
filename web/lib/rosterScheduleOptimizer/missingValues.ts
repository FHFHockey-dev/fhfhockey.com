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

/** What the evidence behind each unsettled row says, and no more (TJ #336): a player missing from a lineup is never called
 * scratched or hurt. `made` is when the projection was made. */
const EVIDENCE: Partial<Record<ReserveCode, [MissingCause, string, (made: string) => string]>> = {
  "skater:no_lineup_evidence": ["not_in_lineup", "Not in the lineup we have", made => `Not listed in the lineup our projections used for this game (${made}), and we have no lineup news for it.`],
  "skater:ruled_out_at_run": ["status_unsettled", "Marked unavailable earlier", made => `Marked unavailable when this projection was made (${made}). We have no news for this game since.`],
  "skater:evidence_unavailable": ["status_unsettled", "Lineup news not read", () => "Lineup news for this game couldn't be read."],
  "skater:projected_scratch": ["status_unsettled", "Unconfirmed: not playing", () => "An unconfirmed report leaves this player out of the lineup for this game."],
  "skater:projected_lineup": ["status_unsettled", "Unconfirmed: playing", () => "An unconfirmed report puts this player in the lineup for this game."],
  "skater:return_reported": ["status_unsettled", "Return reported", () => "A return was reported, but we have no lineup for this game yet."],
  "skater:uncertain": ["status_unsettled", "Status uncertain", () => "Reports for this game don't settle whether this player is in."],
  "skater:disputed": ["status_unsettled", "Reports conflict", () => "Lineup reports for this game conflict."],
  "skater:availability_uncertain": ["status_unsettled", "Status uncertain", made => `Availability was uncertain when this projection was made (${made}).`],
  "skater:availability_unknown": ["status_unsettled", "Status not known", made => `Availability wasn't known when this projection was made (${made}).`],
  "goalie:start_unknown": ["start_unknown", "Start not known", made => `Our projections have no start chance for this goalie in this game (${made}), and we have no starter news for it.`],
  "goalie:start_unknown_team_line": ["start_unknown", "Start not known", made => `Our projections have no start chance for this goalie in this game (${made}), and we have no starter news for it.`],
};
const STAT_NAMES: Record<string, string> = { LOSSES_GOALIE: "goalie losses", OTL_GOALIE: "overtime losses", WINS_GOALIE: "goalie wins",
  PENALTY_MINUTES: "penalty minutes", PLUS_MINUS: "plus-minus", SH_GOALS: "shorthanded goals", SH_ASSISTS: "shorthanded assists",
  SH_POINTS: "shorthanded points", GAME_WINNING_GOALS: "game-winning goals", FACEOFFS_WON: "faceoffs won", FACEOFFS_LOST: "faceoffs lost",
  SHUTOUTS_GOALIE: "shutouts", PP_GOALS: "power-play goals", PP_ASSISTS: "power-play assists", PP_POINTS: "power-play points" };
const statName = (key: string) => STAT_NAMES[key] ?? (key.startsWith("YAHOO_STAT_") ? "a stat" : null) ?? key.toLowerCase().replace(/_goalie$/, "").replaceAll("_", " ");
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);

/** A left-out stat that costs points makes the total look too high (and its goalies too good); one that earns them, too low. */
const offBy = (keys: string[], weights: Record<string, number>) => { const costs = keys.some(key => weights[key] < 0), earns = keys.some(key => weights[key] > 0);
  return `may be too ${costs === earns ? "high or too low" : costs ? "high" : "low"}`; };
const leftOutNames = (keys: string[]) => list([...new Set(keys.map(key => key.startsWith("YAHOO_STAT_") ? "a stat your league scores" : statName(key)))]);
/** "without goalie losses; may be too high": what a points total leaves out when nothing projects a stat the league scores,
 * and which way that leans; null when nothing is left out. */
export function unprojectedNames(keys: string[], weights: Record<string, number>): string | null {
  return keys.length ? `without ${leftOutNames(keys)}; ${offBy(keys, weights)}` : null;
}
export function unprojectedStatText(snapshot: Pick<PlanningSnapshot, "rules" | "forecasts">): string | null {
  return unprojectedNames(unprojectedStats(snapshot), snapshot.rules.scoring.weights);
}
/** The same as one sentence. */
export function unprojectedSentence(snapshot: Pick<PlanningSnapshot, "rules" | "forecasts">): string | null {
  const keys = unprojectedStats(snapshot);
  return keys.length ? `We don't project ${leftOutNames(keys)}, so projected points ${offBy(keys, snapshot.rules.scoring.weights)}.` : null;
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
  const clock = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: snapshot.context.timeZone });
  const madeAt = (issuedAt: string) => Number.isFinite(Date.parse(issuedAt)) ? clock.format(new Date(issuedAt)) : "time not known";
  // Each team's newest charted game, from the players it lists. A player on its extras list has no line or pair either.
  const newestChart = new Map<string, string>();
  for (const { teamAbbreviation: team, deployment } of snapshot.players) if (team && deployment && deployment.asOf > (newestChart.get(team) ?? "")) newestChart.set(team, deployment.asOf);
  const chartDay = (date: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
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
    const chart = code === "skater:no_lineup_evidence" && newestChart.get(player.teamAbbreviation);
    if (chart && player.deployment?.asOf !== chart) return value("not_in_lineup", "Not in latest line chart",
      `No line or pair in the latest line chart we have for ${player.teamAbbreviation} (${chartDay(chart)} game), and no lineup news for this game.`);
    const evidence = code && EVIDENCE[code];
    if (evidence) return value(evidence[0], evidence[1], evidence[2](madeAt(forecast.issuedAt)));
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
