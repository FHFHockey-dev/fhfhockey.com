import {
  getContextualRankingMetricDefinition,
  type ContextualRankingMetricKey,
} from "./metricDefinitions";
import type { GamesKnown } from "./gamesKnown";
import { defaultMinGpForWindow, type RankingsFilterState } from "./rankingUrlState";

export type ContextualRankingPositionGroup = "forward" | "defense";

export type ContextualRankingPeerGroupType =
  | "all_skaters"
  | "position"
  | "deployment"
  | "team";

export type RankingSampleConfidence = "low" | "medium" | "high";

export type RankingPeerGroupWarning =
  | "small_peer_group"
  | "empty_peer_group"
  | "metric_unavailable"
  | "sample_below_minimum";

export type ContextualRankingCandidate = {
  entityId: number;
  teamId: number | null;
  metricKey: ContextualRankingMetricKey;
  rawValue: number | null;
  numerator?: number | null;
  denominator?: number | null;
  gamesPlayed?: number | null;
  toiSeconds?: number | null;
  positionGroup?: ContextualRankingPositionGroup | null;
  deploymentBucket?: string | null;
  gamesKnown?: GamesKnown;
};

export type ContextualRankingRow = ContextualRankingCandidate & {
  peerGroupType: ContextualRankingPeerGroupType;
  peerGroupKey: string;
  calculatedRawValue: number | null;
  normalizedValue: number | null;
  rawRank: number | null;
  percentile: number | null;
  qualifiedPeerCount: number;
  minimumSampleMet: boolean;
  sampleConfidence: RankingSampleConfidence;
  warnings: RankingPeerGroupWarning[];
};

export type BuildContextualRankingRowsInput = {
  candidates: ContextualRankingCandidate[];
  metricKey: ContextualRankingMetricKey;
  peerGroupType: ContextualRankingPeerGroupType;
  minGp?: number;
  minToiSeconds?: number;
  minimumPeerCount?: number;
  /**
   * The ranked window. When minGp is omitted it sets the page's window floor
   * (10 GP for the season window); without it the metric definition's
   * minimum applies. An explicit minGp always wins.
   */
  window?: RankingsFilterState["window"];
};

export type NormalizedRankingValue<Id extends number | string> = {
  id: Id;
  normalizedValue: number | null;
};

export type NormalizedRankingResult = {
  rank: number;
  percentile: number;
  qualifiedPeerCount: number;
};

function finiteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function round(value: number, decimals = 6): number {
  return Number(value.toFixed(decimals));
}

function compareRankingIds<Id extends number | string>(left: Id, right: Id) {
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  return String(left).localeCompare(String(right));
}

export function rankNormalizedMetricValues<Id extends number | string>(
  rows: Array<NormalizedRankingValue<Id>>,
  compareIds: (left: Id, right: Id) => number = compareRankingIds,
): Map<Id, NormalizedRankingResult> {
  const qualified = rows
    .map((row) => ({
      id: row.id,
      normalizedValue: finiteNumber(row.normalizedValue),
    }))
    .filter(
      (row): row is { id: Id; normalizedValue: number } =>
        row.normalizedValue != null,
    )
    .sort((left, right) => {
      if (right.normalizedValue !== left.normalizedValue) {
        return right.normalizedValue - left.normalizedValue;
      }
      return compareIds(left.id, right.id);
    });

  // Mid-rank percentile (decision 90): tied values share the mean of their
  // positions on a 0–100 scale, (strictly worse + (tied − 1) / 2) / (n − 1).
  // Untied best is 100 and worst 0; a single qualified row is 50.
  const qualifiedPeerCount = qualified.length;
  const midRankPositionByValue = new Map<number, number>();
  for (let index = 0; index < qualified.length;) {
    const value = qualified[index].normalizedValue;
    let nextIndex = index + 1;
    while (
      nextIndex < qualified.length &&
      qualified[nextIndex].normalizedValue === value
    ) {
      nextIndex += 1;
    }
    const strictlyWorse = qualifiedPeerCount - nextIndex;
    const tiedOthers = nextIndex - index - 1;
    midRankPositionByValue.set(value, strictlyWorse + tiedOthers / 2);
    index = nextIndex;
  }

  const ranks = new Map<Id, NormalizedRankingResult>();
  let priorValue: number | null = null;
  let rank = 0;
  for (const row of qualified) {
    if (priorValue == null || row.normalizedValue !== priorValue) {
      rank += 1;
      priorValue = row.normalizedValue;
    }
    ranks.set(row.id, {
      rank,
      percentile: round(
        qualifiedPeerCount === 1
          ? 50
          : ((midRankPositionByValue.get(row.normalizedValue) ?? 0) /
              (qualifiedPeerCount - 1)) *
              100,
        3,
      ),
      qualifiedPeerCount,
    });
  }

  return ranks;
}

