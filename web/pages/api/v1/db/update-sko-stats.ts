// @ts-nocheck
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { withNhlOffSeasonSkip } from "lib/cron/nhlOffSeason";
import { normalizeDependencyError } from "lib/cron/normalizeDependencyError";
import { NextApiRequest, NextApiResponse } from "next";
import supabase from "lib/supabase/server";
import Fetch from "lib/cors-fetch";
import { format, parseISO, addDays, isBefore } from "date-fns";
import {
  getCurrentSeason,
  isValidNhlSeasonId,
  resolveLatestStartedSeasonIdForDate,
} from "lib/NHL/server";
import { Database } from "lib/supabase/database-generated.types";
import {
  WGOSummarySkaterStat,
  WGOSkatersBio,
  WGORealtimeSkaterStat,
  WGOFaceoffSkaterStat,
  WGOFaceOffWinLossSkaterStat,
  WGOGoalsForAgainstSkaterStat,
  WGOPenaltySkaterStat,
  WGOPenaltyKillSkaterStat,
  WGOPowerPlaySkaterStat,
  WGOPuckPossessionSkaterStat,
  WGOSatCountSkaterStat,
  WGOSatPercentageSkaterStat,
  WGOScoringRatesSkaterStat,
  WGOScoringCountsSkaterStat,
  WGOShotTypeSkaterStat,
  WGOToiSkaterStat,
  WGOSkaterStat,
} from "lib/NHL/types";
import adminOnly from "utils/adminOnlyMiddleware";
import { normalizeShiftIntervals } from "lib/supabase/Upserts/nhlShiftStints";
import { readNhlStatsPage } from "lib/NHL/canonicalStatsCayenne";

/**
 * Query params:
 * - runMode: optional `incremental` or `full`; defaults to incremental when no other mode is given.
 * - full / all: optional truthy flag for a full-season all-player refresh.
 * - date: optional YYYY-MM-DD single-day refresh.
 * - playerId: optional targeted player refresh id.
 * - playerFullName: optional targeted player refresh name.
 *
 * Cron-safe default:
 * - no params => current-season incremental refresh from the latest stored date through today
 *
 * Cron-safe static URLs:
 * - /api/v1/db/update-sko-stats
 * - /api/v1/db/update-sko-stats?full=1
 */

// Define the structure of the NHL API response for skater stats
interface NHLApiResponse {
  data:
    | WGOSummarySkaterStat[]
    | WGOSkatersBio[]
    | WGORealtimeSkaterStat[]
    | WGOFaceoffSkaterStat[]
    | WGOFaceOffWinLossSkaterStat[]
    | WGOGoalsForAgainstSkaterStat[]
    | WGOPenaltySkaterStat[]
    | WGOPenaltyKillSkaterStat[]
    | WGOPowerPlaySkaterStat[]
    | WGOPuckPossessionSkaterStat[]
    | WGOSatCountSkaterStat[]
    | WGOSatPercentageSkaterStat[]
    | WGOScoringRatesSkaterStat[]
    | WGOScoringCountsSkaterStat[]
    | WGOShotTypeSkaterStat[]
    | WGOToiSkaterStat[];
}

type SkoSkaterStatsInsert =
  Database["public"]["Tables"]["sko_skater_stats"]["Insert"];

const SKO_SKATER_STATS_COLUMNS = [
  "player_id",
  "player_name",
  "date",
  "season_id",
  "position_code",
  "games_played",
  "goals",
  "assists",
  "points",
  "shots",
  "shooting_percentage",
  "time_on_ice",
  "on_ice_shooting_pct",
  "zone_start_pct",
  "pp_toi_pct_per_game",
  "es_goals_for",
  "pp_goals_for",
  "sh_goals_for",
  "total_primary_assists",
  "total_secondary_assists",
  "ipp",
  "sog_per_60",
  "assists_5v5",
  "assists_per_60_5v5",
  "primary_assists_5v5",
  "primary_assists_per_60_5v5",
  "secondary_assists_5v5",
  "secondary_assists_per_60_5v5",
] as const;

export function projectSkoSkaterStatsRow(
  payload: Record<string, unknown>,
): SkoSkaterStatsInsert {
  const projected: Record<string, unknown> = {};

  for (const column of SKO_SKATER_STATS_COLUMNS) {
    if (Object.prototype.hasOwnProperty.call(payload, column)) {
      const value = payload[column];
      if (value !== undefined) projected[column] = value;
    }
  }

  return projected as SkoSkaterStatsInsert;
}

function finiteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : null;
}

export type SkoIppUnavailableReason =
  | "single_game_window"
  | "points_missing"
  | "on_ice_goals_for_component_missing"
  | "no_on_ice_goals_for"
  | "points_include_goals_while_off_ice";

type SkoIppWindowRow = {
  points: unknown;
  es_goals_for: unknown;
  pp_goals_for: unknown;
  sh_goals_for: unknown;
};

/**
 * Decision 141: IPP = Σ points ÷ Σ on-ice goals for (ES + PP + SH) × 100 over a pooled
 * multi-game window, never one game. Every part must be known (rule 5). On-ice GF is
 * shift-based, so points can include assists on goals scored after the player changed off;
 * when the window's points exceed its on-ice GF the IPP is null with that reason.
 */
export function pooledSkoIpp(rows: SkoIppWindowRow[]): {
  ipp: number | null;
  reason: SkoIppUnavailableReason | null;
} {
  if (rows.length < 2) return { ipp: null, reason: "single_game_window" };
  let points = 0;
  let onIceGoalsFor = 0;
  for (const row of rows) {
    const rowPoints = finiteNumberOrNull(row.points);
    if (rowPoints === null) return { ipp: null, reason: "points_missing" };
    const parts = [row.es_goals_for, row.pp_goals_for, row.sh_goals_for].map(
      finiteNumberOrNull,
    );
    if (parts.some((part) => part === null)) {
      return { ipp: null, reason: "on_ice_goals_for_component_missing" };
    }
    points += rowPoints;
    onIceGoalsFor += (parts as number[]).reduce((sum, part) => sum + part, 0);
  }
  if (onIceGoalsFor <= 0) return { ipp: null, reason: "no_on_ice_goals_for" };
  if (points > onIceGoalsFor) {
    return { ipp: null, reason: "points_include_goals_while_off_ice" };
  }
  return { ipp: (points / onIceGoalsFor) * 100, reason: null };
}

type ShiftRowInput = Parameters<typeof normalizeShiftIntervals>[0][number] & {
  type_code?: number | null;
};

type GoalEventInput = {
  game_id: number | null;
  period_number: number | null;
  period_seconds_elapsed: number | null;
  event_owner_team_id: number | null;
  period_type?: string | null;
};

export type ShiftOnIceGoalCounts = { goalsFor: number; goalsAgainst: number };

/**
 * Shift-based on-ice goals for/against for one player in one game. A goal at the second a
 * shift ends counts for that shift; one at the second a shift starts does not (shift-chart
 * convention, as in `findShiftStintAtTime`). Shootout goals are not on-ice goals. No shift
 * rows, or a goal with an unknown time or team, → null (unknown).
 */
export function shiftOnIceGoalCounts({
  playerId,
  shiftRows,
  goalEvents,
}: {
  playerId: number;
  shiftRows: ShiftRowInput[];
  goalEvents: GoalEventInput[];
}): ShiftOnIceGoalCounts | null {
  const intervals = normalizeShiftIntervals(
    shiftRows.filter((row) => row.type_code !== 505),
  ).filter((interval) => interval.playerId === playerId);
  if (!intervals.length) return null;
  const { gameId, teamId } = intervals[0];
  let goalsFor = 0;
  let goalsAgainst = 0;
  for (const event of goalEvents) {
    if (event.game_id !== gameId || event.period_type === "SO") continue;
    const period = finiteNumberOrNull(event.period_number);
    const second = finiteNumberOrNull(event.period_seconds_elapsed);
    const owner = finiteNumberOrNull(event.event_owner_team_id);
    if (period === null || second === null || owner === null) return null;
    const onIce = intervals.some(
      (interval) =>
        interval.period === period &&
        interval.startSecond < second &&
        second <= interval.endSecond,
    );
    if (!onIce) continue;
    if (owner === teamId) goalsFor += 1;
    else goalsAgainst += 1;
  }
  return { goalsFor, goalsAgainst };
}

const ZERO_ON_ICE_GOALS_FOR = {
  evenStrengthGoalsFor: 0,
  powerPlayGoalFor: 0,
  shortHandedGoalsFor: 0,
};

export type GoalsForAgainstResolution =
  | "report_row"
  | "shift_confirmed_zero"
  | "unknown_no_ice_time"
  | "unknown_no_shift_count"
  | "unknown_shift_count_nonzero";

/**
 * Decision 142: the NHL goalsForAgainst report omits a skater who was on ice for no goals.
 * A missing row becomes 0/0/0 only when he had ice time, has shift rows, and the shift-based
 * count is 0 for and 0 against; otherwise the on-ice goals stay unknown.
 */
export function resolveGoalsForAgainstStat<T>({
  reportRow,
  timeOnIceSeconds,
  shiftCounts,
}: {
  reportRow: T | undefined;
  timeOnIceSeconds: number | null;
  shiftCounts: ShiftOnIceGoalCounts | null;
}): {
  stat: T | typeof ZERO_ON_ICE_GOALS_FOR | undefined;
  resolution: GoalsForAgainstResolution;
} {
  if (reportRow) return { stat: reportRow, resolution: "report_row" };
  if (timeOnIceSeconds === null || timeOnIceSeconds <= 0) {
    return { stat: undefined, resolution: "unknown_no_ice_time" };
  }
  if (!shiftCounts) return { stat: undefined, resolution: "unknown_no_shift_count" };
  if (shiftCounts.goalsFor === 0 && shiftCounts.goalsAgainst === 0) {
    return { stat: { ...ZERO_ON_ICE_GOALS_FOR }, resolution: "shift_confirmed_zero" };
  }
  return { stat: undefined, resolution: "unknown_shift_count_nonzero" };
}

/**
 * Reads stored shift rows for these players on this date and the goal events of their games,
 * and returns each player's shift-based on-ice goal counts (null when unknown). Two bounded
 * queries, only for players missing a goalsForAgainst row.
 */
export async function loadShiftOnIceGoalCounts(
  client: Pick<typeof supabase, "from">,
  date: string,
  playerIds: number[],
): Promise<Map<number, ShiftOnIceGoalCounts | null>> {
  const counts = new Map<number, ShiftOnIceGoalCounts | null>();
  if (!playerIds.length) return counts;
  const { data: shiftRows, error: shiftError } = await (client as any)
    .from("nhl_api_shift_rows")
    .select(
      "game_id,shift_id,team_id,player_id,period,start_seconds,end_seconds,duration_seconds,season_id,shift_number,game_date,type_code",
    )
    .eq("game_date", date)
    .in("player_id", playerIds);
  if (shiftError) throw shiftError;
  const shifts = (shiftRows ?? []) as ShiftRowInput[];
  const gameIds = Array.from(new Set(shifts.map((row) => Number(row.game_id))));
  let goalEvents: GoalEventInput[] = [];
  if (gameIds.length) {
    const { data, error } = await (client as any)
      .from("nhl_api_pbp_events")
      .select(
        "game_id,period_number,period_seconds_elapsed,event_owner_team_id,period_type",
      )
      .in("game_id", gameIds)
      .eq("type_code", 505);
    if (error) throw error;
    goalEvents = (data ?? []) as GoalEventInput[];
  }
  for (const playerId of playerIds) {
    counts.set(
      playerId,
      shiftOnIceGoalCounts({
        playerId,
        shiftRows: shifts.filter((row) => Number(row.player_id) === playerId),
        goalEvents,
      }),
    );
  }
  return counts;
}

