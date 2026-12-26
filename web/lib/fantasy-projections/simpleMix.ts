import {
  FANTASY_PROJECTION_SEASON_ID,
  type FantasyProjectionNullablePlayer,
} from "./contracts";

/**
 * The simple mix: half last season, half this season so far, per team game,
 * times the games a skater's team has left. Skaters only, no ranges.
 */
export const SIMPLE_MIX_STATS = [
  "GAMES_PLAYED",
  "TOTAL_TOI",
  "GOALS",
  "ASSISTS",
  "SHOTS_ON_GOAL",
  "HITS",
  "BLOCKED_SHOTS",
  "PP_POINTS",
] as const;
export type SimpleMixStat = (typeof SIMPLE_MIX_STATS)[number];
/** POINTS is goals plus assists, so it is added, not mixed. */
export const SIMPLE_MIX_COVERED_STATS: readonly string[] = [...SIMPLE_MIX_STATS, "POINTS"];
/** An unknown stat is null, never 0. */
export type SimpleMixValues = Record<SimpleMixStat, number | null>;

export const SIMPLE_MIX_SEASON_ID = FANTASY_PROJECTION_SEASON_ID;
export const SIMPLE_MIX_LAST_SEASON_ID = FANTASY_PROJECTION_SEASON_ID - 10001;
/** Every team played 82 games in 2025-26. */
export const LAST_SEASON_TEAM_GAMES = 82;
const FEW_GAMES = 20;
const HOUR = 60 * 60 * 1000;
/** A game counts as played when it started this long before the totals were refreshed. */
const GAME_LENGTH = 3 * HOUR;
const STALE_AFTER = 72 * HOUR;
/** The nightly write goes in groups; one failed group leaves many rows clearly older than the rest. */
const REFRESH_SPREAD = 12 * HOUR;
const MANY_OLDER_ROWS = 0.1;
const SKATER_POSITIONS = ["C", "L", "R", "D"];

export type SimpleMixTotalsRow = {
  player_id: number;
  season: string;
  player_name: string | null;
  position_code: string | null;
  current_team_abbreviation: string | null;
  games_played: number | null;
  toi_per_game: number | null;
  goals: number | null;
  assists: number | null;
  shots: number | null;
  hits: number | null;
  blocked_shots: number | null;
  pp_goals: number | null;
  pp_primary_assists: number | null;
  pp_secondary_assists: number | null;
  updated_at: string | null;
};
export type SimpleMixGameRow = {
  date: string;
  startTime: string;
  homeTeamId: number;
  awayTeamId: number;
};
export type SimpleMixTeamRow = { id: number; abbreviation: string };

export type SimpleMixPlayer = {
  nhlPlayerId: number;
  name: string;
  position: "C" | "L" | "R" | "D";
  team: string;
  teamGamesPlayed: number;
  teamGamesLeft: number;
  fewGames: boolean;
  lastSeason: SimpleMixValues | null;
  thisSeason: SimpleMixValues;
  restOfSeason: SimpleMixValues;
};
export type SimpleMixPayload = {
  /** Date of the last game the totals include. */
  gamesThrough: string | null;
  refreshedAt: string;
  stale: boolean;
  /** Many skaters kept older totals than the rest. */
  partlyRefreshed: boolean;
  /** Skaters with a game this season but no clear current team. */
  withoutTeam: number;
  players: SimpleMixPlayer[];
};