export function calculateMetricRawValue(args: {
  metricKey: ContextualRankingMetricKey;
  rawValue?: number | null;
  numerator?: number | null;
  denominator?: number | null;
}): number | null {
  const rawValue = finiteNumber(args.rawValue);
  if (rawValue != null) return rawValue;

  const definition = getContextualRankingMetricDefinition(args.metricKey);
  const numerator = finiteNumber(args.numerator);
  const denominator = finiteNumber(args.denominator);
  if (!definition || numerator == null || denominator == null || denominator <= 0) {
    return null;
  }

  if (definition.isRateStat) {
    return round((numerator / denominator) * 3600);
  }

  return round(numerator / denominator);
}

export function normalizeMetricValue(args: {
  metricKey: ContextualRankingMetricKey;
  rawValue: number | null;
}): number | null {
  const rawValue = finiteNumber(args.rawValue);
  if (rawValue == null) return null;

  const definition = getContextualRankingMetricDefinition(args.metricKey);
  return definition?.higherIsBetter === false ? -rawValue : rawValue;
}

export function getRankingPeerGroupKey(args: {
  candidate: ContextualRankingCandidate;
  peerGroupType: ContextualRankingPeerGroupType;
}): string | null {
  if (args.peerGroupType === "all_skaters") return "all";
  if (args.peerGroupType === "position") {
    return args.candidate.positionGroup ?? null;
  }
  if (args.peerGroupType === "deployment") {
    return args.candidate.deploymentBucket ?? null;
  }
  if (args.peerGroupType === "team") {
    return args.candidate.teamId == null ? null : String(args.candidate.teamId);
  }
  return null;
}

function sampleMeetsMinimums(args: {
  candidate: ContextualRankingCandidate;
  minGp: number;
  minToiSeconds: number;
}): boolean {
  const gp = finiteNumber(args.candidate.gamesPlayed);
  const toi = finiteNumber(args.candidate.toiSeconds);
  return (
    (args.minGp === 0 || (gp != null && gp >= args.minGp)) &&
    (args.minToiSeconds === 0 || (toi != null && toi >= args.minToiSeconds))
  );
}

export function getSampleConfidence(args: {
  gamesPlayed?: number | null;
  toiSeconds?: number | null;
  minGp: number;
  minToiSeconds: number;
  minimumSampleMet: boolean;
}): RankingSampleConfidence {
  if (!args.minimumSampleMet) return "low";

  const gp = finiteNumber(args.gamesPlayed);
  const toi = finiteNumber(args.toiSeconds);
  const multiples = [
    ...(args.minGp > 0 ? [(gp ?? 0) / args.minGp] : []),
    ...(args.minToiSeconds > 0 ? [(toi ?? 0) / args.minToiSeconds] : []),
  ];
  if (multiples.length === 0) return "low";
  const sampleMultiple = Math.min(...multiples);

  if (sampleMultiple >= 2) return "high";
  if (sampleMultiple >= 1) return "medium";
  return "low";
}

function rankQualifiedRows(
  rows: Array<ContextualRankingRow & { normalizedValue: number }>,
  minimumPeerCount: number,
): ContextualRankingRow[] {
  const sorted = [...rows].sort((a, b) => {
    if (b.normalizedValue !== a.normalizedValue) {
      return b.normalizedValue - a.normalizedValue;
    }
    return a.entityId - b.entityId;
  });
  const qualifiedPeerCount = sorted.length;
  const ranks = rankNormalizedMetricValues(
    sorted.map((row) => ({
      id: row.entityId,
      normalizedValue: row.normalizedValue,
    })),
  );

  return sorted.map((row) => {
    const ranking = ranks.get(row.entityId);

    return {
      ...row,
      rawRank: ranking?.rank ?? null,
      percentile: ranking?.percentile ?? null,
      qualifiedPeerCount,
      warnings:
        qualifiedPeerCount < minimumPeerCount
          ? [...row.warnings, "small_peer_group"]
          : row.warnings,
    };
  });
}

