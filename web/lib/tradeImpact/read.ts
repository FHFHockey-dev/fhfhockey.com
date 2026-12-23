import { resolvePlanningContributions } from "lib/player-forecasts/planningContributions";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import { withCurrentPlanningRead } from "lib/rosterScheduleOptimizer/currentPlanningRead";
import { forecastAllows, sanitizeForecastInputs } from "lib/rosterScheduleOptimizer/planning";
import type { GameForecast, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import { planningDay } from "lib/rosterScheduleOptimizer/planningDates";
import type { CatalogPlayer } from "./match";
import type { ImpactSample } from "./types";
import { forecastEdition, type Edition, type WindowGame } from "./window";

/** One zone for every visitor, so the request can't carry theirs. RSO's planning day is New York's. */
export const IMPACT_ZONE = "America/New_York";
export type StartChance = Pick<GameForecast, "confirmedStart" | "startProbability">;
export type ImpactRead = {
  asOf: string; from: string; through: string; edition: Edition;
  catalog: CatalogPlayer[]; teams: string[]; games: WindowGame[]; forecastDates: string[];
  /** The server vouches for every game in the window. Otherwise a date without games may only be missing them. */
  scheduleComplete: boolean;
  /** Admitted projections by player, then date; a stat RSO may not total or compare is null. */
  perGame: Record<string, Record<string, ImpactSample["stats"]>>;
  /** A goalie's start, by player then date, as RSO's counter reads it: confirmed, or a chance that may be unknown. */
  startChance: Record<string, Record<string, StartChance>>;
};

export function seasonIdOf(date: string) {
  const year = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 8 ? 1 : 0);
  return year * 10000 + year + 1;
}

/** RSO's public read, with RSO's own admission rules. The request carries the season, the dates and a one-time random value: no
 * player, roster, league or account. Matching names to players happens afterwards, in this tab. */
export async function readImpactData(from: string, through: string, signal: AbortSignal): Promise<ImpactRead> {
  const asOf = new Date().toISOString(), seasonId = seasonIdOf(from), policy = currentRsoUsePolicy();
  const empty: PlanningSnapshot = { id: "trade-impact", players: [], roster: [], games: [], forecasts: [], lockedAssignments: [], realized: {}, opponent: null, evidence: {},
    context: { provider: "manual", seasonId, leagueId: "manual", teamId: "manual", startDate: from, endDate: through, timeZone: IMPACT_ZONE, asOf },
    rules: { lineupMode: "daily", rosterSlots: {}, acquisitionTiming: "unknown", acquisitionCost: null, periods: [], scoring: { mode: "points", weights: {}, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "unknown" }, unsupported: [] } };
  return withCurrentPlanningRead(empty, { publicContext: true }, policy.revision, signal, (input, data, readError) => {
    if (!data) throw new Error(readError ?? "Projections are unavailable right now.");
    const snapshot = resolvePlanningContributions(sanitizeForecastInputs(input), { consumer: "rso", usePolicy: policy });
    const games = new Map(snapshot.games.map(game => [game.id, game]));
    const perGame: ImpactRead["perGame"] = {}, startChance: ImpactRead["startChance"] = {};
    const goalies = new Set(snapshot.players.filter(player => player.playerClass === "goalie").map(player => player.id));
    for (const row of snapshot.forecasts) {
      const game = games.get(row.gameId);
      if (!game) continue;
      (perGame[row.playerId] ??= {})[game.date] = Object.fromEntries(Object.entries(row.stats)
        .map(([key, value]) => [key, forecastAllows(row, key, "totals") && forecastAllows(row, key, "comparison") ? value : null]));
      if (goalies.has(row.playerId)) (startChance[row.playerId] ??= {})[game.date] = { confirmedStart: row.confirmedStart, startProbability: row.startProbability };
    }
    // The edition is read from every projection returned, before any is set aside, so a mixed answer can't hide.
    const edition = forecastEdition(data.forecasts.flatMap(({ gameId, issuedAt, modelVersion, revisionId }) => {
      const game = games.get(gameId);
      return game ? [{ date: game.date, issuedAt, modelVersion, revisionId }] : [];
    }));
    return { asOf: input.context.asOf, from, through, edition, perGame, startChance,
      catalog: data.players.map(player => ({ id: player.id, name: player.name, team: player.teamAbbreviation, positions: player.eligiblePositions, playerClass: player.playerClass })),
      teams: [...new Set(data.games.map(game => game.teamAbbreviation))].sort(),
      games: data.games.map(game => ({ date: game.date, team: game.teamAbbreviation, startsAt: game.startsAt, status: game.status })),
      scheduleComplete: data.evidence?.schedule?.completeness === "complete",
      forecastDates: [...new Set(data.forecasts.flatMap(row => games.get(row.gameId)?.date ?? []))].sort() };
  });
}

/** The first date a comparison can start on: RSO's planning day. */
export const firstDate = (now = new Date()) => planningDay(now.toISOString());
