import type { Page, Route } from "@playwright/test";
import type { GoalieMatrixResponse } from "../../../lib/rankings/goalieMatrix";
import type { PlayerMatrixResponse } from "../../../lib/rankings/playerMatrix";
import type { TeamMatrixResponse } from "../../../lib/rankings/teamMatrix";

// A made-up row has the page's own shape, except that only a few metrics are filled in.
type Row<T extends { rows: Array<{ metrics: object; sort: object }> }> = Omit<T["rows"][number], "metrics" | "sort"> & { metrics: object; sort: object };

// Made-up answers for /rankings. Each one is built from the request, as the real routes do: ask for another page, metric
// or player and the answer differs. The page's own code turns them into what the reader sees.
const DATE = "2026-04-16", MADE = "2026-06-08T12:00:00.000Z", SEASON = 20252026;
export const SKATERS = Array.from({ length: 25 }, (_, i) => ({ id: 8471000 + i, name: `Made-up Skater ${i + 1}` }));
const TEAMS = [[12, "CAR", "Carolina Hurricanes"], [25, "DAL", "Dallas Stars"], [6, "BOS", "Boston Bruins"]] as const;
const GOALIES = [[31, "Made-up Goalie One"], [32, "Made-up Goalie Two"]] as const;
const LABELS: Record<string, [string, string]> = {
  mcm_score: ["MCM", "MCM Score"], points_per_60: ["P/60", "Points/60"], goals_per_60: ["G/60", "Goals/60"], pp_points_per_60: ["PPP/60", "PP Points/60"],
};
const GOALIE_METRICS = { save_percentage: "SV%", relative_save_percentage: "Rel SV%" } as const;
const TEAM_METRICS = { off_rating: "Off Rating", forward_top_load_index: "Fwd Top Load" } as const;
const cell = (metricKey: string, index: number, peers: number) => ({ metricKey, rawValue: 9 - index / 10, formattedValue: (9 - index / 10).toFixed(2),
  rank: index + 1, percentile: Math.max(0, 99 - index * 3), qualifiedPeerCount: peers, lowerIsBetter: false });
const team = (index: number) => { const [id, abbreviation, name] = TEAMS[index % TEAMS.length]; return { id, abbreviation, name }; };

function skaterRow(index: number, sortMetric: string): Row<PlayerMatrixResponse> {
  const keys = [...new Set([sortMetric, ...Object.keys(LABELS)])];
  return {
    entity: { ...SKATERS[index], position: "C", positionGroup: "forward", imageUrl: null }, team: team(index),
    deployment: { ev: "L1", pp: "PP1", pk: null, confidence: "high" },
    sample: { gamesPlayed: 60, toiSeconds: 60_000, toiPerGameSeconds: 1000, confidence: "high", minimumSampleMet: true },
    peerGroup: { type: "all_skaters", key: "all" }, tags: ["L1", "PP1"], warnings: [], composite: null,
    sort: { metricKey: sortMetric, rank: index + 1, percentile: 99 - index * 3 },
    metrics: Object.fromEntries(keys.map((key) => [key, { ...cell(key, index, SKATERS.length), shortLabel: LABELS[key]?.[0] ?? key, fullLabel: LABELS[key]?.[1] ?? key,
      groupKey: "offense", availabilityState: "available", availabilityReason: null, sampleConfidence: "high", sourceQualityFlags: [],
      denominatorKey: "toi_seconds", denominatorDescription: "TOI seconds", methodologyVersion: "made_up", snapshotDate: DATE, warnings: [] }])),
  };
}
const skaterColumns = () => Object.entries(LABELS).map(([metricKey, [shortLabel, fullLabel]]) => ({ metricKey, groupKey: "offense", shortLabel, fullLabel,
  tooltip: fullLabel, defaultVisible: true, playerTypes: ["skater"], availabilityState: "available", lowerIsBetter: false, sourceQualityFlags: [],
  denominatorKey: "toi_seconds", denominatorDescription: "TOI seconds", methodologyVersion: "made_up" }));
