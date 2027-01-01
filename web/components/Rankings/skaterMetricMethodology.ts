import type {PlayerMatrixResponse} from "lib/rankings/playerMatrix";
import type {ContextualRankingsResponse} from "lib/rankings/rankingTypes";
import {getContextualRankingMetricDefinition, type ContextualRankingMetricKey} from "lib/rankings/metricDefinitions";
import {formatToiClock} from "lib/rankings/rankingFormatters";
import {defaultMinGpForWindow, type RankingsFilterState} from "lib/rankings/rankingUrlState";
import {formatCaveats} from "./caveatLabels";

export type SkaterMethodologyFilters = Pick<RankingsFilterState,"tab"|"season"|"window"|"strength"|"minGp"|"minToi"|"matrixSortMetric"|"metric">;
export function matrixMethodologyFilters(payload: PlayerMatrixResponse): SkaterMethodologyFilters {
  const request = payload.request;
  return {tab:"rankings",season:String(request.season),window:request.window,strength:request.strength,minGp:request.minGp == null ? "" : String(request.minGp),minToi:request.minToiSeconds == null ? "" : String(request.minToiSeconds),matrixSortMetric:request.sortMetric,metric:request.sortMetric};
}

// Same served/selected distinction for the active panel and each matrix header.
export function skaterMetricMethodology({filters,matrixData,explorerData,metricOverride}:{filters:SkaterMethodologyFilters;matrixData?:PlayerMatrixResponse;explorerData?:ContextualRankingsResponse;metricOverride?:ContextualRankingMetricKey}) {
  const metricKey = metricOverride ?? (
    filters.tab === "metric_explorer"
      ? filters.metric
      : (matrixData?.meta.sortMetric ?? filters.matrixSortMetric));
  const definition =
    explorerData?.meta.metric.key === metricKey
      ? explorerData.meta.metric
      : getContextualRankingMetricDefinition(metricKey);
  const matrixSource =
    matrixData?.meta.rankingSource === "entity_metric_rankings"
      ? "Durable snapshot: entity_metric_rankings"
      : matrixData?.meta.rankingSource ===
          "fallback_rolling_player_game_metrics"
        ? `Rolling fallback: rolling_player_game_metrics${
            matrixData.meta.rankingSourceFallbackReason
              ? ` (${matrixData.meta.rankingSourceFallbackReason})`
              : ""
          }`
        : (matrixData?.meta.sourceTable ?? "contextual ranking snapshots");
  const explorerSource =
    explorerData?.meta.rankingSource === "entity_metric_rankings"
      ? "Durable snapshot: entity_metric_rankings"
      : explorerData?.meta.rankingSource ===
          "fallback_rolling_player_game_metrics"
        ? `Rolling fallback: rolling_player_game_metrics${
            explorerData.meta.rankingSourceFallbackReason
              ? ` (${explorerData.meta.rankingSourceFallbackReason})`
              : ""
          }`
        : (explorerData?.meta.sourceTable ?? "contextual ranking snapshots");

  const scopedMethodology = filters.tab === "rankings" || filters.tab === "metric_explorer";
  const selectedFloor = (value: string) => value.trim() !== "" && Number.isInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const requestedGp = selectedFloor(filters.minGp);
  const requestedToi = selectedFloor(filters.minToi);
  const candidateRequest = filters.tab === "rankings" && matrixData?.success &&
    matrixData.request.sortMetric === filters.matrixSortMetric &&
    matrixData.meta.sortMetric === filters.matrixSortMetric &&
    !matrixData.meta.unavailableMetrics.some(metric => metric.metricKey === filters.matrixSortMetric) &&
    matrixData.meta.sortMetricAvailableRowCount !== 0
    ? matrixData.request
    : filters.tab === "metric_explorer" && explorerData?.success &&
      explorerData.request.metric === filters.metric && explorerData.meta.metric.key === filters.metric &&
      !explorerData.meta.unavailable
      ? explorerData.request : undefined;
  const columnUnavailable = metricOverride != null && (matrixData?.meta.unavailableMetrics.some(metric => metric.metricKey === metricOverride) || matrixData?.meta.metricColumns.find(column => column.metricKey === metricOverride)?.availabilityState !== "available");
  const servedRequest = candidateRequest && !columnUnavailable &&
    candidateRequest.season === Number(filters.season) &&
    candidateRequest.window === filters.window && candidateRequest.strength === filters.strength &&
    candidateRequest.minGp === requestedGp && candidateRequest.minToiSeconds === requestedToi
      ? candidateRequest : undefined;
  const activeMinGp = servedRequest?.minGp ?? requestedGp ?? Number(defaultMinGpForWindow(servedRequest?.window ?? filters.window));
  const selectedDefinition = getContextualRankingMetricDefinition(metricOverride ?? (filters.tab === "metric_explorer" ? filters.metric : filters.matrixSortMetric));
  const activeMinToi = servedRequest?.minToiSeconds ?? requestedToi ??
    (servedRequest ? definition : selectedDefinition)?.sampleRequirements?.minimumToiSeconds ?? 0;
  const composite = ["offense_rating", "defense_rating", "mcm_score", "beast_tier"].includes(metricKey);
  const denominator = composite ? "none, this is a rating" : ["goals_above_expected", "unrealized_xg"].includes(metricKey) ? "none, this is a difference" : metricKey === "results_luck_index" ? undefined : metricKey === "on_ice_gf_percentage" ? "On-ice goals for plus against" : metricKey === "on_ice_xgf_percentage" ? "On-ice expected goals for plus against" : definition?.denominatorDescription === "Total TOI seconds in the selected player-production window." ? "60 minutes of ice time at the selected strength" : ["expected_shooting_percentage", "sax_percentage"].includes(metricKey) ? definition?.denominatorDescription?.replace(" (iFF)", "").replace(" (decision 17)", "") : definition?.denominatorDescription;
  const originalSample = definition?.sampleRequirements
    ? `Min ${definition.sampleRequirements.minimumGp} GP · Min ${Math.round(definition.sampleRequirements.minimumToiSeconds / 60)}:00 TOI`
    : `Min ${filters.minGp} GP · Min ${Math.round((Number(filters.minToi) || 0) / 60)}:00 TOI`;

  return {
    label: definition?.displayName ?? metricKey,
    strengthContext: composite ? undefined : (servedRequest?.strength ?? filters.strength) === "all" ? "All" : (servedRequest?.strength ?? filters.strength).toUpperCase(),
    denominator: denominator ?? undefined,
    methodologyVersion: definition?.methodologyVersion ?? undefined,
    sample: scopedMethodology
      ? `${servedRequest ? "" : "Selected: "}Min ${activeMinGp} GP · Min ${formatToiClock(activeMinToi)} TOI${servedRequest ? "" : " · Strength " + (filters.strength === "all" ? "All" : filters.strength.toUpperCase())}`
      : originalSample,
    ...(scopedMethodology && (servedRequest || composite) ? { applicableStrengths: composite ? "5V5" : definition?.applicableStrengthStates?.map(strength => strength === "all" ? "All" : strength.toUpperCase()).join(", ") || undefined } : {}),
    source:
      filters.tab === "rankings"
        ? matrixSource
        : filters.tab === "metric_explorer"
          ? explorerSource
          : definition && "sourceTable" in definition
            ? (definition.sourceTable ?? "contextual ranking snapshots")
            : matrixSource,
    sourceQualityFlags:
      filters.tab === "rankings"
        ? (matrixData?.meta.sourceQualityFlags ?? [
            ...(definition?.sourceQualityFlags ?? []),
          ])
        : filters.tab === "metric_explorer"
          ? (explorerData?.meta.sourceQualityFlags ?? [
              ...(definition?.sourceQualityFlags ?? []),
            ])
          : [...(definition?.sourceQualityFlags ?? [])],
    sourceWarnings:
      filters.tab === "rankings"
        ? (matrixData?.meta.sourceWarnings ?? [])
        : filters.tab === "metric_explorer"
          ? (explorerData?.meta.sourceWarnings ?? [])
          : [],
  };
}

