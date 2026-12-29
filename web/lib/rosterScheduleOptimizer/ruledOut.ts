import { reserveCodeOf } from "../rosterScheduleData/bridgeForecastWire";
import { detailedParticipationBasisOf } from "../projections/rsoParticipationNotes";
import type { GameForecast, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

/** Does this skater miss this game? (TJ, 2026-12-28; P5-12.) Yes only when his own line for the game says so: his chance to
 * play is a known 0, confirmed by FORGE's roster information or by accepted news. Then he takes no lineup spot and the game
 * is not one of his. Everything else plays or stays unknown: day-to-day, "assumed out" (an injury nobody has confirmed for
 * this game), a true forecast of 0, and every goalie, whose starts have rules of their own. It holds for that game alone:
 * his other games are judged by their own lines. A corrected line changes the answer with the next read. */
export const missesGame = (forecast: GameForecast): boolean =>
  forecast.appearanceProbability === 0 && detailedParticipationBasisOf(forecast) !== "assumed_out";

const NONE: ReadonlyMap<string, GameForecast> = new Map();
const cache = new WeakMap<PlanningSnapshot["forecasts"], ReadonlyMap<string, GameForecast>>();
/** The skater games of a snapshot that nobody plays, keyed `player:game`. The same empty map whenever there are none. */
export function ruledOutGames(snapshot: Pick<PlanningSnapshot, "forecasts" | "players">): ReadonlyMap<string, GameForecast> {
  if (!snapshot.forecasts?.length) return NONE;
  const known = cache.get(snapshot.forecasts);
  if (known) return known;
  const rows = snapshot.forecasts.filter(missesGame);
  const goalies = rows.length ? new Set(snapshot.players.filter(player => player.playerClass === "goalie").map(player => player.id)) : null;
  const skaters = rows.filter(row => !goalies!.has(row.playerId));
  const found = skaters.length ? new Map(skaters.map(row => [`${row.playerId}:${row.gameId}`, row])) : NONE;
  cache.set(snapshot.forecasts, found);
  return found;
}

/** Who says so, in plain words; a zero without a recorded reason names the forecast alone. */
export function ruledOutSource(forecast: GameForecast): string {
  const code = reserveCodeOf(forecast);
  return code === "skater:roster_out" ? "FORGE's roster information"
    : code === "skater:confirmed_out" ? "confirmed lineup news"
      : detailedParticipationBasisOf(forecast) === "confirmed_out" ? "a confirmed report" : "FORGE's forecast";
}
const day = (date: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
/** The reason on screen, with its source and the time of the forecast that carries it. */
export function ruledOutText(forecast: GameForecast, timeZone?: string): string {
  const made = Date.parse(forecast.issuedAt);
  const read = Number.isFinite(made) ? `, forecast of ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(made)}` : "";
  return `Ruled out for this game, so he isn't counted. Source: ${ruledOutSource(forecast)}${read}.`;
}

/** The games in the range he misses, first one first. */
export function gamesMissed(snapshot: Pick<PlanningSnapshot, "forecasts" | "players" | "games">, player: Pick<PlanningPlayer, "id" | "teamAbbreviation">) {
  const out = ruledOutGames(snapshot);
  return !out.size ? [] : snapshot.games.filter(game => game.teamAbbreviation === player.teamAbbreviation && out.has(`${player.id}:${game.id}`))
    .sort((a, b) => a.date.localeCompare(b.date)).map(game => ({ game, forecast: out.get(`${player.id}:${game.id}`)! }));
}
/** A later game stays counted, but the manager should look again: he misses one shortly before it. Null when he doesn't. */
export function availabilityWarning(missed: ReturnType<typeof gamesMissed>, date: string): string | null {
  const last = missed.filter(row => row.game.date < date).at(-1);
  return last && !missed.some(row => row.game.date === date) ? `Ruled out ${day(last.game.date)}. Check his status before this game.` : null;
}
/** One line for a card or a list: which games he misses. */
export function missedSummary(missed: ReturnType<typeof gamesMissed>): string | null {
  return missed.length ? `Ruled out ${missed.map(row => day(row.game.date)).join(", ")}` : null;
}