function known(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function plus(...values: Array<number | null>): number | null {
  return values.reduce<number | null>(
    (sum, value) => (sum === null || value === null ? null : sum + value),
    0,
  );
}

function totals(row: SimpleMixTotalsRow): SimpleMixValues {
  const games = known(row.games_played);
  const perGame = known(row.toi_per_game);
  return {
    GAMES_PLAYED: games,
    TOTAL_TOI: games === null || perGame === null ? null : games * perGame,
    GOALS: known(row.goals),
    ASSISTS: known(row.assists),
    SHOTS_ON_GOAL: known(row.shots),
    HITS: known(row.hits),
    BLOCKED_SHOTS: known(row.blocked_shots),
    PP_POINTS: plus(
      known(row.pp_goals),
      known(row.pp_primary_assists),
      known(row.pp_secondary_assists),
    ),
  };
}

/** The mix itself. A skater with only one of the two seasons gets that one. */
export function mixSkater(args: {
  lastSeason: SimpleMixValues | null;
  thisSeason: SimpleMixValues;
  teamGamesPlayed: number;
  teamGamesLeft: number;
}): SimpleMixValues {
  const { lastSeason, thisSeason, teamGamesPlayed, teamGamesLeft } = args;
  return Object.fromEntries(
    SIMPLE_MIX_STATS.map((stat) => {
      const now = thisSeason[stat];
      const before = lastSeason?.[stat] ?? null;
      if (now === null || (lastSeason && before === null)) return [stat, null];
      const nowRate = now / Math.max(1, teamGamesPlayed);
      const rate = before === null ? nowRate : (before / LAST_SEASON_TEAM_GAMES + nowRate) / 2;
      const value = rate * teamGamesLeft;
      // A traded skater can have played more games than his team has.
      return [stat, stat === "GAMES_PLAYED" ? Math.min(value, teamGamesLeft) : value];
    }),
  ) as SimpleMixValues;
}

export function buildSimpleMix(args: {
  totals: SimpleMixTotalsRow[];
  games: SimpleMixGameRow[];
  teams: SimpleMixTeamRow[];
  now: Date;
}): SimpleMixPayload | null {
  const skaters = args.totals.filter((row) => SKATER_POSITIONS.includes(row.position_code ?? ""));
  const current = skaters.filter(
    (row) => Number(row.season) === SIMPLE_MIX_SEASON_ID && (known(row.games_played) ?? 0) > 0,
  );
  const refreshed = Math.max(...current.map((row) => Date.parse(row.updated_at ?? "")).filter(Number.isFinite));
  if (!current.length || !Number.isFinite(refreshed)) return null;
  const older = current.filter((row) => {
    const at = Date.parse(row.updated_at ?? "");
    return !Number.isFinite(at) || refreshed - at > REFRESH_SPREAD;
  }).length;
  const last = new Map(
    skaters
      .filter((row) => Number(row.season) === SIMPLE_MIX_LAST_SEASON_ID && (known(row.games_played) ?? 0) > 0)
      .map((row) => [Number(row.player_id), totals(row)]),
  );

  const played = new Map<number, number>();
  const left = new Map<number, number>();
  let gamesThrough: string | null = null;
  for (const game of args.games) {
    const over = Date.parse(game.startTime) + GAME_LENGTH <= refreshed;
    if (over && (gamesThrough === null || game.date > gamesThrough)) gamesThrough = game.date;
    for (const team of [game.homeTeamId, game.awayTeamId]) {
      played.set(team, (played.get(team) ?? 0) + (over ? 1 : 0));
      left.set(team, (left.get(team) ?? 0) + (over ? 0 : 1));
    }
  }
  // Old clubs keep their row in `teams`; only teams with games this season count.
  const teamIds = new Map(
    args.teams
      .filter((team) => played.has(Number(team.id)))
      .map((team) => [team.abbreviation.trim(), Number(team.id)]),
  );

  let withoutTeam = 0;
  const players = current.flatMap((row): SimpleMixPlayer[] => {
    const team = row.current_team_abbreviation?.trim() ?? "";
    const teamId = teamIds.get(team);
    if (teamId === undefined || !row.player_name) {
      withoutTeam += 1;
      return [];
    }
    const lastSeason = last.get(Number(row.player_id)) ?? null;
    const thisSeason = totals(row);
    const teamGamesPlayed = played.get(teamId) ?? 0;
    const teamGamesLeft = left.get(teamId) ?? 0;
    return [{
      nhlPlayerId: Number(row.player_id),
      name: row.player_name,
      position: row.position_code as SimpleMixPlayer["position"],
      team,
      teamGamesPlayed,
      teamGamesLeft,
      fewGames: (lastSeason?.GAMES_PLAYED ?? 0) + (thisSeason.GAMES_PLAYED ?? 0) < FEW_GAMES,
      lastSeason,
      thisSeason,
      restOfSeason: mixSkater({ lastSeason, thisSeason, teamGamesPlayed, teamGamesLeft }),
    }];
  });
  return {
    gamesThrough,
    refreshedAt: new Date(refreshed).toISOString(),
    stale: args.now.getTime() - refreshed > STALE_AFTER,
    partlyRefreshed: older > current.length * MANY_OLDER_ROWS,
    withoutTeam,
    players: players.sort((a, b) => a.name.localeCompare(b.name) || a.nhlPlayerId - b.nhlPlayerId),
  };
}

export type SimpleMixView = "current" | "ros";

/** Rest of season, or the full season: what he has done plus the rest. */
export function simpleMixValues(
  player: SimpleMixPlayer,
  view: SimpleMixView,
): Record<string, number | null> {
  const values = Object.fromEntries(
    SIMPLE_MIX_STATS.map((stat) => [
      stat,
      view === "ros"
        ? player.restOfSeason[stat]
        : plus(player.thisSeason[stat], player.restOfSeason[stat]),
    ]),
  ) as SimpleMixValues;
  return { ...values, POINTS: plus(values.GOALS, values.ASSISTS) };
}

/** The page's row shape. Everything the mix has no number for stays empty. */
export function simpleMixPagePlayer(
  player: SimpleMixPlayer,
  view: SimpleMixView,
): FantasyProjectionNullablePlayer {
  const publishedValues = simpleMixValues(player, view);
  return {
    id: String(player.nhlPlayerId),
    releaseId: "simple-mix",
    fhfhPlayerId: player.nhlPlayerId,
    teamId: null,
    teamAbbreviation: player.team,
    playerName: player.name,
    position: player.position,
    population: player.position === "D" ? "defense" : "forward",
    poolStatus: "verified_active",
    rosterStatus: "unresolved",
    rosterConfidence: 0,
    sourceFreshAt: null,
    rookieProfile: { rookie: false, rosterProbability: null, sourceCoverage: [], nhleMethod: null, sourceLeague: null },
    expectedGames: publishedValues.GAMES_PLAYED,
    expectedStarts: null,
    expectedToi: {},
    ratings: {},
    deployment: {} as FantasyProjectionNullablePlayer["deployment"],
    modelValues: {},
    publishedValues,
    p10: {},
    p50: {},
    p90: {},
    adjustmentDelta: {},
    adjusted: false,
    fallbackFlags: player.fewGames ? ["few_games"] : [],
    provenance: {},
  };
}
