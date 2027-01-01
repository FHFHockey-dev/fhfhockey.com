import {
  getContextualRankingMetricDefinition,
  type ContextualRankingMetricKey,
} from "./metricDefinitions";
import type {
  GoalieMatrixMetricKey,
  GoalieMatrixRoleFilter,
  GoalieMatrixStrength,
} from "./goalieMatrix";
import type { TeamMatrixMetricKey } from "./teamMatrix";
import type { SkaterWindowScope } from "./skaterWindowAggregation";
import {
  MATRIX_METRIC_GROUPS,
  getMatrixMetricColumn,
} from "./matrixMetricRegistry";
import type { ContextualRankingPeerGroupType } from "./rankingCalculator";
import type {
  ContextualRankingsDeploymentFilter,
  ContextualRankingsPositionFilter,
  ContextualRankingsRequest,
  ContextualRankingsSortDirection,
  ContextualRankingsSortKey,
} from "./rankingTypes";

export type RankingsFilterState = {
  entity: "skaters" | "goalies" | "teams";
  tab:
    | "rankings"
    | "metric_explorer"
    | "deployment_tiers"
    | "trending"
    | "splits"
    | "war";
  season: string;
  window: "season" | "last5" | "last10" | "last20";
  /** Decision 103: current season by default; cross-season is opt-in and labelled. */
  windowScope: SkaterWindowScope;
  position: ContextualRankingsPositionFilter;
  deployment: ContextualRankingsDeploymentFilter;
  strength: "all" | "5v5" | "ev" | "pp" | "pk";
  metric: ContextualRankingMetricKey;
  minGp: string;
  minToi: string;
  team: string;
  search: string;
  sort: ContextualRankingsSortKey;
  direction: ContextualRankingsSortDirection;
  matrixSortMetric: ContextualRankingMetricKey;
  goalieMetric: GoalieMatrixMetricKey;
  goalieRole: GoalieMatrixRoleFilter;
  /** Decision 104: one strength per goalie view. */
  goalieStrength: GoalieMatrixStrength;
  /** Decision 98 goalie floors (starts and shots), separate from skater Min GP/TOI. */
  goalieMinStarts: string;
  goalieMinShots: string;
  teamMetric: TeamMatrixMetricKey;
  /** Team sample floor in games (decision 98), separate from skater Min GP. */
  teamMinGp: string;
  matrixSortDirection: ContextualRankingsSortDirection;
  sampleConfidence: "all" | "medium_plus" | "high";
  sourceQuality: "all" | "clean_only" | "caveats_only";
  displayMode: "percentile" | "raw_rank" | "both" | "metric_value";
  // Desktop matrix layout: compact heatmap cells (default) or the detailed tiles.
  density: "compact" | "detailed";
  rankMode?: "overall" | "deployment"; // legacy callers omit the display-only mode
  metricGroups: string;
  metricColumns: string;
  page: string;
  pageSize: string;
  selectedPlayerId: string;
  selectedGoalieId: string;
  selectedTeam: string;
};

// Default minimum games scale with the window so short samples don't top the
// season view (a 1-GP player at the 100th percentile reads as a broken ranking).
export const DEFAULT_MIN_GP_BY_WINDOW: Record<RankingsFilterState["window"], string> = {
  season: "10",
  last20: "5",
  last10: "3",
  last5: "2",
};

// Decision 98: a visible, user-lowerable team floor; matches the team API default.
export const DEFAULT_TEAM_MIN_GP = "5";

export function defaultMinGpForWindow(window: RankingsFilterState["window"]) {
  return DEFAULT_MIN_GP_BY_WINDOW[window];
}

const WINDOW_GAME_COUNT: Partial<Record<RankingsFilterState["window"], number>> = {
  last20: 20,
  last10: 10,
  last5: 5,
};