export function buildSkoSkaterStatsRow({
  stat,
  goalsForAgainstStat,
  powerPlayStat,
  puckPossessionStat,
  scoringRatesStat,
  scoringPerGameStat,
  timeOnIceStat,
  formattedDate,
  seasonId,
}: {
  stat: WGOSummarySkaterStat;
  goalsForAgainstStat?: Pick<
    WGOGoalsForAgainstSkaterStat,
    "evenStrengthGoalsFor" | "powerPlayGoalFor" | "shortHandedGoalsFor"
  >;
  powerPlayStat?: WGOPowerPlaySkaterStat;
  puckPossessionStat?: WGOPuckPossessionSkaterStat;
  scoringRatesStat?: WGOScoringRatesSkaterStat;
  scoringPerGameStat?: WGOScoringCountsSkaterStat;
  timeOnIceStat?: WGOToiSkaterStat;
  formattedDate: string;
  seasonId: number;
}): SkoSkaterStatsInsert {
  if (!isValidNhlSeasonId(seasonId)) {
    throw new Error(`Invalid NHL season id for SKO ingest: ${seasonId}`);
  }

  const timeOnIceSeconds = finiteNumberOrNull(timeOnIceStat?.timeOnIce);
  const shots = finiteNumberOrNull(stat.shots);
  const points = finiteNumberOrNull(stat.points);
  const timeOnIceMinutes =
    timeOnIceSeconds !== null && timeOnIceSeconds > 0
      ? timeOnIceSeconds / 60
      : null;

  return {
    player_id: stat.playerId,
    player_name: stat.skaterFullName,
    date: formattedDate,
    season_id: seasonId,
    position_code: stat.positionCode ?? null,
    games_played: finiteNumberOrNull(stat.gamesPlayed),
    goals: finiteNumberOrNull(stat.goals),
    assists: finiteNumberOrNull(stat.assists),
    points,
    shots,
    shooting_percentage: finiteNumberOrNull(stat.shootingPct),
    time_on_ice: timeOnIceSeconds,
    on_ice_shooting_pct: finiteNumberOrNull(
      puckPossessionStat?.onIceShootingPct,
    ),
    zone_start_pct: finiteNumberOrNull(puckPossessionStat?.zoneStartPct),
    pp_toi_pct_per_game: finiteNumberOrNull(
      powerPlayStat?.ppTimeOnIcePctPerGame,
    ),
    es_goals_for: finiteNumberOrNull(goalsForAgainstStat?.evenStrengthGoalsFor),
    pp_goals_for: finiteNumberOrNull(goalsForAgainstStat?.powerPlayGoalFor),
    sh_goals_for: finiteNumberOrNull(goalsForAgainstStat?.shortHandedGoalsFor),
    total_primary_assists: finiteNumberOrNull(
      scoringPerGameStat?.totalPrimaryAssists,
    ),
    total_secondary_assists: finiteNumberOrNull(
      scoringPerGameStat?.totalSecondaryAssists,
    ),
    // Decision 141: never a per-game IPP; pool a multi-game window with `pooledSkoIpp`.
    ipp: null,
    sog_per_60:
      shots !== null && timeOnIceMinutes
        ? (shots / timeOnIceMinutes) * 60
        : null,
    assists_5v5: finiteNumberOrNull(scoringRatesStat?.assists5v5),
    assists_per_60_5v5: finiteNumberOrNull(scoringRatesStat?.assistsPer605v5),
    primary_assists_5v5: finiteNumberOrNull(
      scoringRatesStat?.primaryAssists5v5,
    ),
    primary_assists_per_60_5v5: finiteNumberOrNull(
      scoringRatesStat?.primaryAssistsPer605v5,
    ),
    secondary_assists_5v5: finiteNumberOrNull(
      scoringRatesStat?.secondaryAssists5v5,
    ),
    secondary_assists_per_60_5v5: finiteNumberOrNull(
      scoringRatesStat?.secondaryAssistsPer605v5,
    ),
  };
}

export async function upsertSkoSkaterStats(
  client: typeof supabase,
  payload: SkoSkaterStatsInsert | SkoSkaterStatsInsert[],
) {
  const canonicalPayload = Array.isArray(payload)
    ? payload.map((row) =>
        projectSkoSkaterStatsRow(row as Record<string, unknown>),
      )
    : projectSkoSkaterStatsRow(payload as Record<string, unknown>);
  const { error } = await client
    .from("sko_skater_stats")
    .upsert(canonicalPayload);
  if (error) throw error;
}

export function hasFullSkoSourcePage(
  pageLengths: number[],
  limit: number,
): boolean {
  return pageLengths.some((length) => length >= limit);
}

export function buildSkoSourceIngestDiagnostics({
  requestedDate,
  primaryPlayerIds,
  sourceFamilyPlayerIds,
  attemptedRows,
  upsertedRows,
  today = format(new Date(), "yyyy-MM-dd"),
}: {
  requestedDate: string;
  primaryPlayerIds: number[];
  sourceFamilyPlayerIds: Record<string, number[]>;
  attemptedRows: number;
  upsertedRows: number;
  today?: string;
}) {
  const uniquePrimaryIds = Array.from(new Set(primaryPlayerIds)).sort(
    (left, right) => left - right,
  );
  const sourceFamilyRows: Record<string, number> = {};
  const missingPlayersByFamily: Record<string, number> = {};

  for (const family of Object.keys(sourceFamilyPlayerIds).sort()) {
    const familyIds = new Set(sourceFamilyPlayerIds[family]);
    sourceFamilyRows[family] = sourceFamilyPlayerIds[family].length;
    missingPlayersByFamily[family] = uniquePrimaryIds.filter(
      (playerId) => !familyIds.has(playerId),
    ).length;
  }

  const latestSourceDate = uniquePrimaryIds.length ? requestedDate : null;
  const ageDaysFromToday = latestSourceDate
    ? Math.max(
        0,
        Math.round(
          (Date.parse(`${today}T00:00:00Z`) -
            Date.parse(`${latestSourceDate}T00:00:00Z`)) /
            86_400_000,
        ),
      )
    : null;

  return {
    freshness: {
      requestedDate,
      latestSourceDate,
      ageDaysFromToday,
      empty: uniquePrimaryIds.length === 0,
    },
    coverage: {
      discoveredPlayers: uniquePrimaryIds.length,
      sourceFamilyRows,
      missingPlayersByFamily,
      missingPlayerAssociations: Object.values(missingPlayersByFamily).reduce(
        (sum, count) => sum + count,
        0,
      ),
    },
    write: {
      attemptedRows,
      upsertedRows,
      partial: upsertedRows !== attemptedRows,
    },
  };
}

export function aggregateSkoSourceIngestDiagnostics(
  diagnostics: ReturnType<typeof buildSkoSourceIngestDiagnostics>[],
) {
  const sourceFamilyRows: Record<string, number> = {};
  const missingPlayersByFamily: Record<string, number> = {};
  let latestSourceDate: string | null = null;

  for (const diagnostic of diagnostics) {
    if (
      diagnostic.freshness.latestSourceDate &&
      (!latestSourceDate ||
        diagnostic.freshness.latestSourceDate > latestSourceDate)
    ) {
      latestSourceDate = diagnostic.freshness.latestSourceDate;
    }
    for (const [family, count] of Object.entries(
      diagnostic.coverage.sourceFamilyRows,
    )) {
      sourceFamilyRows[family] = (sourceFamilyRows[family] ?? 0) + count;
    }
    for (const [family, count] of Object.entries(
      diagnostic.coverage.missingPlayersByFamily,
    )) {
      missingPlayersByFamily[family] =
        (missingPlayersByFamily[family] ?? 0) + count;
    }
  }

  return {
    freshness: {
      latestSourceDate,
      emptySourceDates: diagnostics.filter(
        (diagnostic) => diagnostic.freshness.empty,
      ).length,
    },
    coverage: {
      playerDateRows: diagnostics.reduce(
        (sum, diagnostic) => sum + diagnostic.coverage.discoveredPlayers,
        0,
      ),
      sourceFamilyRows,
      missingPlayersByFamily,
      missingPlayerAssociations: Object.values(missingPlayersByFamily).reduce(
        (sum, count) => sum + count,
        0,
      ),
    },
    write: {
      attemptedRows: diagnostics.reduce(
        (sum, diagnostic) => sum + diagnostic.write.attemptedRows,
        0,
      ),
      upsertedRows: diagnostics.reduce(
        (sum, diagnostic) => sum + diagnostic.write.upsertedRows,
        0,
      ),
      partial: diagnostics.some((diagnostic) => diagnostic.write.partial),
    },
  };
}

export function isTruthyQueryFlag(
  value: string | string[] | undefined,
): boolean {
  if (typeof value === "string") {
    return ["1", "true", "all", "full", "yes"].includes(value.toLowerCase());
  }

  if (Array.isArray(value)) {
    return value.some((entry) => isTruthyQueryFlag(entry));
  }

  return false;
}

export function resolveSkaterIncrementalWindow({
  seasonStartDate,
  seasonEndDate,
  latestStoredDate,
  today = format(new Date(), "yyyy-MM-dd"),
}: {
  seasonStartDate: string;
  seasonEndDate: string;
  latestStoredDate: string | null;
  today?: string;
}): {
  startDate: string | null;
  endDate: string;
  upToDate: boolean;
} {
  const endDate = today < seasonEndDate ? today : seasonEndDate;
  const startDate =
    latestStoredDate && latestStoredDate >= seasonStartDate
      ? format(addDays(parseISO(latestStoredDate), 1), "yyyy-MM-dd")
      : seasonStartDate;

  if (startDate > endDate) {
    return {
      startDate: null,
      endDate,
      upToDate: true,
    };
  }

  return {
    startDate,
    endDate,
    upToDate: false,
  };
}

async function getLatestSkaterStatsDateForSeason(
  seasonId: number,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("sko_skater_stats")
    .select("date")
    .eq("season_id", seasonId)
    .order("date", { ascending: false })
    .limit(1);

  if (error) {
    throw new Error(
      `Failed to determine latest sko_skater_stats date for season ${seasonId}: ${error.message}`,
    );
  }

  return data?.[0]?.date ?? null;
}

