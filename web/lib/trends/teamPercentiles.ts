import {
  MetricDefinition,
  MetricSource,
  TEAM_TREND_CATEGORIES
} from "./teamMetricConfig";

export interface TeamSnapshot {
  date: string;
  gp: number;
  as?: Record<string, number | null>;
  pp?: Record<string, number | null>;
  pk?: Record<string, number | null>;
  wgo?: Record<string, number | null>;
}

export type TeamGameMap = Map<string, Map<string, TeamSnapshot>>;

export interface CategorySeriesPoint {
  gp: number;
  percentile: number;
}

export interface CategorySeries {
  [team: string]: CategorySeriesPoint[];
}

export interface RankingEntry {
  team: string;
  percentile: number;
  gp: number;
  rank: number;
  previousRank: number | null;
  delta: number;
}

export interface CategoryComputationResult {
  series: CategorySeries;
  rankings: RankingEntry[];
}

function getSourceKey(metricSource: MetricSource): keyof TeamSnapshot {
  switch (metricSource) {
    case "as":
      return "as";
    case "pp":
      return "pp";
    case "pk":
      return "pk";
    case "wgo":
    default:
      return "wgo";
  }
}

function extractMetric(
  snapshot: TeamSnapshot,
  metric: MetricDefinition
): number | null {
  const sourceKey = getSourceKey(metric.source);
  const sourceBlock = snapshot[sourceKey] as
    | Record<string, number | null>
    | undefined;
  if (!sourceBlock) return null;
  const value = sourceBlock[metric.key];
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function computeMetricPercentiles(
  values: Array<{ team: string; value: number }>,
  higherIsBetter: boolean
): Map<string, number> {
  const result = new Map<string, number>();
  if (values.length === 0) return result;
  const sorted = [...values].sort((a, b) => a.value - b.value);
  if (sorted.length === 1) {
    result.set(sorted[0].team, 50);
    return result;
  }
  const denom = sorted.length - 1;
  // Equal values occupy the same midpoint of their sorted positions.
  for (let start = 0; start < sorted.length; ) {
    let end = start + 1;
    while (end < sorted.length && sorted[end].value === sorted[start].value) {
      end += 1;
    }
    const midpoint = (start + end - 1) / 2;
    const ascending = (midpoint / denom) * 100;
    const percentile = higherIsBetter ? ascending : 100 - ascending;
    for (let idx = start; idx < end; idx += 1) {
      result.set(sorted[idx].team, percentile);
    }
    start = end;
  }
  return result;
}

function buildTeamSeries(
  teamGameMap: TeamGameMap
): Map<string, TeamSnapshot[]> {
  const result = new Map<string, TeamSnapshot[]>();
  teamGameMap.forEach((dateMap, team) => {
    const snapshots = Array.from(dateMap.values()).sort((a, b) =>
      a.date.localeCompare(b.date)
    );
    snapshots.forEach((snap, idx) => {
      snap.gp = idx + 1;
    });
    result.set(team, snapshots);
  });
  return result;
}

function getMaxGames(teamSeries: Map<string, TeamSnapshot[]>): number {
  let max = 0;
  teamSeries.forEach((games) => {
    if (games.length > max) max = games.length;
  });
  return max;
}

function ensureSeriesEntry(
  map: CategorySeries,
  team: string
): CategorySeriesPoint[] {
  if (!map[team]) {
    map[team] = [];
  }
  return map[team];
}

function buildRankingsFromSeries(series: CategorySeries): RankingEntry[] {
  // Compare rounded scores at nine decimal places for places only. A complete
  // cohort's real percentile steps are much larger; this removes floating-point
  // addition-order noise without rounding the returned percentile or series.
  const rankScore = (percentile: number) => Math.round(percentile * 1e9);
  const latestEntries: Array<{
    team: string;
    percentile: number;
    gp: number;
    rankScore: number;
    previousRankScore: number | null;
  }> = [];

  Object.entries(series).forEach(([team, points]) => {
    if (!points.length) return;
    const latest = points[points.length - 1];
    const previous = points.length > 1 ? points[points.length - 2] : undefined;
    latestEntries.push({
      team,
      percentile: latest.percentile,
      gp: latest.gp,
      rankScore: rankScore(latest.percentile),
      previousRankScore: previous ? rankScore(previous.percentile) : null
    });
  });

  latestEntries.sort(
    (a, b) => b.rankScore - a.rankScore || a.team.localeCompare(b.team)
  );
  const rankings: RankingEntry[] = [];

  const prevSorted = latestEntries
    .filter((entry) => entry.previousRankScore !== null)
    .sort(
      (a, b) =>
        b.previousRankScore! - a.previousRankScore! || a.team.localeCompare(b.team)
    );
  // Competition ranks (e.g. 7, 7, 9): alphabetical order stabilizes only
  // presentation, never the current or prior place used for movement.
  const prevRankMap = new Map<string, number>();
  let priorPlace = 0;
  prevSorted.forEach((entry, idx) => {
    if (idx === 0 || entry.previousRankScore !== prevSorted[idx - 1].previousRankScore) {
      priorPlace = idx + 1;
    }
    prevRankMap.set(entry.team, priorPlace);
  });

  let currentRank = 0;
  latestEntries.forEach((entry, idx) => {
    if (idx === 0 || entry.rankScore !== latestEntries[idx - 1].rankScore) {
      currentRank = idx + 1;
    }
    const prevRank = prevRankMap.get(entry.team) ?? null;
    const delta = prevRank === null ? 0 : prevRank - currentRank; // positive = moved up
    rankings.push({
      team: entry.team,
      percentile: entry.percentile,
      gp: entry.gp,
      rank: currentRank,
      previousRank: prevRank,
      delta
    });
  });

  return rankings;
}

export function computeCategoryResults(
  teamGameMap: TeamGameMap
): Record<string, CategoryComputationResult> {
  const teamSeries = buildTeamSeries(teamGameMap);
  const maxGames = getMaxGames(teamSeries);
  const categoryResults: Record<string, CategoryComputationResult> = {};

  TEAM_TREND_CATEGORIES.forEach((category) => {
    const series: CategorySeries = {};

    if (maxGames === 0) {
      categoryResults[category.id] = { series, rankings: [] };
      return;
    }

    for (let gp = 1; gp <= maxGames; gp += 1) {
      const metricValueBuckets: Record<
        string,
        Array<{ team: string; value: number }>
      > = {};

      teamSeries.forEach((games, team) => {
        const snapshot = games[gp - 1];
        if (!snapshot) return;
        category.metrics.forEach((metric) => {
          const value = extractMetric(snapshot, metric);
          if (value === null) return;
          if (!metricValueBuckets[metric.key]) {
            metricValueBuckets[metric.key] = [];
          }
          metricValueBuckets[metric.key].push({ team, value });
        });
      });

      const teamsWithData = new Set<string>();
      Object.values(metricValueBuckets).forEach((entries) =>
        entries.forEach((entry) => teamsWithData.add(entry.team))
      );
      if (teamsWithData.size === 0) continue;

      const teamScores = new Map<
        string,
        { weightedSum: number; weightTotal: number }
      >();

      category.metrics.forEach((metric) => {
        const entries = metricValueBuckets[metric.key] ?? [];
        if (entries.length === 0) return;
        const percentileMap = computeMetricPercentiles(
          entries,
          metric.higherIsBetter
        );
        percentileMap.forEach((percentile, team) => {
          const current = teamScores.get(team) ?? {
            weightedSum: 0,
            weightTotal: 0
          };
          current.weightedSum += percentile * metric.weight;
          current.weightTotal += metric.weight;
          teamScores.set(team, current);
        });
      });

      teamScores.forEach((score, team) => {
        if (score.weightTotal === 0) return;
        const percentile = score.weightedSum / score.weightTotal;
        ensureSeriesEntry(series, team).push({ gp, percentile });
      });
    }

    categoryResults[category.id] = {
      series,
      rankings: buildRankingsFromSeries(series)
    };
  });

  return categoryResults;
}
