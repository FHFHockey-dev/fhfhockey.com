import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "lib/supabase/database-generated.types";
import supabase from "lib/supabase/server";

import {
  loadSkaterCompositeSeasonSources,
  type PreparedRankingSources,
  type CompositeSourceCoverage,
} from "./skaterCompositeSourceCoverage";

import type { ContextualRankingMetricKey } from "./metricDefinitions";
import {
  PUBLICATION_MIN_GP,
  PUBLICATION_MIN_TOI_SECONDS,
  PAIRED_RANKING_WINDOWS,
  completePublicationCount,
  fetchPublicationMarker,
  publicationCompletionBlockers,
  upsertPublicationMarkers,
  type RankingPublicationInsert,
} from "./rankingPublications";
import { buildContextualRankingsSurfaces } from "./rankingQueries";
import { recordRankingPairStageReceipt, type RankingPairStage } from "./publicationDispatchLedger";
import type {
  ContextualRankingApiRow,
  ContextualRankingsDeploymentFilter,
  ContextualRankingsPositionFilter,
  ContextualRankingsRequest,
} from "./rankingTypes";
import type { ContextualRankingPeerGroupType } from "./rankingCalculator";
import type {
  SkaterProductionWindow,
  SkaterWindowStrengthState,
} from "./skaterWindowAggregation";
import {
  canPersistComponentAwareResultsLuckIndex,
  calculateComponentAwareResultsLuckIndex,
  type ResultsLuckBaselineProvenance,
} from "./resultsLuckIndex";
import {
  fetchResultsLuckRollingSources,
  resultsLuckSourcesFromRows,
  type ResultsLuckRollingSource,
} from "./resultsLuckSources";
import {
  BEAST_TIER_GATES,
  DEFENSE_RATING_CONTRACT,
  getMcmComponentGroups,
  MCM_MINIMUM_PEER_COUNT,
  SKATER_COMPOSITE_METHODOLOGY_VERSION,
  MCM_SCORE_CONTRACT,
  OFFENSE_RATING_CONTRACT,
  RESULTS_LUCK_BASELINE_PERSISTENCE_CONTRACT,
  RESULTS_LUCK_INDEX_CONTRACT,
  RESULTS_LUCK_SIGNAL_COMPONENTS,
  SKATER_ARCHETYPE_TAG_CONTRACTS,
} from "./skaterCompositeMethodology";

export type SkaterCompositeRatingInsert =
  Database["public"]["Tables"]["skater_composite_ratings"]["Insert"];

export type SkaterCompositeBuildRequest = {
  season: number;
  asOfDate: string | null;
  window: SkaterProductionWindow;
  position: ContextualRankingsPositionFilter;
  deployment: ContextualRankingsDeploymentFilter;
  strength: SkaterWindowStrengthState;
  minGp: number | null;
  minToiSeconds: number | null;
  teamId: number | null;
  peerGroupType: ContextualRankingPeerGroupType;
  limit: number;
};

type MetricPercentileMap = Record<string, number | null>;

type MetricSurfaceEntry = {
  metricKey: ContextualRankingMetricKey;
  rowsByPlayerId: Map<number, ContextualRankingApiRow>;
  snapshotDate: string | null;
  snapshotUpdatedAt: string | null;
  unavailable: boolean;
  message: string | null;
  latestAvailableSnapshotDate: string | null;
  duplicatePlayerIds: boolean;
};

export type SkaterCompositeSourceFreshness = {
  metricKey: ContextualRankingMetricKey;
  snapshotDate: string | null;
  snapshotUpdatedAt: string | null;
  unavailable: boolean;
  reason: string | null;
};

export type SkaterCompositeBuildResult = {
  request: SkaterCompositeBuildRequest;
  rows: SkaterCompositeRatingInsert[];
  snapshotDate: string | null;
  snapshotUpdatedAt: string | null;
  sourceMetrics: ContextualRankingMetricKey[];
  sourceFreshness: SkaterCompositeSourceFreshness[];
  sourceCoverage: CompositeSourceCoverage;
  publication: {
    ready: boolean;
    blockers: string[];
    candidateCount: number;
    scoredCount: number;
    unscoredCount: number;
    truncated: boolean;
  };
  unavailableMetrics: Array<{
    metricKey: ContextualRankingMetricKey;
    reason: string;
  }>;
};

const METHODOLOGY_VERSION = SKATER_COMPOSITE_METHODOLOGY_VERSION;
const UPSERT_CONFLICT_COLUMNS =
  "player_id,season_id,snapshot_date,window_type,window_size,strength_state,peer_group_type,peer_group_key";