// Min GP for a comparison window (Splits, Trending). The page's Season default of 10 games would leave
// nobody qualified in Last 5, so follow the per-window default when the base uses its own default;
// otherwise cap a custom minimum at the window length.
export function minGpForComparisonWindow(
  baseMinGp: number | null,
  baseWindow: RankingsFilterState["window"],
  window: RankingsFilterState["window"],
): number | null {
  if (baseMinGp == null || window === baseWindow) return baseMinGp;
  if (baseMinGp === Number(defaultMinGpForWindow(baseWindow))) {
    return Number(defaultMinGpForWindow(window));
  }
  const windowGames = WINDOW_GAME_COUNT[window];
  return windowGames == null ? baseMinGp : Math.min(baseMinGp, windowGames);
}

export const DEFAULT_RANKINGS_FILTERS: RankingsFilterState = {
  entity: "skaters",
  tab: "rankings",
  // No hard-coded season (W2-4 D12): the page resolves the active season
  // (or, in the off-season, the latest started one) from /api/v1/season.
  season: "",
  window: "season",
  windowScope: "current_season",
  position: "all",
  deployment: "all",
  strength: "5v5",
  metric: "goals_per_60",
  minGp: DEFAULT_MIN_GP_BY_WINDOW.season,
  minToi: "300",
  team: "",
  search: "",
  sort: "percentile",
  direction: "desc",
  matrixSortMetric: "points_per_60",
  goalieMetric: "save_percentage",
  goalieRole: "all",
  goalieStrength: "5v5",
  goalieMinStarts: "5",
  goalieMinShots: "100",
  teamMetric: "off_rating",
  teamMinGp: DEFAULT_TEAM_MIN_GP,
  matrixSortDirection: "desc",
  sampleConfidence: "all",
  sourceQuality: "all",
  displayMode: "both",
  density: "compact",
  rankMode: "overall",
  metricGroups: "",
  metricColumns: "",
  page: "1",
  pageSize: "10",
  selectedPlayerId: "",
  selectedGoalieId: "",
  selectedTeam: "",
};

const fantasyMetric = getContextualRankingMetricDefinition("mcm_score")!;

export const FANTASY_RANKINGS_PRESET: Partial<RankingsFilterState> = {
  entity: "skaters",
  tab: "rankings",
  window: "season",
  position: "all",
  deployment: "all",
  strength: "5v5", // the only strength the daily job publishes MCM for; it leaves power-play points out
  metric: "mcm_score",
  matrixSortMetric: "mcm_score",
  matrixSortDirection: "desc",
  sort: "percentile",
  direction: "desc",
  minGp: String(fantasyMetric.minimumGp),
  minToi: String(fantasyMetric.minimumToiSeconds),
  team: "",
  search: "",
  sampleConfidence: "all",
  sourceQuality: "all",
  displayMode: "both",
  metricGroups: "",
  metricColumns: "mcm_score,goals_per_60,assists_per_60,points_per_60,sog_per_60,hits_per_60,blocks_per_60",
  selectedPlayerId: "",
  selectedGoalieId: "",
  selectedTeam: "",
  page: "1",
};

type QueryValue = string | string[] | undefined;
type RankingsQuery = Record<string, QueryValue>;
const MATRIX_PAGE_SIZE_OPTIONS = ["10", "25", "50"] as const;

const DEPLOYMENT_OPTIONS = [
  "all",
  "L1",
  "L2",
  "L3",
  "L4",
  "P1",
  "P2",
  "P3",
  "PP1",
  "PP2",
  "PP3",
  "PK1",
  "PK2",
] as const;

