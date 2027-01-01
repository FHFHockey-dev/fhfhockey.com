import type { PlayerMatrixMetricCell, PlayerMatrixRankScope, PlayerMatrixRequest, PlayerMatrixRow } from "lib/rankings/playerMatrix";

type Mode = "overall" | "deployment";
type View = "matrix" | "snapshot" | "comparison";
type RankedValue = PlayerMatrixRow["sort"] | PlayerMatrixMetricCell;
export type SkaterRankContext = Pick<PlayerMatrixRequest, "strength" | "deployment"> &
  Partial<Pick<PlayerMatrixRequest, "position" | "teamId">> & { team?: string };

type Pool = { against: string; table?: string; card?: string; gameBased?: boolean };
type Evidence = { pool: Pool | null; rating?: string; withoutSpot?: boolean };

const leagueSpot = "Each skater is ranked against all skaters in the league in the same spot in their last game, such as first line or second pair";
const teamSpot = "Each skater is ranked against his teammates in the same spot in their last game, such as first line or second pair";
const unavailable = "Ranking group unavailable";
const mixed = {
  matrix: "Each skater is ranked against his own group; it can differ by column",
  snapshot: "Ranked with his own group; it can differ by column",
  comparison: "Ranking groups can differ by skater or column",
};
const ratingNames: Readonly<Record<string, string>> = { offense_rating: "Off", defense_rating: "Def", mcm_score: "MCM" };
const ordinal = ["first", "second", "third", "fourth"];

function specialTeamsFilter(context?: SkaterRankContext) {
  return context?.strength === "pp" || context?.strength === "pk" ||
    context?.deployment.startsWith("PP") || context?.deployment.startsWith("PK");
}

function teamMatches(row: PlayerMatrixRow, context?: SkaterRankContext): boolean | null {
  // Matrix has a resolved ID. The skater panels can also receive the URL's team token.
  if (context?.teamId != null) return row.team.id === context.teamId;
  const token = context?.team?.trim().toLowerCase();
  if (!token) return null;
  if (/^\d+$/.test(token)) return row.team.id === Number(token);
  return [row.team.abbreviation, row.team.name].some(name => name?.trim().toLowerCase() === token);
}

function spotName(row: PlayerMatrixRow, key: string) {
  if (/^L[1-4]$/.test(key) && row.entity.positionGroup !== "defense" && key === row.deployment.ev)
    return ordinal[Number(key[1]) - 1] + " line";
  if (/^P[1-3]$/.test(key) && row.entity.positionGroup !== "forward" && key === row.deployment.ev)
    return ordinal[Number(key[1]) - 1] + " pair";
  return null;
}

function teamPool(row: PlayerMatrixRow, context: SkaterRankContext | undefined, currentPool: boolean): Pool | null {
  const position = context?.position === "F" ? "forwards" : context?.position === "D" ? "defensemen" : null;
  // Overall statistic scopes clear the deployment filter. The raw rank and
  // composite ranks use the current request, including any line or unit.
  const key = currentPool ? context?.deployment : null;
  if (key && key !== "all") {
    const spot = spotName(row, key);
    if (spot) return { against: "his team's " + spot, gameBased: true };
    const unit = key === row.deployment.pp ? "power-play unit" : key === row.deployment.pk ? "penalty-kill group" : null;
    if (!unit) return null;
    const group = "his team's " + ordinal[Number(key.slice(-1)) - 1] + " " + unit;
    return { against: position ? position + " in " + group : group, gameBased: true };
  }
  return { against: position ? "his team's " + position : "his teammates" };
}

function poolFor(row: PlayerMatrixRow, key: string | null | undefined, context: SkaterRankContext | undefined, currentPool: boolean): Pool | null {
  if (!key) return null;
  const onTeam = teamMatches(row, context);
  if (onTeam === false) return null;
  const position = context?.position === "F" ? "forward" : context?.position === "D" ? "defense" : null;
  if (onTeam && position && row.entity.positionGroup !== position) return null;
  if (key === "all" || key === "all_skaters") return { against: "all skaters" };
  if (key === "F" || key === "forward") return { against: onTeam ? "his team's forwards" : "forwards" };
  if (key === "D" || key === "defense") return { against: onTeam ? "his team's defensemen" : "defensemen" };
  if (row.team.id != null && key === String(row.team.id)) return teamPool(row, context, currentPool);
  const spot = spotName(row, key);
  if (spot) {
    const special = specialTeamsFilter(context);
    const table = onTeam ? teamSpot : leagueSpot;
    const card = onTeam ? "Ranked with his team's " + spot + " of the last game" : "Ranked league-wide with " + spot + "s of the last game";
    const group = onTeam ? "his team's " + spot : spot + "s across the league";
    if (special) {
      const kind = key.startsWith("L") ? "line" : "pair";
      return { against: group, gameBased: true,
        table: onTeam ? "Each skater is ranked against the same even-strength line or pair on his team as in his last game" :
          "Each skater is ranked against the same even-strength line or pair as in his last game",
        card: onTeam ? "Ranked with his team's even-strength " + spot + " of the last game" : "Ranked with the even-strength " + kind + " of his last game" };
    }
    return { against: group, table, card, gameBased: true };
  }
  const unit = /^PP[1-3]$/.test(key) && key === row.deployment.pp ? "power-play unit" :
    /^PK[12]$/.test(key) && key === row.deployment.pk ? "penalty-kill group" : null;
  if (!unit) return null;
  const group = onTeam ? "his team's " + ordinal[Number(key.slice(-1)) - 1] + " " + unit : "his " + unit;
  const filtered = onTeam && position ? (position === "forward" ? "forwards" : "defensemen") + " in " + group : group;
  return { against: filtered, gameBased: true };
}