export const SKATER_COMPOSITE_SOURCE_METRICS = [
  "goals_per_60",
  "points_per_60",
  "pp_points_per_60",
  "ixg_per_60",
  "shot_attempts_per_60",
  "sog_per_60",
  "primary_assists_per_60",
  "assists_per_60",
  "expected_shooting_percentage",
  "sax_percentage",
  "goals_above_expected",
  "xga_per_60",
  "on_ice_xgf_percentage",
  "on_ice_gf_percentage",
  "blocks_per_60",
  "hits_per_60",
] as const satisfies readonly ContextualRankingMetricKey[];

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value: number | null, digits = 2) {
  if (value == null) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clampPercentile(value: number | null) {
  if (value == null) return null;
  return Math.max(0, Math.min(100, value));
}

function average(values: Array<number | null>) {
  const finiteValues = values.filter(
    (value): value is number => value != null && Number.isFinite(value),
  );
  if (finiteValues.length === 0) return null;
  return finiteValues.reduce((sum, value) => sum + value, 0) / finiteValues.length;
}

function averageTopN(values: Array<number | null>, count: number) {
  const finiteValues = values
    .filter((value): value is number => value != null && Number.isFinite(value))
    .sort((a, b) => b - a);
  if (finiteValues.length < count) return null;
  return finiteValues.slice(0, count).reduce((sum, value) => sum + value, 0) / count;
}

function weightedAverage(
  entries: Array<{ value: number | null; weight: number }>,
) {
  const usable = entries.filter((entry) => entry.value != null);
  const totalWeight = usable.reduce((sum, entry) => sum + entry.weight, 0);
  if (usable.length === 0 || totalWeight <= 0) return null;
  return usable.reduce((sum, entry) => sum + (entry.value ?? 0) * entry.weight, 0) / totalWeight;
}

function countAtLeast(values: Array<number | null>, threshold: number) {
  return values.filter((value) => value != null && value >= threshold).length;
}

function validPercentile(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function percentilesFor(
  metricRows: MetricSurfaceEntry[],
  baseRow: ContextualRankingApiRow,
  snapshotDate: string,
): MetricPercentileMap {
  const percentiles: MetricPercentileMap = {};
  for (const entry of metricRows) {
    const row = entry.rowsByPlayerId.get(baseRow.entity.id);
    percentiles[entry.metricKey] =
      !entry.unavailable && entry.snapshotDate === snapshotDate &&
      row?.sample.minimumSampleMet &&
      row.metric.qualifiedPeerCount >= MCM_MINIMUM_PEER_COUNT &&
      row.peerGroup.type === baseRow.peerGroup.type &&
      row.peerGroup.key === baseRow.peerGroup.key &&
      row.sourceSnapshot?.date === baseRow.sourceSnapshot?.date &&
      row.sourceSnapshot?.updatedAt === baseRow.sourceSnapshot?.updatedAt &&
      validPercentile(row.metric.percentile)
        ? row.metric.percentile : null;
  }
  return percentiles;
}

// Independent check of the published percentile metadata against the full raw
// population, recomputed here from raw values (not with the producer's helper).
// Every MCM component is higher-is-better. Do not clamp bad inputs.
// Decision 90 mid-rank: (strictly worse + half the other tied peers) /
// (qualified − 1) × 100; a sole qualified row is 50.
function metricPercentilesMatchPopulation(entry: MetricSurfaceEntry) {
  const groups = new Map<string, ContextualRankingApiRow[]>();
  for (const row of entry.rowsByPlayerId.values()) {
    const key = `${row.peerGroup.type}:${row.peerGroup.key}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  for (const rows of groups.values()) {
    const qualified = rows.filter((row) => row.sample.minimumSampleMet && finite(row.metric.value) != null);
    for (const row of rows) {
      if (row.metric.qualifiedPeerCount !== qualified.length) return false;
      if (!row.sample.minimumSampleMet || finite(row.metric.value) == null) {
        if (row.metric.percentile != null) return false;
        continue;
      }
      const value = row.metric.value!;
      const worse = qualified.filter((peer) => peer.metric.value! < value).length;
      const tiedOthers =
        qualified.filter((peer) => peer.metric.value === value).length - 1;
      const expected = qualified.length === 1
        ? 50
        : round(100 * (worse + tiedOthers / 2) / (qualified.length - 1), 3)!;
      if (!validPercentile(row.metric.percentile) || Math.abs(row.metric.percentile - expected) > 0.000001) return false;
    }
  }
  return true;
}

function windowType(window: SkaterProductionWindow) {
  if (window === "last5") return "last_5";
  if (window === "last10") return "last_10";
  if (window === "last20") return "last_20";
  return "season";
}

function windowSize(window: SkaterProductionWindow) {
  if (window === "last5") return 5;
  if (window === "last10") return 10;
  if (window === "last20") return 20;
  return 0;
}

function windowSemantics(window: SkaterProductionWindow) {
  return window === "season" ? "season_to_date" : "player_last_n_games_played";
}

function requestPeerGroupKey(request: SkaterCompositeBuildRequest) {
  if (request.teamId != null) return String(request.teamId);
  if (request.deployment !== "all") return request.deployment;
  if (request.position === "F" || request.position === "D") return request.position;
  return "all_skaters";
}

function requestPositionGroup(
  request: SkaterCompositeBuildRequest,
  baseRow: ContextualRankingApiRow,
) {
  if (request.position === "F") return "forward";
  if (request.position === "D") return "defense";
  return baseRow.entity.positionGroup ?? null;
}

function contextualRequestForMetric(
  request: SkaterCompositeBuildRequest,
  metric: ContextualRankingMetricKey,
): ContextualRankingsRequest {
  return {
    entity: "skaters",
    season: request.season,
    asOfDate: request.asOfDate,
    window: request.window,
    position: request.position,
    deployment: request.deployment,
    strength: request.strength,
    metric,
    minGp: request.minGp ?? 1,
    minToiSeconds: request.minToiSeconds ?? 300,
    teamId: request.teamId,
    peerGroupType: request.peerGroupType,
    sort: "percentile",
    direction: "desc",
    // Rank/join the complete cohort before applying the output bound.
    limit: null,
    entityIds: null,
  };
}

function sourceSnapshotDate(entries: MetricSurfaceEntry[]) {
  return entries.flatMap((entry) =>
    [entry.latestAvailableSnapshotDate, entry.snapshotDate].filter(
      (date): date is string => date != null,
    ),
  ).sort().at(-1) ?? null;
}

function sourceSnapshotUpdatedAt(entries: MetricSurfaceEntry[]) {
  return entries.flatMap((entry) => entry.snapshotUpdatedAt ? [entry.snapshotUpdatedAt] : [])
    .sort().at(-1) ?? null;
}

function sourceRowsByPlayerId(entries: MetricSurfaceEntry[]) {
  const rows = new Map<number, ContextualRankingApiRow>();
  for (const entry of entries) {
    for (const row of entry.rowsByPlayerId.values()) {
      rows.set(row.entity.id, rows.get(row.entity.id) ?? row);
    }
  }
  return rows;
}

function buildUnavailableResultsLuckProvenance(request: SkaterCompositeBuildRequest) {
  return {
    baselineSource: "unavailable",
    baselineSnapshotDate: null,
    baselineWindowExcluded: false,
    baselineWeight: 0,
    peerBaselineValue: null,
    currentWindow: request.window,
    warnings: [
      "baseline_not_persisted",
      "selected_window_exclusion_not_verified",
    ],
  } satisfies ResultsLuckBaselineProvenance & { currentWindow: SkaterProductionWindow };
}

function sourceFreshness(entries: MetricSurfaceEntry[]): SkaterCompositeSourceFreshness[] {
  return entries.map((entry) => ({
    metricKey: entry.metricKey,
    snapshotDate: entry.snapshotDate,
    snapshotUpdatedAt: entry.snapshotUpdatedAt,
    unavailable: entry.unavailable,
    reason: entry.unavailable ? entry.message ?? "Metric unavailable in this context." : null,
  }));
}

// Decision 102: a composite with any required input missing is refused
// ("insufficient data"); the weights are never silently renormalised.
function allComponentsKnown(percentiles: MetricPercentileMap, keys: readonly string[]) {
  return keys.every((key) =>
    validPercentile(percentiles[key as keyof MetricPercentileMap]),
  );
}

export function calculateOffenseRating(percentiles: MetricPercentileMap) {
  if (
    !allComponentsKnown(
      percentiles,
      Object.values(OFFENSE_RATING_CONTRACT.components).flat(),
    )
  ) {
    return null;
  }
  const scoringRateScore = average([
    percentiles.goals_per_60,
    percentiles.points_per_60,
  ]);
  const chanceCreationScore = average([
    percentiles.ixg_per_60,
    percentiles.shot_attempts_per_60,
    percentiles.sog_per_60,
  ]);
  const playmakingScore = average([
    percentiles.primary_assists_per_60,
    percentiles.assists_per_60,
  ]);
  const finishingContextScore = average([
    percentiles.expected_shooting_percentage,
    percentiles.sax_percentage,
    percentiles.goals_above_expected,
  ]);

  return round(
    clampPercentile(
      weightedAverage([
        { value: scoringRateScore, weight: 0.35 },
        { value: chanceCreationScore, weight: 0.3 },
        { value: playmakingScore, weight: 0.2 },
        { value: finishingContextScore, weight: 0.15 },
      ]),
    ),
  );
}

export function calculateDefenseRating(percentiles: MetricPercentileMap) {
  if (
    !allComponentsKnown(
      percentiles,
      Object.values(DEFENSE_RATING_CONTRACT.components).flat(),
    )
  ) {
    return null;
  }
  const suppressionScore = average([percentiles.xga_per_60]);
  const onIceProcessScore = average([
    percentiles.on_ice_xgf_percentage,
    percentiles.on_ice_gf_percentage,
  ]);
  const physicalSupportScore = average([percentiles.blocks_per_60]);

  return round(
    clampPercentile(
      weightedAverage([
        { value: suppressionScore, weight: 0.45 },
        { value: onIceProcessScore, weight: 0.35 },
        { value: physicalSupportScore, weight: 0.2 },
      ]),
    ),
  );
}

function calculateUnroundedMcmScore(
  percentiles: MetricPercentileMap,
  strength: SkaterWindowStrengthState,
) {
  const components = getMcmComponentGroups(strength);
  const riffPercentiles = components.riff.map((metric) => percentiles[metric]);
  const scoringPercentiles = components.scoring.map((metric) => percentiles[metric]);
  const allPercentiles = [...riffPercentiles, ...scoringPercentiles];
  if (!allPercentiles.every(validPercentile)) return null;
  const riffScore = averageTopN(riffPercentiles, 2)!;
  const scoringScore = averageTopN(scoringPercentiles, 1)!;
  const depthScore = average(allPercentiles)!;
  return 0.45 * riffScore + 0.35 * scoringScore + 0.2 * depthScore;
}

export function calculateMcmScore(
  percentiles: MetricPercentileMap,
  strength: SkaterWindowStrengthState = "all",
) {
  return round(calculateUnroundedMcmScore(percentiles, strength));
}

export function resolveBeastTier(
  percentiles: MetricPercentileMap,
  mcmScore: number | null,
  strength: SkaterWindowStrengthState = "all",
) {
  const score = calculateUnroundedMcmScore(percentiles, strength);
  if (!validPercentile(mcmScore) || score == null) return null;
  const components = getMcmComponentGroups(strength);
  const riffPercentiles = components.riff.map((metric) => percentiles[metric]);
  const scoringPercentiles = components.scoring.map((metric) => percentiles[metric]);
  const allPercentiles = [...riffPercentiles, ...scoringPercentiles];

  for (const gate of BEAST_TIER_GATES) {
    if (gate.minimumMcmScore != null && score < gate.minimumMcmScore) continue;
    if (countAtLeast(riffPercentiles, gate.riffThresholds.percentile) < gate.riffThresholds.count) continue;
    if (countAtLeast(scoringPercentiles, gate.scoringThresholds.percentile) < gate.scoringThresholds.count) continue;
    if (gate.allCategoryThresholds &&
      countAtLeast(allPercentiles, gate.allCategoryThresholds.percentile) < gate.allCategoryThresholds.count
    ) continue;
    return gate.tier;
  }
  return null;
}

export function calculateArchetypeScores(percentiles: MetricPercentileMap) {
  const shootFirstScore = round(
    clampPercentile(
      weightedAverage([
        { value: percentiles.shot_attempts_per_60, weight: 0.55 },
        { value: percentiles.sog_per_60, weight: 0.35 },
        {
          value:
            percentiles.primary_assists_per_60 == null
              ? null
              : 100 - percentiles.primary_assists_per_60,
          weight: 0.1,
        },
      ]),
    ),
  );
  const passFirstScore = round(
    clampPercentile(
      weightedAverage([
        { value: percentiles.primary_assists_per_60, weight: 0.6 },
        { value: percentiles.assists_per_60, weight: 0.3 },
        {
          value:
            percentiles.shot_attempts_per_60 == null
              ? null
              : 100 - percentiles.shot_attempts_per_60,
          weight: 0.1,
        },
      ]),
    ),
  );
  const playDriverScore = round(
    clampPercentile(
      weightedAverage([
        { value: percentiles.on_ice_xgf_percentage, weight: 0.5 },
        { value: percentiles.shot_attempts_per_60, weight: 0.25 },
        { value: percentiles.primary_assists_per_60, weight: 0.25 },
      ]),
    ),
  );

  return {
    shootFirstScore,
    passFirstScore,
    playDriverScore,
  };
}

function archetypeTags(args: {
  percentiles: MetricPercentileMap;
  scores: ReturnType<typeof calculateArchetypeScores>;
}) {
  const tags: string[] = [];
  if (
    args.percentiles.shot_attempts_per_60 != null &&
    args.percentiles.shot_attempts_per_60 >= 75 &&
    (args.percentiles.primary_assists_per_60 ?? 0) < 70
  ) {
    tags.push("shoot_first");
  }
  if (
    args.percentiles.primary_assists_per_60 != null &&
    args.percentiles.primary_assists_per_60 >= 75 &&
    (args.percentiles.shot_attempts_per_60 ?? 0) < 70
  ) {
    tags.push("pass_first");
  }
  if (
    args.percentiles.on_ice_xgf_percentage != null &&
    args.percentiles.on_ice_xgf_percentage >= 70 &&
    Math.max(
      args.percentiles.shot_attempts_per_60 ?? 0,
      args.percentiles.primary_assists_per_60 ?? 0,
    ) >= 70
  ) {
    tags.push("play_driver");
  }
  if ((args.scores.shootFirstScore ?? 0) >= 85) tags.push("high_shot_volume");
  if ((args.scores.passFirstScore ?? 0) >= 85) tags.push("high_playmaking");
  return [...new Set(tags)];
}

function flagCounts(percentiles: MetricPercentileMap, strength: SkaterWindowStrengthState) {
  const components = getMcmComponentGroups(strength);
  const riffPercentiles = components.riff.map((metric) => percentiles[metric]);
  const scoringPercentiles = components.scoring.map((metric) => percentiles[metric]);
  return {
    totalAt70: countAtLeast([...riffPercentiles, ...scoringPercentiles], 70),
    riffAt70: countAtLeast(riffPercentiles, 70),
    scoringAt70: countAtLeast(scoringPercentiles, 70),
  };
}

export function buildSkaterCompositeRatingRow(args: {
  request: SkaterCompositeBuildRequest;
  baseRow: ContextualRankingApiRow;
  snapshotDate: string;
  snapshotUpdatedAt: string | null;
  percentiles: MetricPercentileMap;
  unavailableMetrics: SkaterCompositeBuildResult["unavailableMetrics"];
  sourceFreshness: SkaterCompositeSourceFreshness[];
  resultsLuckSource?: ResultsLuckRollingSource | null;
}): SkaterCompositeRatingInsert {
  const offenseRating = calculateOffenseRating(args.percentiles);
  const defenseRating = calculateDefenseRating(args.percentiles);
  const mcmScore = calculateMcmScore(args.percentiles, args.request.strength);
  const beastTier = resolveBeastTier(args.percentiles, mcmScore, args.request.strength);
  const archetypeScores = calculateArchetypeScores(args.percentiles);
  const tags = archetypeTags({
    percentiles: args.percentiles,
    scores: archetypeScores,
  });
  if (beastTier) tags.push(beastTier);
  const counts = flagCounts(args.percentiles, args.request.strength);
  const isDeploymentContext = args.request.deployment !== "all";
  const resultsLuckScore = args.resultsLuckSource
    ? calculateComponentAwareResultsLuckIndex({
        components: args.resultsLuckSource.components,
        baselineProvenance: args.resultsLuckSource.baselineProvenance,
        currentWindow: args.request.window,
      })
    : null;
  const resultsLuckIndex =
    resultsLuckScore && canPersistComponentAwareResultsLuckIndex(resultsLuckScore)
      ? round(resultsLuckScore.indexValue)
      : null;
  const resultsLuckBaselineProvenance =
    args.resultsLuckSource?.baselineProvenance ??
    buildUnavailableResultsLuckProvenance(args.request);

  return {
    player_id: args.baseRow.entity.id,
    team_id: finite(args.baseRow.team.id),
    season_id: args.request.season,
    snapshot_date: args.snapshotDate,
    window_type: windowType(args.request.window),
    window_size: windowSize(args.request.window),
    window_semantics: windowSemantics(args.request.window),
    strength_state: args.request.strength,
    peer_group_type: args.request.peerGroupType,
    peer_group_key: requestPeerGroupKey(args.request),
    position_group: requestPositionGroup(args.request, args.baseRow),
    deployment_bucket: isDeploymentContext ? args.request.deployment : "all",
    offense_rating_overall: isDeploymentContext ? null : offenseRating,
    offense_rating_deployment: isDeploymentContext ? offenseRating : null,
    defense_rating_overall: isDeploymentContext ? null : defenseRating,
    defense_rating_deployment: isDeploymentContext ? defenseRating : null,
    mcm_score: mcmScore,
    beast_tier: beastTier,
    shoot_first_score: archetypeScores.shootFirstScore,
    pass_first_score: archetypeScores.passFirstScore,
    play_driver_score: archetypeScores.playDriverScore,
    results_luck_index: resultsLuckIndex,
    tags: tags as unknown as Json,
    components_json: {
      percentiles: args.percentiles,
      mcm: {
        formula: MCM_SCORE_CONTRACT.formula,
        liveComponents: getMcmComponentGroups(args.request.strength),
        componentPolicy: MCM_SCORE_CONTRACT.componentPolicy,
        scale: MCM_SCORE_CONTRACT.scale,
        percentileConvention: MCM_SCORE_CONTRACT.percentileConvention,
        minimumPeerCount: MCM_MINIMUM_PEER_COUNT,
        status: mcmScore == null ? "unavailable" : "computed",
        missingRequiredComponents: Object.values(getMcmComponentGroups(args.request.strength))
          .flat().filter((metric) => !validPercentile(args.percentiles[metric])),
        sourcePendingComponents: MCM_SCORE_CONTRACT.sourcePendingComponents,
        flagCounts: counts,
        visibleThresholds: BEAST_TIER_GATES,
      },
      offense: OFFENSE_RATING_CONTRACT,
      defense: DEFENSE_RATING_CONTRACT,
      archetypes: SKATER_ARCHETYPE_TAG_CONTRACTS,
      resultsLuck: {
        ...RESULTS_LUCK_INDEX_CONTRACT,
        signalComponents: RESULTS_LUCK_SIGNAL_COMPONENTS,
        persistence: RESULTS_LUCK_BASELINE_PERSISTENCE_CONTRACT,
        baselineProvenance: resultsLuckBaselineProvenance,
        score: resultsLuckScore,
        status: resultsLuckIndex == null ? "not_computed" : "computed",
        reason:
          resultsLuckIndex == null
            ? "Verified selected-window-excluded Results Luck source values were unavailable or failed the publish gate."
            : null,
      },
    } as unknown as Json,
    provenance: {
      methodologyVersion: METHODOLOGY_VERSION,
      snapshotUpdatedAt: args.snapshotUpdatedAt,
      sourceSnapshot: args.baseRow.sourceSnapshot ?? null,
      peerGroupType: args.request.peerGroupType,
      peerGroupKey: requestPeerGroupKey(args.request),
      deployment: args.request.deployment,
      sourceMetrics: SKATER_COMPOSITE_SOURCE_METRICS,
      sourcePendingMetrics: MCM_SCORE_CONTRACT.sourcePendingComponents,
      sourceFreshness: args.sourceFreshness,
      unavailableMetrics: args.unavailableMetrics,
      caveats: [
        ...MCM_SCORE_CONTRACT.caveats,
        ...DEFENSE_RATING_CONTRACT.caveats,
      ],
    } as unknown as Json,
    methodology_version: METHODOLOGY_VERSION,
  };
}

export async function buildSkaterCompositeRatingRows(
  request: SkaterCompositeBuildRequest,
  sources?: PreparedRankingSources,
): Promise<SkaterCompositeBuildResult> {
  const { report: sourceCoverage, rows: sourceRows } = sources ?? await loadSkaterCompositeSeasonSources(supabase, {
    season: request.season,
    strength: request.strength,
    cutoffDate: request.asOfDate ?? new Date().toISOString().slice(0, 10),
  });
  const surfaces = await buildContextualRankingsSurfaces(
    contextualRequestForMetric(request, "goals_per_60"),
    [...SKATER_COMPOSITE_SOURCE_METRICS],
    { completeSeasonRows: sourceRows, metadata: sources?.metadata },
  );
  const metricEntries = SKATER_COMPOSITE_SOURCE_METRICS.map((metricKey) => {
    const surface = surfaces.get(metricKey);
    const sourceRows = surface?.rankings ?? [];
    return {
      metricKey,
      rowsByPlayerId: new Map(sourceRows.map((row) => [row.entity.id, row])),
      snapshotDate: surface?.meta.snapshotDate ?? null,
      snapshotUpdatedAt: surface?.meta.snapshotUpdatedAt ?? null,
      latestAvailableSnapshotDate: surface?.meta.latestAvailableSnapshotDate ?? null,
      unavailable: !surface || surface.meta.unavailable,
      message: surface?.meta.message ?? null,
      duplicatePlayerIds: new Set(sourceRows.map((row) => row.entity.id)).size !== sourceRows.length,
    } satisfies MetricSurfaceEntry;
  });
  const unavailableMetrics = metricEntries.flatMap((entry) =>
    entry.unavailable
      ? [
          {
            metricKey: entry.metricKey,
            reason: entry.message ?? "Metric unavailable in this context.",
          },
        ]
      : [],
  );
  const snapshotDate = sourceSnapshotDate(metricEntries);
  const snapshotUpdatedAt = sourceSnapshotUpdatedAt(metricEntries);
  const freshness = sourceFreshness(metricEntries);
  const baseRows = sourceRowsByPlayerId(metricEntries);
  let resultsLuckSources = new Map<number, ResultsLuckRollingSource>();
  if (snapshotDate != null && sourceCoverage.verified) {
    // The manual lookup uses only players who have a row at this exact snapshot.
    resultsLuckSources = sources
      ? resultsLuckSourcesFromRows(sourceRows.filter(row => row.game_date === snapshotDate), request.window)
      : await fetchResultsLuckRollingSources(supabase, {
          playerIds: [...baseRows.keys()], season: request.season, strength: request.strength,
          snapshotDate, window: request.window,
        });
  }

  const allRows =
    snapshotDate == null
      ? []
      : [...baseRows.values()].sort((a, b) => a.entity.id - b.entity.id).map((baseRow) =>
          buildSkaterCompositeRatingRow({
            request,
            baseRow,
            snapshotDate,
            snapshotUpdatedAt,
            percentiles: percentilesFor(metricEntries, baseRow, snapshotDate),
            unavailableMetrics,
            sourceFreshness: freshness,
            resultsLuckSource: resultsLuckSources.get(baseRow.entity.id) ?? null,
          }),
        );

  const rows = allRows.slice(0, request.limit);
  const requiredMetrics = Object.values(getMcmComponentGroups(request.strength)).flat();
  const blockers: string[] = sourceCoverage.verified ? [] : [
    "Source coverage is not verified",
    ...sourceCoverage.blockers.map((reason) => `Source coverage: ${reason}`),
  ];
  for (const entry of metricEntries.filter((entry) => requiredMetrics.includes(entry.metricKey as typeof requiredMetrics[number]))) {
    if (entry.unavailable) blockers.push(`${entry.metricKey}: source unavailable`);
    if (entry.snapshotDate !== snapshotDate) blockers.push(`${entry.metricKey}: snapshot does not match ${snapshotDate}`);
    if (!entry.unavailable && !metricPercentilesMatchPopulation(entry)) {
      blockers.push(`${entry.metricKey}: percentile or peer count does not match the complete raw population`);
    }
    if (entry.duplicatePlayerIds) blockers.push(`${entry.metricKey}: duplicate player IDs`);
    if ([...entry.rowsByPlayerId.values()].some((row) =>
      row.metric.percentile != null && !validPercentile(row.metric.percentile),
    )) blockers.push(`${entry.metricKey}: percentile outside finite [0, 100]`);
    if ([...entry.rowsByPlayerId.values()].some((row) => {
      const base = baseRows.get(row.entity.id);
      return row.peerGroup.type !== request.peerGroupType ||
        row.peerGroup.type !== base?.peerGroup.type || row.peerGroup.key !== base?.peerGroup.key;
    })) blockers.push(`${entry.metricKey}: inconsistent peer group`);
    if ([...entry.rowsByPlayerId.values()].some((row) => {
      const base = baseRows.get(row.entity.id);
      return row.sourceSnapshot?.date !== base?.sourceSnapshot?.date ||
        row.sourceSnapshot?.updatedAt !== base?.sourceSnapshot?.updatedAt;
    })) blockers.push(`${entry.metricKey}: inconsistent per-player source snapshot`);
  }
  const scoredCount = allRows.filter((row) => row.mcm_score != null).length;
  if (!scoredCount) blockers.push("No complete, qualified MCM rows");
  if (allRows.length > rows.length) blockers.push("Output limit truncates the cohort; partial publication is not allowed");
  // The durable uniqueness key does not encode combined filters or custom samples.
  const filters = [request.teamId != null, request.deployment !== "all", request.position !== "all"];
  if (filters.filter(Boolean).length > 1) blockers.push("Combined filters are not representable in the durable peer-group key");
  if ((request.minGp ?? 1) !== 1 || (request.minToiSeconds ?? 300) !== 300) {
    blockers.push("Custom sample thresholds are not representable in the durable key");
  }
  const publication = {
    ready: blockers.length === 0,
    blockers,
    candidateCount: allRows.length,
    scoredCount,
    unscoredCount: allRows.length - scoredCount,
    truncated: rows.length < allRows.length,
  };

  return {
    request,
    rows,
    publication,
    sourceCoverage,
    snapshotDate,
    snapshotUpdatedAt,
    sourceMetrics: [...SKATER_COMPOSITE_SOURCE_METRICS],
    sourceFreshness: freshness,
    unavailableMetrics,
  };
}

export async function upsertSkaterCompositeRatingRows(
  client: SupabaseClient<Database>,
  rows: SkaterCompositeRatingInsert[],
) {
  return (await upsertSkaterCompositeRatingRowsCounted(client, rows)).rowsUpserted;
}

async function upsertSkaterCompositeRatingRowsCounted(
  client: SupabaseClient<Database>,
  rows: SkaterCompositeRatingInsert[],
) {
  if (rows.length === 0) return { rowsUpserted: 0, dbWrittenRows: 0 };
  if (rows.length > 1000) throw new Error("Composite publication exceeds the 1000-row cohort bound.");
  // One PostgREST bulk statement is atomic. Chunked upserts could expose a
  // partly replaced cohort when a later chunk fails.
  const { error, count } = await client
    .from("skater_composite_ratings")
    .upsert(rows, { onConflict: UPSERT_CONFLICT_COLUMNS, count: "exact" });
  if (error) {
    throw new Error(`Failed to upsert skater_composite_ratings: ${error.message}`);
  }
  return {
    rowsUpserted: rows.length,
    dbWrittenRows: typeof count === "number" ? count : null,
  };
}

export class RankingsNotCompleteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RankingsNotCompleteError";
  }
}

export type SkaterCompositePublishResult = {
  rowsUpserted: number;
  dbWrittenRows: number | null;
  marked: boolean;
  status: "writing" | "complete" | "unmarked" | "staged";
  snapshotDate: string | null;
  writtenEntities: number;
  blockers: string[];
};

type StagedRankingsReceipt = {
  expected_rows: number; db_written_rows: number; expected_entities: number; written_entities: number;
};

// The running claim's private receipt for one Rankings window (atomic pair path).
async function fetchStagedRankingsReceipt(
  client: SupabaseClient<Database>, stage: RankingPairStage,
  window: { window_type: string; window_size: number },
): Promise<StagedRankingsReceipt | null> {
  // The private staging table is not in the generated schema; keep the untyped boundary here.
  const untyped = client as unknown as { from(table: string): any };
  const { data, error } = await untyped.from("ranking_pair_stage_receipts")
    .select("expected_rows,db_written_rows,expected_entities,written_entities")
    .eq("dispatch_id", stage.dispatchId).eq("surface", "entity_metric_rankings")
    .eq("window_type", window.window_type).eq("window_size", window.window_size)
    .limit(2);
  if (error) throw new Error(`Unable to read staged Rankings receipts: ${error.message}`);
  const rows = (data ?? []) as StagedRankingsReceipt[];
  return rows.length === 1 ? rows[0] : null;
}

// Composites publish second, at the date of a complete Rankings publication
// for the same season, strength and window (all-skater cohort, default
// floors). They are marked `writing` before the single atomic upsert and
// `complete` once the database confirmed the row count and the player count
// matches the source-coverage population. Other peer-group scopes are written
// unmarked: the reader pairs only the all-skater composites.
export async function publishSkaterCompositeRatingRows(
  client: SupabaseClient<Database>,
  built: SkaterCompositeBuildResult,
  // stage: the atomic pair path. Rankings evidence is the running claim's
  // private staging receipts, not public markers; no public marker is created
  // or changed; a verified write records this surface's private receipt.
  options: { stopOnFailure?: boolean; stage?: RankingPairStage } = {},
): Promise<SkaterCompositePublishResult> {
  const playerIds = new Set(built.rows.map((row) => row.player_id));
  const writtenEntities = playerIds.size;
  if (built.request.peerGroupType !== "all_skaters") {
    const counted = await upsertSkaterCompositeRatingRowsCounted(client, built.rows);
    return {
      ...counted,
      marked: false,
      status: "unmarked",
      snapshotDate: built.snapshotDate,
      writtenEntities,
      blockers: [],
    };
  }
  if (built.rows.length > 1000) throw new RankingsNotCompleteError("Composite publication exceeds the 1000-row cohort bound.");
  const first = built.rows[0];
  if (!built.snapshotDate || !first) {
    throw new RankingsNotCompleteError("No composite rows or snapshot date to publish.");
  }
  if (built.rows.some((row) => row.snapshot_date !== built.snapshotDate)) {
    throw new RankingsNotCompleteError("Composite rows span more than one snapshot date.");
  }
  const key = {
    season_id: built.request.season,
    snapshot_date: built.snapshotDate,
    strength_state: built.request.strength,
    window_type: first.window_type,
    window_size: first.window_size ?? 0,
    // Markers key the all-skater cohort as "all" on both surfaces, as the
    // Rankings rows and the reader do; composite rows store "all_skaters".
    peer_group_type: "all_skaters",
    peer_group_key: "all",
  };
  if (writtenEntities !== built.sourceCoverage.expectedPlayerCount) {
    throw new RankingsNotCompleteError(
      `Composite publication refused before writing: ${writtenEntities} players were built; the source-coverage population is ${built.sourceCoverage.expectedPlayerCount}.`,
    );
  }
  const pairedSeason = key.strength_state === "5v5" && key.window_type === "season";
  const requiredWindows = pairedSeason ? PAIRED_RANKING_WINDOWS : [key];
  // Capture the start before validating Rankings, so a concurrent Rankings
  // rewrite completing after this point cannot certify these composites.
  const startedAt = new Date().toISOString();
  for (const window of requiredWindows) {
    const rankingKey = { ...key, window_type: window.window_type, window_size: window.window_size };
    let ready: boolean;
    if (options.stage) {
      if (!pairedSeason) throw new RankingsNotCompleteError("Only paired 5v5 season composites stage.");
      const receipt = await fetchStagedRankingsReceipt(client, options.stage, window);
      ready = receipt != null && receipt.expected_entities === writtenEntities &&
        receipt.written_entities === writtenEntities && receipt.expected_rows >= writtenEntities &&
        receipt.db_written_rows === receipt.expected_rows;
    } else {
      const rankings = await fetchPublicationMarker(client, { surface: "entity_metric_rankings", ...rankingKey });
      ready = rankings?.status === "complete" && rankings.min_gp === PUBLICATION_MIN_GP &&
        rankings.min_toi_seconds === PUBLICATION_MIN_TOI_SECONDS &&
        (!pairedSeason || completePublicationCount(rankings) === writtenEntities);
    }
    if (!ready) {
      throw new RankingsNotCompleteError(
        `Rankings at ${built.snapshotDate} (${key.strength_state}, ${window.window_type}) are not a complete publication for the expected ${writtenEntities} players.`,
      );
    }
    if (pairedSeason) {
      // Every metric in a marked window is checked against the same source
      // population by the Rankings writer. Read one full metric's persisted IDs.
      const { data, count, error } = await client.from("entity_metric_rankings")
        .select("entity_id", { count: "exact" })
        .match(rankingKey).eq("entity_type", "skater").eq("metric_key", "points_per_60")
        .limit(writtenEntities);
      if (error) throw new Error(`Unable to verify Rankings player IDs: ${error.message}`);
      if (count !== writtenEntities || data?.length !== writtenEntities ||
          data.some((row) => !playerIds.has(row.entity_id))) {
        throw new RankingsNotCompleteError(
          `Rankings ${window.window_type} player IDs at ${built.snapshotDate} differ from the composite cohort.`,
        );
      }
    }
  }

  const marker = (fields: Partial<RankingPublicationInsert>) =>
    ({
      surface: "skater_composite_ratings",
      ...key,
      metric_set: [],
      min_gp: PUBLICATION_MIN_GP,
      min_toi_seconds: PUBLICATION_MIN_TOI_SECONDS,
      methodology_version: METHODOLOGY_VERSION,
      expected_rows: built.rows.length,
      expected_entities: built.sourceCoverage.expectedPlayerCount,
      ...fields,
    }) as RankingPublicationInsert;
  if (!options.stage) {
    await upsertPublicationMarkers(client, [
      marker({
        status: "writing",
        db_written_rows: null,
        written_entities: null,
        started_at: startedAt,
        completed_at: null,
      }),
    ]);
  }
  const counted = await upsertSkaterCompositeRatingRowsCounted(client, built.rows);
  const blockers = publicationCompletionBlockers({
    expectedRows: built.rows.length,
    dbWrittenRows: counted.dbWrittenRows,
    expectedEntities: built.sourceCoverage.expectedPlayerCount,
    writtenEntities,
  });
  if (!blockers.length && pairedSeason) {
    const { count, error } = await client.from("skater_composite_ratings")
      .select("player_id", { head: true, count: "exact" })
      .match({ ...key, peer_group_key: first.peer_group_key });
    if (error || count !== writtenEntities) {
      blockers.push(`Expected ${writtenEntities} persisted season composite rows; found ${error?.message ?? count ?? "unknown"}.`);
    }
  }
  if ((options.stopOnFailure || options.stage) && blockers.length) throw new Error(blockers.join(" "));
  if (options.stage) {
    await recordRankingPairStageReceipt(client, options.stage, {
      surface: "skater_composite_ratings", windowType: key.window_type, windowSize: key.window_size,
      methodologyVersion: METHODOLOGY_VERSION, metricSet: [], expectedRows: built.rows.length,
      dbWrittenRows: counted.dbWrittenRows, expectedEntities: built.sourceCoverage.expectedPlayerCount,
      writtenEntities,
    });
    return { ...counted, marked: true, status: "staged", snapshotDate: built.snapshotDate, writtenEntities, blockers };
  }
  const complete = blockers.length === 0;
  await upsertPublicationMarkers(client, [
    marker({
      status: complete ? "complete" : "writing",
      db_written_rows: counted.dbWrittenRows,
      written_entities: writtenEntities,
      started_at: startedAt,
      completed_at: complete ? new Date().toISOString() : null,
    }),
  ]);
  return {
    ...counted,
    marked: true,
    status: complete ? "complete" : "writing",
    snapshotDate: built.snapshotDate,
    writtenEntities,
    blockers,
  };
}
