import type { NextApiRequest, NextApiResponse } from "next";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { fetchCurrentSeason } from "utils/fetchCurrentSeason";
import { getSeasonById } from "lib/NHL/server";
import { getTeamAbbreviationById } from "lib/teamsInfo";
import { trendsCacheControl } from "lib/trends/sharedCache";
import { computeMidRankPercentiles } from "lib/trends/utils";
import {
  createRatioRollingAccumulator,
  getRatioRollingComponentSnapshot,
  getRatioRollingSnapshot,
  updateRatioRollingAccumulator,
} from "lib/supabase/Upserts/rollingMetricAggregation";
import { resolvePer60Components } from "lib/supabase/Upserts/rollingPlayerMetricMath";
import {
  DEFAULT_SKATER_LIMIT,
  DEFAULT_SKATER_WINDOW,
  MAX_SKATER_LIMIT,
  SKATER_POSITION_GROUP_MAP,
  SKATER_TREND_CATEGORIES,
  type SkaterPositionGroup,
  type SkaterTrendCategoryDefinition,
  type SkaterTrendCategoryId,
  type SkaterWindowSize,
  SKATER_WINDOW_OPTIONS,
} from "lib/trends/skaterMetricConfig";
import {
  buildRequestedDateServingState,
  type RequestedDateServingState,
} from "lib/dashboard/freshness";

dotenv.config({ path: "./../../../.env.local" });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error("Missing Supabase credentials for skater trend API.");
}

const supabase: SupabaseClient = createClient(supabaseUrl, supabaseKey);

type PlayerTrendRow = {
  player_id: number;
  game_date: string;
  raw_value: number | null;
  rolling_avg_3: number | null;
  rolling_avg_5: number | null;
  rolling_avg_10: number | null;
};

type PlayerTrendPoint = {
  gameDate: string;
  rawValue: number;
  rollingAvg3: number | null;
  rollingAvg5: number | null;
  rollingAvg10: number | null;
  gp: number;
  /** Set for rates weighted by ice time; replaces the averages above. */
  weighted?: { value: number | null; windowGames: number; knownGames: number };
};

type SampleConfidence = "low" | "qualified";

type SeriesPoint = {
  gp: number;
  percentile: number;
  rawPercentile: number;
  sampleConfidence: SampleConfidence;
};

interface RankingEntry {
  playerId: number;
  percentile: number;
  rawPercentile: number;
  gp: number;
  sampleConfidence: SampleConfidence;
  minimumSampleGames: number;
  rank: number;
  previousRank: number | null;
  delta: number;
  latestValue: number | null;
  /** Games behind latestValue; below windowSize when the player has fewer. */
  windowGames: number;
}

interface CategoryResult {
  series: Record<string, SeriesPoint[]>;
  rankings: RankingEntry[];
  includedPlayerIds: number[];
}

interface SkaterTrendResponse {
  seasonId: number;
  generatedAt: string;
  requestedDate: string;
  dateUsed: string;
  fallbackApplied: boolean;
  serving: RequestedDateServingState & {
    gapDays: number | null;
    severity: "none" | "warn" | "error";
    status: "requested_date" | "fallback_recent" | "degraded" | "blocked";
    message: string | null;
  };
  positionGroup: SkaterPositionGroup;
  limit: number;
  seriesGames: number;
  windowSize: SkaterWindowSize;
  samplePolicy: {
    minimumGames: number;
    lowSamplePercentiles: "shrink_to_neutral";
    suppressLowSampleRankDelta: true;
  };
  coverage: {
    categoryCount: number;
    playerCount: number;
    partial: boolean;
  };
  warnings: string[];
  categories: Record<
    SkaterTrendCategoryId,
    Omit<CategoryResult, "includedPlayerIds">
  >;
  playerMetadata: Record<
    string,
    {
      id: number;
      fullName: string;
      position: string | null;
      teamAbbrev: string | null;
      imageUrl: string | null;
    }
  >;
}