// Fetch all skater data for a specific date with a limit on the number of records
async function fetchAllDataForDate(
  formattedDate: string,
  limit: number,
): Promise<{
  skaterStats: WGOSummarySkaterStat[];
  skatersBio: WGOSkatersBio[];
  miscSkaterStats: WGORealtimeSkaterStat[];
  faceOffStats: WGOFaceoffSkaterStat[];
  faceoffWinLossStats: WGOFaceOffWinLossSkaterStat[];
  goalsForAgainstStats: WGOGoalsForAgainstSkaterStat[];
  penaltiesStats: WGOPenaltySkaterStat[];
  penaltyKillStats: WGOPenaltyKillSkaterStat[];
  powerPlayStats: WGOPowerPlaySkaterStat[];
  puckPossessionStats: WGOPuckPossessionSkaterStat[];
  satCountsStats: WGOSatCountSkaterStat[];
  satPercentagesStats: WGOSatPercentageSkaterStat[];
  scoringRatesStats: WGOScoringRatesSkaterStat[];
  scoringPerGameStats: WGOScoringCountsSkaterStat[];
  shotTypeStats: WGOShotTypeSkaterStat[];
  timeOnIceStats: WGOToiSkaterStat[];
}> {
  let start = 0;
  let moreDataAvailable = true;
  let skaterStats: WGOSummarySkaterStat[] = [];
  let skatersBio: WGOSkatersBio[] = [];
  let miscSkaterStats: WGORealtimeSkaterStat[] = [];
  let faceOffStats: WGOFaceoffSkaterStat[] = [];
  let faceoffWinLossStats: WGOFaceOffWinLossSkaterStat[] = [];
  let goalsForAgainstStats: WGOGoalsForAgainstSkaterStat[] = [];
  let penaltiesStats: WGOPenaltySkaterStat[] = [];
  let penaltyKillStats: WGOPenaltyKillSkaterStat[] = [];
  let powerPlayStats: WGOPowerPlaySkaterStat[] = [];
  let puckPossessionStats: WGOPuckPossessionSkaterStat[] = [];
  let satCountsStats: WGOSatCountSkaterStat[] = [];
  let satPercentagesStats: WGOSatPercentageSkaterStat[] = [];
  let scoringRatesStats: WGOScoringRatesSkaterStat[] = [];
  let scoringPerGameStats: WGOScoringCountsSkaterStat[] = [];
  let shotTypeStats: WGOShotTypeSkaterStat[] = [];
  let timeOnIceStats: WGOToiSkaterStat[] = [];

  // Loop to fetch all pages of data from the API
  while (moreDataAvailable) {
    // Construct the URL for fetching skater stats
    const skaterStatsUrl = `https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22points%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goals%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22assists%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const skaterBioUrl = `https://api.nhle.com/stats/rest/en/skater/bios?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22lastName%22,%22direction%22:%22ASC_CI%22%7D,%7B%22property%22:%22skaterFullName%22,%22direction%22:%22ASC_CI%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const miscSkaterStatsUrl = `https://api.nhle.com/stats/rest/en/skater/realtime?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22hits%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const faceOffStatsUrl = `https://api.nhle.com/stats/rest/en/skater/faceoffpercentages?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22totalFaceoffs%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const faceoffWinLossUrl = `https://api.nhle.com/stats/rest/en/skater/faceoffwins?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22totalFaceoffWins%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22faceoffWinPct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const goalsForAgainstUrl = `https://api.nhle.com/stats/rest/en/skater/goalsForAgainst?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22evenStrengthGoalDifference%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const penaltiesUrl = `https://api.nhle.com/stats/rest/en/skater/penalties?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22penaltyMinutes%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const penaltyKillUrl = `https://api.nhle.com/stats/rest/en/skater/penaltykill?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22shTimeOnIce%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const powerPlayUrl = `https://api.nhle.com/stats/rest/en/skater/powerplay?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22ppTimeOnIce%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const puckPossessionUrl = `https://api.nhle.com/stats/rest/en/skater/puckPossessions?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22satPct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const satCountsUrl = `https://api.nhle.com/stats/rest/en/skater/summaryshooting?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22satTotal%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22usatTotal%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const satPercentagesUrl = `https://api.nhle.com/stats/rest/en/skater/percentages?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22satPercentage%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const scoringRatesUrl = `https://api.nhle.com/stats/rest/en/skater/scoringRates?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22pointsPer605v5%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goalsPer605v5%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const scoringPerGameUrl = `https://api.nhle.com/stats/rest/en/skater/scoringpergame?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22pointsPerGame%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goalsPerGame%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const shotTypeUrl = `https://api.nhle.com/stats/rest/en/skater/shottype?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22shootingPct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22shootingPctBat%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;
    const timeOnIceUrl = `https://api.nhle.com/stats/rest/en/skater/timeonice?isAggregate=true&isGame=true&sort=%5B%7B%22property%22:%22timeOnIce%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=${limit}&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2`;

    // Fetch data from the URL in parallel using Promise.all
    const [
      skaterStatsResponse,
      bioStatsResponse,
      miscSkaterStatsResponse,
      faceOffStatsResponse,
      faceoffWinLossResponse,
      goalsForAgainstResponse,
      penaltiesResponse,
      penaltyKillResponse,
      powerPlayResponse,
      puckPossessionResponse,
      satCountsResponse,
      satPercentagesResponse,
      scoringRatesResponse,
      scoringPerGameResponse,
      shotTypeResponse,
      timeOnIceResponse,
    ] = await Promise.all([
      Fetch(skaterStatsUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "skaterStatsUrl")),
      Fetch(skaterBioUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "skaterBioUrl")),
      Fetch(miscSkaterStatsUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "miscSkaterStatsUrl")),
      Fetch(faceOffStatsUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "faceOffStatsUrl")),
      Fetch(faceoffWinLossUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "faceoffWinLossUrl")),
      Fetch(goalsForAgainstUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "goalsForAgainstUrl")),
      Fetch(penaltiesUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "penaltiesUrl")),
      Fetch(penaltyKillUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "penaltyKillUrl")),
      Fetch(powerPlayUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "powerPlayUrl")),
      Fetch(puckPossessionUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "puckPossessionUrl")),
      Fetch(satCountsUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "satCountsUrl")),
      Fetch(satPercentagesUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "satPercentagesUrl")),
      Fetch(scoringRatesUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "scoringRatesUrl")),
      Fetch(scoringPerGameUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "scoringPerGameUrl")),
      Fetch(shotTypeUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "shotTypeUrl")),
      Fetch(timeOnIceUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "timeOnIceUrl")),
    ]);

    // Concatenate the fetched data to the accumulated array
    skaterStats = skaterStats.concat(
      skaterStatsResponse.data as WGOSummarySkaterStat[],
    );
    skatersBio = skatersBio.concat(bioStatsResponse.data as WGOSkatersBio[]);
    miscSkaterStats = miscSkaterStats.concat(
      miscSkaterStatsResponse.data as WGORealtimeSkaterStat[],
    );
    faceOffStats = faceOffStats.concat(
      faceOffStatsResponse.data as WGOFaceoffSkaterStat[],
    );
    faceoffWinLossStats = faceoffWinLossStats.concat(
      faceoffWinLossResponse.data as WGOFaceOffWinLossSkaterStat[],
    );
    goalsForAgainstStats = goalsForAgainstStats.concat(
      goalsForAgainstResponse.data as WGOGoalsForAgainstSkaterStat[],
    );
    penaltiesStats = penaltiesStats.concat(
      penaltiesResponse.data as WGOPenaltySkaterStat[],
    );
    penaltyKillStats = penaltyKillStats.concat(
      penaltyKillResponse.data as WGOPenaltyKillSkaterStat[],
    );
    powerPlayStats = powerPlayStats.concat(
      powerPlayResponse.data as WGOPowerPlaySkaterStat[],
    );
    puckPossessionStats = puckPossessionStats.concat(
      puckPossessionResponse.data as WGOPuckPossessionSkaterStat[],
    );
    satCountsStats = satCountsStats.concat(
      satCountsResponse.data as WGOSatCountSkaterStat[],
    );
    satPercentagesStats = satPercentagesStats.concat(
      satPercentagesResponse.data as WGOSatPercentageSkaterStat[],
    );
    scoringRatesStats = scoringRatesStats.concat(
      scoringRatesResponse.data as WGOScoringRatesSkaterStat[],
    );
    scoringPerGameStats = scoringPerGameStats.concat(
      scoringPerGameResponse.data as WGOScoringCountsSkaterStat[],
    );
    shotTypeStats = shotTypeStats.concat(
      shotTypeResponse.data as WGOShotTypeSkaterStat[],
    );
    timeOnIceStats = timeOnIceStats.concat(
      timeOnIceResponse.data as WGOToiSkaterStat[],
    );

    // Determine if more data is available to fetch in the next iteration
    moreDataAvailable = hasFullSkoSourcePage(
      [
        skaterStatsResponse.data.length,
        bioStatsResponse.data.length,
        miscSkaterStatsResponse.data.length,
        faceOffStatsResponse.data.length,
        faceoffWinLossResponse.data.length,
        goalsForAgainstResponse.data.length,
        penaltiesResponse.data.length,
        penaltyKillResponse.data.length,
        powerPlayResponse.data.length,
        puckPossessionResponse.data.length,
        satCountsResponse.data.length,
        satPercentagesResponse.data.length,
        scoringRatesResponse.data.length,
        scoringPerGameResponse.data.length,
        shotTypeResponse.data.length,
        timeOnIceResponse.data.length,
      ],
      limit,
    );
    start += limit; // Increment the start index for the next fetch
  }

  return {
    skaterStats,
    skatersBio,
    miscSkaterStats,
    faceOffStats,
    faceoffWinLossStats,
    goalsForAgainstStats,
    penaltiesStats,
    penaltyKillStats,
    powerPlayStats,
    puckPossessionStats,
    satCountsStats,
    satPercentagesStats,
    scoringRatesStats,
    scoringPerGameStats,
    shotTypeStats,
    timeOnIceStats,
  };
}

// Function to update skater stats for a specific date in the Supabase database
async function updateSkaterStats(
  date: string,
  options?: { seasonId?: number },
): Promise<{
  updated: boolean;
  upsertedRows: number;
  skaterStats: WGOSummarySkaterStat[];
  skatersBio: WGOSkatersBio[];
  miscSkaterStats: WGORealtimeSkaterStat[];
  faceOffStats: WGOFaceoffSkaterStat[];
  faceoffWinLossStats: WGOFaceOffWinLossSkaterStat[];
  goalsForAgainstStats: WGOGoalsForAgainstSkaterStat[];
  penaltiesStats: WGOPenaltySkaterStat[];
  penaltyKillStats: WGOPenaltyKillSkaterStat[];
  powerPlayStats: WGOPowerPlaySkaterStat[];
  puckPossessionStats: WGOPuckPossessionSkaterStat[];
  satCountsStats: WGOSatCountSkaterStat[];
  satPercentagesStats: WGOSatPercentageSkaterStat[];
  scoringRatesStats: WGOScoringRatesSkaterStat[];
  scoringPerGameStats: WGOScoringCountsSkaterStat[];
  shotTypeStats: WGOShotTypeSkaterStat[];
  timeOnIceStats: WGOToiSkaterStat[];
}> {
  const formattedDate = format(parseISO(date), "yyyy-MM-dd");
  const {
    skaterStats,
    skatersBio,
    miscSkaterStats,
    faceOffStats,
    faceoffWinLossStats,
    goalsForAgainstStats,
    penaltiesStats,
    penaltyKillStats,
    powerPlayStats,
    puckPossessionStats,
    satCountsStats,
    satPercentagesStats,
    scoringRatesStats,
    scoringPerGameStats,
    shotTypeStats,
    timeOnIceStats,
  } = await fetchAllDataForDate(formattedDate, 100);

  const resolvedSeasonId =
    options?.seasonId ??
    (await resolveLatestStartedSeasonIdForDate(formattedDate, supabase));
  if (!isValidNhlSeasonId(resolvedSeasonId)) {
    throw new Error(
      `Unable to resolve a canonical NHL season for SKO ingest date=${formattedDate}`,
    );
  }

  const mergedRows: SkoSkaterStatsInsert[] = [];
  const onIceGoalsForResolution: Partial<
    Record<GoalsForAgainstResolution, number>
  > = {};
  const timeOnIceOf = (playerId: number) =>
    finiteNumberOrNull(
      timeOnIceStats.find((candidate) => candidate.playerId === playerId)
        ?.timeOnIce,
    );
  const missingReportIds = skaterStats
    .map((stat) => Number(stat.playerId))
    .filter(
      (playerId) =>
        !goalsForAgainstStats.some((row) => row.playerId === playerId) &&
        (timeOnIceOf(playerId) ?? 0) > 0,
    );
  // A failed shift read leaves those players' on-ice goals unknown (fail closed) rather than
  // failing the whole date.
  let shiftCounts = new Map<number, ShiftOnIceGoalCounts | null>();
  try {
    shiftCounts = await loadShiftOnIceGoalCounts(
      supabase,
      formattedDate,
      missingReportIds,
    );
  } catch (error) {
    console.warn(
      `[update-sko-stats] shift-based on-ice goal read failed for ${formattedDate}; leaving ${missingReportIds.length} rows unknown`,
      normalizeDependencyError(error).message,
    );
  }

  for (const stat of skaterStats) {
    const { stat: goalsFor, resolution } = resolveGoalsForAgainstStat({
      reportRow: goalsForAgainstStats.find(
        (candidate) => candidate.playerId === stat.playerId,
      ),
      timeOnIceSeconds: timeOnIceOf(stat.playerId),
      shiftCounts: shiftCounts.get(Number(stat.playerId)) ?? null,
    });
    onIceGoalsForResolution[resolution] =
      (onIceGoalsForResolution[resolution] ?? 0) + 1;
    mergedRows.push(
      buildSkoSkaterStatsRow({
        stat,
        goalsForAgainstStat: goalsFor,
        powerPlayStat: powerPlayStats.find(
          (candidate) => candidate.playerId === stat.playerId,
        ),
        puckPossessionStat: puckPossessionStats.find(
          (candidate) => candidate.playerId === stat.playerId,
        ),
        scoringRatesStat: scoringRatesStats.find(
          (candidate) => candidate.playerId === stat.playerId,
        ),
        scoringPerGameStat: scoringPerGameStats.find(
          (candidate) => candidate.playerId === stat.playerId,
        ),
        timeOnIceStat: timeOnIceStats.find(
          (candidate) => candidate.playerId === stat.playerId,
        ),
        formattedDate,
        seasonId: resolvedSeasonId,
      }),
    );
  }

  if (mergedRows.length > 0) {
    await upsertSkoSkaterStats(supabase, mergedRows);
  }
  const diagnostics = buildSkoSourceIngestDiagnostics({
    requestedDate: formattedDate,
    primaryPlayerIds: skaterStats.map((row) => Number(row.playerId)),
    sourceFamilyPlayerIds: {
      bios: skatersBio.map((row) => Number(row.playerId)),
      faceoffs: faceOffStats.map((row) => Number(row.playerId)),
      faceoffWinLoss: faceoffWinLossStats.map((row) => Number(row.playerId)),
      goalsForAgainst: goalsForAgainstStats.map((row) => Number(row.playerId)),
      penalties: penaltiesStats.map((row) => Number(row.playerId)),
      penaltyKill: penaltyKillStats.map((row) => Number(row.playerId)),
      powerPlay: powerPlayStats.map((row) => Number(row.playerId)),
      puckPossession: puckPossessionStats.map((row) => Number(row.playerId)),
      realtime: miscSkaterStats.map((row) => Number(row.playerId)),
      satCounts: satCountsStats.map((row) => Number(row.playerId)),
      satPercentages: satPercentagesStats.map((row) => Number(row.playerId)),
      scoringPerGame: scoringPerGameStats.map((row) => Number(row.playerId)),
      scoringRates: scoringRatesStats.map((row) => Number(row.playerId)),
      shotType: shotTypeStats.map((row) => Number(row.playerId)),
      timeOnIce: timeOnIceStats.map((row) => Number(row.playerId)),
    },
    attemptedRows: mergedRows.length,
    upsertedRows: mergedRows.length,
  });

  return {
    updated: true,
    upsertedRows: mergedRows.length,
    diagnostics,
    /** How each row's on-ice goals for were resolved (decision 142). */
    onIceGoalsForResolution,
    skaterStats,
    skatersBio,
    miscSkaterStats,
    faceOffStats,
    faceoffWinLossStats,
    goalsForAgainstStats,
    penaltiesStats,
    penaltyKillStats,
    powerPlayStats,
    puckPossessionStats,
    satCountsStats,
    satPercentagesStats,
    scoringRatesStats,
    scoringPerGameStats,
    shotTypeStats,
    timeOnIceStats,
  };
}