const goalieRow = (index: number, metric: string): Row<GoalieMatrixResponse> => ({
  entity: { id: GOALIES[index][0], name: GOALIES[index][1], position: "G", imageUrl: null }, team: team(index),
  sample: { gamesPlayed: 40, gamesStarted: 38, shotsAgainst: 1100, toiSeconds: 140_000, minimumSampleMet: true, confidence: "high" },
  role: { deploymentBucket: "g1_starter", deploymentLabel: "G1 Starter", deploymentSource: "goalie_start_projections.season_start_pct", rawStartShare: .6, adjustedStartShare: .6, coreStartShare: .6,
    coreGoalieIds: [31, 32], excludedTeamStarts: 0, roleConfidence: "high", roleNotes: [], windowStartShare: .6, startShareLast10: .6, seasonStartShare: .6,
    startProbability: null, projectedGsaaPer60: null, confirmedStatus: false },
  sort: { metricKey: metric, rank: index + 1, percentile: 99 - index * 3 },
  metrics: Object.fromEntries(Object.keys(GOALIE_METRICS).map((key) => [key, cell(key, index, GOALIES.length)])), warnings: [],
});
const label = { label: "Made-up coverage", coverageQualified: true, minimumGames: 3, reason: "Made-up games." };
const covered = { games: 78, latestDate: DATE, snapshotDate: DATE, status: "complete" as const, warnings: [] };
const teamRow = (index: number, metric: string): Row<TeamMatrixResponse> => ({
  team: team(index), record: { latestPowerDate: DATE, styleSnapshotDate: DATE, styleGames: 78, ppTier: 1, pkTier: 2, trend10: 1.4 },
  style: { label: "Balanced pressure", descriptorType: "raw_contextual", displayLabel: "Balanced pressure (raw/contextual)", adjustedTargetLabel: "Adjusted style",
    adjustedStatus: "source_pending", interpretation: "Made-up descriptor.", paceAxis: "balanced_event", controlAxis: "balanced_control", xgForPercentage: 51,
    eventRate: 7, shotQuality: .1, source: "team_underlying_stats_summary", adjusted: false },
  luck: { finishingLuck: 1, saveLuck: 1, netGoalsAboveExpected: 2 },
  context: { games: 82, latestDate: DATE, oneGoalGameRate: 40, homeRoadPointPctGap: 5, powerPlayOpportunityRate: 3, penaltiesTakenPer60: 3 },
  unitUsage: { games: 78, latestDate: DATE, snapshotDate: DATE, forwardTopLoadIndex: 54.2, defensePairTopLoadIndex: 47.8, pp1Pp2UsageShare: 88.4,
    coverage: { forwardTopLoad: covered, defensePairTopLoad: covered, pp1Pp2UsageShare: covered }, labels: { forwardTopLoad: label, defensePairTopLoad: label, pp1Pp2UsageShare: label } },
  sort: { metricKey: metric, rank: index + 1, percentile: 99 - index * 3 },
  metrics: Object.fromEntries(Object.keys(TEAM_METRICS).map((key) => [key, cell(key, index, 32)])), warnings: [],
});
const columns = (metrics: Record<string, string>) => Object.entries(metrics).map(([metricKey, name]) => ({ metricKey, label: name, description: name, lowerIsBetter: false, source: "made up" }));
const paged = (query: URLSearchParams, total: number) => {
  const page = Number(query.get("page") ?? 1), pageSize = Number(query.get("page_size") ?? 25);
  return { page, pageSize, pageCount: Math.ceil(total / pageSize), from: (page - 1) * pageSize, to: Math.min(total, page * pageSize) };
};