// Keep this at or below Supabase's default PostgREST row cap. A requested
// page larger than the server cap can look like a short final page and silently
// truncate the season scan.
const PAGE_SIZE = 1000;
const RESPONSE_TTL_MS = 60_000;
const RECENT_FALLBACK_MAX_DAYS = 3;
const BLOCKED_FALLBACK_MIN_DAYS = 14;
const MIN_TREND_SAMPLE_GAMES = 10;
const DEFAULT_SERIES_GAMES = 40;
const responseCache = new Map<
  string,
  { expiresAt: number; payload: SkaterTrendResponse }
>();
const inFlight = new Map<string, Promise<SkaterTrendResponse>>();

// A reply without players is not shared.
function shareReply(res: NextApiResponse, payload: SkaterTrendResponse) {
  if (payload.coverage.playerCount > 0) {
    res.setHeader("Cache-Control", trendsCacheControl());
  }
}

function logRequestCompletion(
  req: NextApiRequest,
  requestStartedAt: number,
  cacheStatus: "memory-hit" | "in-flight" | "miss",
  metricFetchMs?: number | null,
) {
  if (process.env.VERCEL !== "1") return;
  console.info(
    JSON.stringify({
      level: "info",
      message: "skater-power request completed",
      route: "/api/v1/trends/skater-power",
      requestId: req.headers["x-vercel-id"] ?? null,
      cacheStatus,
      ...(metricFetchMs == null ? {} : { metricFetchMs }),
      durationMs: Date.now() - requestStartedAt,
    }),
  );
}

function parseWindowSize(input: unknown): SkaterWindowSize {
  const candidate = Number(Array.isArray(input) ? input[0] : input);
  if (SKATER_WINDOW_OPTIONS.includes(candidate as SkaterWindowSize)) {
    return candidate as SkaterWindowSize;
  }
  return DEFAULT_SKATER_WINDOW;
}

function parseLimit(input: unknown): number {
  const candidate = Number(Array.isArray(input) ? input[0] : input);
  if (Number.isFinite(candidate) && candidate > 0) {
    return Math.min(Math.round(candidate), MAX_SKATER_LIMIT);
  }
  return DEFAULT_SKATER_LIMIT;
}

// The upper bound is the season's own regular-season length (82, 84, ...),
// applied once the season is known; see fetchSeasonGameCount.
function parseSeriesGames(input: unknown): number {
  const candidate = Number(Array.isArray(input) ? input[0] : input);
  if (Number.isFinite(candidate) && candidate > 0) {
    return Math.round(candidate);
  }
  return DEFAULT_SERIES_GAMES;
}