// Function to update skater stats for the entire season
async function updateSkaterStatsForSeason() {
  const currentSeason = await getCurrentSeason();
  let currentDate = parseISO(currentSeason.regularSeasonStartDate);
  const endDate = parseISO(currentSeason.regularSeasonEndDate);
  let totalUpdates = 0; // Counter to keep track of the total number of updates
  let totalNullUpdates = 0; // Counter to keep track of the total number of null updates

  while (isBefore(currentDate, endDate)) {
    const formattedDate = format(currentDate, "yyyy-MM-dd");
    console.log(`Updating skater stats for ${formattedDate}`);

    const {
      skaterStats,
      skatersBio,
      miscSkaterStats,
      faceOffStats,
      faceoffWinLossStats,
      goalsForAgainstStats,
      penaltiesStats,
      penaltyKillStats,
      powerPlayStats,
      puckPossessionStats,
      satCountsStats,
      satPercentagesStats,
      scoringRatesStats,
      scoringPerGameStats,
      shotTypeStats,
      timeOnIceStats,
    } = await fetchAllDataForDate(formattedDate, 100);

    for (const stat of skaterStats) {
      const existingRecord = await supabase
        .from("sko_skater_stats")
        .select("*")
        .eq("player_id", stat.playerId)
        .single();

      const bioStats = skatersBio.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const miscStats = miscSkaterStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const faceOffStat = faceOffStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const faceoffWinLossStat = faceoffWinLossStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const goalsForAgainstStat = goalsForAgainstStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const penaltiesStat = penaltiesStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const penaltyKillStat = penaltyKillStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const powerPlayStat = powerPlayStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const puckPossessionStat = puckPossessionStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const satCountsStat = satCountsStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const satPercentagesStat = satPercentagesStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const scoringRatesStat = scoringRatesStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const scoringPerGameStat = scoringPerGameStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const shotTypeStat = shotTypeStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );
      const timeOnIceStat = timeOnIceStats.find(
        (aStat) => aStat.playerId === stat.playerId,
      );

      const mergedData = {
        ...existingRecord.data,
        ...stat,
        // Mapping fields from fetched data to Supabase table columns
        // summary stats from skaterStatsResponse (stat)
        player_id: stat.playerId, // int
        player_name: stat.skaterFullName, // text
        date: formattedDate, // date
        season_id: Number(currentSeason.seasonId), // int
        shoots_catches: stat.shootsCatches, // text
        position_code: stat.positionCode, // text
        games_played: stat.gamesPlayed, // int
        points: stat.points, // int
        points_per_game: stat.pointsPerGame, // float
        goals: stat.goals, // int
        assists: stat.assists, // int
        shots: stat.shots, // int
        shooting_percentage: stat.shootingPct, // float
        plus_minus: stat.plusMinus, // int
        ot_goals: stat.otGoals, // int
        gw_goals: stat.gameWinningGoals, // int
        pp_points: stat.ppPoints, // int
        fow_percentage: stat.faceoffWinPct, // float
        toi_per_game: stat.timeOnIcePerGame, // float
        // bio stats from skatersBioResponse (bioStats)
        birth_date: bioStats?.birthDate, // date
        current_team_abbreviation: bioStats?.currentTeamAbbrev, // text
        current_team_name: bioStats?.currentTeamName, // text
        birth_city: bioStats?.birthCity, // text
        birth_country: bioStats?.birthCountryCode, // text
        height: bioStats?.height, // text
        weight: bioStats?.weight, // int
        draft_year: bioStats?.draftYear, // int
        draft_round: bioStats?.draftRound, // int
        draft_overall: bioStats?.draftOverall, // int
        first_season_for_game_type: bioStats?.firstSeasonForGameType, // int
        nationality_code: bioStats?.nationalityCode, // text
        // realtime stats from miscSkaterStatsResponse (miscStats)
        blocked_shots: miscStats?.blockedShots, // int
        blocks_per_60: miscStats?.blockedShotsPer60, // float
        empty_net_assists: miscStats?.emptyNetAssists, // int
        empty_net_goals: miscStats?.emptyNetGoals, // int
        empty_net_points: miscStats?.emptyNetPoints, // int
        first_goals: miscStats?.firstGoals, // int
        giveaways: miscStats?.giveaways, // int
        giveaways_per_60: miscStats?.giveawaysPer60, // float
        hits: miscStats?.hits, // int
        hits_per_60: miscStats?.hitsPer60, // float
        missed_shot_crossbar: miscStats?.missedShotCrossbar, // int
        missed_shot_goal_post: miscStats?.missedShotGoalpost, // int
        missed_shot_over_net: miscStats?.missedShotOverNet, // int
        missed_shot_short_side: miscStats?.missedShotShort, // int
        missed_shot_wide_of_net: miscStats?.missedShotWideOfNet, // int
        missed_shots: miscStats?.missedShots, // int
        takeaways: miscStats?.takeaways, // int
        takeaways_per_60: miscStats?.takeawaysPer60, // float
        // faceoff stats from faceOffStatsResponse (faceOffStats)
        d_zone_fo_percentage: faceOffStat?.defensiveZoneFaceoffPct, // float
        d_zone_faceoffs: faceOffStat?.defensiveZoneFaceoffs, // int
        ev_faceoff_percentage: faceOffStat?.evFaceoffPct, // float
        ev_faceoffs: faceOffStat?.evFaceoffs, // int
        n_zone_fo_percentage: faceOffStat?.neutralZoneFaceoffPct, // float
        n_zone_faceoffs: faceOffStat?.neutralZoneFaceoffs, // int
        o_zone_fo_percentage: faceOffStat?.offensiveZoneFaceoffPct, // float
        o_zone_faceoffs: faceOffStat?.offensiveZoneFaceoffs, // int
        pp_faceoff_percentage: faceOffStat?.ppFaceoffPct, // float
        pp_faceoffs: faceOffStat?.ppFaceoffs, // int
        sh_faceoff_percentage: faceOffStat?.shFaceoffPct, // float
        sh_faceoffs: faceOffStat?.shFaceoffs, // int
        total_faceoffs: faceOffStat?.totalFaceoffs, // int
        // faceoff win/loss stats from faceoffWinLossResponse (faceoffWinLossStats)
        d_zone_fol: faceoffWinLossStat?.defensiveZoneFaceoffLosses, // int
        d_zone_fow: faceoffWinLossStat?.defensiveZoneFaceoffWins, // int
        ev_fol: faceoffWinLossStat?.evFaceoffsLost, // int
        ev_fow: faceoffWinLossStat?.evFaceoffsWon, // int
        n_zone_fol: faceoffWinLossStat?.neutralZoneFaceoffLosses, // int
        n_zone_fow: faceoffWinLossStat?.neutralZoneFaceoffWins, // int
        o_zone_fol: faceoffWinLossStat?.offensiveZoneFaceoffLosses, // int
        o_zone_fow: faceoffWinLossStat?.offensiveZoneFaceoffWins, // int
        pp_fol: faceoffWinLossStat?.ppFaceoffsLost, // int
        pp_fow: faceoffWinLossStat?.ppFaceoffsWon, // int
        sh_fol: faceoffWinLossStat?.shFaceoffsLost, // int
        sh_fow: faceoffWinLossStat?.shFaceoffsWon, // int
        total_fol: faceoffWinLossStat?.totalFaceoffLosses, // int
        total_fow: faceoffWinLossStat?.totalFaceoffWins, // int
        // goals for/against stats from goalsForAgainstResponse (goalsForAgainstStats)
        es_goal_diff: goalsForAgainstStat?.evenStrengthGoalDifference, // int
        es_goals_against: goalsForAgainstStat?.evenStrengthGoalsAgainst, // int
        es_goals_for: goalsForAgainstStat?.evenStrengthGoalsFor, // int
        es_goals_for_percentage: goalsForAgainstStat?.evenStrengthGoalsForPct, // float
        es_toi_per_game: goalsForAgainstStat?.evenStrengthTimeOnIcePerGame, // float
        pp_goals_against: goalsForAgainstStat?.powerPlayGoalsAgainst, // int
        pp_goals_for: goalsForAgainstStat?.powerPlayGoalFor, // int
        pp_toi_per_game: goalsForAgainstStat?.powerPlayTimeOnIcePerGame, // float
        sh_goals_against: goalsForAgainstStat?.shortHandedGoalsAgainst, // int
        sh_goals_for: goalsForAgainstStat?.shortHandedGoalsFor, // int
        sh_toi_per_game: goalsForAgainstStat?.shortHandedTimeOnIcePerGame, // float
        // penalties stats from penaltiesResponse (penaltiesStat)
        game_misconduct_penalties: penaltiesStat?.gameMisconductPenalties, // int
        major_penalties: penaltiesStat?.majorPenalties, // int
        match_penalties: penaltiesStat?.matchPenalties, // int
        minor_penalties: penaltiesStat?.minorPenalties, // int
        misconduct_penalties: penaltiesStat?.misconductPenalties, // int
        net_penalties: penaltiesStat?.netPenalties, // int
        net_penalties_per_60: penaltiesStat?.netPenaltiesPer60, // float
        penalties: penaltiesStat?.penalties, // int
        penalties_drawn: penaltiesStat?.penaltiesDrawn, // int
        penalties_drawn_per_60: penaltiesStat?.penaltiesDrawnPer60, // float
        penalties_taken_per_60: penaltiesStat?.penaltiesTakenPer60, // float
        penalty_minutes: penaltiesStat?.penaltyMinutes, // int
        penalty_minutes_per_toi: penaltiesStat?.penaltyMinutesPerTimeOnIce, // float
        penalty_seconds_per_game: penaltiesStat?.penaltySecondsPerGame, // float
        // penalty kill stats from penaltyKillResponse (penaltyKillStat)
        pp_goals_against_per_60: penaltyKillStat?.ppGoalsAgainstPer60, // float/
        sh_assists: penaltyKillStat?.shAssists, // int
        sh_goals: penaltyKillStat?.shGoals, // int
        sh_points: penaltyKillStat?.shPoints, // int
        sh_goals_per_60: penaltyKillStat?.shGoalsPer60, // float
        sh_individual_sat_for: penaltyKillStat?.shIndividualSatFor, // int
        sh_individual_sat_per_60: penaltyKillStat?.shIndividualSatForPer60, // float
        sh_points_per_60: penaltyKillStat?.shPointsPer60, // float
        sh_primary_assists: penaltyKillStat?.shPrimaryAssists, // int
        sh_primary_assists_per_60: penaltyKillStat?.shPrimaryAssistsPer60, // float
        sh_secondary_assists: penaltyKillStat?.shSecondaryAssists, // int
        sh_secondary_assists_per_60: penaltyKillStat?.shSecondaryAssistsPer60, // float
        sh_shooting_percentage: penaltyKillStat?.shShootingPct, // float
        sh_shots: penaltyKillStat?.shShots, // int
        sh_shots_per_60: penaltyKillStat?.shShotsPer60, // float
        sh_time_on_ice: penaltyKillStat?.shTimeOnIce, // int
        sh_time_on_ice_pct_per_game: penaltyKillStat?.shTimeOnIcePctPerGame, // float
        // power play stats from powerPlayResponse (powerPlayStat)
        pp_assists: powerPlayStat?.ppAssists, // int
        pp_goals: powerPlayStat?.ppGoals, // int
        pp_goals_for_per_60: powerPlayStat?.ppGoalsForPer60, // float
        pp_goals_per_60: powerPlayStat?.ppGoalsPer60, // float
        pp_individual_sat_for: powerPlayStat?.ppIndividualSatFor, // int
        pp_individual_sat_per_60: powerPlayStat?.ppIndividualSatPer60, // float
        pp_points_per_60: powerPlayStat?.ppPointsPer60, // float
        pp_primary_assists: powerPlayStat?.ppPrimaryAssists, // int
        pp_primary_assists_per_60: powerPlayStat?.ppPrimaryAssistsPer60, // float
        pp_secondary_assists: powerPlayStat?.ppSecondaryAssists, // int
        pp_secondary_assists_per_60: powerPlayStat?.ppSecondaryAssistsPer60, // float
        pp_shooting_percentage: powerPlayStat?.ppShootingPct, // float
        pp_shots: powerPlayStat?.ppShots, // int
        pp_shots_per_60: powerPlayStat?.ppShotsPer60, // float
        pp_toi: powerPlayStat?.ppTimeOnIce, // int
        pp_toi_pct_per_game: powerPlayStat?.ppTimeOnIcePctPerGame, // float
        // puck possession stats from puckPossessionResponse (puckPossessionStat)
        goals_pct: puckPossessionStat?.goalsPct, // float
        faceoff_pct_5v5: puckPossessionStat?.faceoffPct5v5, // float
        individual_sat_for_per_60: puckPossessionStat?.individualSatForPer60, // float
        individual_shots_for_per_60:
          puckPossessionStat?.individualShotsForPer60, // float
        on_ice_shooting_pct: puckPossessionStat?.onIceShootingPct, // float
        sat_pct: puckPossessionStat?.satPct, // float
        toi_per_game_5v5: puckPossessionStat?.timeOnIcePerGame5v5, // float
        usat_pct: puckPossessionStat?.usatPct, // float
        zone_start_pct: puckPossessionStat?.zoneStartPct, // float
        // shooting stats from satCountsResponse (satCountsStat)
        sat_against: satCountsStat?.satAgainst, // int
        sat_ahead: satCountsStat?.satAhead, // int
        sat_behind: satCountsStat?.satBehind, // int
        sat_close: satCountsStat?.satClose, // int
        sat_for: satCountsStat?.satFor, // int
        sat_tied: satCountsStat?.satTied, // int
        sat_total: satCountsStat?.satTotal, // int
        usat_against: satCountsStat?.usatAgainst, // int
        usat_ahead: satCountsStat?.usatAhead, // int
        usat_behind: satCountsStat?.usatBehind, // int
        usat_close: satCountsStat?.usatClose, // int
        usat_for: satCountsStat?.usatFor, // int
        usat_tied: satCountsStat?.usatTied, // int
        usat_total: satCountsStat?.usatTotal, // int
        // shooting percentages from satPercentagesResponse (satPercentagesStat)
        sat_percentage: satPercentagesStat?.satPercentage, // float
        sat_percentage_ahead: satPercentagesStat?.satPercentageAhead, // float
        sat_percentage_behind: satPercentagesStat?.satPercentageBehind, // float
        sat_percentage_close: satPercentagesStat?.satPercentageClose, // float
        sat_percentage_tied: satPercentagesStat?.satPercentageTied, // float
        sat_relative: satPercentagesStat?.satRelative, // float
        shooting_percentage_5v5: satPercentagesStat?.shootingPct5v5, // float
        skater_save_pct_5v5: satPercentagesStat?.skaterSavePct5v5, // float
        skater_shooting_plus_save_pct_5v5:
          satPercentagesStat?.skaterShootingPlusSavePct5v5, // float
        usat_percentage: satPercentagesStat?.usatPercentage, // float
        usat_percentage_ahead: satPercentagesStat?.usatPercentageAhead, // float
        usat_percentage_behind: satPercentagesStat?.usatPercentageBehind, // float
        usat_percentage_close: satPercentagesStat?.usatPrecentageClose, // float
        usat_percentage_tied: satPercentagesStat?.usatPercentageTied, // float
        usat_relative: satPercentagesStat?.usatRelative, // float
        zone_start_pct_5v5: satPercentagesStat?.zoneStartPct5v5, // float
        // scoring rates from scoringRatesResponse (scoringRatesStat)
        assists_5v5: scoringRatesStat?.assists5v5, // int
        assists_per_60_5v5: scoringRatesStat?.assistsPer605v5, // float
        goals_5v5: scoringRatesStat?.goals5v5, // int
        goals_per_60_5v5: scoringRatesStat?.goalsPer605v5, // float
        net_minor_penalties_per_60: scoringRatesStat?.netMinorPenaltiesPer60, // float
        o_zone_start_pct_5v5: scoringRatesStat?.offensiveZoneStartPct5v5, // float
        on_ice_shooting_pct_5v5: scoringRatesStat?.onIceShootingPct5v5, // float
        points_5v5: scoringRatesStat?.points5v5, // int
        points_per_60_5v5: scoringRatesStat?.pointsPer605v5, // float
        primary_assists_5v5: scoringRatesStat?.primaryAssists5v5, // int
        primary_assists_per_60_5v5: scoringRatesStat?.primaryAssistsPer605v5, // float
        sat_relative_5v5: scoringRatesStat?.satRelative5v5, // float
        secondary_assists_5v5: scoringRatesStat?.secondaryAssists5v5, // int
        secondary_assists_per_60_5v5:
          scoringRatesStat?.secondaryAssistsPer605v5, // float
        // scoring per game from scoringPerGameResponse (scoringPerGameStat)
        assists_per_game: scoringPerGameStat?.assistsPerGame, // float
        blocks_per_game: scoringPerGameStat?.blocksPerGame, // float
        goals_per_game: scoringPerGameStat?.goalsPerGame, // float
        hits_per_game: scoringPerGameStat?.hitsPerGame, // float
        penalty_minutes_per_game: scoringPerGameStat?.penaltyMinutesPerGame, // float
        primary_assists_per_game: scoringPerGameStat?.primaryAssistsPerGame, // float
        secondary_assists_per_game: scoringPerGameStat?.secondaryAssistsPerGame, // float
        shots_per_game: scoringPerGameStat?.shotsPerGame, // float
        total_primary_assists: scoringPerGameStat?.totalPrimaryAssists, // int
        total_secondary_assists: scoringPerGameStat?.totalSecondaryAssists, // int
        // shot type stats from shotTypeResponse (shotTypeStat)
        goals_backhand: shotTypeStat?.goalsBackhand, // int
        goals_bat: shotTypeStat?.goalsBat, // int
        goals_between_legs: shotTypeStat?.goalsBetweenLegs, // int
        goals_cradle: shotTypeStat?.goalsCradle, // int
        goals_deflected: shotTypeStat?.goalsDeflected, // int
        goals_poke: shotTypeStat?.goalsPoke, // int
        goals_slap: shotTypeStat?.goalsSlap, // int
        goals_snap: shotTypeStat?.goalsSnap, // int
        goals_tip_in: shotTypeStat?.goalsTipIn, // int
        goals_wrap_around: shotTypeStat?.goalsWrapAround, // int
        goals_wrist: shotTypeStat?.goalsWrist, // int
        shooting_pct_backhand: shotTypeStat?.shootingPctBackhand, // float
        shooting_pct_bat: shotTypeStat?.shootingPctBat, // float
        shooting_pct_between_legs: shotTypeStat?.shootingPctBetweenLegs, // float
        shooting_pct_cradle: shotTypeStat?.shootingPctCradle, // float
        shooting_pct_deflected: shotTypeStat?.shootingPctDeflected, // float
        shooting_pct_poke: shotTypeStat?.shootingPctPoke, // float
        shooting_pct_slap: shotTypeStat?.shootingPctSlap, // float
        shooting_pct_snap: shotTypeStat?.shootingPctSnap, // float
        shooting_pct_tip_in: shotTypeStat?.shootingPctTipIn, // float
        shooting_pct_wrap_around: shotTypeStat?.shootingPctWrapAround, // float
        shooting_pct_wrist: shotTypeStat?.shootingPctWrist, // float
        shots_on_net_backhand: shotTypeStat?.shotsOnNetBackhand, // int
        shots_on_net_bat: shotTypeStat?.shotsOnNetBat, // int
        shots_on_net_between_legs: shotTypeStat?.shotsOnNetBetweenLegs, // int
        shots_on_net_cradle: shotTypeStat?.shotsOnNetCradle, // int
        shots_on_net_deflected: shotTypeStat?.shotsOnNetDeflected, // int
        shots_on_net_poke: shotTypeStat?.shotsOnNetPoke, // int
        shots_on_net_slap: shotTypeStat?.shotsOnNetSlap, // int
        shots_on_net_snap: shotTypeStat?.shotsOnNetSnap, // int
        shots_on_net_tip_in: shotTypeStat?.shotsOnNetTipIn, // int
        shots_on_net_wrap_around: shotTypeStat?.shotsOnNetWrapAround, // int
        shots_on_net_wrist: shotTypeStat?.shotsOnNetWrist, // int
        // time on ice stats from timeOnIceResponse (timeOnIceStat)
        ev_time_on_ice: timeOnIceStat?.evTimeOnIce, // int
        ev_time_on_ice_per_game: timeOnIceStat?.evTimeOnIcePerGame, // float
        ot_time_on_ice: timeOnIceStat?.otTimeOnIce, // int
        ot_time_on_ice_per_game: timeOnIceStat?.otTimeOnIcePerOtGame, // float
        shifts: timeOnIceStat?.shifts, // int
        shifts_per_game: timeOnIceStat?.shiftsPerGame, // float
        time_on_ice_per_shift: timeOnIceStat?.timeOnIcePerShift, // float
      };

      // Update Supabase table if there are new non-null values
      if (totalNullUpdates > 0) {
        await upsertSkoSkaterStats(supabase, mergedData);
      }

      for (const stat of skaterStats) {
        const bioStats = skatersBio.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const miscStats = miscSkaterStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const faceOffStat = faceOffStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const faceoffWinLossStat = faceoffWinLossStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const goalsForAgainstStat = goalsForAgainstStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const penaltiesStat = penaltiesStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const penaltyKillStat = penaltyKillStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const powerPlayStat = powerPlayStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const puckPossessionStat = puckPossessionStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const satCountsStat = satCountsStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const satPercentagesStat = satPercentagesStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const scoringRatesStat = scoringRatesStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const scoringPerGameStat = scoringPerGameStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const shotTypeStat = shotTypeStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        const timeOnIceStat = timeOnIceStats.find(
          (aStat) => aStat.playerId === stat.playerId,
        );
        await upsertSkoSkaterStats(supabase, {
          // summary stats from skaterStatsResponse (stat)
          player_id: stat.playerId, // int
          player_name: stat.skaterFullName, // text
          date: formattedDate, // date
          season_id: Number(currentSeason.seasonId), // int
          shoots_catches: stat.shootsCatches, // text
          position_code: stat.positionCode, // text
          games_played: stat.gamesPlayed, // int
          points: stat.points, // int
          points_per_game: stat.pointsPerGame, // float
          goals: stat.goals, // int
          assists: stat.assists, // int
          shots: stat.shots, // int
          shooting_percentage: stat.shootingPct, // float
          plus_minus: stat.plusMinus, // int
          ot_goals: stat.otGoals, // int
          gw_goals: stat.gameWinningGoals, // int
          pp_points: stat.ppPoints, // int
          fow_percentage: stat.faceoffWinPct, // float
          toi_per_game: stat.timeOnIcePerGame, // float
          // bio stats from skatersBioResponse (bioStats)
          birth_date: bioStats?.birthDate, // date
          current_team_abbreviation: bioStats?.currentTeamAbbrev, // text
          current_team_name: bioStats?.currentTeamName, // text
          birth_city: bioStats?.birthCity, // text
          birth_country: bioStats?.birthCountryCode, // text
          birth_state_province: bioStats?.birthCountryCode, // text
          height: bioStats?.height, // text
          weight: bioStats?.weight, // int
          draft_year: bioStats?.draftYear, // int
          draft_round: bioStats?.draftRound, // int
          draft_overall: bioStats?.draftOverall, // int
          // realtime stats from miscSkaterStatsResponse (miscStats)
          blocked_shots: miscStats?.blockedShots, // int
          blocks_per_60: miscStats?.blockedShotsPer60, // float
          empty_net_assists: miscStats?.emptyNetAssists, // int
          empty_net_goals: miscStats?.emptyNetGoals, // int
          empty_net_points: miscStats?.emptyNetPoints, // int
          first_goals: miscStats?.firstGoals, // int
          giveaways: miscStats?.giveaways, // int
          giveaways_per_60: miscStats?.giveawaysPer60, // float
          hits: miscStats?.hits, // int
          hits_per_60: miscStats?.hitsPer60, // float
          missed_shot_crossbar: miscStats?.missedShotCrossbar, // int
          missed_shot_goal_post: miscStats?.missedShotGoalpost, // int
          missed_shot_over_net: miscStats?.missedShotOverNet, // int
          missed_shot_short_side: miscStats?.missedShotShort, // int
          missed_shot_wide_of_net: miscStats?.missedShotWideOfNet, // int
          missed_shots: miscStats?.missedShots, // int
          takeaways: miscStats?.takeaways, // int
          takeaways_per_60: miscStats?.takeawaysPer60, // float
          // faceoff stats from faceOffStatsResponse (faceOffStats)
          d_zone_fo_percentage: faceOffStat?.defensiveZoneFaceoffPct, // float
          d_zone_faceoffs: faceOffStat?.defensiveZoneFaceoffs, // int
          ev_faceoff_percentage: faceOffStat?.evFaceoffPct, // float
          ev_faceoffs: faceOffStat?.evFaceoffs, // int
          n_zone_fo_percentage: faceOffStat?.neutralZoneFaceoffPct, // float
          n_zone_faceoffs: faceOffStat?.neutralZoneFaceoffs, // int
          o_zone_fo_percentage: faceOffStat?.offensiveZoneFaceoffPct, // float
          o_zone_faceoffs: faceOffStat?.offensiveZoneFaceoffs, // int
          pp_faceoff_percentage: faceOffStat?.ppFaceoffPct, // float
          pp_faceoffs: faceOffStat?.ppFaceoffs, // int
          sh_faceoff_percentage: faceOffStat?.shFaceoffPct, // float
          sh_faceoffs: faceOffStat?.shFaceoffs, // int
          total_faceoffs: faceOffStat?.totalFaceoffs, // int
          // faceoff win/loss stats from faceoffWinLossResponse (faceoffWinLossStats)
          d_zone_fol: faceoffWinLossStat?.defensiveZoneFaceoffLosses, // int
          d_zone_fow: faceoffWinLossStat?.defensiveZoneFaceoffWins, // int
          ev_fol: faceoffWinLossStat?.evFaceoffsLost, // int
          ev_fow: faceoffWinLossStat?.evFaceoffsWon, // int
          n_zone_fol: faceoffWinLossStat?.neutralZoneFaceoffLosses, // int
          n_zone_fow: faceoffWinLossStat?.neutralZoneFaceoffWins, // int
          o_zone_fol: faceoffWinLossStat?.offensiveZoneFaceoffLosses, // int
          o_zone_fow: faceoffWinLossStat?.offensiveZoneFaceoffWins, // int
          pp_fol: faceoffWinLossStat?.ppFaceoffsLost, // int
          pp_fow: faceoffWinLossStat?.ppFaceoffsWon, // int
          sh_fol: faceoffWinLossStat?.shFaceoffsLost, // int
          sh_fow: faceoffWinLossStat?.shFaceoffsWon, // int
          total_fol: faceoffWinLossStat?.totalFaceoffLosses, // int
          total_fow: faceoffWinLossStat?.totalFaceoffWins, // int
          // goals for/against stats from goalsForAgainstResponse (goalsForAgainstStats)
          es_goal_diff: goalsForAgainstStat?.evenStrengthGoalDifference, // int
          es_goals_against: goalsForAgainstStat?.evenStrengthGoalsAgainst, // int
          es_goals_for: goalsForAgainstStat?.evenStrengthGoalsFor, // int
          es_goals_for_percentage: goalsForAgainstStat?.evenStrengthGoalsForPct, // float
          es_toi_per_game: goalsForAgainstStat?.evenStrengthTimeOnIcePerGame, // float
          pp_goals_against: goalsForAgainstStat?.powerPlayGoalsAgainst, // int
          pp_goals_for: goalsForAgainstStat?.powerPlayGoalFor, // int
          pp_toi_per_game: goalsForAgainstStat?.powerPlayTimeOnIcePerGame, // float
          sh_goals_against: goalsForAgainstStat?.shortHandedGoalsAgainst, // int
          sh_goals_for: goalsForAgainstStat?.shortHandedGoalsFor, // int
          sh_toi_per_game: goalsForAgainstStat?.shortHandedTimeOnIcePerGame, // float
          // penalties stats from penaltiesResponse (penaltiesStat)
          game_misconduct_penalties: penaltiesStat?.gameMisconductPenalties, // int
          major_penalties: penaltiesStat?.majorPenalties, // int
          match_penalties: penaltiesStat?.matchPenalties, // int
          minor_penalties: penaltiesStat?.minorPenalties, // int
          misconduct_penalties: penaltiesStat?.misconductPenalties, // int
          net_penalties: penaltiesStat?.netPenalties, // int
          net_penalties_per_60: penaltiesStat?.netPenaltiesPer60, // float
          penalties: penaltiesStat?.penalties, // int
          penalties_drawn: penaltiesStat?.penaltiesDrawn, // int
          penalties_drawn_per_60: penaltiesStat?.penaltiesDrawnPer60, // float
          penalties_taken_per_60: penaltiesStat?.penaltiesTakenPer60, // float
          penalty_minutes: penaltiesStat?.penaltyMinutes, // int
          penalty_minutes_per_toi: penaltiesStat?.penaltyMinutesPerTimeOnIce, // float
          penalty_seconds_per_game: penaltiesStat?.penaltySecondsPerGame, // float
          // penalty kill stats from penaltyKillResponse (penaltyKillStat)
          pp_goals_against_per_60: penaltyKillStat?.ppGoalsAgainstPer60, // float/
          sh_assists: penaltyKillStat?.shAssists, // int
          sh_goals: penaltyKillStat?.shGoals, // int
          sh_points: penaltyKillStat?.shPoints, // int
          sh_goals_per_60: penaltyKillStat?.shGoalsPer60, // float
          sh_individual_sat_for: penaltyKillStat?.shIndividualSatFor, // int
          sh_individual_sat_per_60: penaltyKillStat?.shIndividualSatForPer60, // float
          sh_points_per_60: penaltyKillStat?.shPointsPer60, // float
          sh_primary_assists: penaltyKillStat?.shPrimaryAssists, // int
          sh_primary_assists_per_60: penaltyKillStat?.shPrimaryAssistsPer60, // float
          sh_secondary_assists: penaltyKillStat?.shSecondaryAssists, // int
          sh_secondary_assists_per_60: penaltyKillStat?.shSecondaryAssistsPer60, // float
          sh_shooting_percentage: penaltyKillStat?.shShootingPct, // float
          sh_shots: penaltyKillStat?.shShots, // int
          sh_shots_per_60: penaltyKillStat?.shShotsPer60, // float
          sh_time_on_ice: penaltyKillStat?.shTimeOnIce, // int
          sh_time_on_ice_pct_per_game: penaltyKillStat?.shTimeOnIcePctPerGame, // float
          // power play stats from powerPlayResponse (powerPlayStat)
          pp_assists: powerPlayStat?.ppAssists, // int
          pp_goals: powerPlayStat?.ppGoals, // int
          pp_goals_for_per_60: powerPlayStat?.ppGoalsForPer60, // float
          pp_goals_per_60: powerPlayStat?.ppGoalsPer60, // float
          pp_individual_sat_for: powerPlayStat?.ppIndividualSatFor, // int
          pp_individual_sat_per_60: powerPlayStat?.ppIndividualSatPer60, // float
          pp_points_per_60: powerPlayStat?.ppPointsPer60, // float
          pp_primary_assists: powerPlayStat?.ppPrimaryAssists, // int
          pp_primary_assists_per_60: powerPlayStat?.ppPrimaryAssistsPer60, // float
          pp_secondary_assists: powerPlayStat?.ppSecondaryAssists, // int
          pp_secondary_assists_per_60: powerPlayStat?.ppSecondaryAssistsPer60, // float
          pp_shooting_percentage: powerPlayStat?.ppShootingPct, // float
          pp_shots: powerPlayStat?.ppShots, // int
          pp_shots_per_60: powerPlayStat?.ppShotsPer60, // float
          pp_toi: powerPlayStat?.ppTimeOnIce, // int
          pp_toi_pct_per_game: powerPlayStat?.ppTimeOnIcePctPerGame, // float
          // puck possession stats from puckPossessionResponse (puckPossessionStat)
          goals_pct: puckPossessionStat?.goalsPct, // float
          faceoff_pct_5v5: puckPossessionStat?.faceoffPct5v5, // float
          individual_sat_for_per_60: puckPossessionStat?.individualSatForPer60, // float
          individual_shots_for_per_60:
            puckPossessionStat?.individualShotsForPer60, // float
          on_ice_shooting_pct: puckPossessionStat?.onIceShootingPct, // float
          sat_pct: puckPossessionStat?.satPct, // float
          toi_per_game_5v5: puckPossessionStat?.timeOnIcePerGame5v5, // float
          usat_pct: puckPossessionStat?.usatPct, // float
          zone_start_pct: puckPossessionStat?.zoneStartPct, // float
          // shooting stats from satCountsResponse (satCountsStat)
          sat_against: satCountsStat?.satAgainst, // int
          sat_ahead: satCountsStat?.satAhead, // int
          sat_behind: satCountsStat?.satBehind, // int
          sat_close: satCountsStat?.satClose, // int
          sat_for: satCountsStat?.satFor, // int
          sat_tied: satCountsStat?.satTied, // int
          sat_total: satCountsStat?.satTotal, // int
          usat_against: satCountsStat?.usatAgainst, // int
          usat_ahead: satCountsStat?.usatAhead, // int
          usat_behind: satCountsStat?.usatBehind, // int
          usat_close: satCountsStat?.usatClose, // int
          usat_for: satCountsStat?.usatFor, // int
          usat_tied: satCountsStat?.usatTied, // int
          usat_total: satCountsStat?.usatTotal, // int
          // shooting percentages from satPercentagesResponse (satPercentagesStat)
          sat_percentage: satPercentagesStat?.satPercentage, // float
          sat_percentage_ahead: satPercentagesStat?.satPercentageAhead, // float
          sat_percentage_behind: satPercentagesStat?.satPercentageBehind, // float
          sat_percentage_close: satPercentagesStat?.satPercentageClose, // float
          sat_percentage_tied: satPercentagesStat?.satPercentageTied, // float
          sat_relative: satPercentagesStat?.satRelative, // float
          shooting_percentage_5v5: satPercentagesStat?.shootingPct5v5, // float
          skater_save_pct_5v5: satPercentagesStat?.skaterSavePct5v5, // float
          skater_shooting_plus_save_pct_5v5:
            satPercentagesStat?.skaterShootingPlusSavePct5v5, // float
          usat_percentage: satPercentagesStat?.usatPercentage, // float
          usat_percentage_ahead: satPercentagesStat?.usatPercentageAhead, // float
          usat_percentage_behind: satPercentagesStat?.usatPercentageBehind, // float
          usat_percentage_close: satPercentagesStat?.usatPrecentageClose, // float
          usat_percentage_tied: satPercentagesStat?.usatPercentageTied, // float
          usat_relative: satPercentagesStat?.usatRelative, // float
          zone_start_pct_5v5: satPercentagesStat?.zoneStartPct5v5, // float
          // scoring rates from scoringRatesResponse (scoringRatesStat)
          assists_5v5: scoringRatesStat?.assists5v5, // int
          assists_per_60_5v5: scoringRatesStat?.assistsPer605v5, // float
          goals_5v5: scoringRatesStat?.goals5v5, // int
          goals_per_60_5v5: scoringRatesStat?.goalsPer605v5, // float
          net_minor_penalties_per_60: scoringRatesStat?.netMinorPenaltiesPer60, // float
          o_zone_start_pct_5v5: scoringRatesStat?.offensiveZoneStartPct5v5, // float
          on_ice_shooting_pct_5v5: scoringRatesStat?.onIceShootingPct5v5, // float
          points_5v5: scoringRatesStat?.points5v5, // int
          points_per_60_5v5: scoringRatesStat?.pointsPer605v5, // float
          primary_assists_5v5: scoringRatesStat?.primaryAssists5v5, // int
          primary_assists_per_60_5v5: scoringRatesStat?.primaryAssistsPer605v5, // float
          sat_relative_5v5: scoringRatesStat?.satRelative5v5, // float
          secondary_assists_5v5: scoringRatesStat?.secondaryAssists5v5, // int
          secondary_assists_per_60_5v5:
            scoringRatesStat?.secondaryAssistsPer605v5, // float
          // scoring per game from scoringPerGameResponse (scoringPerGameStat)
          assists_per_game: scoringPerGameStat?.assistsPerGame, // float
          blocks_per_game: scoringPerGameStat?.blocksPerGame, // float
          goals_per_game: scoringPerGameStat?.goalsPerGame, // float
          hits_per_game: scoringPerGameStat?.hitsPerGame, // float
          penalty_minutes_per_game: scoringPerGameStat?.penaltyMinutesPerGame, // float
          primary_assists_per_game: scoringPerGameStat?.primaryAssistsPerGame, // float
          secondary_assists_per_game:
            scoringPerGameStat?.secondaryAssistsPerGame, // float
          shots_per_game: scoringPerGameStat?.shotsPerGame, // float
          total_primary_assists: scoringPerGameStat?.totalPrimaryAssists, // int
          total_secondary_assists: scoringPerGameStat?.totalSecondaryAssists, // int
          // shot type stats from shotTypeResponse (shotTypeStat)
          goals_backhand: shotTypeStat?.goalsBackhand, // int
          goals_bat: shotTypeStat?.goalsBat, // int
          goals_between_legs: shotTypeStat?.goalsBetweenLegs, // int
          goals_cradle: shotTypeStat?.goalsCradle, // int
          goals_deflected: shotTypeStat?.goalsDeflected, // int
          goals_poke: shotTypeStat?.goalsPoke, // int
          goals_slap: shotTypeStat?.goalsSlap, // int
          goals_snap: shotTypeStat?.goalsSnap, // int
          goals_tip_in: shotTypeStat?.goalsTipIn, // int
          goals_wrap_around: shotTypeStat?.goalsWrapAround, // int
          goals_wrist: shotTypeStat?.goalsWrist, // int
          shooting_pct_backhand: shotTypeStat?.shootingPctBackhand, // float
          shooting_pct_bat: shotTypeStat?.shootingPctBat, // float
          shooting_pct_between_legs: shotTypeStat?.shootingPctBetweenLegs, // float
          shooting_pct_cradle: shotTypeStat?.shootingPctCradle, // float
          shooting_pct_deflected: shotTypeStat?.shootingPctDeflected, // float
          shooting_pct_poke: shotTypeStat?.shootingPctPoke, // float
          shooting_pct_slap: shotTypeStat?.shootingPctSlap, // float
          shooting_pct_snap: shotTypeStat?.shootingPctSnap, // float
          shooting_pct_tip_in: shotTypeStat?.shootingPctTipIn, // float
          shooting_pct_wrap_around: shotTypeStat?.shootingPctWrapAround, // float
          shooting_pct_wrist: shotTypeStat?.shootingPctWrist, // float
          shots_on_net_backhand: shotTypeStat?.shotsOnNetBackhand, // int
          shots_on_net_bat: shotTypeStat?.shotsOnNetBat, // int
          shots_on_net_between_legs: shotTypeStat?.shotsOnNetBetweenLegs, // int
          shots_on_net_cradle: shotTypeStat?.shotsOnNetCradle, // int
          shots_on_net_deflected: shotTypeStat?.shotsOnNetDeflected, // int
          shots_on_net_poke: shotTypeStat?.shotsOnNetPoke, // int
          shots_on_net_slap: shotTypeStat?.shotsOnNetSlap, // int
          shots_on_net_snap: shotTypeStat?.shotsOnNetSnap, // int
          shots_on_net_tip_in: shotTypeStat?.shotsOnNetTipIn, // int
          shots_on_net_wrap_around: shotTypeStat?.shotsOnNetWrapAround, // int
          shots_on_net_wrist: shotTypeStat?.shotsOnNetWrist, // int
          // time on ice stats from timeOnIceResponse (timeOnIceStat)
          ev_time_on_ice: timeOnIceStat?.evTimeOnIce, // int
          ev_time_on_ice_per_game: timeOnIceStat?.evTimeOnIcePerGame, // float
          ot_time_on_ice: timeOnIceStat?.otTimeOnIce, // int
          ot_time_on_ice_per_game: timeOnIceStat?.otTimeOnIcePerOtGame, // float
          shifts: timeOnIceStat?.shifts, // int
          shifts_per_game: timeOnIceStat?.shiftsPerGame, // float
          time_on_ice_per_shift: timeOnIceStat?.timeOnIcePerShift, // float
        });
        totalUpdates++;
      }

      currentDate = addDays(currentDate, 1);
    }

    return {
      message: `Skater stats updated for the entire season successfully. Total updates: ${totalUpdates}`,
      success: true,
      totalUpdates: totalUpdates,
    };
  }
}