function queryValue(value: QueryValue) {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

// Canonical URL integers, checked before the request; retain zero minima.
function safeQueryInteger(value: QueryValue, fallback: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  const raw = queryValue(value);
  if (!/^\d+$/.test(raw)) return fallback;
  const number = Number(raw);
  return Number.isSafeInteger(number) && number >= min && number <= max ? String(number) : fallback;
}

export function isValidDeploymentForPosition(
  deployment: RankingsFilterState["deployment"],
  position: RankingsFilterState["position"],
) {
  if (deployment === "all") return true;
  if (!DEPLOYMENT_OPTIONS.includes(deployment)) return false;
  if (deployment.startsWith("PP") || deployment.startsWith("PK")) return true;
  if (position === "F") return deployment.startsWith("L");
  if (position === "D") return deployment.startsWith("P");
  return deployment.startsWith("L") || deployment.startsWith("P");
}

export function defaultDirectionForSort(
  sort: ContextualRankingsSortKey,
): ContextualRankingsSortDirection {
  return sort === "raw_rank" ? "asc" : "desc";
}

function parseSort(value: string): ContextualRankingsSortKey {
  return value === "raw_rank" ||
    value === "metric_value" ||
    value === "gp" ||
    value === "toi_per_game"
    ? value
    : "percentile";
}

function parseDirection(
  value: string,
  sort: ContextualRankingsSortKey,
): ContextualRankingsSortDirection {
  if (value === "asc" || value === "desc") return value;
  return defaultDirectionForSort(sort);
}

function parseMatrixDirection(value: string): ContextualRankingsSortDirection {
  return value === "asc" ? "asc" : "desc";
}

function parseGoalieMetric(value: string): GoalieMatrixMetricKey {
  return value === "gsax" ||
    value === "relative_save_percentage" ||
    value === "gsaa_per_60" ||
    value === "xga_per_shot_against" ||
    value === "high_danger_save_percentage" ||
    value === "quality_start_pct" ||
    value === "really_bad_start_rate" ||
    value === "fhfh_5v5_bad_start_rate" ||
    value === "steal_rate" ||
    value === "start_share"
    ? value
    : "save_percentage";
}

function parseGoalieRole(value: string): GoalieMatrixRoleFilter {
  return value === "g1_workhorse" ||
    value === "g1_starter" ||
    value === "g1a_tandem_lead" ||
    value === "g1b_tandem_secondary" ||
    value === "g2_backup" ||
    value === "g2_reserve"
    ? value
    : "all";
}

function parseTeamMetric(value: string): TeamMatrixMetricKey {
  return value === "def_rating" ||
    value === "xgf60" ||
    value === "xga60" ||
    value === "xgf_percentage" ||
    value === "shot_quality" ||
    value === "event_rate" ||
    value === "finishing_luck" ||
    value === "save_luck" ||
    value === "net_luck" ||
    value === "pace_rating" ||
    value === "special_rating" ||
    value === "one_goal_game_rate" ||
    value === "home_road_point_pct_gap" ||
    value === "pp_opportunity_rate" ||
    value === "penalties_taken_per_60" ||
    value === "forward_top_load_index" ||
    value === "defense_pair_top_load_index" ||
    value === "pp1_pp2_usage_share"
    ? value
    : "off_rating";
}

function parseSampleConfidence(
  value: string,
): RankingsFilterState["sampleConfidence"] {
  return value === "medium_plus" || value === "high" ? value : "all";
}

function parseSourceQuality(
  value: string,
): RankingsFilterState["sourceQuality"] {
  return value === "clean_only" || value === "caveats_only" ? value : "all";
}

function parseDisplayMode(value: string): RankingsFilterState["displayMode"] {
  return value === "percentile" ||
    value === "raw_rank" ||
    value === "both" ||
    value === "metric_value"
    ? value
    : DEFAULT_RANKINGS_FILTERS.displayMode;
}

function parsePageSize(value: string): RankingsFilterState["pageSize"] {
  return MATRIX_PAGE_SIZE_OPTIONS.includes(value as any)
    ? value
    : DEFAULT_RANKINGS_FILTERS.pageSize;
}

function parseCsvFilter(value: string, isAllowed: (entry: string) => boolean) {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "" && isAllowed(entry))
    .filter((entry, index, entries) => entries.indexOf(entry) === index)
    .join(",");
}

function parseTab(value: string): RankingsFilterState["tab"] {
  if (
    value === "metric_explorer" ||
    value === "deployment_tiers" ||
    value === "trending" ||
    value === "splits" ||
    value === "war"
  ) {
    return value;
  }
  return "rankings";
}

function parseDeployment(value: string): ContextualRankingsDeploymentFilter {
  return DEPLOYMENT_OPTIONS.includes(
    value as ContextualRankingsDeploymentFilter,
  )
    ? (value as ContextualRankingsDeploymentFilter)
    : "all";
}

/**
 * The season the page shows: an explicit, valid URL season wins; otherwise the
 * resolved current season (`/api/v1/season`: the latest season whose regular
 * season has started, so future rows and the off-season are handled); with no
 * resolved season it stays "" (unknown) and the page waits or reports the
 * lookup failure instead of guessing.
 */
