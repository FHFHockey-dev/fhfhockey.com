import type { RollingPlayerAlignedCountSupport } from "lib/rollingPlayerCountSupport";

export type GameRow = {
  id: number;
  date: string;
  homeTeamId: number;
  awayTeamId: number;
};

export type LineCombinationRow = {
  gameId: number;
  teamId: number;
  forwards: number[] | null;
  defensemen: number[] | null;
  goalies: number[] | null;
};

export type LineCombinationContext = {
  lineCombination: LineCombinationRow | null;
  sourceGameDate: string | null;
};

export type RollingRow = {
  aligned_count_support?: RollingPlayerAlignedCountSupport | null;
  game_id: number;
  season: number;
  player_id: number;
  strength_state: string;
  game_date: string;
  toi_seconds_avg_last5: number | null;
  toi_seconds_avg_all: number | null;
  /** Seconds behind the "all" window counts (shots_total_all, goals_total_all). */
  toi_seconds_total_all?: number | null;
  sog_per_60_last5: number | null;
  sog_per_60_all: number | null;
  sog_per_60_avg_last5: number | null;
  sog_per_60_avg_all: number | null;
  goals_total_last5: number | null;
  shots_total_last5: number | null;
  assists_total_last5: number | null;
  goals_total_all: number | null;
  shots_total_all: number | null;
  assists_total_all: number | null;
  ipp_all?: number | null;
  hits_per_60_last5: number | null;
  hits_per_60_all: number | null;
  blocks_per_60_last5: number | null;
  blocks_per_60_all: number | null;
  hits_per_60_avg_last5: number | null;
  hits_per_60_avg_all: number | null;
  blocks_per_60_avg_last5: number | null;
  blocks_per_60_avg_all: number | null;
  toi_seconds_total_last5?: number | null;
  hits_per_60_hits_3ya?: number | null;
  hits_per_60_toi_seconds_3ya?: number | null;
  blocks_per_60_blocks_3ya?: number | null;
  blocks_per_60_toi_seconds_3ya?: number | null;
  hits_per_60_hits_season?: number | null;
  hits_per_60_toi_seconds_season?: number | null;
  blocks_per_60_blocks_season?: number | null;
  blocks_per_60_toi_seconds_season?: number | null;
};

/** League all-situation totals by position group: this season to date and the two prior seasons pooled. */
export type LeaguePhysicalTotals = Record<"F" | "D", Record<"toDate" | "prior", {
  hits: number;
  blocks: number;
  toiSeconds: number;
}>>;

export type RosterEventRow = {
  event_id: number;
  team_id: number | null;
  player_id: number | null;
  event_type: string;
  confidence: number;
  payload: unknown;
  effective_from: string;
  effective_to: string | null;
};

export type GoalieGameHistoryRow = {
  shots_against: number | null;
  goals_allowed: number | null;
  saves: number | null;
  game_date?: string | null;
  goalie_id?: number | null;
  toi_seconds?: number | null;
  game_id?: number | null;
};

export type PlayerTeamPositionRow = {
  id: number;
  team_id: number | null;
  position: string | null;
};

export type WgoSkaterDeploymentProfile = {
  toiPerGameSec: number | null;
  esToiPerGameSec: number | null;
  ppToiPerGameSec: number | null;
};

export type SkaterShotQualityProfile = {
  sourceDate: string | null;
  nstShotsPer60: number | null;
  nstIxgPer60: number | null;
  nstRushAttemptsPer60: number | null;
  nstReboundsCreatedPer60: number | null;
};

export type SkaterOnIceContextProfile = {
  sourceDate: string | null;
  nstOiXgfPer60: number | null;
  nstOiXgaPer60: number | null;
  nstOiCfPct: number | null;
  possessionPctSafe: number | null;
};

export type SkaterTeamLevelContextAdjustment = {
  sampleWeight: number;
  shotRateMultiplier: number;
  goalRateMultiplier: number;
  assistRateMultiplier: number;
  paceEdge: number;
  opponentDefenseEdge: number;
};

export type OpponentGoalieContext = {
  source: "goalie_start_projections";
  weightedProjectedGsaaPer60: number | null;
  topStarterProbability: number;
  probabilityMass: number;
  isConfirmedStarter: boolean;
};

export type SkaterRestScheduleAdjustment = {
  sampleWeight: number;
  toiMultiplier: number;
  shotRateMultiplier: number;
  goalRateMultiplier: number;
  assistRateMultiplier: number;
  restDelta: number;
  teamRestDays: number | null;
  opponentRestDays: number | null;
};

