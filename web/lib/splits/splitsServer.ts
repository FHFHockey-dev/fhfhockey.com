import {
  calculateLeagueSavePct,
  classifyVollmanQualityStart,
} from "lib/rankings/goalieMethodology";
import { penaltyShotsBeyondStrength } from "lib/projections/derived/penaltyShotSplit";
import serviceRoleClient from "lib/supabase/server";
import {
  fetchAllSupabaseFilterChunks,
  fetchAllSupabasePages,
} from "lib/supabase/pagination";
import { teamsInfo } from "lib/teamsInfo";

import {
  buildSplitTeamOptions,
  normalizeTeamAbbreviation,
  resolveDefaultOpponentAbbreviation,
  toRounded,
  type SplitGoalieRow,
  type SplitLandingGoalieLeader,
  type SplitLandingSkaterLeader,
  type SplitPpShotShareRow,
  type SplitSkaterRow,
  type SplitTeamOption,
  type SplitsApiResponse,
} from "./splitsSurface";

type TeamLookup = {
  abbreviation: string;
  id: number;
  name: string;
};

type RosterRow = {
  playerId: number;
  teamId: number;
  players: {
    fullName: string | null;
    position: string | null;
  } | null;
};

type StrengthGameRow = {
  player_id: number;
  team_id: number;
  opponent_team_id: number | null;
  goals_es: number | null;
  goals_pk: number | null;
  goals_pp: number | null;
  assists_es: number | null;
  assists_pk: number | null;
  assists_pp: number | null;
  shots_es: number | null;
  shots_pk: number | null;
  shots_pp: number | null;
  shots_ps: number | null;
  goals_ps: number | null;
  penalty_shot_split_version: number | null;
  plus_minus: number | null;
  pim: number | null;
  hits: number | null;
  blocks: number | null;
  toi_es_seconds: number | null;
  toi_pk_seconds: number | null;
  toi_pp_seconds: number | null;
};

type TeamStrengthGameRow = {
  team_id: number;
  opponent_team_id: number | null;
  toi_pp_seconds: number | null;
};

type GoalieGameRow = {
  playerId: number;
  gameId: number;
  goalsAgainst: number;
  saveShotsAgainst: string | null;
  toi: string | null;
  /** Qualified from an existing official log, when available. */
  appearance?: boolean | null;
  started?: number | null;
};

type GameRow = {
  id: number;
  homeTeamId: number;
  awayTeamId: number;
  type?: number | null;
};

type CreditedGoalieStartRow = {
  goalie_id: number;
  game_id: number | null;
  team_abbreviation: string | null;
  opponent_team_abbrev: string | null;
  games_played: number | null;
  games_started: number | null;
  saves: number | null;
  shots_against: number | null;
};

type GameOutcomeRow = {
  gameId: number | null;
  outcome: string | null;
};

type PlayerDirectoryEntry = {
  playerId: number;
  playerName: string;
  positionCode: string | null;
  teamId: number;
};

type PlayerDirectory = {
  byPlayerId: Map<number, PlayerDirectoryEntry>;
  byTeamId: Map<number, PlayerDirectoryEntry[]>;
};

type CurrentSeasonContext = {
  id: number;
  startDate: string;
  endDate: string;
};

function getAllTeamOptions(): SplitTeamOption[] {
  return buildSplitTeamOptions(
    Object.entries(teamsInfo).map(([abbreviation, team]) => ({
      abbreviation,
      name: team.name,
    }))
  );
}

function resolveTeamLookup(
  abbreviation: string | null | undefined
): TeamLookup | null {
  const normalized = normalizeTeamAbbreviation(abbreviation);
  if (!normalized) {
    return null;
  }

  const team = teamsInfo[normalized];
  if (!team) {
    return null;
  }

  return {
    abbreviation: normalized,
    id: team.id,
    name: team.name,
  };
}

