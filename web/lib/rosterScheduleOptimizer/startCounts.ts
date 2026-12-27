import { goalieStartBounds, type GoalieChoice } from "./startBounds";
import type { GameForecast, PlanEvaluation, PlanningGame, PlanningPlayer } from "./planningTypes";

/** A lineup's future starts (TJ #342). A skater's lined-up game is one whole active game. A goalie's counts by his FORGE
 * start chance: three games at 10% are 0.3 projected starts, one at 95% is 0.95, a confirmed start is 1. These are
 * projected opportunities; appearances already credited are `goalie.credited`, and a projection never adds to them.
 * The chances are FORGE's as issued: they have no independent calibration yet, and nothing here corrects them. */
export type StartCounts = { skaterGames: number; goalieStarts: number;
  /** The part of `goalieStarts` that is confirmed; the rest is predicted. */
  confirmedStarts: number;
  /** Lined-up goalie games whose chance is unknown (`playerId:gameId`, sorted): in neither figure, never 0 or 1. */
  unknown: string[] };
/** The evaluator attaches its counts; the planning types file belongs to the forecast producer's closure and stays as it is. */
export type WithStartCounts = { starts?: StartCounts;
  /** Each window's goalies, for the bounds while a chance is unknown (startBounds.ts). */ goalieChoices?: GoalieChoice[];
  /** Each lined-up goalie game's counted chance (`playerId:gameId`); an unknown one is absent. */
  goalieGames?: Record<string, number> };
/** Differences in starts at or below this are a tie; anything larger, however far under one start, is a real difference. */
export const START_TOLERANCE = 1e-9;
/** A lined-up goalie counts as a planned start when he is confirmed or the likelier starter (above even odds) for that team-game. */
export const PLANNED_START_PROBABILITY = 0.5;
/** One team-game has one starter, so its chances can't add up to more than this. */
export const START_MASS_TOLERANCE = 1e-9;

type StartPlay = { player: Pick<PlanningPlayer, "id" | "playerClass" | "teamAbbreviation">; game: Pick<PlanningGame, "id">; forecast: Pick<GameForecast, "confirmedStart" | "startProbability"> | null;
  /** A teammate is the game's one confirmed starter (`settledStarts`), so this goalie's start is a known 0. */ settled?: boolean };
const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const teamGame = (play: StartPlay) => `${play.game.id}:${play.player.teamAbbreviation}`;
type Chance = Pick<GameForecast, "confirmedStart" | "startProbability"> | null | undefined;
/** A goalie's predicted start chance for one game, or null when unknown. Planning reads it only here, so another source can
 * replace it in one place. It is FORGE's number as issued, with no correction (TJ: no goalie-source change before the Feb 2 test):
 * on 297 team-games from Nov 23 to Dec 14, 2026, goalies given 80-100% averaged 92% and started 70%; those given 0-20%
 * averaged 5% and started 19%. A prediction is never worded as certain. */
export const predictedStartChance = (forecast: Chance): number | null => {
  const chance = forecast?.startProbability;
  return finite(chance) && chance >= 0 && chance <= 1 ? chance : null;
};
/** 1 for a confirmed start, else the predicted chance. */
export const startChance = (forecast: Chance): number | null => forecast?.confirmedStart ? 1 : predictedStartChance(forecast);
/** One goalie game's start chance, or null when unknown. A goalie whose teammate is confirmed for the game doesn't start it. */
export function startChances<P extends StartPlay>(plays: Iterable<P>): (play: P) => number | null {
  const confirmed = new Map<string, string>();
  for (const play of plays) if (play.player.playerClass === "goalie" && play.forecast?.confirmedStart) confirmed.set(teamGame(play), play.player.id);
  return play => {
    const starter = confirmed.get(teamGame(play));
    if (starter !== undefined) return starter === play.player.id ? 1 : 0;
    if (play.settled) return 0;
    return predictedStartChance(play.forecast);
  };
}
/** The goalie games (`playerId:gameId`) whose start is a known 0, because exactly one goalie of that team is confirmed for the
 * game: his teammates, with or without a forecast row (Astra J04). It counts the confirmed goalies itself, over every goalie
 * of the team, rostered here or not. Two confirmed settle nothing, and neither does a game where a teammate still has a chance:
 * that evidence conflicts. `forecasts` are the rows in force; none is changed or made up. */