export function buildContextualRankingRows(
  input: BuildContextualRankingRowsInput,
): ContextualRankingRow[] {
  const definition = getContextualRankingMetricDefinition(input.metricKey);
  const minGp =
    input.minGp ??
    (input.window != null ? Number(defaultMinGpForWindow(input.window)) : undefined) ??
    definition?.minimumGp ??
    0;
  const minToiSeconds =
    input.minToiSeconds ?? definition?.minimumToiSeconds ?? 0;
  const minimumPeerCount = input.minimumPeerCount ?? 3;

  const baseRows = input.candidates
    .filter((candidate) => candidate.metricKey === input.metricKey)
    .map((candidate): ContextualRankingRow | null => {
      const peerGroupKey = getRankingPeerGroupKey({
        candidate,
        peerGroupType: input.peerGroupType,
      });
      if (!peerGroupKey) return null;

      const calculatedRawValue = calculateMetricRawValue(candidate);
      const normalizedValue = normalizeMetricValue({
        metricKey: input.metricKey,
        rawValue: calculatedRawValue,
      });
      const minimumSampleMet = sampleMeetsMinimums({
        candidate,
        minGp,
        minToiSeconds,
      });
      const warnings: RankingPeerGroupWarning[] = [];
      if (!definition || definition.availabilityStatus !== "available") {
        warnings.push("metric_unavailable");
      }
      if (!minimumSampleMet) warnings.push("sample_below_minimum");

      return {
        ...candidate,
        peerGroupType: input.peerGroupType,
        peerGroupKey,
        calculatedRawValue,
        normalizedValue,
        rawRank: null,
        percentile: null,
        qualifiedPeerCount: 0,
        minimumSampleMet,
        sampleConfidence: getSampleConfidence({
          gamesPlayed: candidate.gamesPlayed,
          toiSeconds: candidate.toiSeconds,
          minGp,
          minToiSeconds,
          minimumSampleMet,
        }),
        warnings,
      };
    })
    .filter((row): row is ContextualRankingRow => row != null);

  const rowsByGroup = new Map<string, ContextualRankingRow[]>();
  for (const row of baseRows) {
    const groupRows = rowsByGroup.get(row.peerGroupKey) ?? [];
    groupRows.push(row);
    rowsByGroup.set(row.peerGroupKey, groupRows);
  }

  const rankedRows: ContextualRankingRow[] = [];
  for (const groupRows of rowsByGroup.values()) {
    const qualifiedRows = groupRows.filter(
      (
        row,
      ): row is ContextualRankingRow & { normalizedValue: number } =>
        row.minimumSampleMet &&
        row.normalizedValue != null &&
        definition?.availabilityStatus === "available",
    );

    const rankedByEntityId = new Map(
      rankQualifiedRows(qualifiedRows, minimumPeerCount).map((row) => [
        row.entityId,
        row,
      ]),
    );
    const qualifiedPeerCount = qualifiedRows.length;

    for (const row of groupRows) {
      const rankedRow = rankedByEntityId.get(row.entityId);
      if (rankedRow) {
        rankedRows.push(rankedRow);
        continue;
      }

      rankedRows.push({
        ...row,
        qualifiedPeerCount,
        warnings:
          qualifiedPeerCount === 0
            ? [...row.warnings, "empty_peer_group"]
            : qualifiedPeerCount < minimumPeerCount
              ? [...row.warnings, "small_peer_group"]
              : row.warnings,
      });
    }
  }

  return rankedRows.sort((a, b) => {
    if (a.rawRank != null && b.rawRank != null) return a.rawRank - b.rawRank;
    if (a.rawRank != null) return -1;
    if (b.rawRank != null) return 1;
    return a.entityId - b.entityId;
  });
}