// Keep the factual caveat, but use visitor names for known internal source identifiers.
export function formatMethodologyNotes(keys: readonly string[]) {
  return formatCaveats(keys)
    .replaceAll("entity_metric_rankings", "published rankings")
    .replaceAll("rolling_player_game_metrics", "rolling game data")
    .replaceAll("skater_composite_ratings", "published composite ratings")
    .replaceAll("team_unit_toi", "team unit-usage data")
    .replaceAll("goalie_stats_unified", "goalie statistics");
}

export function methodologyHeaderText(contract:{denominator?:string;sample?:string;applicableStrengths?:string;strengthContext?:string;sourceQualityFlags:readonly string[];sourceWarnings:readonly string[]}) {
  const notes = formatMethodologyNotes([...contract.sourceQualityFlags, ...contract.sourceWarnings]);
  const strengths = contract.applicableStrengths
    ? `${contract.applicableStrengths}${contract.strengthContext ? ` (selected ${contract.strengthContext})` : ""}`
    : contract.strengthContext ? `Selected ${contract.strengthContext}` : undefined;
  return [
    contract.denominator ? `Per: ${contract.denominator}` : null,
    contract.sample ? `Minimum: ${contract.sample}` : null,
    strengths ? `Strengths: ${strengths}` : null,
    notes ? `Notes: Table-wide: ${notes}` : null,
  ].filter(Boolean).join("\n");
}
