import type {GoalieMatrixMetricKey,GoalieMatrixResponse} from "lib/rankings/goalieMatrix";
import type {RankingsFilterState} from "lib/rankings/rankingUrlState";
export type GoalieMethodologyFilters = Pick<RankingsFilterState,"season"|"window"|"goalieMetric"|"goalieStrength"|"goalieMinStarts"|"goalieMinShots">;
export function goalieMetricMethodology(filters:GoalieMethodologyFilters|undefined,payload:GoalieMatrixResponse|undefined,metric:GoalieMatrixMetricKey) {
  const column = payload?.meta.metricColumns.find(entry=>entry.metricKey===metric);
  const actualStrength = payload?.meta.strength ?? payload?.request.strength;
  const strength = column ? actualStrength : filters?.goalieStrength ?? actualStrength;
  const strengthLabel = strength === "all" ? "all-situations" : strength === "5v5" ? "5v5" : undefined;
  const sameRequest = payload?.success && (!filters || (String(payload.request.season)===filters.season && payload.request.window===filters.window && payload.request.strength===filters.goalieStrength && String(payload.request.minStarts)===filters.goalieMinStarts && String(payload.request.minShots)===filters.goalieMinShots));
  const floor = sameRequest ? payload?.meta.sampleFloor : undefined;
  const selectedStarts = filters?.goalieMinStarts ?? (payload?.request.minStarts != null ? String(payload.request.minStarts) : undefined);
  const selectedShots = filters?.goalieMinShots ?? (payload?.request.minShots != null ? String(payload.request.minShots) : undefined);
  const selectedFloor = [selectedStarts != null && selectedStarts !== "" ? `Min ${selectedStarts} starts` : null, selectedShots != null && selectedShots !== "" ? `Min ${selectedShots} shots` : null].filter(Boolean).join(" · ");
  const selectedSample = selectedFloor ? `Selected: ${selectedFloor}` : undefined;
  const shareNote = sameRequest && column && metric === "start_share" && payload?.request.window
    ? payload.request.window === "season"
      ? "Projected share of this season’s starts; if there’s no projection, starts so far divided by team starts."
      : "Verified starts divided by latest-team starts in the selected window."
    : undefined;
  const denominator = metric === "start_share" ? undefined : metric === "relative_save_percentage" ? (strengthLabel ? `Underlying ${strengthLabel} save percentages: saves divided by shots against. Difference from same-team other-goalie save percentage over the same window.` : undefined) : metric === "xga_per_shot_against" ? (strengthLabel ? `${strengthLabel} NST shots against` : undefined) : metric === "high_danger_save_percentage" ? (strengthLabel ? `${strengthLabel} NST high-danger shots against` : undefined) : metric === "fhfh_5v5_bad_start_rate" || metric === "quality_start_pct" || metric === "really_bad_start_rate" || metric === "steal_rate" ? "credited starts" : metric === "save_percentage" ? (strength === "all" ? "shots against" : strengthLabel ? `${strengthLabel} NST shots against` : undefined) : metric === "gsaa_per_60" ? (strengthLabel ? `60 ${strengthLabel} NST minutes` : undefined) : undefined;
  return {label:column?.label ?? metric,denominator,metricNote:shareNote,methodologyVersion:payload?.meta.methodologyVersion,sample:floor?.label ?? selectedSample,applicableStrengths:metric === "start_share" ? "Role usage, not strength-specific" : column ? strengthLabel : undefined,source:column?.source ?? payload?.meta.sourceTables?.join(", ") ?? "goalie ranking snapshots",sourceQualityFlags:payload?.meta.sourceQualityFlags ?? [],sourceWarnings:payload?.meta.sourceWarnings ?? []};
}
