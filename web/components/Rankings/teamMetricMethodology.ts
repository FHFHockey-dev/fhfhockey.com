import {visitorSource} from "./visitorSource";
import type {TeamMatrixMetricKey,TeamMatrixResponse} from "lib/rankings/teamMatrix";
import type {RankingsFilterState} from "lib/rankings/rankingUrlState";
export type TeamMethodologyFilters=Pick<RankingsFilterState,"season"|"teamMetric"|"teamMinGp">;
// teamMatrix source contracts: verified 5v5 is only for raw NST team-style inputs;
// team power ratings retain their source strength context. GP floor is for style/game-context.
const rawStyle=new Set<TeamMatrixMetricKey>(["xgf_percentage","shot_quality","event_rate","finishing_luck","save_luck","net_luck"]);
const gameContext=new Set<TeamMatrixMetricKey>(["one_goal_game_rate","home_road_point_pct_gap","pp_opportunity_rate","penalties_taken_per_60"]);
const allSituations=new Set<TeamMatrixMetricKey>(["off_rating","def_rating","pace_rating","xgf60","xga60","one_goal_game_rate","home_road_point_pct_gap","penalties_taken_per_60"]);
const unitContext=new Set<TeamMatrixMetricKey>(["forward_top_load_index","defense_pair_top_load_index","pp1_pp2_usage_share"]);
const rating=new Set<TeamMatrixMetricKey>(["off_rating","def_rating","pace_rating","special_rating"]);
const difference=new Set<TeamMatrixMetricKey>(["finishing_luck","save_luck","net_luck","home_road_point_pct_gap"]);
const noMinimum=new Set<TeamMatrixMetricKey>(["off_rating","def_rating","xgf60","xga60","pace_rating","special_rating","forward_top_load_index","defense_pair_top_load_index","pp1_pp2_usage_share"]);
export function teamMetricMethodology(filters:TeamMethodologyFilters|undefined,payload:TeamMatrixResponse|undefined,metric:TeamMatrixMetricKey){
  const column=payload?.meta.metricColumns.find(entry=>entry.metricKey===metric);
  const sameRequest=payload?.success && (!filters || (String(payload.request.season)===filters.season && (payload.request.minGp == null ? String(payload.meta.sampleFloor?.minGames ?? "") : String(payload.request.minGp))===filters.teamMinGp));
  const floor=sameRequest ? payload?.meta.sampleFloor:undefined;
  const selectedGp=filters?.teamMinGp ?? payload?.request.minGp;
  const sample= floor ? floor.label : selectedGp != null && selectedGp !== "" ? `Selected: Min ${selectedGp} GP` : undefined;
  const strength=rawStyle.has(metric) || metric === "forward_top_load_index" || metric === "defense_pair_top_load_index" ? "5v5" : allSituations.has(metric) ? "All situations" : metric === "pp1_pp2_usage_share" || metric === "pp_opportunity_rate" ? "Power play" : metric === "special_rating" ? "Special teams" : undefined;
  const denominator=rating.has(metric) ? "none, this is a rating" : difference.has(metric) ? "none, this is a difference" : metric === "xgf60" || metric === "xga60" || metric === "penalties_taken_per_60" ? "Team minutes (per 60)" : metric === "xgf_percentage" ? "Expected goals for + expected goals against" : metric === "shot_quality" ? "Unblocked shot attempts for" : metric === "event_rate" || metric === "pp_opportunity_rate" ? "Team games" : metric === "one_goal_game_rate" ? "Team games" : unitContext.has(metric) ? "Observed team unit pooled player-seconds" : undefined;
  return {label:column?.label ?? metric,denominator,methodologyVersion:payload?.meta.methodologyVersion,sample:noMinimum.has(metric) ? "none for this column" : (rawStyle.has(metric)||gameContext.has(metric)) && sample ? `${sample} (style and game-context)` : undefined,applicableStrengths:strength,visitorSource:visitorSource(column?.source),source:column?.source ?? payload?.meta.sourceTables?.join(", ") ?? "team ranking snapshots",sourceQualityFlags:payload?.meta.sourceQualityFlags ?? [],sourceWarnings:payload?.meta.sourceWarnings ?? []};
}