async function resolveDefaultSkaterRefreshWindow() {
  const currentSeason = await getCurrentSeason();
  const latestStoredDate = await getLatestSkaterStatsDateForSeason(
    Number(currentSeason.seasonId),
  );
  const window = resolveSkaterIncrementalWindow({
    seasonStartDate: currentSeason.regularSeasonStartDate,
    seasonEndDate: currentSeason.regularSeasonEndDate,
    latestStoredDate,
  });

  return {
    seasonId: Number(currentSeason.seasonId),
    latestStoredDate,
    ...window,
  };
}

async function updateSkaterStatsForDateWindow(
  startDate: string,
  endDate: string,
  seasonId?: number,
) {
  if (startDate > endDate) {
    return {
      message: "Skater stats are already up to date for the requested window.",
      success: true,
      startDate,
      endDate,
      totalDaysProcessed: 0,
      totalUpdates: 0,
    };
  }

  let currentDate = parseISO(startDate);
  let totalUpdates = 0;
  let totalDaysProcessed = 0;
  const dateDiagnostics: ReturnType<typeof buildSkoSourceIngestDiagnostics>[] =
    [];
  const onIceGoalsForResolution: Partial<
    Record<GoalsForAgainstResolution, number>
  > = {};

  while (true) {
    const formattedDate = format(currentDate, "yyyy-MM-dd");
    if (formattedDate > endDate) {
      break;
    }

    console.log(`Updating skater stats for ${formattedDate}`);
    const result = await updateSkaterStats(formattedDate, { seasonId });
    totalUpdates += result.upsertedRows;
    totalDaysProcessed += 1;
    dateDiagnostics.push(result.diagnostics);
    for (const [resolution, count] of Object.entries(
      result.onIceGoalsForResolution,
    ) as Array<[GoalsForAgainstResolution, number]>) {
      onIceGoalsForResolution[resolution] =
        (onIceGoalsForResolution[resolution] ?? 0) + count;
    }
    currentDate = addDays(currentDate, 1);
  }

  return {
    message: `Skater stats updated successfully for ${totalDaysProcessed} day(s).`,
    success: true,
    startDate,
    endDate,
    totalDaysProcessed,
    totalUpdates,
    diagnostics: aggregateSkoSourceIngestDiagnostics(dateDiagnostics),
    onIceGoalsForResolution,
  };
}

