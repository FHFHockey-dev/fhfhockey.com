import type {TeamMatrixMetricKey,TeamMatrixResponse} from "lib/rankings/teamMatrix";
import type {RankingsFilterState} from "lib/rankings/rankingUrlState";
export type TeamMethodologyFilters=Pick<RankingsFilterState,"season"|"teamMetric"|"teamMinGp">;
// teamMatrix source contracts: verified 5v5 is only for raw NST team-style inputs;
// team power ratings retain their source strength context. GP floor is for style/game-context.
const rawStyle=new Set<TeamMatrixMetricKey>(["xgf_percentage","shot_quality","event_rate","finishing_luck","save_luck","net_luck"]);
const gameContext=new Set<TeamMatrixMetricKey>(["one_goal_game_rate","home_road_point_pct_gap","pp_opportunity_rate","penalties_taken_per_60"]);
const unitContext=new Set<TeamMatrixMetricKey>(["forward_top_load_index","defense_pair_top_load_index","pp1_pp2_usage_share"]);
export function teamMetricMethodology(filters:TeamMethodologyFilters|undefined,payload:TeamMatrixResponse|undefined,metric:TeamMatrixMetricKey){
  const column=payload?.meta.metricColumns.find(entry=>entry.metricKey===metric);
  const sameRequest=payload?.success && (!filters || (String(payload.request.season)===filters.season && (payload.request.minGp == null ? String(payload.meta.sampleFloor?.minGames ?? "") : String(payload.request.minGp))===filters.teamMinGp));
  const floor=sameRequest ? payload?.meta.sampleFloor:undefined;
  const sample= floor ? floor.label : `Selected: Min ${filters?.teamMinGp ?? payload?.request.minGp ?? "unknown"} GP`;
  const strength=rawStyle.has(metric) ? "5v5" : metric === "pp1_pp2_usage_share" || metric === "pp_opportunity_rate" ? "Power play" : metric === "special_rating" ? "Special teams (exact strength not specified)" : unitContext.has(metric) ? "Observed units; coverage of 5v5 position groups can be partial" : "Source strength context; exact strength not specified";
  const denominator=metric === "xgf60" || metric === "xga60" || metric === "penalties_taken_per_60" ? "Team minutes (per 60)" : metric === "xgf_percentage" ? "Expected goals for + expected goals against" : metric === "shot_quality" ? "Unblocked shot attempts for" : metric === "event_rate" || metric === "pp_opportunity_rate" ? "Team games" : metric === "one_goal_game_rate" ? "Team games" : metric === "finishing_luck" || metric === "save_luck" || metric === "net_luck" ? "Difference of counts, not a rate" : metric === "home_road_point_pct_gap" ? "Home and road point-percentage, separately" : unitContext.has(metric) ? "Observed team unit pooled player-seconds" : "Source rating; denominator not specified";
  return {label:column?.label ?? metric,denominator,methodologyVersion:payload?.meta.methodologyVersion ?? "Unknown",sample:rawStyle.has(metric)||gameContext.has(metric) ? `${sample} (style and game-context)` : `${sample}. The GP floor applies to style and game-context columns; a metric-specific minimum is not specified here.`,applicableStrengths:strength,source:column?.source ?? payload?.meta.sourceTables?.join(", ") ?? "team ranking snapshots",sourceQualityFlags:payload?.meta.sourceQualityFlags ?? [],sourceWarnings:payload?.meta.sourceWarnings ?? []};
}