// Returns null when the count is unavailable, in which case the series keeps
// every observed game instead of a guessed season length.
async function fetchSeasonGameCount(seasonId: number): Promise<number | null> {
  try {
    const season = await getSeasonById(seasonId);
    const count = Number(season?.numberOfGames);
    return Number.isSafeInteger(count) && count > 0 ? count : null;
  } catch (error) {
    console.warn("Skater trend season game count unavailable", {
      seasonId,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function parsePositionGroup(input: unknown): SkaterPositionGroup {
  const value = String(
    Array.isArray(input) ? input[0] : input || "",
  ).toLowerCase();
  if (value === "defense" || value === "defencemen" || value === "d") {
    return "defense";
  }
  if (value === "all") {
    return "all";
  }
  return "forward";
}

function diffDateOnlyDays(
  laterDate: string,
  earlierDate: string,
): number | null {
  const laterTs = Date.parse(`${laterDate}T00:00:00.000Z`);
  const earlierTs = Date.parse(`${earlierDate}T00:00:00.000Z`);
  if (!Number.isFinite(laterTs) || !Number.isFinite(earlierTs)) return null;
  return Math.max(0, Math.round((laterTs - earlierTs) / 86_400_000));
}

function buildSkaterServingContract(input: {
  requestedDate: string;
  resolvedDate: string;
}): SkaterTrendResponse["serving"] {
  const gapDays = diffDateOnlyDays(input.requestedDate, input.resolvedDate);
  const base = buildRequestedDateServingState({
    requestedDate: input.requestedDate,
    resolvedDate: input.resolvedDate,
    fallbackApplied: input.requestedDate !== input.resolvedDate,
    strategy:
      input.requestedDate === input.resolvedDate
        ? "requested_date"
        : "latest_available_with_data",
  });

  if (!base.fallbackApplied || gapDays == null || gapDays <= 0) {
    return {
      ...base,
      gapDays: gapDays ?? 0,
      severity: "none",
      status: "requested_date",
      message: null,
    };
  }

  if (gapDays <= RECENT_FALLBACK_MAX_DAYS) {
    return {
      ...base,
      gapDays,
      severity: "warn",
      status: "fallback_recent",
      message: `Trend movement is serving the nearest available scope date (${input.resolvedDate}), ${gapDays} day${gapDays === 1 ? "" : "s"} behind the requested dashboard date.`,
    };
  }

  if (gapDays >= BLOCKED_FALLBACK_MIN_DAYS) {
    return {
      ...base,
      gapDays,
      severity: "error",
      status: "blocked",
      message: `Trend movement fallback is materially stale: requested ${input.requestedDate}, but latest available scope is ${input.resolvedDate} (${gapDays} days old). Treat this module as degraded until fresher trend rows exist.`,
    };
  }

  return {
    ...base,
    gapDays,
    severity: "warn",
    status: "degraded",
    message: `Trend movement is using stale fallback scope (${input.resolvedDate}), ${gapDays} days behind the requested dashboard date.`,
  };
}

function computeTrailingAverage(
  list: PlayerTrendPoint[],
  index: number,
  sampleSize: number,
): number | null {
  const values = list
    .slice(Math.max(0, index - sampleSize + 1), index + 1)
    .map((entry) => entry.rawValue)
    .filter((value) => Number.isFinite(value));

  if (!values.length) {
    return null;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function windowValue(
  list: PlayerTrendPoint[],
  index: number,
  windowSize: SkaterWindowSize,
): number | null {
  const point = list[index];
  if (point.weighted) return point.weighted.value;
  switch (windowSize) {
    case 3:
      return point.rollingAvg3 ?? computeTrailingAverage(list, index, 3);
    case 5:
      return point.rollingAvg5 ?? computeTrailingAverage(list, index, 5);
    case 10:
      return point.rollingAvg10 ?? computeTrailingAverage(list, index, 10);
    case 20:
      return computeTrailingAverage(list, index, 20);
    case 1:
    default:
      return point.rawValue;
  }
}

/**
 * All shots (or ixG) over all ice time, by the player page's own rules: a game
 * whose rate or ice time is unknown keeps its place in the window and adds
 * nothing.
 */
function buildWeightedPoints(
  rows: PlayerTrendRow[],
  iceTimeRows: PlayerTrendRow[],
  windowSize: Exclude<SkaterWindowSize, 1>,
): Map<number, PlayerTrendPoint[]> {
  const games = new Map<
    number,
    Map<string, { rate?: number | null; seconds?: number | null }>
  >();
  const gameOf = (row: PlayerTrendRow) => {
    const byDate = games.get(row.player_id) ?? new Map();
    games.set(row.player_id, byDate);
    const game = byDate.get(row.game_date) ?? {};
    byDate.set(row.game_date, game);
    return game;
  };
  rows.forEach((row) => (gameOf(row).rate = row.raw_value));
  iceTimeRows.forEach((row) => (gameOf(row).seconds = row.raw_value));

  const byPlayer = new Map<number, PlayerTrendPoint[]>();
  games.forEach((byDate, playerId) => {
    const window = createRatioRollingAccumulator([windowSize]);
    const points = Array.from(byDate)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([gameDate, game], index): PlayerTrendPoint => {
        updateRatioRollingAccumulator(
          window,
          resolvePer60Components({
            rawValue: null,
            toiSeconds: game.seconds,
            per60Rate: game.rate,
          }),
          { windows: [windowSize], windowFamily: "weighted_rate_performance" },
        );
        const counts = getRatioRollingComponentSnapshot(window, [windowSize]);
        const windowGames = counts.windows[windowSize].count;
        return {
          gameDate,
          rawValue: Number(game.rate),
          rollingAvg3: null,
          rollingAvg5: null,
          rollingAvg10: null,
          gp: index + 1,
          weighted: {
            value:
              windowGames > 0
                ? getRatioRollingSnapshot(window, { scale: 3600 }, [windowSize])
                    .windows[windowSize]
                : null,
            windowGames,
            knownGames: counts.all.count,
          },
        };
      });
    byPlayer.set(playerId, points);
  });
  return byPlayer;
}

function computePercentiles(
  entries: Array<{ playerId: number; value: number }>,
  higherIsBetter: boolean
): Map<number, number> {
  // Equal values share a mid-rank percentile (BA W1-3 D10).
  return computeMidRankPercentiles(
    entries.map((entry) => ({ key: entry.playerId, value: entry.value })),
    higherIsBetter
  );
}

function stabilizePercentileForSample(
  rawPercentile: number,
  gamesPlayed: number,
): { percentile: number; sampleConfidence: SampleConfidence } {
  if (gamesPlayed >= MIN_TREND_SAMPLE_GAMES) {
    return { percentile: rawPercentile, sampleConfidence: "qualified" };
  }

  const sampleWeight = Math.max(
    0,
    Math.min(1, gamesPlayed / MIN_TREND_SAMPLE_GAMES),
  );
  const percentile = 50 + (rawPercentile - 50) * sampleWeight;
  return {
    percentile: Math.round(percentile * 100) / 100,
    sampleConfidence: "low",
  };
}

function buildCategoryResult(
  rows: PlayerTrendRow[],
  category: SkaterTrendCategoryDefinition,
  windowSize: SkaterWindowSize,
  limit: number,
  seriesGames: number,
  iceTimeRows: PlayerTrendRow[],
): CategoryResult {
  // One game needs no weight.
  const weighted = category.weightByIceTime === true && windowSize !== 1;
  const byPlayer = weighted
    ? buildWeightedPoints(rows, iceTimeRows, windowSize)
    : new Map<number, PlayerTrendPoint[]>();

  (weighted ? [] : rows).forEach((row) => {
    if (row.raw_value === null || row.raw_value === undefined) {
      return;
    }
    const rawValue = Number(row.raw_value);
    if (!Number.isFinite(rawValue)) return;

    if (!byPlayer.has(row.player_id)) {
      byPlayer.set(row.player_id, []);
    }
    const list = byPlayer.get(row.player_id)!;
    list.push({
      gameDate: row.game_date,
      rawValue,
      rollingAvg3:
        row.rolling_avg_3 === null || row.rolling_avg_3 === undefined
          ? null
          : Number(row.rolling_avg_3),
      rollingAvg5:
        row.rolling_avg_5 === null || row.rolling_avg_5 === undefined
          ? null
          : Number(row.rolling_avg_5),
      rollingAvg10:
        row.rolling_avg_10 === null || row.rolling_avg_10 === undefined
          ? null
          : Number(row.rolling_avg_10),
      gp: 0,
    });
  });

  byPlayer.forEach((list) => {
    list
      .sort((a, b) => a.gameDate.localeCompare(b.gameDate))
      .forEach((entry, idx) => {
        entry.gp = idx + 1;
      });
  });

  const maxGames = Array.from(byPlayer.values()).reduce(
    (max, list) => Math.max(max, list.length),
    0,
  );

  const series: Record<string, SeriesPoint[]> = {};

  for (let gp = 1; gp <= maxGames; gp += 1) {
    const entries: Array<{ playerId: number; value: number }> = [];
    byPlayer.forEach((list, playerId) => {
      const point = list[gp - 1];
      if (!point) return;

      const value = windowValue(list, gp - 1, windowSize);
      if (value === null || !Number.isFinite(value)) return;
      entries.push({ playerId, value });
    });
    if (entries.length === 0) continue;
    const percentileMap = computePercentiles(entries, category.higherIsBetter);
    percentileMap.forEach((rawPercentile, playerId) => {
      const key = String(playerId);
      if (!series[key]) {
        series[key] = [];
      }
      const stabilized = stabilizePercentileForSample(
        rawPercentile,
        byPlayer.get(playerId)?.[gp - 1]?.weighted?.knownGames ?? gp,
      );
      series[key].push({
        gp,
        percentile: stabilized.percentile,
        rawPercentile,
        sampleConfidence: stabilized.sampleConfidence,
      });
    });
  }

  const rankings: RankingEntry[] = Object.entries(series)
    // Every game of the newest window is unknown: there is no number to rank.
    .filter(
      ([playerId]) =>
        byPlayer.get(Number(playerId))?.at(-1)?.weighted?.value !== null,
    )
    .map(([playerId, points]) => {
      const numericId = Number(playerId);
      const latest = points[points.length - 1];
      const previous =
        points.length > 1 ? points[points.length - 2] : undefined;
      const sourceList = byPlayer.get(numericId);
      const latestValue = sourceList?.length
        ? windowValue(sourceList, sourceList.length - 1, windowSize)
        : null;
      return {
        playerId: numericId,
        percentile: latest?.percentile ?? 0,
        rawPercentile: latest?.rawPercentile ?? 0,
        gp: latest?.gp ?? 0,
        sampleConfidence: latest?.sampleConfidence ?? "low",
        minimumSampleGames: MIN_TREND_SAMPLE_GAMES,
        rank: 0,
        previousRank: null,
        delta: 0,
        latestValue,
        windowGames:
          sourceList?.at(-1)?.weighted?.windowGames ??
          Math.min(sourceList?.length ?? 0, windowSize),
      };
    });

  // Tied percentiles rank by player id so the order never depends on input
  // order (rule 20).
  rankings.sort(
    (a, b) => b.percentile - a.percentile || a.playerId - b.playerId
  );
  rankings.forEach((entry, index) => {
    entry.rank = index + 1;
  });

  const previousOrder = [...rankings]
    .filter((entry) => {
      const playerSeries = series[String(entry.playerId)];
      const previous = playerSeries[playerSeries.length - 2];
      return previous?.sampleConfidence === "qualified";
    })
    .sort((a, b) => {
      const prevA =
        series[String(a.playerId)][series[String(a.playerId)].length - 2]
          ?.percentile ?? 0;
      const prevB =
        series[String(b.playerId)][series[String(b.playerId)].length - 2]
          ?.percentile ?? 0;
      return prevB - prevA || a.playerId - b.playerId;
    });
  const previousRankMap = new Map<number, number>();
  previousOrder.forEach((entry, idx) => {
    previousRankMap.set(entry.playerId, idx + 1);
  });

  rankings.forEach((entry) => {
    if (entry.sampleConfidence === "low") {
      entry.previousRank = null;
      entry.delta = 0;
      return;
    }
    const prevRank = previousRankMap.get(entry.playerId) ?? null;
    entry.previousRank = prevRank;
    entry.delta = prevRank === null ? 0 : prevRank - entry.rank;
  });

  const limitedRankings = rankings.slice(0, limit);
  const allowedIds = new Set(limitedRankings.map((entry) => entry.playerId));

  const limitedSeries: Record<string, SeriesPoint[]> = {};
  allowedIds.forEach((playerId) => {
    const key = String(playerId);
    if (series[key]) {
      limitedSeries[key] = series[key].slice(-seriesGames);
    }
  });

  return {
    series: limitedSeries,
    rankings: limitedRankings,
    includedPlayerIds: Array.from(allowedIds),
  };
}

async function fetchMetricRows(
  category: SkaterTrendCategoryDefinition,
  seasonId: number,
  seasonStart: string,
  asOfDate: string,
  windowSize: SkaterWindowSize,
  positions: string[] | undefined,
): Promise<PlayerTrendRow[]> {
  const rows: PlayerTrendRow[] = [];
  const rollingColumn = category.weightByIceTime
    ? ""
    : windowSize === 3
      ? ", rolling_avg_3"
      : windowSize === 5
        ? ", rolling_avg_5"
        : windowSize === 10
          ? ", rolling_avg_10"
          : "";
  const selectColumns = `player_id, game_date, raw_value${rollingColumn}`;
  // Pages end on a whole game date; the next one starts at the date that was cut.
  // An offset is only needed if one date fills a page.
  let through = asOfDate;
  let from = 0;
  for (;;) {
    let query = supabase
      .from("player_trend_metrics")
      .select(selectColumns)
      .eq("metric_key", category.metricKey)
      .eq("season_id", seasonId)
      .gte("game_date", seasonStart)
      .lte("game_date", through)
      .order("game_date", { ascending: false })
      .order("player_id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (positions && positions.length > 0) {
      query = query.in("position_code", positions);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(
        `Failed to load trend data for ${category.metricKey}: ${error.message}`,
      );
    }
    const page = (data ?? []) as unknown as PlayerTrendRow[];
    if (page.length < PAGE_SIZE) {
      rows.push(...page);
      break;
    }
    const cutDate = page[page.length - 1].game_date;
    const wholeDates = page.filter((row) => row.game_date !== cutDate);
    if (wholeDates.length === 0) {
      rows.push(...page);
      from += PAGE_SIZE;
    } else {
      if (cutDate >= through) {
        throw new Error(
          `Trend pages for ${category.metricKey} stopped moving at ${cutDate}`,
        );
      }
      rows.push(...wholeDates);
      from = 0;
    }
    through = cutDate;
  }
  return rows;
}

async function fetchPlayerMetadata(playerIds: number[]) {
  if (playerIds.length === 0) {
    return {};
  }
  const uniqueIds = Array.from(new Set(playerIds));
  const { data, error } = await supabase
    .from("players")
    .select("id, fullName, position, team_id, image_url")
    .in("id", uniqueIds);
  if (error) {
    throw new Error(`Failed to load player metadata: ${error.message}`);
  }
  const map: Record<
    string,
    {
      id: number;
      fullName: string;
      position: string | null;
      teamAbbrev: string | null;
      imageUrl: string | null;
    }
  > = {};
  (data ?? []).forEach((player) => {
    map[String(player.id)] = {
      id: player.id,
      fullName: player.fullName,
      position: player.position ?? null,
      teamAbbrev:
        player.team_id !== null && player.team_id !== undefined
          ? (getTeamAbbreviationById(player.team_id) ?? null)
          : null,
      imageUrl: player.image_url ?? null,
    };
  });
  return map;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ message: "Method not allowed" });
  }

  try {
    const requestStartedAt = Date.now();
    const limit = parseLimit(req.query.limit);
    const seriesGames = parseSeriesGames(req.query.seriesGames);
    const windowSize = parseWindowSize(req.query.window);
    const positionGroup = parsePositionGroup(req.query.position);
    const requestedDateRaw = String(
      Array.isArray(req.query.date)
        ? req.query.date[0]
        : (req.query.date ?? ""),
    ).trim();
    const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDateRaw)
      ? requestedDateRaw
      : new Date().toISOString().slice(0, 10);
    const cacheKey =
      `${positionGroup}:${windowSize}:${limit}:` +
      `${seriesGames}:${requestedDate}`;
    const nowMs = Date.now();
    const cached = responseCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) {
      logRequestCompletion(req, requestStartedAt, "memory-hit");
      shareReply(res, cached.payload);
      return res.status(200).json(cached.payload);
    }

    const pending = inFlight.get(cacheKey);
    if (pending) {
      const payload = await pending;
      logRequestCompletion(req, requestStartedAt, "in-flight");
      shareReply(res, payload);
      return res.status(200).json(payload);
    }

    let metricFetchMs: number | null = null;
    const loadPromise = (async () => {
      const season = await fetchCurrentSeason();
      const seasonId = season.id;
      const seasonStart = season.startDate;
      const seasonGameCountPromise = fetchSeasonGameCount(seasonId);

      const categories: Partial<SkaterTrendResponse["categories"]> = {};
      const playerIdsNeeded = new Set<number>();
      const positions = SKATER_POSITION_GROUP_MAP[positionGroup];
      let latestIncludedDate: string | null = null;

      const metricFetchStartedAt = Date.now();
      const categoryRows = await Promise.all(
        SKATER_TREND_CATEGORIES.map(async (category) => ({
          category,
          rows: await fetchMetricRows(
            category,
            seasonId,
            seasonStart,
            requestedDate,
            windowSize,
            positions,
          ),
        })),
      );
      metricFetchMs = Date.now() - metricFetchStartedAt;
      const seasonGameCount = await seasonGameCountPromise;
      const boundedSeriesGames =
        seasonGameCount === null
          ? seriesGames
          : Math.min(seriesGames, seasonGameCount);

      const iceTimeRows =
        categoryRows.find(({ category }) => category.id === "timeOnIce")
          ?.rows ?? [];
      for (const { category, rows } of categoryRows) {
        for (const row of rows) {
          if (
            typeof row.game_date === "string" &&
            row.game_date.length >= 10 &&
            (!latestIncludedDate || row.game_date > latestIncludedDate)
          ) {
            latestIncludedDate = row.game_date;
          }
        }
        const result = buildCategoryResult(
          rows,
          category,
          windowSize,
          limit,
          boundedSeriesGames,
          iceTimeRows,
        );
        categories[category.id] = {
          series: result.series,
          rankings: result.rankings,
        };
        result.includedPlayerIds.forEach((id) => playerIdsNeeded.add(id));
      }

      const playerMetadata = await fetchPlayerMetadata(
        Array.from(playerIdsNeeded),
      );
      const resolvedDate = latestIncludedDate ?? requestedDate;
      const serving = buildSkaterServingContract({
        requestedDate,
        resolvedDate,
      });
      const warnings = [
        ...(serving.message ? [serving.message] : []),
        ...(playerIdsNeeded.size === 0
          ? ["No qualified skater trend rows are available for this scope."]
          : []),
      ];

      const response: SkaterTrendResponse = {
        seasonId,
        generatedAt: `${resolvedDate}T23:59:59.999Z`,
        requestedDate,
        dateUsed: resolvedDate,
        fallbackApplied: serving.fallbackApplied,
        serving,
        positionGroup,
        limit,
        seriesGames: boundedSeriesGames,
        windowSize,
        samplePolicy: {
          minimumGames: MIN_TREND_SAMPLE_GAMES,
          lowSamplePercentiles: "shrink_to_neutral",
          suppressLowSampleRankDelta: true,
        },
        coverage: {
          categoryCount: SKATER_TREND_CATEGORIES.length,
          playerCount: playerIdsNeeded.size,
          partial:
            playerIdsNeeded.size === 0 || serving.status !== "requested_date",
        },
        warnings,
        categories: categories as SkaterTrendResponse["categories"],
        playerMetadata,
      };

      responseCache.set(cacheKey, {
        payload: response,
        expiresAt: Date.now() + RESPONSE_TTL_MS,
      });
      return response;
    })();

    inFlight.set(cacheKey, loadPromise);
    const response = await loadPromise;
    inFlight.delete(cacheKey);

    logRequestCompletion(req, requestStartedAt, "miss", metricFetchMs);
    shareReply(res, response);
    return res.status(200).json(response);
  } catch (error: any) {
    const limit = parseLimit(req.query.limit);
    const seriesGames = parseSeriesGames(req.query.seriesGames);
    const windowSize = parseWindowSize(req.query.window);
    const positionGroup = parsePositionGroup(req.query.position);
    const requestedDateRaw = String(
      Array.isArray(req.query.date)
        ? req.query.date[0]
        : (req.query.date ?? ""),
    ).trim();
    const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDateRaw)
      ? requestedDateRaw
      : new Date().toISOString().slice(0, 10);
    const cacheKey =
      `${positionGroup}:${windowSize}:${limit}:` +
      `${seriesGames}:${requestedDate}`;
    inFlight.delete(cacheKey);
    console.error("skater-power API error", error);
    return res.status(500).json({
      message: "Failed to compute skater trends.",
      error: "SKATER_TRENDS_UNAVAILABLE",
    });
  }
}