export function resolveRankingsSeason(
  explicitSeason: string,
  currentSeasonId: number | null | undefined,
) {
  if (/^\d{8}$/.test(explicitSeason)) return explicitSeason;
  return currentSeasonId != null && Number.isSafeInteger(currentSeasonId) && currentSeasonId > 0
    ? String(currentSeasonId)
    : "";
}

export function normalizeRankingsFilters(
  query: RankingsQuery,
  options: { currentSeasonId?: number | null } = {},
) {
  const sort = parseSort(queryValue(query.sort));
  const deployment = parseDeployment(queryValue(query.deployment));
  const matrixSortMetric = getContextualRankingMetricDefinition(
    queryValue(query.sort_metric),
  )
    ? (queryValue(query.sort_metric) as ContextualRankingMetricKey)
    : DEFAULT_RANKINGS_FILTERS.matrixSortMetric;
  const window: RankingsFilterState["window"] =
    queryValue(query.window) === "last5" ||
    queryValue(query.window) === "last10" ||
    queryValue(query.window) === "last20"
      ? (queryValue(query.window) as RankingsFilterState["window"])
      : "season";
  const next: RankingsFilterState = {
    ...DEFAULT_RANKINGS_FILTERS,
    entity:
      queryValue(query.entity) === "goalies" ||
      queryValue(query.entity) === "teams"
        ? (queryValue(query.entity) as RankingsFilterState["entity"])
        : "skaters",
    tab: parseTab(queryValue(query.tab)),
    season: resolveRankingsSeason(queryValue(query.season), options.currentSeasonId),
    window,
    windowScope:
      queryValue(query.window_scope) === "cross_season" ? "cross_season" : "current_season",
    position:
      queryValue(query.position) === "F" || queryValue(query.position) === "D"
        ? (queryValue(query.position) as RankingsFilterState["position"])
        : "all",
    deployment,
    strength:
      queryValue(query.strength) === "5v5" ||
      queryValue(query.strength) === "all" ||
      queryValue(query.strength) === "ev" ||
      queryValue(query.strength) === "pp" ||
      queryValue(query.strength) === "pk"
        ? (queryValue(query.strength) as RankingsFilterState["strength"])
        : DEFAULT_RANKINGS_FILTERS.strength,
    metric: getContextualRankingMetricDefinition(queryValue(query.metric))
      ? (queryValue(query.metric) as ContextualRankingMetricKey)
      : DEFAULT_RANKINGS_FILTERS.metric,
    minGp: safeQueryInteger(query.min_gp, defaultMinGpForWindow(window), 0),
    minToi: safeQueryInteger(query.min_toi, DEFAULT_RANKINGS_FILTERS.minToi, 0),
    team: queryValue(query.team),
    search: queryValue(query.search).trim().slice(0, 80),
    sort,
    direction: parseDirection(queryValue(query.direction), sort),
    matrixSortMetric,
    goalieMetric: parseGoalieMetric(queryValue(query.goalie_metric)),
    goalieRole: parseGoalieRole(queryValue(query.goalie_role)),
    goalieStrength: queryValue(query.goalie_strength) === "all" ? "all" : "5v5",
    goalieMinStarts: safeQueryInteger(query.goalie_min_starts, DEFAULT_RANKINGS_FILTERS.goalieMinStarts, 0),
    goalieMinShots: safeQueryInteger(query.goalie_min_shots, DEFAULT_RANKINGS_FILTERS.goalieMinShots, 0),
    teamMetric: parseTeamMetric(queryValue(query.team_metric)),
    teamMinGp: safeQueryInteger(query.team_min_gp, DEFAULT_TEAM_MIN_GP, 0),
    matrixSortDirection: parseMatrixDirection(queryValue(query.sort_direction)),
    sampleConfidence: parseSampleConfidence(
      queryValue(query.sample_confidence),
    ),
    sourceQuality: parseSourceQuality(queryValue(query.source_quality)),
    displayMode: parseDisplayMode(queryValue(query.display)),
    density: queryValue(query.density) === "detailed" ? "detailed" : "compact",
    rankMode: queryValue(query.rank_mode) === "deployment" ? "deployment" : "overall",
    metricGroups: parseCsvFilter(queryValue(query.groups), (entry) =>
      MATRIX_METRIC_GROUPS.some((group) => group.key === entry),
    ),
    metricColumns: parseCsvFilter(queryValue(query.columns), (entry) =>
      Boolean(getMatrixMetricColumn(entry)),
    ),
    page: safeQueryInteger(query.page, DEFAULT_RANKINGS_FILTERS.page, 1, 100),
    pageSize: parsePageSize(queryValue(query.page_size)),
    selectedPlayerId: safeQueryInteger(query.selected_player, "", 1),
    selectedGoalieId: safeQueryInteger(query.selected_goalie, "", 1),
    selectedTeam: queryValue(query.selected_team).toUpperCase(),
  };
  if (!isValidDeploymentForPosition(next.deployment, next.position)) {
    next.deployment = "all";
  }
  return next;
}