function answer(path: string, query: URLSearchParams): object | null {
  const strength = query.get("strength") ?? "5v5", metric = query.get("metric") ?? "";
  const sortMetric = query.get("sort_metric") ?? "points_per_60";
  const base = { season: Number(query.get("season") ?? SEASON), asOfDate: null, window: query.get("window") ?? "season", strength };
  // Skaters at 5v5 come from one named publication, which the page then asks for by date.
  const edition = strength === "5v5" ? { editionDate: DATE } : {};
  const dates = { generatedAt: MADE, snapshotDate: DATE, latestAvailableSnapshotDate: DATE };
  if (path === "matrix") {
    const { from, to, ...page } = paged(query, SKATERS.length);
    return { success: true, selectedPlayerId: Number(query.get("selected_player")) || null,
      request: { ...base, entity: "skaters", position: "all", deployment: "all", minGp: Number(query.get("min_gp")), minToiSeconds: Number(query.get("min_toi")), teamId: null,
        search: null, peerGroupType: "all_skaters", sortMetric, sortDirection: "desc", sampleConfidence: "all", page: page.page, pageSize: page.pageSize,
        selectedPlayerId: null, rankingSourcePreference: "entity_metric_rankings" },
      rows: SKATERS.slice(from, to).map((_, i) => skaterRow(from + i, sortMetric)),
      meta: { ...dates, ...edition, ...page, rowCount: Math.max(0, to - from), totalRankedRows: SKATERS.length, sortMetric, sortDirection: "desc", sortMetricAvailableRowCount: SKATERS.length,
        metricGroups: [{ key: "offense", label: "Offense", description: "Offense" }], metricColumns: skaterColumns(), plannedMetrics: [], unavailableMetrics: [],
        colorScaleBands: [{ label: "90-94", min: 90, max: 94.999, tone: "elite" }], activePeerGroupDescription: "all skaters", snapshotUpdatedAt: MADE,
        snapshotSelectionReason: "latest_available", sourceTable: "entity_metric_rankings", sourceTables: ["entity_metric_rankings"], rankingSource: "entity_metric_rankings",
        rankingSourcePreference: "entity_metric_rankings", rankingSourceFallbackReason: null, compositeSourceTable: null, message: null } };
  }
  if (path === "goalies") return { success: true,
    request: { ...base, metric, sortDirection: "desc", role: "all", minStarts: Number(query.get("min_starts")), minShots: Number(query.get("min_shots")), team: null, search: null, page: 1, pageSize: 10 },
    rows: GOALIES.map((_, i) => goalieRow(i, metric)),
    meta: { ...dates, rowCount: 2, totalRankedRows: 2, page: 1, pageSize: 10, pageCount: 1, sourceTables: ["made_up"], metricColumns: columns(GOALIE_METRICS), sourceWarnings: [], sourcePendingMetricContracts: [] } };
  if (path === "teams") return { success: true, request: { season: base.season, asOfDate: null, metric, sortDirection: "desc", search: null, page: 1, pageSize: 10 },
    rows: TEAMS.map((_, i) => teamRow(i, metric)),
    meta: { ...dates, rowCount: 3, totalRankedRows: 32, page: 1, pageSize: 10, pageCount: 4, styleSnapshotDate: DATE, sourceTables: ["made_up"], sourceWarnings: [],
      teamStyleContract: { label: "Raw team style", status: "live", methodologyVersion: "made_up", description: "Made up." }, sourcePendingMetricContracts: [], metricColumns: columns(TEAM_METRICS) } };
  if (path === "trending") {
    const point = { value: 2, formattedValue: "2.00", percentile: 60, rank: 5, qualifiedPeerCount: 100 };
    return { success: true, request: { ...base, entity: "skaters", metricKeys: ["points_per_60"], sortDirection: "desc", limit: 25 },
      rows: SKATERS.slice(0, 3).map((_, i) => { const row = skaterRow(i, "points_per_60"); return { entity: row.entity, team: row.team, deployment: row.deployment, sample: row.sample,
        trendScore: 18 - i, primaryMetricKey: "points_per_60", primaryDeltaLast5VsLast20: 20, toiTrend: { seasonSeconds: 700, last20Seconds: 710, last10Seconds: 730, last5Seconds: 760, deltaLast5VsLast20Seconds: 50 },
        metrics: [{ metricKey: "points_per_60", label: "Points/60", shortLabel: "Points/60", season: point, last20: point, last10: point, last5: point, deltaLast5VsLast20: 20, deltaLast5VsSeason: 20 }],
        opportunitySignals: [{ type: "toi_up", label: "TOI Up", severity: "medium", sourceState: "available", baselineWindow: "last20", currentWindow: "last5", baselineValue: 710, currentValue: 760, delta: 50, evidence: "TOI/G up 50 s." }],
        sourceState: "available", message: null }; }),
      meta: { generatedAt: MADE, rowCount: 3, sourceTable: "made_up", metricKeys: ["points_per_60"], windows: ["season", "last20", "last10", "last5"],
        opportunitySignalContracts: [
          { type: "toi_up", label: "TOI Up", sourceState: "available", requiredInputs: [], description: "Made up." },
          { type: "pp1_promotion", label: "PP1 Promotion", sourceState: "source_pending", requiredInputs: [], description: "Made up." }],
        snapshotDates: { season: DATE, last20: DATE, last10: DATE, last5: DATE }, latestAvailableSnapshotDate: DATE, message: null } };
  }
  const entity = query.get("entity") ?? "skaters";
  const source = { endpoint: `/api/v1/contextual-rankings/${path}`, sourceTables: ["made_up"], snapshotDate: DATE, latestAvailableSnapshotDate: DATE, generatedAt: MADE, ...(entity === "skaters" ? edition : {}) };
  if (path === "comparison") {
    const main = entity === "goalies" || entity === "teams" ? metric : sortMetric;
    const rows = entity === "goalies" ? (query.get("goalie_ids") ?? "").split(",").map((id) => [id, GOALIES.findIndex(([known]) => String(known) === id)] as const).map(([id, i]) => ({ key: id, name: GOALIES[i]?.[1], row: i < 0 ? null : goalieRow(i, main) }))
      : entity === "teams" ? (query.get("teams") ?? "").split(",").map((id) => [id, TEAMS.findIndex(([, known]) => known === id)] as const).map(([id, i]) => ({ key: id, name: TEAMS[i]?.[2], row: i < 0 ? null : teamRow(i, main) }))
        : (query.get("player_ids") ?? "").split(",").map((id) => [id, SKATERS.findIndex((known) => String(known.id) === id)] as const).map(([id, i]) => ({ key: id, name: SKATERS[i]?.name, row: i < 0 ? null : skaterRow(i, main) }));
    return { success: true, version: "contextual_ranking_comparison_v1", status: "available", source, caveats: [],
      request: { entity, season: base.season, window: entity === "teams" ? null : base.window, metric: main, subjectCount: rows.length },
      metricColumns: entity === "goalies" ? columns(GOALIE_METRICS) : entity === "teams" ? columns(TEAM_METRICS) : columns(Object.fromEntries(Object.entries(LABELS).map(([key, [, full]]) => [key, full]))),
      subjects: rows.map(({ key, name, row }) => ({ key, label: name ?? key, status: row ? "available" : "unavailable", row, reason: row ? null : "not ranked", caveats: [] })) };
  }
  if (path === "snapshot") {
    const index = entity === "goalies" ? GOALIES.findIndex(([id]) => String(id) === query.get("selected_goalie")) : entity === "teams"
      ? TEAMS.findIndex(([, id]) => id === query.get("selected_team")) : SKATERS.findIndex(({ id }) => String(id) === query.get("selected_player"));
    const row = index < 0 ? null : entity === "goalies" ? goalieRow(index, metric) : entity === "teams" ? teamRow(index, metric) : skaterRow(index, sortMetric);
    return { success: true, version: "contextual_ranking_snapshot_v1", status: row ? "available" : "unavailable", row, source, caveats: [],
      request: { entity, season: base.season, window: entity === "teams" ? null : base.window, selectedPlayerId: Number(query.get("selected_player")) || null,
        selectedGoalieId: Number(query.get("selected_goalie")) || null, selectedTeam: query.get("selected_team") } };
  }
  if (path === "metadata") return { success: true, generatedAt: MADE, filters: {}, metrics: [], glossary: [], comparison: {}, defensiveComposites: {}, teamStyle: null, war: null, entityCoverage: [] };
  return null;
}

/** Answers every ranking and season request locally. Returns the ranking requests the page made; an unknown one gets a 500. */
export async function answerRankings(page: Page) {
  const asked: URL[] = [];
  await page.route("**/api/v1/season", (route) => route.fulfill({ json: { seasonId: SEASON, regularSeasonStartDate: "2025-10-07", regularSeasonEndDate: "2026-04-16", seasonEndDate: "2026-06-20", numberOfGames: 82, lastSeasonId: 20242025 } }));
  await page.route("**/api/v1/contextual-rankings**", (route: Route) => reply(route, ""));
  await page.route("**/api/v1/contextual-rankings/**", (route: Route) => reply(route, new URL(route.request().url()).pathname.split("/").pop()!));
  function reply(route: Route, path: string) {
    const url = new URL(route.request().url());
    asked.push(url);
    if (path === "") return route.fulfill({ status: 503, json: { success: false, message: "Not part of this test." } });
    const json = answer(path, url.searchParams);
    return json ? route.fulfill({ json }) : route.fulfill({ status: 500, json: { success: false, message: `No made-up answer for ${path}` } });
  }
  return asked;
}