export function settledStarts(players: Iterable<Pick<PlanningPlayer, "id" | "playerClass" | "teamAbbreviation">>, forecasts: ReadonlyMap<string, Pick<GameForecast, "playerId" | "gameId" | "confirmedStart" | "startProbability">>): Set<string> {
  const teams = new Map<string, string[]>(), teamOf = new Map<string, string>(), settled = new Set<string>();
  for (const { id, playerClass, teamAbbreviation } of players) if (playerClass === "goalie" && teamAbbreviation) { teamOf.set(id, teamAbbreviation); teams.set(teamAbbreviation, [...teams.get(teamAbbreviation) ?? [], id]); }
  for (const { playerId, gameId, confirmedStart } of forecasts.values()) {
    if (!confirmedStart || !teamOf.has(playerId)) continue;
    const mates = teams.get(teamOf.get(playerId)!)!.filter(id => id !== playerId).map(id => `${id}:${gameId}`);
    if (mates.every(key => { const row = forecasts.get(key); return !row || !row.confirmedStart && (row.startProbability == null || row.startProbability === 0); })) for (const key of mates) settled.add(key);
  }
  return settled;
}
/** Counts a lineup's plays. Two goalies of one team in one game share its single start; chances above 1 conflict and are unknown. */
export function countStarts(plays: Iterable<StartPlay>): StartCounts & { goalieGames: Record<string, number> } {
  const rows = [...plays], goalies = rows.filter(play => play.player.playerClass === "goalie"), chance = startChances(goalies);
  const mass = new Map<string, number>();
  for (const play of goalies) mass.set(teamGame(play), (mass.get(teamGame(play)) ?? 0) + (chance(play) ?? 0));
  let goalieStarts = 0, confirmedStarts = 0;
  const goalieGames: Record<string, number> = {};
  const unknown: string[] = [];
  for (const play of goalies) {
    const value = chance(play);
    if (value === null || mass.get(teamGame(play))! > 1 + START_MASS_TOLERANCE) unknown.push(`${play.player.id}:${play.game.id}`);
    else { goalieStarts += value; if (play.forecast?.confirmedStart) confirmedStarts += value; goalieGames[`${play.player.id}:${play.game.id}`] = value; }
  }
  return { skaterGames: rows.length - goalies.length, goalieStarts, confirmedStarts, unknown: unknown.sort(), goalieGames };
}
/** What the evaluator attaches. */
export function withStarts(plays: Iterable<StartPlay>): Required<Pick<WithStartCounts, "starts" | "goalieGames">> {
  const { goalieGames, ...starts } = countStarts(plays);
  return { starts, goalieGames };
}
/** An evaluation's counts. One made without them has only its active games. */
export const startCounts = (evaluation: Pick<PlanEvaluation, "activeGames">): StartCounts =>
  (evaluation as WithStartCounts).starts ?? { skaterGames: evaluation.activeGames, goalieStarts: 0, confirmedStarts: 0, unknown: [] };
/** The Most starts measure: whole skater games plus projected goalie starts. For ranking only; surfaces show the two apart. */
export const startValue = (evaluation: Pick<PlanEvaluation, "activeGames">): number => {
  const { skaterGames, goalieStarts } = startCounts(evaluation);
  return skaterGames + goalieStarts;
};
/** Positive when `a` has more starts than `b`; 0 within the tolerance. */
export function compareStarts(a: Pick<PlanEvaluation, "activeGames">, b: Pick<PlanEvaluation, "activeGames">): number {
  const difference = startValue(a) - startValue(b);
  return Math.abs(difference) <= START_TOLERANCE ? 0 : difference;
}
/** One game's weight in a search for the most starts: 1 for a skater, the start chance for a goalie, then projected points.
 * A goalie with no known chance of starting adds no start. Goalie chances differ by far less than one start, so a search
 * with goalies in it needs the larger `scale` to keep the smallest difference ahead of points; the evaluator decides. */