const STRENGTH_LABELS: Record<RankingsFilterState["strength"], string> = {
  "5v5": "5v5",
  all: "All strengths",
  ev: "Even strength",
  pp: "Power play",
  pk: "Penalty kill",
};

export function buildRankingsContextSummary(
  filters: RankingsFilterState,
  sortMetricAvailableRowCount?: number,
) {
  const metric = getContextualRankingMetricDefinition(filters.metric);
  const matrixMetric = getMatrixMetricColumn(filters.matrixSortMetric);
  const season = filters.season.replace(/^(\d{4})(\d{4})$/, "$1–$2");
  if (filters.entity !== "skaters" && filters.tab !== "war") {
    const label = filters.tab.replaceAll("_", " ");
    return `${season} performance · ${label} for ${filters.entity} · Source pending`;
  }
  const peer =
    filters.team !== ""
      ? `team ${filters.team}`
      : filters.deployment !== "all" && filters.tab !== "deployment_tiers"
        ? filters.deployment
        : filters.position !== "all"
          ? filters.position === "F"
            ? "forwards"
            : "defensemen"
          : `all ${filters.entity}`;
  const window =
    filters.window === "season"
      ? "Season"
      : filters.windowScope === "cross_season"
        ? `${filters.window.replace("last", "Last ")} games across seasons`
        : `${filters.window.replace("last", "Last ")} games this season (actual n shown)`;
  const strength = STRENGTH_LABELS[filters.strength] ?? filters.strength;
  const context = [
    strength,
    ...(filters.tab === "trending" ? [] : [window]),
  ];
  if (filters.tab !== "war") {
    const minGp = Number(filters.minGp);
    const minToi = Number(filters.minToi);
    if (Number.isFinite(minGp) && minGp >= 0) context.push(`Min ${minGp} GP`);
    if (Number.isFinite(minToi) && minToi >= 0) {
      // TOI minimum in seconds, shown as a clock ("Min 5:00 TOI").
      const seconds = Math.round(minToi);
      context.push(`Min ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} TOI`);
    }
  }
  let description: string;

  if (filters.tab === "rankings") {
    const metricLabel = matrixMetric?.fullLabel ?? filters.matrixSortMetric;
    description = sortMetricAvailableRowCount === 0
      ? `No eligible values for ${metricLabel}`
      : `Sorted by ${metricLabel} percentile`;
    if (filters.sampleConfidence === "medium_plus") context.push("Meets selected minimums");
    if (filters.sampleConfidence === "high") context.push("2× selected minimums");
    if (filters.sourceQuality === "clean_only") context.push("Excludes source caveats");
    if (filters.sourceQuality === "caveats_only") context.push("Source caveats only");
  } else if (filters.tab === "deployment_tiers") {
    description = "Deployment tiers";
  } else if (filters.tab === "trending") {
    description = "Opportunity changes";
  } else if (filters.tab === "splits") {
    description = `${metric?.displayName ?? filters.metric} splits`;
  } else if (filters.tab === "war") {
    description = "Planned WAR";
  } else {
    description = `${metric?.displayName ?? filters.metric} explorer`;
  }

  return `${season} performance · ${description} across ${peer} · ${context.join(" · ")}`;
}