function ratingKey(row: PlayerMatrixRow, context?: SkaterRankContext) {
  // The score's publication group is separate from its rank. The latter is
  // calculated over the current Matrix cohort before search and pagination.
  if (!context || !("teamId" in context || "team" in context)) return row.peerGroup?.key;
  if (context.teamId != null || context.team?.trim()) return row.team.id == null ? null : String(row.team.id);
  if (context.deployment !== "all") return context.deployment;
  return context.position === "F" || context.position === "D" ? context.position : "all";
}

type SnapshotRank = PlayerMatrixRankScope & {
  rank: number;
  percentile: number;
  peerGroupKey: string;
};

type SnapshotCohort = {
  percentile: number;
  qualifiedPeerCount: number;
  against: string;
};

function completeSnapshotRank(scope: PlayerMatrixRankScope | null | undefined): scope is SnapshotRank {
  return scope != null && scope.rank != null && Number.isInteger(scope.rank) &&
    scope.rank > 0 && Number.isInteger(scope.qualifiedPeerCount) &&
    scope.qualifiedPeerCount >= scope.rank && scope.percentile != null &&
    Number.isFinite(scope.percentile) && scope.percentile >= 0 &&
    scope.percentile <= 100 && !!scope.peerGroupKey?.trim();
}

// A Snapshot's selected percentile must be from that scope. The Matrix can
// return current-cohort ranks, including separate composite-score midranks;
// those are useful context, not a substitute for a missing selected scope.
export function snapshotMetricRanks(
  row: PlayerMatrixRow, cell: PlayerMatrixMetricCell, mode: Mode, context?: SkaterRankContext,
): { scope: SnapshotRank | null; cohort: SnapshotCohort | null } {
  if (cell.availabilityState !== "available" || cell.availabilityReason) {
    return { scope: null, cohort: null };
  }
  const sortDate = row.metrics[row.sort.metricKey]?.snapshotDate;
  const sameEdition = !!sortDate && cell.snapshotDate === sortDate;
  const cohortRank = !!ratingNames[cell.metricKey] || cell.metricKey === "results_luck_index";
  const rawScope = {
    rank: cell.rank, percentile: cell.percentile, qualifiedPeerCount: cell.qualifiedPeerCount,
    peerGroupKey: cohortRank ? ratingKey(row, context) ?? null : row.peerGroup?.key ?? null,
  };
  const rawPool = completeSnapshotRank(rawScope) && poolFor(row, rawScope.peerGroupKey, context, true);
  const cohort = rawPool && (!rawPool.gameBased || sameEdition)
    ? { percentile: rawScope.percentile!, qualifiedPeerCount: rawScope.qualifiedPeerCount, against: rawPool.against }
    : null;

  // Composite midranks are computed in the current requested cohort (the
  // producer leaves rankScopes empty). Without a line or unit filter that
  // cohort is the requested Overall group, not an alternative scope.
  if (cohortRank && mode === "overall" && context?.deployment === "all" &&
      rawPool && !rawPool.gameBased && completeSnapshotRank(rawScope)) {
    return { scope: rawScope, cohort };
  }

  const selected = cell.rankScopes?.[mode];
  if (!completeSnapshotRank(selected)) return { scope: null, cohort };
  const pool = poolFor(row, selected.peerGroupKey, context, false);
  // The producer can copy the current row into a missing Overall scope.
  // An identical narrower group and values cannot prove that it was the
  // requested broader pool. Keep A1's actual-group rule for distinct scopes.
  const key = selected.peerGroupKey;
  const onTeam = teamMatches(row, context);
  const overallMatches = onTeam === true ? key === String(row.team.id)
    : context?.position === "F" ? key === "F" || key === "forward"
    : context?.position === "D" ? key === "D" || key === "defense"
    : context?.position === "all" ? key === "all" || key === "all_skaters"
    : true;
  const sameRaw = key === row.peerGroup?.key && selected.rank === cell.rank &&
    selected.percentile === cell.percentile && selected.qualifiedPeerCount === cell.qualifiedPeerCount;
  const ambiguousOverallScope = mode === "overall" && !cohortRank && sameRaw &&
    (!overallMatches || (context && context.deployment !== "all" &&
      row.team.id != null && key === String(row.team.id)));
  const selectedPool = pool && (mode === "deployment"
    ? pool.gameBased && sameEdition
    : !pool.gameBased && !ambiguousOverallScope);
  return { scope: selectedPool ? selected : null, cohort };
}