function safeNumber(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function findTeamAbbreviationById(teamId: number | null | undefined): string | null {
  if (!Number.isFinite(teamId)) {
    return null;
  }

  return (
    Object.keys(teamsInfo).find(
      (abbreviation) => teamsInfo[abbreviation]?.id === teamId
    ) ?? null
  );
}

function parseToiToSeconds(value: string | null | undefined): number | null {
  const match = typeof value === "string" ? /^(\d+):([0-5]\d)$/.exec(value) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function parseSaveShotsAgainst(value: string | null | undefined) {
  const match = typeof value === "string" ? /^(\d+)[/-](\d+)$/.exec(value) : null;
  if (!match) return null;
  const saves = Number(match[1]), shotsAgainst = Number(match[2]);
  return Number.isSafeInteger(saves) && Number.isSafeInteger(shotsAgainst) && saves <= shotsAgainst
    ? { saves, shotsAgainst } : null;
}

function goalieAppearance(row: GoalieGameRow, official?: CreditedGoalieStartRow): boolean | null {
  if (row.appearance !== undefined) return row.appearance;
  const seconds = parseToiToSeconds(row.toi);
  const shots = parseSaveShotsAgainst(row.saveShotsAgainst);
  // A measured event or an official appearance also proves a zero-duration penalty-shot stint.
  if ((seconds != null && seconds > 0) || (shots != null && shots.shotsAgainst > 0)
    || row.goalsAgainst > 0 || official?.games_played === 1 || official?.games_started === 1) return true;
  if (seconds === 0 || official?.games_played === 0) return false;
  return null;
}

async function fetchCurrentSeasonContext(): Promise<CurrentSeasonContext> {
  const { data: currentSeasonRows, error: currentSeasonError } = await serviceRoleClient
    .from("vw_current_season")
    .select("season_id")
    .limit(1);

  if (currentSeasonError) {
    throw new Error(`Unable to load current season id: ${currentSeasonError.message}`);
  }

  const currentSeasonId = Number(currentSeasonRows?.[0]?.season_id ?? 0);
  if (!Number.isFinite(currentSeasonId) || currentSeasonId <= 0) {
    throw new Error("Current season id is unavailable.");
  }

  const { data: seasonRow, error: seasonError } = await serviceRoleClient
    .from("seasons")
    .select("id, startDate, endDate")
    .eq("id", currentSeasonId)
    .maybeSingle();

  if (seasonError) {
    throw new Error(`Unable to load current season dates: ${seasonError.message}`);
  }

  if (!seasonRow?.startDate || !seasonRow?.endDate) {
    throw new Error("Current season dates are unavailable.");
  }

  return {
    id: currentSeasonId,
    startDate: seasonRow.startDate,
    endDate: seasonRow.endDate,
  };
}

async function fetchPlayerDirectory(currentSeasonId: number): Promise<PlayerDirectory> {
  return fetchPlayerDirectoryForTeam({ currentSeasonId });
}

async function fetchPlayerDirectoryForTeam(args: {
  currentSeasonId: number;
  teamId?: number;
}): Promise<PlayerDirectory> {
  const data = await fetchAllSupabasePages<RosterRow>(({ from, to }) =>
    serviceRoleClient
      .from("rosters")
      .select("playerId, teamId, players:playerId(fullName, position)")
      .eq("seasonId", args.currentSeasonId)
      .match(args.teamId == null ? {} : { teamId: args.teamId })
      .order("playerId", { ascending: true })
      .order("teamId", { ascending: true })
      .range(from, to)
  );

  const byPlayerId = new Map<number, PlayerDirectoryEntry>();
  const byTeamId = new Map<number, PlayerDirectoryEntry[]>();

  for (const row of data) {
    const entry: PlayerDirectoryEntry = {
      playerId: row.playerId,
      playerName: row.players?.fullName ?? `Player ${row.playerId}`,
      positionCode: row.players?.position ?? null,
      teamId: row.teamId,
    };
    byPlayerId.set(entry.playerId, entry);
    const existing = byTeamId.get(entry.teamId) ?? [];
    existing.push(entry);
    byTeamId.set(entry.teamId, existing);
  }

  byTeamId.forEach((entries) =>
    entries.sort((left, right) => left.playerName.localeCompare(right.playerName))
  );

  return {
    byPlayerId,
    byTeamId,
  };
}

async function fetchCurrentSeasonGames(currentSeasonId: number) {
  const data = await fetchAllSupabasePages<GameRow>(({ from, to }) =>
    serviceRoleClient
      .from("games")
      .select("id, homeTeamId, awayTeamId, type")
      .eq("seasonId", currentSeasonId)
      .order("id", { ascending: true })
      .range(from, to)
  );

  return data.filter(
    (row) =>
      Number.isFinite(row.id) &&
      Number.isFinite(row.homeTeamId) &&
      Number.isFinite(row.awayTeamId)
  );
}

async function fetchStrengthRowsForSeason(args: {
  seasonStartDate: string;
  seasonEndDate: string;
  teamId?: number;
}) {
  return fetchAllSupabasePages<StrengthGameRow>(async ({ from, to }) => {
    const { data, error } = await serviceRoleClient
      .from("forge_player_game_strength")
      .select(
        [
          "player_id",
          "team_id",
          "opponent_team_id",
          "goals_es",
          "goals_pk",
          "goals_pp",
          "assists_es",
          "assists_pk",
          "assists_pp",
          "shots_es",
          "shots_pk",
          "shots_pp",
          "shots_ps",
          "goals_ps",
          "penalty_shot_split_version",
          "plus_minus",
          "pim",
          "hits",
          "blocks",
          "toi_es_seconds",
          "toi_pk_seconds",
          "toi_pp_seconds",
        ].join(",")
      )
      .gte("game_date", args.seasonStartDate)
      .lte("game_date", args.seasonEndDate)
      .match(args.teamId == null ? {} : { team_id: args.teamId })
      .order("game_date", { ascending: true })
      .order("player_id", { ascending: true })
      .order("team_id", { ascending: true })
      .order("opponent_team_id", { ascending: true })
      .range(from, to);

    return {
      data: (data ?? []) as unknown as StrengthGameRow[],
      error,
    };
  });
}

async function fetchTeamStrengthRowsForSeason(args: {
  seasonStartDate: string;
  seasonEndDate: string;
  teamId?: number;
}) {
  return fetchAllSupabasePages<TeamStrengthGameRow>(({ from, to }) =>
    serviceRoleClient
      .from("forge_team_game_strength")
      .select("team_id, opponent_team_id, toi_pp_seconds")
      .gte("game_date", args.seasonStartDate)
      .lte("game_date", args.seasonEndDate)
      .match(args.teamId == null ? {} : { team_id: args.teamId })
      .order("game_date", { ascending: true })
      .order("team_id", { ascending: true })
      .order("opponent_team_id", { ascending: true })
      .range(from, to)
  );
}

async function fetchGoalieRowsForGames(gameIds: number[]) {
  if (gameIds.length === 0) {
    return [] as GoalieGameRow[];
  }

  return fetchAllSupabaseFilterChunks<GoalieGameRow, number>(
    gameIds,
    (gameIdChunk, { from, to }) =>
      serviceRoleClient
        .from("goaliesGameStats")
        .select("playerId, gameId, goalsAgainst, saveShotsAgainst, toi")
        .in("gameId", gameIdChunk)
        .order("gameId", { ascending: true })
        .order("playerId", { ascending: true })
        .range(from, to)
  );
}

async function fetchGameOutcomesForTeam(args: {
  teamId: number;
  gameIds: number[];
}) {
  if (args.gameIds.length === 0) {
    return new Map<number, string>();
  }

  const data = await fetchAllSupabaseFilterChunks<GameOutcomeRow, number>(
    args.gameIds,
    (gameIdChunk, { from, to }) =>
      serviceRoleClient
        .from("gameOutcomes")
        .select("gameId, outcome")
        .eq("teamId", args.teamId)
        .in("gameId", gameIdChunk)
        .order("gameId", { ascending: true })
        .range(from, to)
  );

  const outcomeByGameId = new Map<number, string>();
  for (const row of data) {
    if (row.gameId != null && row.outcome) {
      outcomeByGameId.set(row.gameId, row.outcome);
    }
  }

  return outcomeByGameId;
}

function resolveEffectiveOpponentAbbreviation(args: {
  selectedTeam: TeamLookup | null;
  selectedOpponent: TeamLookup | null;
  teamOptions: readonly SplitTeamOption[];
  strengthRows: readonly StrengthGameRow[];
}) {
  if (args.selectedTeam == null) {
    return null;
  }

  if (args.selectedOpponent != null) {
    return args.selectedOpponent.abbreviation;
  }

  const availableOpponentAbbreviations = new Set(
    args.strengthRows
      .filter(
        (row) =>
          row.team_id === args.selectedTeam?.id &&
          row.opponent_team_id != null &&
          row.opponent_team_id !== args.selectedTeam?.id
      )
      .map((row) => findTeamAbbreviationById(row.opponent_team_id))
      .filter((abbreviation): abbreviation is string => abbreviation != null)
  );

  const firstAvailableAlphabetical = args.teamOptions.find(
    (team) =>
      team.abbreviation !== args.selectedTeam?.abbreviation &&
      availableOpponentAbbreviations.has(team.abbreviation)
  );

  return (
    firstAvailableAlphabetical?.abbreviation ??
    resolveDefaultOpponentAbbreviation({
      selectedTeamAbbreviation: args.selectedTeam.abbreviation,
      teamOptions: args.teamOptions,
    })
  );
}

function buildLandingSkaterLeaders(args: {
  strengthRows: readonly StrengthGameRow[];
  playerDirectory: PlayerDirectory;
}): SplitLandingSkaterLeader[] {
  const grouped = new Map<
    string,
    {
      playerId: number;
      teamId: number;
      opponentTeamId: number;
      gamesPlayed: number;
      goals: number;
      assists: number;
    }
  >();

  for (const row of args.strengthRows) {
    const player = args.playerDirectory.byPlayerId.get(row.player_id);
    if (!player || player.positionCode === "G" || row.opponent_team_id == null) {
      continue;
    }

    if (player.teamId !== row.team_id) {
      continue;
    }

    const key = `${row.player_id}:${row.opponent_team_id}`;
    const current =
      grouped.get(key) ?? {
        playerId: row.player_id,
        teamId: row.team_id,
        opponentTeamId: row.opponent_team_id,
        gamesPlayed: 0,
        goals: 0,
        assists: 0,
      };

    current.gamesPlayed += 1;
    current.goals +=
      safeNumber(row.goals_es) +
      safeNumber(row.goals_pp) +
      safeNumber(row.goals_pk) +
      penaltyShotsBeyondStrength(row.goals_ps, row.penalty_shot_split_version);
    current.assists +=
      safeNumber(row.assists_es) +
      safeNumber(row.assists_pp) +
      safeNumber(row.assists_pk);

    grouped.set(key, current);
  }

  return [...grouped.values()]
    .map((row) => {
      const player = args.playerDirectory.byPlayerId.get(row.playerId);
      const teamAbbreviation = Object.keys(teamsInfo).find(
        (abbreviation) => teamsInfo[abbreviation]?.id === row.teamId
      );
      const opponentAbbreviation = Object.keys(teamsInfo).find(
        (abbreviation) => teamsInfo[abbreviation]?.id === row.opponentTeamId
      );
      const points = row.goals + row.assists;

      if (!player || !teamAbbreviation || !opponentAbbreviation) {
        return null;
      }

      return {
        playerId: row.playerId,
        playerName: player.playerName,
        teamAbbreviation,
        opponentAbbreviation,
        positionCode: player.positionCode,
        gamesPlayed: row.gamesPlayed,
        goals: row.goals,
        assists: row.assists,
        points,
        pointsPerGame:
          row.gamesPlayed > 0 ? toRounded(points / row.gamesPlayed) : null,
      } satisfies SplitLandingSkaterLeader;
    })
    .filter((row): row is SplitLandingSkaterLeader => row != null)
    .sort((left, right) => {
      const byPpg = (right.pointsPerGame ?? -1) - (left.pointsPerGame ?? -1);
      if (byPpg !== 0) {
        return byPpg;
      }

      const byPoints = right.points - left.points;
      if (byPoints !== 0) {
        return byPoints;
      }

      return right.gamesPlayed - left.gamesPlayed;
    })
    .slice(0, 10);
}

// Game-time team must come from the official log. Only a blank opponent
// can be filled from the schedule. A conflicting or unknown code is evidence
// of uncertainty, not permission to substitute the current roster.
function officialGoalieTeam(log: CreditedGoalieStartRow, game: GameRow) {
  const team = resolveTeamLookup(log.team_abbreviation)?.id;
  if (game.homeTeamId === game.awayTeamId ||
      (team !== game.homeTeamId && team !== game.awayTeamId)) return null;
  const opponent = team === game.homeTeamId ? game.awayTeamId : game.homeTeamId;
  if (log.opponent_team_abbrev?.trim() && resolveTeamLookup(log.opponent_team_abbrev)?.id !== opponent) {
    return null;
  }
  return team;
}

function matchGoalieBoxes(args: {
  goalieRows: readonly GoalieGameRow[];
  officialLogs: readonly CreditedGoalieStartRow[];
  gamesById: ReadonlyMap<number, GameRow>;
  playersById: ReadonlyMap<number, PlayerDirectoryEntry>;
  rosterTeamId?: number;
}) {
  type Entry = {
    playerId: number;
    gameId: number;
    logs: CreditedGoalieStartRow[];
    box?: GoalieGameRow;
  };
  const entries = new Map<string, Entry>();
  function entry(playerId: number, gameId: number) {
    const key = `${playerId}:${gameId}`;
    const existing = entries.get(key);
    if (existing) return existing;
    const created: Entry = { playerId, gameId, logs: [] };
    entries.set(key, created);
    return created;
  }
  for (const log of args.officialLogs) {
    if (log.game_id != null && args.gamesById.has(log.game_id)) {
      entry(log.goalie_id, log.game_id).logs.push(log);
    }
  }
  for (const box of args.goalieRows) entry(box.playerId, box.gameId).box = box;

  const rows = [];
  const logs = [];
  const missing = [];
  const unresolved = new Set<string>();
  const uncertainGames = new Set<number>();
  for (const { playerId, gameId, logs: evidence, box } of entries.values()) {
    const game = args.gamesById.get(gameId);
    // The roster scopes the result. Only the log can establish the historical team.
    // Include departed teammates when checking an individual shutout.
    const selected = args.rosterTeamId ?? args.playersById.get(playerId)?.teamId;
    if (!game || selected == null || (selected !== game.homeTeamId && selected !== game.awayTeamId)) continue;
    const opponentId = selected === game.homeTeamId ? game.awayTeamId : game.homeTeamId;
    const positive = evidence.some(log => log.games_played === 1 || log.games_started === 1);
    let log = evidence[0];
    if (!positive && (!box || goalieAppearance(box, log) === false)) continue;

    const team = log && officialGoalieTeam(log, game);
    const conflict = evidence.length > 1 && evidence.some(other =>
      officialGoalieTeam(other, game) !== team ||
      other.games_played !== log.games_played ||
      (log.games_played !== 1 && other.games_started !== log.games_started)
    );
    if (team == null || conflict) {
      unresolved.add(`${playerId}:${opponentId}`);
      uncertainGames.add(gameId);
      continue;
    }
    if (team !== selected) continue;

    // A disagreement about the start cannot erase an agreed appearance.
    if (evidence.length > 1 && evidence.some(other => other.games_started !== log.games_started)) {
      log = { ...log, games_started: null };
    }
    logs.push(log);
    if (box) {
      rows.push({ ...box, appearance: goalieAppearance(box, log), started: log.games_started });
    } else {
      missing.push({ ...log, game_id: gameId, opponentId });
      uncertainGames.add(gameId);
    }
  }
  return { rows, missing, logs, unresolved, uncertainGames };
}

export function buildLandingGoalieLeaders(args: {
  officialLogs: readonly CreditedGoalieStartRow[];
  goalieRows: readonly GoalieGameRow[];
  gamesById: Map<number, GameRow>;
  playerDirectory: PlayerDirectory;
}): SplitLandingGoalieLeader[] {
  const grouped = new Map<
    string,
    {
      playerId: number;
      opponentTeamId: number;
      gamesPlayed: number | null;
      shotsAgainst: number | null;
      goalsAgainst: number;
      saves: number | null;
    }
  >();

  const { rows, missing, unresolved } = matchGoalieBoxes({
    ...args,
    playersById: args.playerDirectory.byPlayerId,
  });
  const incomplete = new Set(missing.map(log => `${log.goalie_id}:${log.opponentId}`));
  for (const row of rows) {
    const player = args.playerDirectory.byPlayerId.get(row.playerId);
    const game = args.gamesById.get(row.gameId);
    if (!player || player.positionCode !== "G" || !game) {
      continue;
    }

    const teamId = player.teamId;
    const teamPlayed =
      game.homeTeamId === teamId || game.awayTeamId === teamId;
    if (!teamPlayed) {
      continue;
    }

    const opponentTeamId =
      game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId;
    const appearance = goalieAppearance(row);
    if (appearance === false) continue;
    const saveShots = parseSaveShotsAgainst(row.saveShotsAgainst);
    const key = `${row.playerId}:${opponentTeamId}`;
    if (incomplete.has(key) || unresolved.has(key)) continue;
    const current =
      grouped.get(key) ?? {
        playerId: row.playerId,
        opponentTeamId,
        gamesPlayed: 0,
        shotsAgainst: 0,
        goalsAgainst: 0,
        saves: 0,
      };

    current.gamesPlayed = current.gamesPlayed != null && appearance === true ? current.gamesPlayed + 1 : null;
    current.shotsAgainst = current.shotsAgainst != null && saveShots ? current.shotsAgainst + saveShots.shotsAgainst : null;
    current.goalsAgainst += safeNumber(row.goalsAgainst);
    current.saves = current.saves != null && saveShots ? current.saves + saveShots.saves : null;
    grouped.set(key, current);
  }

  return [...grouped.values()]
    .map((row) => {
      const player = args.playerDirectory.byPlayerId.get(row.playerId);
      const teamAbbreviation = Object.keys(teamsInfo).find(
        (abbreviation) => teamsInfo[abbreviation]?.id === player?.teamId
      );
      const opponentAbbreviation = Object.keys(teamsInfo).find(
        (abbreviation) => teamsInfo[abbreviation]?.id === row.opponentTeamId
      );

      if (!player || !teamAbbreviation || !opponentAbbreviation || row.gamesPlayed === 0) {
        return null;
      }

      return {
        playerId: row.playerId,
        playerName: player.playerName,
        teamAbbreviation,
        opponentAbbreviation,
        gamesPlayed: row.gamesPlayed,
        shotsAgainst: row.shotsAgainst,
        goalsAgainst: row.goalsAgainst,
        savePct:
          row.shotsAgainst != null && row.shotsAgainst > 0 && row.saves != null
            ? toRounded(row.saves / row.shotsAgainst) : null,
      } satisfies SplitLandingGoalieLeader;
    })
    .filter((row): row is SplitLandingGoalieLeader => row != null)
    .sort((left, right) => {
      const bySavePct = (right.savePct ?? -1) - (left.savePct ?? -1);
      if (bySavePct !== 0) {
        return bySavePct;
      }

      return (right.shotsAgainst ?? -1) - (left.shotsAgainst ?? -1);
    })
    .slice(0, 10);
}

function buildTeamPpShotShare(args: {
  rosterPlayers: readonly PlayerDirectoryEntry[];
  strengthRows: readonly StrengthGameRow[];
  teamId: number;
}): SplitPpShotShareRow[] {
  const rosterPlayerIds = new Set(args.rosterPlayers.map((player) => player.playerId));
  const ppShotsByPlayerId = new Map<number, number>();

  for (const row of args.strengthRows) {
    if (row.team_id !== args.teamId || !rosterPlayerIds.has(row.player_id)) {
      continue;
    }

    ppShotsByPlayerId.set(
      row.player_id,
      (ppShotsByPlayerId.get(row.player_id) ?? 0) + safeNumber(row.shots_pp)
    );
  }

  const totalShots = [...ppShotsByPlayerId.values()].reduce(
    (sum, value) => sum + value,
    0
  );

  return args.rosterPlayers
    .map((player) => {
      const shots = ppShotsByPlayerId.get(player.playerId) ?? 0;
      if (shots <= 0) {
        return null;
      }

      return {
        playerId: player.playerId,
        playerName: player.playerName,
        positionCode: player.positionCode,
        ppShotSharePct: totalShots > 0 ? toRounded(shots / totalShots) : null,
      } satisfies SplitPpShotShareRow;
    })
    .filter((row): row is SplitPpShotShareRow => row != null)
    .sort((left, right) => (right.ppShotSharePct ?? -1) - (left.ppShotSharePct ?? -1));
}

async function buildSkaterRows(args: {
  rosterPlayers: readonly PlayerDirectoryEntry[];
  opponentTeamId: number;
  strengthRows: readonly StrengthGameRow[];
  teamStrengthRows: readonly TeamStrengthGameRow[];
}): Promise<SplitSkaterRow[]> {
  const skaters = args.rosterPlayers.filter((player) => player.positionCode !== "G");
  const playerIds = new Set(skaters.map((player) => player.playerId));
  const teamPowerPlayToiSeconds = args.teamStrengthRows.reduce((sum, row) => {
    if (row.opponent_team_id !== args.opponentTeamId) {
      return sum;
    }

    return sum + safeNumber(row.toi_pp_seconds);
  }, 0);

  const rawByPlayerId = new Map<
    number,
    {
      gamesPlayed: number;
      totalToiSeconds: number;
      goals: number;
      assists: number;
      shots: number;
      ppToiSeconds: number;
      ppGoals: number;
      ppAssists: number;
      plusMinus: number;
      pim: number;
      hits: number;
      blocks: number;
    }
  >();

  for (const row of args.strengthRows) {
    if (
      row.opponent_team_id !== args.opponentTeamId ||
      !playerIds.has(row.player_id)
    ) {
      continue;
    }

    const current =
      rawByPlayerId.get(row.player_id) ?? {
        gamesPlayed: 0,
        totalToiSeconds: 0,
        goals: 0,
        assists: 0,
        shots: 0,
        ppToiSeconds: 0,
        ppGoals: 0,
        ppAssists: 0,
        plusMinus: 0,
        pim: 0,
        hits: 0,
        blocks: 0,
      };

    current.gamesPlayed += 1;
    current.totalToiSeconds +=
      safeNumber(row.toi_es_seconds) +
      safeNumber(row.toi_pp_seconds) +
      safeNumber(row.toi_pk_seconds);
    current.goals +=
      safeNumber(row.goals_es) +
      safeNumber(row.goals_pp) +
      safeNumber(row.goals_pk) +
      penaltyShotsBeyondStrength(row.goals_ps, row.penalty_shot_split_version);
    current.assists +=
      safeNumber(row.assists_es) +
      safeNumber(row.assists_pp) +
      safeNumber(row.assists_pk);
    current.shots +=
      safeNumber(row.shots_es) +
      safeNumber(row.shots_pp) +
      safeNumber(row.shots_pk) +
      penaltyShotsBeyondStrength(row.shots_ps, row.penalty_shot_split_version);
    current.ppToiSeconds += safeNumber(row.toi_pp_seconds);
    current.ppGoals += safeNumber(row.goals_pp);
    current.ppAssists += safeNumber(row.assists_pp);
    current.plusMinus += safeNumber(row.plus_minus);
    current.pim += safeNumber(row.pim);
    current.hits += safeNumber(row.hits);
    current.blocks += safeNumber(row.blocks);
    rawByPlayerId.set(row.player_id, current);
  }

  return skaters
    .map((player) => {
      const raw =
        rawByPlayerId.get(player.playerId) ?? {
          gamesPlayed: 0,
          totalToiSeconds: 0,
          goals: 0,
          assists: 0,
          shots: 0,
          ppToiSeconds: 0,
          ppGoals: 0,
          ppAssists: 0,
          plusMinus: 0,
          pim: 0,
          hits: 0,
          blocks: 0,
        };

      const points = raw.goals + raw.assists;
      const powerPlayPoints = raw.ppGoals + raw.ppAssists;
      const shootingPct =
        raw.shots > 0 ? toRounded(raw.goals / raw.shots) : null;
      const averageToiSeconds =
        raw.gamesPlayed > 0 ? raw.totalToiSeconds / raw.gamesPlayed : null;
      const powerPlayToiSecondsPerGame =
        raw.gamesPlayed > 0 ? raw.ppToiSeconds / raw.gamesPlayed : null;
      const powerPlayPct =
        teamPowerPlayToiSeconds > 0 ? raw.ppToiSeconds / teamPowerPlayToiSeconds : null;

      return {
        playerId: player.playerId,
        playerName: player.playerName,
        positionCode: player.positionCode,
        gamesPlayed: raw.gamesPlayed,
        averageToiSeconds: averageToiSeconds == null ? null : Math.round(averageToiSeconds),
        goals: raw.goals,
        assists: raw.assists,
        points,
        pointsPerGame:
          raw.gamesPlayed > 0 ? toRounded(points / raw.gamesPlayed) : 0,
        shotsOnGoal: raw.shots,
        shootingPct,
        powerPlayToiSecondsPerGame:
          powerPlayToiSecondsPerGame == null
            ? null
            : Math.round(powerPlayToiSecondsPerGame),
        powerPlayPct: toRounded(powerPlayPct),
        powerPlayGoals: raw.ppGoals,
        powerPlayAssists: raw.ppAssists,
        powerPlayPoints,
        plusMinus: raw.plusMinus,
        pim: raw.pim,
        faceoffWinPct: null,
        hits: raw.hits,
        blocks: raw.blocks,
      } satisfies SplitSkaterRow;
    })
    .sort((left, right) => {
      const byPpg = (right.pointsPerGame ?? -1) - (left.pointsPerGame ?? -1);
      if (byPpg !== 0) {
        return byPpg;
      }

      const byPoints = right.points - left.points;
      if (byPoints !== 0) {
        return byPoints;
      }

      return left.playerName.localeCompare(right.playerName);
    });
}

/** Official goalie game logs for the season: credited starts and the
 * league-average SV% for Vollman Quality Starts (decision 40). */
async function fetchOfficialGoalieGameLogs(seasonId: number) {
  return fetchAllSupabasePages<CreditedGoalieStartRow>(({ from, to }) =>
    serviceRoleClient
      .from("wgo_goalie_stats")
      .select("goalie_id, game_id, team_abbreviation, opponent_team_abbrev, games_played, games_started, saves, shots_against")
      .eq("season_id", seasonId)
      .order("game_id", { ascending: true })
      .order("goalie_id", { ascending: true })
      .range(from, to)
  );
}

/** League-average all-situations SV% over the season's regular-season
 * official appearances, pooled by shots. */
export function leagueSavePctFromOfficialLogs(args: {
  logs: readonly CreditedGoalieStartRow[];
  regularSeasonGameIds: ReadonlySet<number>;
}) {
  return calculateLeagueSavePct(
    args.logs
      .filter(
        (row) =>
          row.game_id != null &&
          args.regularSeasonGameIds.has(row.game_id) &&
          row.games_played !== 0
      )
      .map((row) => ({ saves: row.saves, shotsAgainst: row.shots_against }))
  ).savePct;
}

/** Credited starters per game from official logs (one per team). A game
 * with no credited starter is absent, so its starter stays unknown. */
export function creditedStartersByGame(logs: readonly CreditedGoalieStartRow[]) {
  const starters = new Map<number, number[]>();
  for (const row of logs) {
    if (row.game_id == null || row.games_started !== 1) continue;
    starters.set(row.game_id, [...(starters.get(row.game_id) ?? []), row.goalie_id]);
  }
  return starters;
}

type SplitGoalieAggregate = {
  gamesPlayed: number | null;
  gamesStarted: number | null;
  wins: number | null;
  losses: number | null;
  otl: number | null;
  shutouts: number;
  shutoutsUnavailable: boolean;
  qualityStarts: number;
  qualityStartsUnavailable: boolean;
};

/**
 * Per-goalie matchup aggregation. Starts, results and Vollman Quality Starts
 * go to the credited starter only (decision 40). An unresolved start
 * leaves the start count and any affected decisions unknown unless a teammate has credit.
 */
export function aggregateSplitGoalieGames(args: {
  rowsByGame: ReadonlyMap<number, readonly GoalieGameRow[]>;
  creditedStartersByGame: ReadonlyMap<number, readonly number[]>;
  outcomeByGameId: ReadonlyMap<number, string>;
  uncertainGames?: ReadonlySet<number>;
  leagueSavePct: number | null;
}) {
  const aggregateByPlayerId = new Map<number, SplitGoalieAggregate>();
  args.rowsByGame.forEach((rows, gameId) => {
    const possibleAppearances = rows.filter(row => goalieAppearance(row) !== false);
    const appearedIds = new Set(possibleAppearances.map((row) => row.playerId));
    // Team-qualified credits include participants whose box is missing.
    const starters = [...new Set(args.creditedStartersByGame.get(gameId))];
    const starterId = starters.length === 1 && appearedIds.has(starters[0]) ? starters[0] : null;
    const outcome = args.outcomeByGameId.get(gameId);
    const decided = outcome === "WIN" || outcome === "LOSS" || outcome === "TIE";
    for (const row of possibleAppearances) {
      const current =
        aggregateByPlayerId.get(row.playerId) ?? {
          gamesPlayed: 0,
          gamesStarted: 0,
          wins: 0,
          losses: 0,
          otl: 0,
          shutouts: 0,
          shutoutsUnavailable: false,
          qualityStarts: 0,
          qualityStartsUnavailable: false,
        };
      const appeared = goalieAppearance(row) === true;
      current.gamesPlayed = current.gamesPlayed != null && (appeared || starterId === row.playerId)
        ? current.gamesPlayed + 1 : null;

      const conflictingStart = starters.length > 1 && starters.includes(row.playerId);
      const startUnknown = conflictingStart || (row.started === null && starters.length === 0);
      if ((startUnknown || starterId === row.playerId) && safeNumber(row.goalsAgainst) === 0) {
        const otherRows = possibleAppearances.filter(other => other.playerId !== row.playerId);
        if (!startUnknown && otherRows.length === 0 && !args.uncertainGames?.has(gameId)) current.shutouts += 1;
        else if (conflictingStart || !otherRows.some(other => goalieAppearance(other) === true)) {
          current.shutoutsUnavailable = true;
        }
      }

      if (starterId == null) {
        if (startUnknown) {
          current.gamesStarted = null;
          if (conflictingStart || decided) {
            current.wins = null;
            current.losses = null;
            current.otl = null;
          }
        }
        current.qualityStartsUnavailable = true;
      } else if (starterId === row.playerId) {
        if (current.gamesStarted != null) current.gamesStarted += 1;
        const saveShots = parseSaveShotsAgainst(row.saveShotsAgainst);

        const qualityStart = classifyVollmanQualityStart(
          {
            started: true,
            saves: saveShots?.saves ?? null,
            shotsAgainst: saveShots?.shotsAgainst ?? null,
            goalsAgainst: row.goalsAgainst ?? null,
          },
          args.leagueSavePct
        );
        if (qualityStart == null) current.qualityStartsUnavailable = true;
        else if (qualityStart) current.qualityStarts += 1;

        if (outcome === "WIN" && current.wins != null) {
          current.wins += 1;
        } else if (outcome === "LOSS" && current.losses != null) {
          current.losses += 1;
        } else if (outcome === "TIE" && current.otl != null) {
          current.otl += 1;
        }
      }

      aggregateByPlayerId.set(row.playerId, current);
    }
  });
  return aggregateByPlayerId;
}

export async function buildGoalieRows(args: {
  teamId: number;
  rosterPlayers: readonly PlayerDirectoryEntry[];
  opponentTeamId: number;
  games: readonly GameRow[];
  officialLogs: readonly CreditedGoalieStartRow[];
}): Promise<SplitGoalieRow[]> {
  const goalies = args.rosterPlayers.filter((player) => player.positionCode === "G");
  const teamGames = args.games
    .filter(
      (game) =>
        ((game.homeTeamId === args.teamId &&
          game.awayTeamId === args.opponentTeamId) ||
          (game.awayTeamId === args.teamId &&
            game.homeTeamId === args.opponentTeamId))
    );
  const teamGameIds = teamGames.map((game) => game.id);

  const [goalieRows, outcomeByGameId] = await Promise.all([
    fetchGoalieRowsForGames(teamGameIds),
    fetchGameOutcomesForTeam({
      teamId: args.teamId,
      gameIds: teamGameIds,
    }),
  ]);
  const { rows: qualifiedRows, missing, logs, unresolved, uncertainGames } = matchGoalieBoxes({
    goalieRows,
    officialLogs: args.officialLogs,
    gamesById: new Map(teamGames.map(game => [game.id, game])),
    playersById: new Map(goalies.map(goalie => [goalie.playerId, goalie])),
    rosterTeamId: args.teamId,
  });
  const rowsByGame = new Map<number, GoalieGameRow[]>();
  for (const row of qualifiedRows) {
    if (row.appearance === false) {
      continue;
    }

    const existing = rowsByGame.get(row.gameId) ?? [];
    existing.push(row);
    rowsByGame.set(row.gameId, existing);
  }

  const regularSeasonGameIds = new Set(
    args.games.filter((game) => game.type === 2).map((game) => game.id)
  );
  const startersByGame = creditedStartersByGame(logs);
  const aggregateByPlayerId = aggregateSplitGoalieGames({
    rowsByGame,
    creditedStartersByGame: startersByGame,
    uncertainGames,
    outcomeByGameId,
    leagueSavePct: leagueSavePctFromOfficialLogs({
      logs: args.officialLogs,
      regularSeasonGameIds,
    }),
  });

  return goalies
    .map((goalie) => {
      const aggregate = aggregateByPlayerId.get(goalie.playerId);
      const gamesPlayed = aggregate ? aggregate.gamesPlayed : 0;
      const gamesStarted = aggregate ? aggregate.gamesStarted : 0;

      const rawRows = qualifiedRows.filter(
        (row) => row.playerId === goalie.playerId && row.appearance !== false
      );
      const gaps = missing.filter(log => log.goalie_id === goalie.playerId);
      const identityIncomplete = unresolved.has(`${goalie.playerId}:${args.opponentTeamId}`);
      if (gaps.length || identityIncomplete) {
        // Unassigned games stay separate. An ambiguous box on this team makes both counts uncertain.
        const startCredit = (gameId: number, flag: number | null | undefined) =>
          flag === 1 && (startersByGame.get(gameId)?.length ?? 0) > 1 ? null : flag;
        const starts = [
          ...rawRows.map(row => startCredit(row.gameId, row.started)),
          ...gaps.map(log => startCredit(log.game_id, log.games_started)),
        ];
        const appearancesKnown = starts.length > 0 && rawRows.every(row => row.appearance === true);
        return {
          playerId: goalie.playerId,
          playerName: goalie.playerName,
          ...(gaps.length ? { missingBoxScores: gaps.length } : {}),
          ...(identityIncomplete ? { identityIncomplete: true } : {}),
          gamesPlayed: appearancesKnown ? starts.length : null,
          gamesStarted: appearancesKnown && starts.every(value => value === 0 || value === 1)
            ? starts.filter(value => value === 1).length : null,
          wins: null,
          losses: null,
          otl: null,
          goalsAllowed: null,
          shotsAgainst: null,
          savePct: null,
          goalsAllowedAverage: null,
          shutouts: null,
          qualityStarts: null,
          qualityStartsPct: null,
        } satisfies SplitGoalieRow;
      }
      const totals = rawRows.reduce(
        (acc, row) => {
          const saveShots = parseSaveShotsAgainst(row.saveShotsAgainst);
          const seconds = parseToiToSeconds(row.toi);
          acc.shotsAgainst = acc.shotsAgainst != null && saveShots ? acc.shotsAgainst + saveShots.shotsAgainst : null;
          acc.saves = acc.saves != null && saveShots ? acc.saves + saveShots.saves : null;
          acc.goalsAgainst += safeNumber(row.goalsAgainst);
          acc.toiSeconds = acc.toiSeconds != null && seconds != null ? acc.toiSeconds + seconds : null;
          return acc;
        },
        {
          shotsAgainst: 0 as number | null,
          saves: 0 as number | null,
          goalsAgainst: 0,
          toiSeconds: 0 as number | null,
        }
      );

      return {
        playerId: goalie.playerId,
        playerName: goalie.playerName,
        gamesPlayed,
        gamesStarted,
        wins: aggregate ? aggregate.wins : 0,
        losses: aggregate ? aggregate.losses : 0,
        otl: aggregate ? aggregate.otl : 0,
        goalsAllowed: totals.goalsAgainst,
        shotsAgainst: totals.shotsAgainst,
        savePct:
          totals.shotsAgainst != null && totals.shotsAgainst > 0 && totals.saves != null
            ? toRounded(totals.saves / totals.shotsAgainst) : null,
        goalsAllowedAverage:
          totals.toiSeconds != null && totals.toiSeconds > 0
            ? toRounded((totals.goalsAgainst * 3600) / totals.toiSeconds)
            : null,
        shutouts: aggregate?.shutoutsUnavailable ? null : aggregate?.shutouts ?? 0,
        qualityStarts: aggregate?.qualityStartsUnavailable ? null : aggregate?.qualityStarts ?? 0,
        // Vollman Quality Start % over credited starts; unavailable when any
        // appearance lacks a credited starter or a classifiable start.
        qualityStartsPct:
          gamesStarted != null && gamesStarted > 0 && !aggregate?.qualityStartsUnavailable
            ? toRounded((aggregate?.qualityStarts ?? 0) / gamesStarted)
            : null,
      } satisfies SplitGoalieRow;
    })
    .sort((left, right) => {
      const bySavePct = (right.savePct ?? -1) - (left.savePct ?? -1);
      if (bySavePct !== 0) {
        return bySavePct;
      }

      const byShotsAgainst = (right.shotsAgainst ?? -1) - (left.shotsAgainst ?? -1);
      if (byShotsAgainst !== 0) {
        return byShotsAgainst;
      }

      return left.playerName.localeCompare(right.playerName);
    });
}

export async function buildSplitsSurface(args: {
  teamAbbreviation?: string | null;
  opponentAbbreviation?: string | null;
  includeLanding?: boolean;
}): Promise<SplitsApiResponse> {
  const teamOptions = getAllTeamOptions();
  const selectedTeam = resolveTeamLookup(args.teamAbbreviation);
  const selectedOpponent = resolveTeamLookup(args.opponentAbbreviation);
  const includeLanding = args.includeLanding ?? true;

  if (args.teamAbbreviation != null && !selectedTeam) {
    throw new Error("Unknown team abbreviation.");
  }

  if (args.opponentAbbreviation != null && !selectedOpponent) {
    throw new Error("Unknown opponent abbreviation.");
  }

  if (
    selectedTeam &&
    selectedOpponent &&
    selectedTeam.abbreviation === selectedOpponent.abbreviation
  ) {
    throw new Error("Team and opponent must be different.");
  }

  const currentSeason = await fetchCurrentSeasonContext();
  const [playerDirectory, games, strengthRows, teamStrengthRows] = await Promise.all([
    fetchPlayerDirectoryForTeam({
      currentSeasonId: currentSeason.id,
      teamId: includeLanding ? undefined : selectedTeam?.id,
    }),
    fetchCurrentSeasonGames(currentSeason.id),
    fetchStrengthRowsForSeason({
      seasonStartDate: currentSeason.startDate,
      seasonEndDate: currentSeason.endDate,
      teamId: includeLanding ? undefined : selectedTeam?.id,
    }),
    fetchTeamStrengthRowsForSeason({
      seasonStartDate: currentSeason.startDate,
      seasonEndDate: currentSeason.endDate,
      teamId: includeLanding ? undefined : selectedTeam?.id,
    }),
  ]);

  const effectiveOpponentAbbreviation = resolveEffectiveOpponentAbbreviation({
    selectedTeam,
    selectedOpponent,
    teamOptions,
    strengthRows,
  });
  const effectiveOpponent =
    effectiveOpponentAbbreviation == null
      ? null
      : resolveTeamLookup(effectiveOpponentAbbreviation);

  const gamesById = new Map(games.map((game) => [game.id, game]));
  const [allGoalieRows, officialLogs] = await Promise.all([
    includeLanding ? fetchGoalieRowsForGames(games.map((game) => game.id)) : [],
    includeLanding || (selectedTeam && effectiveOpponent)
      ? fetchOfficialGoalieGameLogs(currentSeason.id)
      : [],
  ]);

  const rosterPlayers =
    selectedTeam == null
      ? []
      : playerDirectory.byTeamId.get(selectedTeam.id) ?? [];

  const roster =
    selectedTeam != null && effectiveOpponent != null
      ? {
          skaters: await buildSkaterRows({
            rosterPlayers,
            opponentTeamId: effectiveOpponent.id,
            strengthRows,
            teamStrengthRows,
          }),
          goalies: await buildGoalieRows({
            teamId: selectedTeam.id,
            rosterPlayers,
            opponentTeamId: effectiveOpponent.id,
            games,
            officialLogs,
          }),
        }
      : null;

  return {
    generatedAt: new Date().toISOString(),
    seasonId: currentSeason.id,
    teamOptions,
    selection: {
      teamAbbreviation: selectedTeam?.abbreviation ?? null,
      opponentAbbreviation: selectedOpponent?.abbreviation ?? null,
      effectiveOpponentAbbreviation,
    },
    landing: {
      topSkaters: includeLanding
        ? buildLandingSkaterLeaders({
            strengthRows,
            playerDirectory,
          })
        : [],
      topGoalies: includeLanding
        ? buildLandingGoalieLeaders({
            goalieRows: allGoalieRows,
            officialLogs,
            gamesById,
            playerDirectory,
          })
        : [],
    },
    ppShotShare:
      selectedTeam == null
        ? []
        : buildTeamPpShotShare({
            rosterPlayers,
            strengthRows,
            teamId: selectedTeam.id,
          }),
    roster,
  };
}

export function getSplitsTeamOptions() {
  return getAllTeamOptions();
}