export type SkaterSampleShrinkageAdjustment = {
  sampleWeight: number;
  isLowSample: boolean;
  usedCallupFallback: boolean;
  evidenceToiSeconds: number;
  evidenceShots: number;
};

export type SkaterPpOpportunityAllocation = {
  perPlayerPpToiSeconds: Map<number, number>;
  playersReweighted: number;
};

export type SkaterTeammateAssistCoupling = {
  assistRateEsMultiplier: number;
  assistRatePpMultiplier: number;
  dependencyScore: number;
};

export type SkaterRoleBoundedUsage = {
  toiEsSeconds: number;
  toiPpSeconds: number;
  sogPer60Es: number;
  sogPer60Pp: number;
  wasBounded: boolean;
};

export type ReconciledSkaterVector = {
  playerId: number;
  toiEsSeconds: number;
  toiPpSeconds: number;
  shotsEs: number;
  shotsPp: number;
};

export type ReconciliationDistributionValidation = {
  players: ReconciledSkaterVector[];
  wasAdjusted: boolean;
  topEsShareAfter: number;
  topPpShareAfter: number;
};

export type SkaterRoleScenario = {
  role: string;
  probability: number;
  source: "current_role" | "adjacent_role" | "depth_fallback";
};

export type SkaterScenarioStatLine = {
  role: string;
  probability: number;
  goalsEs: number;
  goalsPp: number;
  assistsEs: number;
  assistsPp: number;
};

export type SkaterScenarioHorizonBlendResult = {
  blended: {
    goalsEs: number;
    goalsPp: number;
    assistsEs: number;
    assistsPp: number;
  };
  scenarioLines: SkaterScenarioStatLine[];
  horizonScenarioSummaries: Array<{
    gameIndex: number;
    topRole: string;
    topProbability: number;
  }>;
};

export type SkaterScenarioMetadata = {
  modelVersion: string;
  scenarioCount: number;
  topScenarioDrivers: Array<{
    role: string;
    probability: number;
    source: SkaterRoleScenario["source"];
  }>;
};

export type SustainabilityTrendBandRow = {
  player_id: number;
  snapshot_date: string;
  metric_key: string;
  window_code: string;
  value: number | null;
  ci_lower: number | null;
  ci_upper: number | null;
  n_eff: number | null;
};

export type SkaterTrendAdjustment = {
  metricKey: string;
  windowCode: string;
  snapshotDate: string;
  ageDays: number;
  recencyClass: "fresh" | "soft_stale" | "hard_stale";
  effectState: "applied" | "neutralized_by_recency" | "within_band_neutral" | "inert_pending_fitted_regression";
  /** Version of the validated regression-toward-band fit (decision 26); absent while inert. */
  regressionFitVersion?: string;
  value: number;
  ciLower: number;
  ciUpper: number;
  nEff: number | null;
  confidence: number;
  signedDistance: number;
  shotRateMultiplier: number;
  goalRateMultiplier: number;
  assistRateMultiplier: number;
  uncertaintyVolatilityMultiplier: number;
};

export type TeamGoalieStarterContext = {
  startsByGoalie: Map<number, number>;
  lastPlayedDateByGoalie: Map<number, string>;
  totalGames: number;
  previousGameDate: string | null;
  previousGameStarterGoalieId: number | null;
};

export type StarterContextForTest = TeamGoalieStarterContext;

export type StarterScenario = {
  goalieId: number;
  probability: number;
  rawProbability: number;
  rank: number;
};

export type TeamDefensiveEnvironment = {
  avgShotsAgainstLast10: number | null;
  avgShotsAgainstLast5: number | null;
};

export type TeamOffenseEnvironment = {
  avgShotsForLast10: number | null;
  avgShotsForLast5: number | null;
  avgGoalsForLast10: number | null;
  avgGoalsForLast5: number | null;
};

export type TeamStrengthPrior = {
  source?: "nhl_xg_team_rolling_aggregates" | "nhl_team_data";
  sourceDate: string | null;
  xga: number | null;
  xgaPerGame: number | null;
  xgfPerGame: number | null;
  sourceModelVersion?: string | null;
  featureVersion?: number | null;
  windowGames?: number | null;
  /** How the `nhl_team_data` row was chosen among same-date rows (one per NST season). */
  rowSelection?: {
    method: "exact_nst_season" | "implied_gp_match" | "single_row";
    candidateRows: number;
    gamesPlayed: number | null;
    impliedGamesPlayed: number | null;
    nstSeason?: number;
    nstUpdatedAt?: string | null;
  };
};