function readValue(row: PlayerMatrixRow, value: RankedValue, mode: Mode | undefined, context?: SkaterRankContext): Evidence[] {
  const rating = ratingNames[value.metricKey];
  const cohortRank = !!rating || value.metricKey === "results_luck_index";
  const scope = mode ? value.rankScopes?.[mode] : null;
  // The builder can copy the current row into a missing Overall scope. A team
  // ID alone cannot distinguish the full team pool from the selected line.
  const rawCount = "qualifiedPeerCount" in value ? value.qualifiedPeerCount : row.metrics[value.metricKey]?.qualifiedPeerCount;
  const ambiguousTeamScope = mode === "overall" && !cohortRank && context && context.deployment !== "all" &&
    row.team.id != null && scope?.peerGroupKey === String(row.team.id) && row.peerGroup?.key === scope.peerGroupKey &&
    scope.rank === value.rank && scope.percentile === value.percentile && (rawCount == null || scope.qualifiedPeerCount === rawCount);
  const sortDate = row.metrics[row.sort.metricKey]?.snapshotDate;
  const otherDate = "snapshotDate" in value && value.metricKey !== row.sort.metricKey && (!sortDate || value.snapshotDate !== sortDate);
  const evidence: Evidence[] = [];
  // The two displayed fields can fall back independently. Comparison always
  // uses the raw fields. Equal numbers cannot establish equal groups.
  for (const field of ["rank", "percentile"] as const) {
    const scoped = scope?.[field] != null;
    if (!scoped && value[field] == null) continue;
    const key = scoped ? scope?.peerGroupKey : cohortRank ? ratingKey(row, context) : row.peerGroup?.key;
    const pool = poolFor(row, key, context, !scoped || cohortRank);
    const withoutSpot = mode === "deployment" && !cohortRank && !scoped && !row.deployment.ev &&
      !specialTeamsFilter(context) && !otherDate && !!pool && !pool.gameBased;
    const uncertain = (scoped && ambiguousTeamScope) || (otherDate && pool?.gameBased);
    evidence.push({ pool: uncertain ? null : pool, rating, withoutSpot });
  }
  return evidence;
}

// A present cell without any rank or percentile is not a ranked value
// with an unknown group, regardless of its availability/reason metadata.
// Missing cells or actual partial ranks stay on the conservative path.
function explicitlyEmpty(cell: PlayerMatrixMetricCell | undefined) {
  return cell != null &&
    cell.rank == null && cell.percentile == null &&
    cell.rankScopes?.overall?.rank == null && cell.rankScopes?.overall?.percentile == null &&
    cell.rankScopes?.deployment?.rank == null && cell.rankScopes?.deployment?.percentile == null;
}

function rowEvidence(row: PlayerMatrixRow, mode: Mode, keys: readonly string[], includeSort: boolean, context?: SkaterRankContext) {
  const evidence = includeSort ? readValue(row, row.sort, mode, context) : [];
  for (const key of keys) {
    const cell = row.metrics[key];
    if (cell?.availabilityState === "available" && !cell.availabilityReason) evidence.push(...readValue(row, cell, mode, context));
  }
  if (evidence.length) return evidence;
  // The sort rank itself is displayed, even when its metric column is hidden.
  const displayed = includeSort ? [...new Set([...keys, row.sort.metricKey])] : keys;
  return displayed.length > 0 && displayed.every(key => explicitlyEmpty(row.metrics[key]))
    ? [] : [{pool: null}];
}

function sentence(pool: Pool, view: View) {
  return view === "snapshot" ? pool.card ?? "Ranked with " + pool.against : pool.table ?? "Each skater is ranked against " + pool.against;
}

function joinNames(names: string[]) {
  return names.length < 2 ? names[0] : names.slice(0,-1).join(", ") + " and " + names[names.length-1];
}

function exceptionGroup(group: string, mode?: Mode) {
  if (mode === "deployment" && (group === "forwards" || group === "defensemen" || group === "his teammates")) {
    return "all " + group;
  }
  return group;
}