// Function to fetch data for a specific skater across multiple dates
async function fetchDataForPlayer(
  playerId: string,
  playerName: string,
): Promise<{
  skaterStats: WGOSummarySkaterStat[];
  skatersBio: WGOSkatersBio[];
  miscSkaterStats: WGORealtimeSkaterStat[];
  faceOffStats: WGOFaceoffSkaterStat[];
  faceoffWinLossStats: WGOFaceOffWinLossSkaterStat[];
  goalsForAgainstStats: WGOGoalsForAgainstSkaterStat[];
  penaltiesStats: WGOPenaltySkaterStat[];
  penaltyKillStats: WGOPenaltyKillSkaterStat[];
  powerPlayStats: WGOPowerPlaySkaterStat[];
  puckPossessionStats: WGOPuckPossessionSkaterStat[];
  satCountsStats: WGOSatCountSkaterStat[];
  satPercentagesStats: WGOSatPercentageSkaterStat[];
  scoringRatesStats: WGOScoringRatesSkaterStat[];
  scoringPerGameStats: WGOScoringCountsSkaterStat[];
  shotTypeStats: WGOShotTypeSkaterStat[];
  timeOnIceStats: WGOToiSkaterStat[];
}> {
  let start = 0;
  let moreDataAvailable = true;
  let skaterStats: WGOSkaterStat[] = [];
  let skatersBio: WGOSkatersBio[] = [];
  let miscSkaterStats: WGORealtimeSkaterStat[] = [];
  let faceOffStats: WGOFaceoffSkaterStat[] = [];
  let faceoffWinLossStats: WGOFaceOffWinLossSkaterStat[] = [];
  let goalsForAgainstStats: WGOGoalsForAgainstSkaterStat[] = [];
  let penaltiesStats: WGOPenaltySkaterStat[] = [];
  let penaltyKillStats: WGOPenaltyKillSkaterStat[] = [];
  let powerPlayStats: WGOPowerPlaySkaterStat[] = [];
  let puckPossessionStats: WGOPuckPossessionSkaterStat[] = [];
  let satCountsStats: WGOSatCountSkaterStat[] = [];
  let satPercentagesStats: WGOSatPercentageSkaterStat[] = [];
  let scoringRatesStats: WGOScoringRatesSkaterStat[] = [];
  let scoringPerGameStats: WGOScoringCountsSkaterStat[] = [];
  let shotTypeStats: WGOShotTypeSkaterStat[] = [];
  let timeOnIceStats: WGOToiSkaterStat[] = [];

  while (moreDataAvailable) {
    const encodedPlayerName = encodeURIComponent(`%${playerName}%`);
    const today = new Date();
    const formattedDate = format(today, "yyyy-MM-dd");
    const regularSeasonStartDate = format(
      parseISO((await getCurrentSeason()).regularSeasonStartDate),
      "yyyy-MM-dd",
    );
    const skaterStatsURL = `https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22points%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goals%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22assists%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const skatersBioURL = `https://api.nhle.com/stats/rest/en/skater/bios?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22lastName%22,%22direction%22:%22ASC_CI%22%7D,%7B%22property%22:%22skaterFullName%22,%22direction%22:%22ASC_CI%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&cayenneExp=gameDate%3C=%22${regularSeasonStartDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${formattedDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const miscSkaterStatsURL = `https://api.nhle.com/stats/rest/en/skater/realtime?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22hits%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const faceOffStatsURL = `https://api.nhle.com/stats/rest/en/skater/faceoffpercentages?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22totalFaceoffs%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const faceoffWinLossUrl = `https://api.nhle.com/stats/rest/en/skater/faceoffwins?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22totalFaceoffWins%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22faceoffWinPct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const goalsForAgainstUrl = `https://api.nhle.com/stats/rest/en/skater/goalsForAgainst?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22evenStrengthGoalDifference%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const penaltiesUrl = `https://api.nhle.com/stats/rest/en/skater/penalties?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22penaltyMinutes%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const penaltyKillUrl = `https://api.nhle.com/stats/rest/en/skater/penaltykill?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22shTimeOnIce%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const powerPlayUrl = `https://api.nhle.com/stats/rest/en/skater/powerplay?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22ppTimeOnIce%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const puckPossessionUrl = `https://api.nhle.com/stats/rest/en/skater/puckPossessions?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22satPct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const satCountsUrl = `https://api.nhle.com/stats/rest/en/skater/summaryshooting?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22satTotal%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22usatTotal%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const satPercentagesUrl = `https://api.nhle.com/stats/rest/en/skater/percentages?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22satPercentage%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const scoringRatesUrl = `https://api.nhle.com/stats/rest/en/skater/scoringRates?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22pointsPer605v5%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goalsPer605v5%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const scoringPerGameUrl = `https://api.nhle.com/stats/rest/en/skater/scoringpergame?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22pointsPerGame%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22goalsPerGame%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const shotTypesUrl = `https://api.nhle.com/stats/rest/en/skater/shottype?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22shootingPct%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22shootingPctBat%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;
    const timeOnIceUrl = `https://api.nhle.com/stats/rest/en/skater/timeonice?isAggregate=false&isGame=true&sort=%5B%7B%22property%22:%22timeOnIce%22,%22direction%22:%22DESC%22%7D,%7B%22property%22:%22playerId%22,%22direction%22:%22ASC%22%7D%5D&start=${start}&limit=100&factCayenneExp=gamesPlayed%3E=1&cayenneExp=gameDate%3C=%22${formattedDate}%2023%3A59%3A59%22%20and%20gameDate%3E=%22${regularSeasonStartDate}%22%20and%20gameTypeId=2%20and%20skaterFullName%20likeIgnoreCase%20%22${encodedPlayerName}%22`;

    const [
      skaterStatsResponse,
      skatersBioResponse,
      miscSkaterStatsResponse,
      faceOffStatsResponse,
      faceoffWinLossResponse,
      goalsForAgainstResponse,
      penaltiesResponse,
      penaltyKillResponse,
      powerPlayResponse,
      puckPossessionResponse,
      satCountsResponse,
      satPercentagesResponse,
      scoringRatesResponse,
      scoringPerGameResponse,
      shotTypeResponse,
      timeOnIceResponse,
    ] = await Promise.all([
      Fetch(skaterStatsURL).then((res) => readNhlStatsPage<NHLApiResponse>(res, "skaterStatsURL")),
      Fetch(skatersBioURL).then((res) => readNhlStatsPage<NHLApiResponse>(res, "skatersBioURL")),
      Fetch(miscSkaterStatsURL).then((res) => readNhlStatsPage<NHLApiResponse>(res, "miscSkaterStatsURL")),
      Fetch(faceOffStatsURL).then((res) => readNhlStatsPage<NHLApiResponse>(res, "faceOffStatsURL")),
      Fetch(faceoffWinLossUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "faceoffWinLossUrl")),
      Fetch(goalsForAgainstUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "goalsForAgainstUrl")),
      Fetch(penaltiesUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "penaltiesUrl")),
      Fetch(penaltyKillUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "penaltyKillUrl")),
      Fetch(powerPlayUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "powerPlayUrl")),
      Fetch(puckPossessionUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "puckPossessionUrl")),
      Fetch(satCountsUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "satCountsUrl")),
      Fetch(satPercentagesUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "satPercentagesUrl")),
      Fetch(scoringRatesUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "scoringRatesUrl")),
      Fetch(scoringPerGameUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "scoringPerGameUrl")),
      Fetch(shotTypesUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "shotTypesUrl")),
      Fetch(timeOnIceUrl).then((res) => readNhlStatsPage<NHLApiResponse>(res, "timeOnIceUrl")),
    ]);

    skaterStats = skaterStats.concat(
      skaterStatsResponse.data as WGOSkaterStat[],
    );
    skatersBio = skatersBio.concat(skatersBioResponse.data as WGOSkatersBio[]);
    miscSkaterStats = miscSkaterStats.concat(
      miscSkaterStatsResponse.data as WGORealtimeSkaterStat[],
    );
    faceOffStats = faceOffStats.concat(
      faceOffStatsResponse.data as WGOFaceoffSkaterStat[],
    );
    faceoffWinLossStats = faceoffWinLossStats.concat(
      faceoffWinLossResponse.data as WGOFaceOffWinLossSkaterStat[],
    );
    goalsForAgainstStats = goalsForAgainstStats.concat(
      goalsForAgainstResponse.data as WGOGoalsForAgainstSkaterStat[],
    );
    penaltiesStats = penaltiesStats.concat(
      penaltiesResponse.data as WGOPenaltySkaterStat[],
    );
    penaltyKillStats = penaltyKillStats.concat(
      penaltyKillResponse.data as WGOPenaltyKillSkaterStat[],
    );
    powerPlayStats = powerPlayStats.concat(
      powerPlayResponse.data as WGOPowerPlaySkaterStat[],
    );
    puckPossessionStats = puckPossessionStats.concat(
      puckPossessionResponse.data as WGOPuckPossessionSkaterStat[],
    );
    satCountsStats = satCountsStats.concat(
      satCountsResponse.data as WGOSatCountSkaterStat[],
    );
    satPercentagesStats = satPercentagesStats.concat(
      satPercentagesResponse.data as WGOSatPercentageSkaterStat[],
    );
    scoringRatesStats = scoringRatesStats.concat(
      scoringRatesResponse.data as WGOScoringRatesSkaterStat[],
    );
    scoringPerGameStats = scoringPerGameStats.concat(
      scoringPerGameResponse.data as WGOScoringCountsSkaterStat[],
    );
    shotTypeStats = shotTypeStats.concat(
      shotTypeResponse.data as WGOShotTypeSkaterStat[],
    );
    timeOnIceStats = timeOnIceStats.concat(
      timeOnIceResponse.data as WGOToiSkaterStat[],
    );

    moreDataAvailable =
      skaterStatsResponse.data.length === 100 ||
      skatersBioResponse.data.length === 100 ||
      miscSkaterStatsResponse.data.length === 100 ||
      faceOffStatsResponse.data.length === 100 ||
      faceoffWinLossResponse.data.length === 100 ||
      goalsForAgainstResponse.data.length === 100 ||
      penaltiesResponse.data.length === 100 ||
      penaltyKillResponse.data.length === 100 ||
      powerPlayResponse.data.length === 100 ||
      puckPossessionResponse.data.length === 100 ||
      satCountsResponse.data.length === 100 ||
      satPercentagesResponse.data.length === 100 ||
      scoringRatesResponse.data.length === 100 ||
      scoringPerGameResponse.data.length === 100 ||
      shotTypeResponse.data.length === 100 ||
      timeOnIceResponse.data.length === 100;
    start += 100;
  }

  return {
    skaterStats,
    skatersBio,
    miscSkaterStats,
    faceOffStats,
    faceoffWinLossStats,
    goalsForAgainstStats,
    penaltiesStats,
    penaltyKillStats,
    powerPlayStats,
    puckPossessionStats,
    satCountsStats,
    satPercentagesStats,
    scoringRatesStats,
    scoringPerGameStats,
    shotTypeStats,
    timeOnIceStats,
  };
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", ["GET", "POST"]);
    res.status(405).json({
      message: `Method ${req.method ?? "unknown"} Not Allowed`,
      success: false,
    });
    return;
  }

  try {
    const dateParam = req.query.date;
    const playerIdParam = req.query.playerId;
    const runModeParam = req.query.runMode;
    const fullParam = req.query.full ?? req.query.all; // trigger full-season all-players update
    const date = Array.isArray(dateParam) ? dateParam[0] : dateParam;
    const playerId = Array.isArray(playerIdParam)
      ? playerIdParam[0]
      : playerIdParam;
    const runMode = Array.isArray(runModeParam)
      ? runModeParam[0]
      : runModeParam;
    const playerFullName = Array.isArray(req.query.playerFullName)
      ? req.query.playerFullName[0]
      : req.query.playerFullName || "Unknown Player";
    const noExplicitMode = !date && !playerId && fullParam === undefined;

    const runFull =
      (typeof runMode === "string" && runMode.toLowerCase() === "full") ||
      isTruthyQueryFlag(fullParam);

    if (runFull) {
      const currentSeason = await getCurrentSeason();
      const today = format(new Date(), "yyyy-MM-dd");
      const result = await updateSkaterStatsForDateWindow(
        currentSeason.regularSeasonStartDate,
        today < currentSeason.regularSeasonEndDate
          ? today
          : currentSeason.regularSeasonEndDate,
        Number(currentSeason.seasonId),
      );
      res.json({
        message:
          "Skater stats updated successfully for all players (full-season run).",
        success: true,
        mode: "full",
        data: result,
      });
    } else if (noExplicitMode || runMode === "incremental") {
      if (noExplicitMode) {
        console.log(
          "No explicit mode provided; defaulting update-sko-stats to incremental refresh.",
        );
      }
      const window = await resolveDefaultSkaterRefreshWindow();

      if (window.upToDate || !window.startDate) {
        res.json({
          message:
            "Skater stats are already current; no incremental refresh was needed.",
          success: true,
          mode: "incremental",
          data: {
            startDate: window.startDate,
            endDate: window.endDate,
            latestStoredDate: window.latestStoredDate,
            totalDaysProcessed: 0,
            totalUpdates: 0,
          },
        });
        return;
      }

      const result = await updateSkaterStatsForDateWindow(
        window.startDate,
        window.endDate,
        window.seasonId,
      );
      res.json({
        message:
          "Skater stats updated successfully for the current incremental window.",
        success: true,
        mode: "incremental",
        data: {
          latestStoredDate: window.latestStoredDate,
          ...result,
        },
      });
    } else if (date) {
      const result = await updateSkaterStats(date);
      res.json({
        message: `Skater stats updated successfully for ${date}.`,
        success: true,
        mode: "date",
        data: result,
      });
    } else if (playerId && playerFullName) {
      const result = await fetchDataForPlayer(playerId, playerFullName);
      res.json({
        message: `Data fetched successfully for player ${playerFullName}.`,
        success: true,
        mode: "player",
        data: result,
      });
    } else {
      res.status(400).json({
        message:
          "Invalid parameters. Use one of: no params / ?runMode=incremental for incremental refresh; ?full=1 or ?runMode=full for a full-season run; ?date=YYYY-MM-DD for a single day; or ?playerId=...&playerFullName=... for an individual player.",
        success: false,
      });
    }
  } catch (e: any) {
    const dependencyError = normalizeDependencyError(e);
    res.status(400).json({
      message: "Failed to process request. Reason: " + dependencyError.message,
      success: false,
      dependencyError,
    });
  }
}

export default adminOnly(withCronJobAudit(withNhlOffSeasonSkip(handler as any)));