export const startWeight = (start: number | null, points: number | null, scale: number) => start !== null && start > 0 ? scale * start + (points ?? 0) : 0;
export const startScale = (goalies: boolean) => goalies ? 1e6 : 1e4;
/** Goalies in the order a Most-starts lineup takes them: the higher chance first, points only on a tie (missing points count
 * as 0 there and nowhere else). Level ones share a rank. Every goalie slot is alike, so any slots go to the highest ranks,
 * and no points can outweigh a chance, however close (Astra D07, D08). */
export function goalieRanks<T>(goalies: readonly T[], chance: (goalie: T) => number, points: (goalie: T) => number | null): Map<T, number> {
  const level = (goalie: T) => Math.round(chance(goalie) / START_TOLERANCE), ranks = new Map<T, number>();
  let rank = 0, previous: T | undefined;
  for (const goalie of [...goalies].sort((a, b) => level(a) - level(b) || (points(a) ?? 0) - (points(b) ?? 0))) {
    if (previous === undefined || level(goalie) !== level(previous) || (points(goalie) ?? 0) !== (points(previous) ?? 0)) rank++;
    ranks.set(goalie, rank); previous = goalie;
  }
  return ranks;
}
/** Starts gained over another plan. `value` ranks; the parts are shown. `unknownPlayerIds` are goalies whose unknown
 * chance is in one plan and not the other, which makes the net partial. */
export type NetStarts = { value: number; skaterGames: number; goalieStarts: number; confirmedStarts: number; unknownPlayerIds: string[];
  /** The least and most starts gained while a chance that matters is unknown; absent when `value` is certain (TJ #434). */
  range?: [number, number] };
type Counted = Pick<PlanEvaluation, "activeGames"> & Partial<Pick<PlanEvaluation, "objective">>;
export function netStarts(plan: Counted, baseline: Counted): NetStarts {
  const a = startCounts(plan), b = startCounts(baseline);
  const changed = [...a.unknown.filter(key => !b.unknown.includes(key)), ...b.unknown.filter(key => !a.unknown.includes(key))];
  const skaterGames = a.skaterGames - b.skaterGames, starts = a.goalieStarts - b.goalieStarts, goalieStarts = Math.abs(starts) <= START_TOLERANCE ? 0 : starts;
  const choices = (evaluation: Counted) => (evaluation as WithStartCounts).goalieChoices, bounds = goalieStartBounds(choices(plan), choices(baseline), plan.objective !== "agp" || baseline.objective !== "agp");
  const value = skaterGames + goalieStarts, range = bounds?.map(bound => skaterGames + (Math.abs(bound) <= START_TOLERANCE ? 0 : bound)) as [number, number] | undefined;
  return { value, skaterGames, goalieStarts, confirmedStarts: a.confirmedStarts - b.confirmedStarts, ...(range?.some(bound => Math.abs(bound - value) > START_TOLERANCE) ? { range } : {}), unknownPlayerIds: [...new Set(changed.map(key => key.slice(0, key.lastIndexOf(":"))))].sort() };
}
/** One assigned game's worth in starts: 1 for a skater, the chance for a goalie, null when that is unknown. */
export function rowStarts(evaluation: Pick<PlanEvaluation, "assignments">, row: { playerId: string; gameId: string; slotId: string }): number | null {
  const games = (evaluation as WithStartCounts).goalieGames;
  return games && row.slotId.startsWith("G#") ? games[`${row.playerId}:${row.gameId}`] ?? null : 1;
}
/** The net to attach to a plan when goalies are part of it; undefined when the net is whole skater games only. */
export const goalieNet = (net: NetStarts): NetStarts | undefined => net.goalieStarts !== 0 || net.unknownPlayerIds.length || net.range ? net : undefined;
type Gained = Pick<NetStarts, "value" | "range"> | number | null | undefined;
/** Orders two plans by the starts they gain over holding, most first: what each surely gains, then what is known. An unknown
 * chance never lifts a plan above one with a larger proven gain (TJ #434); with none, this is the plain order. 0 on a tie. */