function describe(evidence: Evidence[], view: View, mode?: Mode, context?: SkaterRankContext) {
  const stats = new Set<string>(), statPools = new Set<string>(), fallbacks = new Set<string>();
  const ratings = new Map<string, Set<string>>();
  let unknown = false;
  for (const {pool, rating, withoutSpot} of evidence) {
    if (!pool) { unknown = true; continue; }
    if (rating && view !== "comparison") {
      const groups = ratings.get(rating) ?? new Set<string>();
      groups.add(pool.against);
      ratings.set(rating, groups);
    } else if (withoutSpot) {
      fallbacks.add(pool.against);
    } else {
      stats.add(sentence(pool, view));
      statPools.add(pool.against);
    }
  }
  const mixedStats = stats.size > 1 || fallbacks.size > 1;
  const clauses = mixedStats ? [mixed[view]] : [...stats];
  const fallback = fallbacks.size === 1 ? [...fallbacks][0] : undefined;
  const filteredSpot = mode === "deployment" && /^(?:L[1-4]|P[1-3])$/.test(context?.deployment ?? "") && !fallback;
  const ratingGroups = new Map<string, string[]>();
  for (const name of Object.values(ratingNames)) {
    const groups = ratings.get(name);
    if (!groups) continue;
    if (groups.size !== 1) return mixed[view] + ".";
    const [group] = groups;
    if ((mode === "overall" || filteredSpot) && statPools.size === 1 && statPools.has(group)) continue;
    ratingGroups.set(group, [...(ratingGroups.get(group) ?? []), name]);
  }
  const exceptions: string[] = [];
  if (fallback && view === "snapshot") {
    const shared = ratingGroups.get(fallback);
    const basis = shared ? " for " + joinNames(["stats", ...shared]) : "";
    exceptions.push("No last-game spot. Ranked with " + exceptionGroup(fallback, mode) + basis);
    ratingGroups.delete(fallback);
  }
  for (const [group, names] of ratingGroups) {
    const shared = view === "matrix" && group === fallback;
    const subjects = shared ? [...names, "skaters without a spot"] : names;
    const against = exceptionGroup(group, mode);
    exceptions.push(joinNames(subjects) + (subjects.length === 1 ? " is" : " are") + " ranked against " + against);
  }
  if (fallback && view === "matrix" && !ratingGroups.has(fallback)) {
    exceptions.push("Skaters without a spot are ranked against " + exceptionGroup(fallback, mode));
  }
  const label = [...clauses, ...exceptions].join(". ");
  if (!label) return unavailable + ".";
  const qualification = unknown && !mixedStats ? "; for some values the group isn't known" : "";
  return label + qualification + ".";
}

export function matrixRankBasis(rows: PlayerMatrixRow[], mode: Mode, visibleMetrics: readonly string[], context?: SkaterRankContext) {
  const evidence = rows.flatMap(row => rowEvidence(row, mode, visibleMetrics, true, context));
  return rows.length > 0 && !evidence.length ? "No ranked values to show." : describe(evidence, "matrix", mode, context);
}

export function snapshotRankBasis(row: PlayerMatrixRow, mode: Mode, context?: SkaterRankContext) {
  const evidence: Evidence[] = [];
  for (const cell of Object.values(row.metrics)) {
    if (cell.availabilityState !== "available" || cell.availabilityReason) continue;
    const { scope, cohort } = snapshotMetricRanks(row, cell, mode, context);
    if (scope) {
      evidence.push(...readValue(row, { ...cell, rank: null, percentile: null,
        rankScopes: { overall: null, deployment: null, [mode]: scope } }, mode, context));
    } else if (cohort) {
      // The card labels this fallback separately as a current-cohort percentile.
      evidence.push(...readValue(row, { ...cell, rankScopes: undefined }, mode, context));
    } else if (cell.rank != null || cell.percentile != null ||
      cell.rankScopes?.[mode]?.rank != null || cell.rankScopes?.[mode]?.percentile != null) {
      evidence.push({ pool: null });
    }
  }
  return describe(evidence.length ? evidence : [{ pool: null }], "snapshot", mode, context);
}

export function comparisonRankBasis(rows: (PlayerMatrixRow | null)[], metric: string, context?: SkaterRankContext) {
  const evidence = rows.flatMap(row => {
    const cell = row?.metrics[metric];
    const values = row && cell ? readValue(row, cell, undefined, context) : [];
    return values.length ? values : explicitlyEmpty(cell) ? [] : [{pool: null}];
  });
  return rows.length > 0 && !evidence.length ? "No ranked values to show." : describe(evidence, "comparison");
}
