import type {GoalieMatrixMetricKey,GoalieMatrixResponse} from "lib/rankings/goalieMatrix";
import type {RankingsFilterState} from "lib/rankings/rankingUrlState";
export type GoalieMethodologyFilters = Pick<RankingsFilterState,"season"|"window"|"goalieMetric"|"goalieStrength"|"goalieMinStarts"|"goalieMinShots">;
export function goalieMetricMethodology(filters:GoalieMethodologyFilters|undefined,payload:GoalieMatrixResponse|undefined,metric:GoalieMatrixMetricKey) {
  const column = payload?.meta.metricColumns.find(entry=>entry.metricKey===metric);
  const actualStrength = payload?.meta.strength ?? payload?.request.strength;
  const strength = column ? actualStrength : filters?.goalieStrength ?? actualStrength;
  const strengthLabel = strength === "all" ? "all-situations" : strength === "5v5" ? "5v5" : "strength unknown";
  const sameRequest = payload?.success && (!filters || (String(payload.request.season)===filters.season && payload.request.window===filters.window && payload.request.strength===filters.goalieStrength && String(payload.request.minStarts)===filters.goalieMinStarts && String(payload.request.minShots)===filters.goalieMinShots));
  const floor = sameRequest ? payload?.meta.sampleFloor : undefined;
  const selectedStarts = filters?.goalieMinStarts ?? (payload?.request.minStarts != null ? String(payload.request.minStarts) : "unknown");
  const selectedShots = filters?.goalieMinShots ?? (payload?.request.minShots != null ? String(payload.request.minShots) : "unknown");
  const denominator = metric === "start_share" ? "team goalie starts in selected window" : metric === "relative_save_percentage" ? `same-team other-goalie ${strengthLabel} save percentage` : metric === "xga_per_shot_against" ? `${strengthLabel} NST shots against` : metric === "high_danger_save_percentage" ? `${strengthLabel} NST high-danger shots against` : metric === "fhfh_5v5_bad_start_rate" || metric === "quality_start_pct" || metric === "really_bad_start_rate" || metric === "steal_rate" ? "credited starts" : metric === "save_percentage" ? (strength === "all" ? "shots against" : `${strengthLabel} NST shots against`) : metric === "gsaa_per_60" ? `60 ${strengthLabel} NST minutes` : metric === "gsax" ? "Difference between expected goals against and goals against; not a rate" : "Not available";
  return {label:column?.label ?? metric,denominator,methodologyVersion:payload?.meta.methodologyVersion ?? "goalie_rankings_v5_strength_views",sample:floor?.label ?? `Selected: Min ${selectedStarts} starts · Min ${selectedShots} shots`,applicableStrengths:metric === "start_share" ? "Role usage, not strength-specific" : column && strength ? strengthLabel : "Not available for this response",source:column?.source ?? payload?.meta.sourceTables?.join(", ") ?? "goalie ranking snapshots",sourceQualityFlags:payload?.meta.sourceQualityFlags ?? [],sourceWarnings:payload?.meta.sourceWarnings ?? []};
}