export type TeamFiveOnFiveProfile = {
  sourceDate: string | null;
  gamesPlayed: number;
  savePct5v5: number | null;
  shootingPlusSavePct5v5: number | null;
};

export type TeamNstExpectedGoalsProfile = {
  source: "nst_team_all" | "nst_team_stats";
  sourceDate: string | null;
  gamesPlayed: number;
  xga: number | null;
  xgaPer60: number | null;
};

export type GoalieWorkloadContext = {
  startsLast7Days: number;
  startsLast14Days: number;
  daysSinceLastStart: number | null;
  isGoalieBackToBack: boolean;
};

export type GoalieRestSplitBucket = "0" | "1" | "2" | "3" | "4_plus";

export type GoalieRestSplitProfile = {
  sourceDate: string | null;
  savePctByBucket: Partial<Record<GoalieRestSplitBucket, number>>;
  gamesByBucket: Partial<Record<GoalieRestSplitBucket, number>>;
};

export type StarterScenarioProjection = {
  goalie_id: number;
  rank: number;
  starter_probability_raw: number;
  starter_probability_top2_normalized: number;
  proj_shots_against: number;
  proj_saves: number;
  proj_goals_allowed: number;
  proj_win_prob: number | null;
  proj_shutout_prob: number;
  modeled_save_pct: number;
  workload_save_pct_penalty: number;
  rest_split_save_pct_adjustment?: number;
};

export type ProjectionTotals = {
  toiEsSeconds: number;
  toiPpSeconds: number;
  shotsEs: number;
  shotsPp: number;
  goalsEs: number;
  goalsPp: number;
  assistsEs: number;
  assistsPp: number;
};

export type RunProjectionOptions = {
  /** Internal live-capture policy; historical reconstructions do not use mutable preseason imports. */
  seasonBootstrap?: boolean;
  decisionAsOf?: string;
  deadlineMs?: number;
  boardLease?: { owner: string; version: number };
  /** Private local attempt identity; requires captured, explicitly scoped one-game issuance. */
  localAttempt?: { operationId: string; expectedRevisionId: string | null; leaseMs: number };
  /** Local calendar intent must match captured context before and after calculation. */
  issuedContextGuard?: (contexts: import("../issuedContext").ForgeIssuedContextV1[]) => void;
  horizonGames?: number;
  gameIds?: number[];
  /** Publication holds (lib/projections/publicationHolds): the run keeps its rows but finalizes `failed` with
   * `metrics.publication = { status: "degraded" }`, so no reader promotes it. */
  publicationHolds?: readonly string[];
  /** Local execution pins are checked before reservation, snapshot storage and issuance. */
  executionGuard?: {
    codeVersion: string;
    verify: (checkpoint: { phase: "before_run" | "reserved" | "before_snapshot" | "before_publish";
      runId?: string; inputSnapshotId?: string }) => void;
  };
};

export type RunProjectionResult = {
  inputSnapshotId?: string;
  publishedGames?: number;
  runId: string;
  gamesProcessed: number;
  playerRowsUpserted: number;
  teamRowsUpserted: number;
  goalieRowsUpserted: number;
  timedOut: boolean;
  /** Set when the run finished under publication holds: rows kept, edition held (status `failed`). */
  publication?: import("../publicationHolds").ForgePublicationRecord;
  /**
   * Set for resumable runs. Counts cover the whole run. With `timedOut`, the
   * run stays `running` and the next call for the date projects the pending games.
   */
  resume?: {
    resumed: boolean;
    invocations: number;
    completedGames: number;
    totalGames: number;
    pendingGames: number;
  };
};

export type ForgeTeamGameStrengthRow = {
  game_date: string | null;
  toi_es_seconds: number | null;
  toi_pp_seconds: number | null;
  shots_es: number | null;
  shots_pp: number | null;
};

export type PbpGameIdRow = {
  id: number | null;
};

export type LineCombinationWithGameDateRow = {
  gameId: number;
  teamId?: number;
  forwards?: number[] | null;
  defensemen?: number[] | null;
  goalies?: number[] | null;
  games?: {
    date?: string | null;
  } | null;
};

export type RollingSkaterMetricRow = {
  player_id: number | null;
  game_date: string | null;
  toi_seconds_avg_last5: number | null;
  toi_seconds_avg_all: number | null;
};

export type RosterPlayerIdRow = {
  playerId: number | null;
};
