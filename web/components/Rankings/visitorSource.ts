/** Visitor source labels for known, already loaded source contracts. Unknown is omitted. */
export function visitorSource(source: string | null | undefined, through?: string | null): string | undefined {
  if (!source) return undefined;
  let label: string | undefined;
  if (/^credited starts(?: and wins)? \(wgo_goalie_stats(?:\.games_started)?\) and 5v5 GSAx from NST counts$/.test(source)) label = "NHL game data and Natural Stat Trick, 5-on-5";
  else if (/^(?:goalie_stats_unified\.)?nst_5v5_counts_|^nst_team_5v5(?:$| )/.test(source)) label = "Natural Stat Trick, 5-on-5";
  else if (/^(?:goalie_stats_unified\.)?nst_all_counts_/.test(source)) label = "Natural Stat Trick, all situations";
  else if (/^team_power_ratings_daily(?:$|\.)/.test(source)) label = "FHFH team power ratings";
  else if (/^wgo_(?:team|goalie)_stats(?:$|[. +])/.test(source)) label = "NHL game data";
  else if (/^team_unit_toi(?:$| )/.test(source)) label = "Team unit-usage data";
  else if (/^goalie_stats_unified(?:$| )/.test(source)) label = "Goalie game statistics";
  else if (source === "team_underlying_stats_summary") label = "Team underlying statistics";
  else if (source === "skater_composite_ratings") label = "FHFH composite ratings";
  else if (source === "rolling_player_game_metrics" || /^Rolling fallback: rolling_player_game_metrics(?:$| \()/.test(source)) label = "Skater game data";
  else if (source === "entity_metric_rankings" || source === "Durable snapshot: entity_metric_rankings") label = "FHFH published rankings";
  if (!label || !through || !/^\d{4}-\d{2}-\d{2}$/.test(through)) return label;
  const date = new Date(through + "T00:00:00Z");
  // Only scope-specific latest source dates supplied by the caller, not today or a fallback.
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === through
    ? label + ", through " + new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date)
    : label;
}

// Preserve the complete human-readable caveat, replacing only names of known sources.
const warningSources = /\b(?:entity_metric_rankings|rolling_player_game_metrics|skater_composite_ratings|team_unit_toi|goalie_stats_unified|team_power_ratings_daily|team_underlying_stats_summary|nst_team_5v5|wgo_goalie_stats|wgo_team_stats)\b/g;
export function visitorSourceWarning(text: string): string {
  return text.replace(warningSources, key => visitorSource(key) ?? key);
}