export function deriveRankingsPeerGroupType(
  filters: RankingsFilterState,
): ContextualRankingPeerGroupType {
  if (filters.team.trim() !== "") return "team";
  if (filters.deployment !== "all") return "deployment";
  if (filters.position !== "all") return "position";
  return "all_skaters";
}

function numericTeamIdOrNull(team: string) {
  const normalized = team.trim();
  if (!/^\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function buildClientRankingsRequest(
  filters: RankingsFilterState,
): ContextualRankingsRequest {
  return {
    entity: "skaters",
    season: Number(filters.season) || 0,
    asOfDate: null,
    window: filters.window,
    windowScope: filters.windowScope,
    position: filters.position,
    deployment: filters.deployment,
    strength: filters.strength,
    metric: filters.metric,
    minGp: Number(filters.minGp) || null,
    minToiSeconds: Number(filters.minToi) || null,
    teamId: numericTeamIdOrNull(filters.team),
    peerGroupType: deriveRankingsPeerGroupType(filters),
    sort: filters.sort,
    direction: filters.direction,
    limit: 100,
    entityIds: null,
  };
}

/** Sends the labelled cross-season scope only when it applies (decision 103). */
export function windowScopeParam(filters: RankingsFilterState) {
  return filters.entity === "skaters" &&
    filters.window !== "season" &&
    filters.windowScope === "cross_season"
    ? "cross_season"
    : null;
}

export function buildRankingsRequestPath(filters: RankingsFilterState) {
  if (filters.entity !== "skaters") return null;

  const params = new URLSearchParams({
    entity: "skaters",
    season: filters.season,
    window: filters.window,
    position: filters.position,
    deployment: filters.deployment,
    strength: filters.strength,
    metric: filters.metric,
    min_gp: filters.minGp,
    min_toi: filters.minToi,
    sort: filters.sort,
    direction: filters.direction,
    limit: "100",
  });
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  if (filters.search.trim() !== "") {
    params.set("search", filters.search.trim());
  }
  const windowScope = windowScopeParam(filters);
  if (windowScope) params.set("window_scope", windowScope);
  return `/api/v1/contextual-rankings?${params.toString()}`;
}

export function buildMatrixRequestPath(filters: RankingsFilterState) {
  if (filters.entity !== "skaters") return null;

  const params = new URLSearchParams({
    entity: "skaters",
    season: filters.season,
    window: filters.window,
    position: filters.position,
    deployment: filters.deployment,
    strength: filters.strength,
    min_gp: filters.minGp,
    min_toi: filters.minToi,
    sort_metric: filters.matrixSortMetric,
    sort_direction: filters.matrixSortDirection,
    page: filters.page,
    page_size: filters.pageSize,
    ranking_source: "entity_metric_rankings",
  });
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  if (filters.search.trim() !== "") {
    params.set("search", filters.search.trim());
  }
  if (filters.sampleConfidence !== "all") {
    params.set("sample_confidence", filters.sampleConfidence);
  }
  if (filters.selectedPlayerId.trim() !== "") {
    params.set("selected_player", filters.selectedPlayerId.trim());
  }
  const windowScope = windowScopeParam(filters);
  if (windowScope) params.set("window_scope", windowScope);
  return `/api/v1/contextual-rankings/matrix?${params.toString()}`;
}

export function buildGoalieMatrixRequestPath(filters: RankingsFilterState) {
  const params = new URLSearchParams({
    season: filters.season,
    window: filters.window,
    strength: filters.goalieStrength,
    metric: filters.goalieMetric,
    role: filters.goalieRole,
    sort_direction: filters.matrixSortDirection,
    min_starts: filters.goalieMinStarts,
    min_shots: filters.goalieMinShots,
    page: filters.page,
    page_size: filters.pageSize,
  });
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  if (filters.search.trim() !== "") {
    params.set("search", filters.search.trim());
  }
  return `/api/v1/contextual-rankings/goalies?${params.toString()}`;
}

export function buildTeamMatrixRequestPath(filters: RankingsFilterState) {
  const params = new URLSearchParams({
    season: filters.season,
    metric: filters.teamMetric,
    sort_direction: filters.matrixSortDirection,
    min_gp: filters.teamMinGp,
    page: filters.page,
    page_size: filters.pageSize,
  });
  if (filters.search.trim() !== "") {
    params.set("search", filters.search.trim());
  }
  return `/api/v1/contextual-rankings/teams?${params.toString()}`;
}

export function buildDeploymentTiersRequestPath(filters: RankingsFilterState) {
  if (filters.entity !== "skaters") return null;

  const params = new URLSearchParams({
    entity: "skaters",
    season: filters.season,
    window: filters.window,
    position: filters.position,
    strength: filters.strength,
    min_gp: filters.minGp,
    min_toi: filters.minToi,
  });
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  return `/api/v1/contextual-rankings/deployment-tiers?${params.toString()}`;
}

export function buildTrendingRequestPath(filters: RankingsFilterState) {
  if (filters.entity !== "skaters") return null;

  const params = new URLSearchParams({
    entity: "skaters",
    season: filters.season,
    position: filters.position,
    deployment: filters.deployment,
    strength: filters.strength,
    min_gp: filters.minGp,
    min_toi: filters.minToi,
    sort_direction: filters.matrixSortDirection,
    limit: "25",
  });
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  return `/api/v1/contextual-rankings/trending?${params.toString()}`;
}

export function buildSplitsRequestPath(filters: RankingsFilterState) {
  if (filters.entity !== "skaters") return null;

  const params = new URLSearchParams({
    entity: "skaters",
    season: filters.season,
    window: filters.window,
    position: filters.position,
    deployment: filters.deployment,
    strength: filters.strength,
    metric: filters.metric,
    min_gp: filters.minGp,
    min_toi: filters.minToi,
    limit: "25",
  });
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  return `/api/v1/contextual-rankings/splits?${params.toString()}`;
}

export function buildWarRequestPath(filters: RankingsFilterState) {
  const params = new URLSearchParams({
    entity: filters.entity,
    season: filters.season,
    window: filters.window,
    position: filters.position,
    deployment: filters.deployment,
    strength: filters.strength,
  });
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  return `/api/v1/contextual-rankings/war?${params.toString()}`;
}

export function buildSnapshotRequestPath(filters: RankingsFilterState) {
  if (filters.tab !== "rankings") return null;

  const params = new URLSearchParams({
    entity: filters.entity,
    season: filters.season,
    window: filters.window,
    position: filters.position,
    deployment: filters.deployment,
    strength: filters.strength,
    min_gp: filters.minGp,
    min_toi: filters.minToi,
    sort_metric: filters.matrixSortMetric,
    goalie_metric: filters.goalieMetric,
    goalie_role: filters.goalieRole,
    team_metric: filters.teamMetric,
    sort_direction: filters.matrixSortDirection,
  });
  // The snapshot route hands this query to the entity's own parser, so goalies
  // and teams carry their own strength and sample floors (decisions 98, 104).
  if (filters.entity === "goalies") {
    params.set("strength", filters.goalieStrength);
    params.set("min_starts", filters.goalieMinStarts);
    params.set("min_shots", filters.goalieMinShots);
  } else if (filters.entity === "teams") {
    params.set("min_gp", filters.teamMinGp);
  }
  if (filters.team.trim() !== "") {
    params.set("team", filters.team.trim());
  }
  if (filters.search.trim() !== "") {
    params.set("search", filters.search.trim());
  }

  if (filters.entity === "goalies") {
    if (filters.selectedGoalieId.trim() === "") return null;
    params.set("selected_goalie", filters.selectedGoalieId.trim());
  } else if (filters.entity === "teams") {
    if (filters.selectedTeam.trim() === "") return null;
    params.set("selected_team", filters.selectedTeam.trim().toUpperCase());
  } else {
    if (filters.selectedPlayerId.trim() === "") return null;
    params.set("selected_player", filters.selectedPlayerId.trim());
  }

  const windowScope = windowScopeParam(filters);
  if (windowScope) params.set("window_scope", windowScope);
  return `/api/v1/contextual-rankings/snapshot?${params.toString()}`;
}