export function byProvenStarts(a: Gained, b: Gained): number {
  const read = (gain: Gained) => typeof gain === "object" && gain ? [provenStarts(gain), gain.value] : [(gain as number | null) ?? -Infinity, (gain as number | null) ?? -Infinity];
  const [left, right] = [read(a), read(b)];
  for (const at of [0, 1]) { const gap = right[at] - left[at]; if (!Number.isNaN(gap) && Math.abs(gap) > START_TOLERANCE) return gap; }
  return 0;
}
/** Goalies with an unknown chance in one plan's net and not the other's: what makes the comparison of the two partial. */
export const unknownBetween = (a: readonly string[], b: readonly string[]) => [...a.filter(id => !b.includes(id)), ...b.filter(id => !a.includes(id))].sort();
/** The starts a plan surely gains: the low bound while a chance is unknown. Ranks plans, so an unknown never manufactures a gain. */
export const provenStarts = (starts: Pick<NetStarts, "value" | "range">) => starts.range ? starts.range[0] : starts.value;
const decimals = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });
/** "3.4 projected goalie starts": always labelled apart from active games. A known value too small to show reads "under 0.01". */
export const goalieStartsText = (value: number) => `${value !== 0 && Math.abs(value) < 0.005 ? "under 0.01" : decimals(value)} projected goalie start${Math.abs(value) === 1 ? "" : "s"}`;
/** The short label for tight places, the same one the cards use. */
export const goalieStartsShort = (value: number) => goalieStartsText(value).replace(/projected goalie starts?/, "proj. G starts");
export const signedStarts = (value: number) => value !== 0 && Math.abs(value) < 0.005 ? value > 0 ? "+<0.01" : "−<0.01" : `${value > 0 ? "+" : value < 0 ? "−" : ""}${decimals(Math.abs(value))}`;
/** A plan's `netGames` for ranking, with the parts to show when goalies are in it. */
export const netGamesOf = (plan: Pick<PlanEvaluation, "activeGames">, baseline: Pick<PlanEvaluation, "activeGames">): { netGames: number; starts?: NetStarts } => {
  const net = netStarts(plan, baseline);
  return { netGames: net.value, ...(goalieNet(net) ? { starts: net } : {}) };
};
const goaliesByTeam = new WeakMap<readonly PlanningPlayer[], Map<string, PlanningPlayer[]>>();
/** What the evaluator attaches for the bounds: each window's goalies with their games, and the most an unknown chance can be
 * once every goalie of that team is counted, rostered here or not. */
export function goalieChoicesFor(windows: Array<{ scope: string; slots: number; plays: StartPlay[]; forced: (id: string) => boolean }>, players: readonly PlanningPlayer[],
  forecasts: ReadonlyMap<string, StartPlay["forecast"]>, chosen: ReadonlyMap<string, unknown>): GoalieChoice[] {
  let teams = goaliesByTeam.get(players);
  if (!teams) { teams = new Map(); for (const player of players) if (player.playerClass === "goalie" && player.teamAbbreviation) teams.set(player.teamAbbreviation, [...teams.get(player.teamAbbreviation) ?? [], player]); goaliesByTeam.set(players, teams); }
  return windows.flatMap(({ scope, slots, plays, forced }) => { if (!plays.length) return [];
    const teamGames = new Map([...new Map(plays.map(play => [teamGame(play), play])).values()].map(play => { const mates: StartPlay[] = (teams!.get(play.player.teamAbbreviation ?? "") ?? []).map(player => ({ player, game: play.game, forecast: forecasts.get(`${player.id}:${play.game.id}`) ?? null })), chance = startChances<StartPlay>(mates);
      return [teamGame(play), { chance, known: mates.reduce((sum, mate) => sum + (chance(mate) ?? 0), 0), pooled: plays.filter(other => teamGame(other) === teamGame(play)).reduce((sum, other) => sum + (chance(other) ?? 0), 0) }] as const; }));
    return [{ scope, slots, goalies: [...new Set(plays.map(play => play.player.id))].sort().map(id => ({ id, forced: forced(id), games: plays.filter(play => play.player.id === id).map(play => { const mass = teamGames.get(teamGame(play))!, key = `${id}:${play.game.id}`;
      // Chances of two goalies here that add up to more than one start conflict, so neither is known.
      const conflict = mass.pooled > 1 + START_MASS_TOLERANCE && mass.chance(play) !== mass.pooled;
      return { key, teamGame: teamGame(play), chance: conflict ? null : mass.chance(play), most: conflict ? 1 : Math.max(0, 1 - mass.known), active: chosen.has(key) }; }).sort((left, right) => left.key < right.key ? -1 : 1) })) }]; });
}
