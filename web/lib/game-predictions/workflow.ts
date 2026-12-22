import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { BinaryLogisticModel } from "lib/xg/binaryLogistic";
import type { Database, Json } from "lib/supabase/database-generated.types";
import {
  BASELINE_MODEL_NAME,
  BASELINE_MODEL_VERSION,
  BASELINE_FEATURE_KEYS,
  buildGamePredictionHistoryInsert,
  buildGamePredictionOutputUpsert,
  predictGameWithBaselineModel,
  trainGamePredictionBaselineModel,
  type GamePredictionBaselineExample,
} from "./baselineModel";
import {
  buildFeatureSnapshotInsert,
  buildGamePredictionFeatureSnapshotPayload,
  fetchGamePredictionFeatureInputs,
  forgeProjectionAdmissible,
  persistGamePredictionFeatureSnapshot,
  type GameRow,
} from "./featureBuilder";
import { GAME_PREDICTION_FEATURE_SET_VERSION } from "./featureSources";
import { classifyExternalInputProof, type ClassifiedRunProof } from "lib/projections/externalInputProof";
import {
  attachOutcomesToPredictions,
  buildMetricInserts,
  fetchCompletedGameOutcomes,
  persistMetricInserts,
  type GamePredictionHistoryRow,
} from "./evaluation";
import { upsertGamePredictionSourceProvenanceRows } from "lib/predictions/sourceProvenance";
import { normalizeDependencyError } from "lib/cron/normalizeDependencyError";

export const PREGAME_PREDICTION_REFRESH_POLICY = {
  windowsBeforeStartHours: [24, 6, 1],
  allowMultipleSameDayRefreshes: true,
  route: "/api/v1/game-predictions/generate",
  scoringRoute: "/api/v1/game-predictions/score",
} as const;

export const REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS = [
  "season_phase",
  "goalie_confirmation_state",
  "has_stale_source",
  "market_edge_bucket",
] as const;

export const INITIAL_BASELINE_MODEL: BinaryLogisticModel = {
  featureCount: BASELINE_FEATURE_KEYS.length,
  weights: [
    0.018,
    0.008,
    0.02,
    0.008,
    0.35,
    0.18,
    0.08,
    0.06,
    0.18,
    0.12,
    0,
    0.2,
    0.08,
    0.04,
    0.04,
    0.02,
    0,
    ...Array(Math.max(0, BASELINE_FEATURE_KEYS.length - 17)).fill(0),
  ],
  bias: 0,
};

export type GeneratePregamePredictionResult = {
  gameId: number;
  featureSnapshotId: string | null;
  predictionId: string | null;
  homeWinProbability: number | null;
  awayWinProbability: number | null;
  skippedReason: string | null;
  dryRun: boolean;
};

export type GeneratePredictionWindowResult = {
  fromDate: string;
  toDate: string;
  sourceAsOfDate: string;
  requestedGames: number;
  processedGames: number;
  skippedGames: number;
  stoppedForDeadline: boolean;
  dryRun: boolean;
  results: GeneratePregamePredictionResult[];
};

export const PREDICTION_CUTOFF_SKIP_REASON = "prediction_cutoff_at_or_after_puck_drop";
export const NO_PRODUCTION_MODEL_VERSION_SKIP_REASON = "no_production_model_version";

export class NoProductionModelVersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoProductionModelVersionError";
  }
}

export type PredictionWindowOutcome = {
  status:
    | "failed"
    | "dry_run"
    | "persisted"
    | "no_production_model"
    | "no_games"
    | "nothing_persisted";
  persistedPredictions: number;
  skippedGames: number;
  noProductionModelGames: number;
  failedGames: number;
};

function isFailedGame(row: GeneratePregamePredictionResult): boolean {
  return (
    row.skippedReason != null &&
    row.skippedReason !== PREDICTION_CUTOFF_SKIP_REASON &&
    row.skippedReason !== NO_PRODUCTION_MODEL_VERSION_SKIP_REASON
  );
}

export function firstFailedGame(
  result: GeneratePredictionWindowResult,
): { gameId: number; reason: string } | null {
  const row = result.results.find(isFailedGame);
  return row?.skippedReason ? { gameId: row.gameId, reason: row.skippedReason } : null;
}

/** Database errors arrive as plain objects, so read the message from either kind. */
function gameErrorReason(error: unknown): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && message.trim()
    ? normalizeDependencyError(error).message
    : "prediction_generation_failed";
}

/**
 * Separates expected skips (a game past its cutoff, or no production model to
 * serve) from per-game errors, so callers can report what was really written.
 */
export function summarizePredictionWindowOutcome(
  result: GeneratePredictionWindowResult,
): PredictionWindowOutcome {
  const countResults = (predicate: (row: GeneratePregamePredictionResult) => boolean) =>
    result.results.filter(predicate).length;
  const persistedPredictions = countResults((row) => row.predictionId != null);
  const noProductionModelGames = countResults(
    (row) => row.skippedReason === NO_PRODUCTION_MODEL_VERSION_SKIP_REASON,
  );
  const failedGames = countResults(isFailedGame);

  const status: PredictionWindowOutcome["status"] =
    failedGames > 0
      ? "failed"
      : result.dryRun
        ? "dry_run"
        : persistedPredictions > 0
          ? "persisted"
          : noProductionModelGames > 0
            ? "no_production_model"
            : result.requestedGames === 0
              ? "no_games"
              : "nothing_persisted";

  return {
    status,
    persistedPredictions,
    skippedGames: result.skippedGames,
    noProductionModelGames,
    failedGames,
  };
}

export type BackfillFeatureSnapshotResult = {
  gameId: number;
  gameDate: string;
  predictionCutoffAt: string;
  sourceAsOfDate: string;
  featureSnapshotId: string | null;
  warningCount: number;
  missingFeatureCount: number;
  marketOddsAvailable: boolean;
  skippedReason: string | null;
  dryRun: boolean;
};

export type BackfillFeatureSnapshotWindowResult = {
  fromDate: string;
  toDate: string;
  requestedGames: number;
  processedGames: number;
  skippedGames: number;
  failedGames: number;
  stoppedForDeadline: boolean;
  dryRun: boolean;
  results: BackfillFeatureSnapshotResult[];
};

export type PromotionMetricSummary = {
  logLoss: number | null;
  brierScore: number | null;
  calibrationMaxGap: number | null;
  evaluatedGames: number;
};

export type PromotionDecision = {
  promote: boolean;
  reasons: string[];
};

export type PredictionHealthCheck = {
  status: "pass" | "warn";
  code: string;
  message: string;
};

type GamePredictionModelVersionRow =
  Database["public"]["Tables"]["game_prediction_model_versions"]["Row"];

type GamePredictionModelMetricRow =
  Database["public"]["Tables"]["game_prediction_model_metrics"]["Row"];

type PromotionGateModelVersionRow = Pick<
  GamePredictionModelVersionRow,
  | "feature_set_version"
  | "metadata"
  | "model_name"
  | "model_version"
  | "source_audit_metadata"
  | "status"
  | "validation_end_date"
  | "validation_metrics"
  | "validation_start_date"
>;

type PromotionOverallMetricRow = Pick<
  GamePredictionModelMetricRow,
  | "accuracy"
  | "brier_score"
  | "evaluated_games"
  | "evaluation_end_date"
  | "evaluation_start_date"
  | "log_loss"
  | "segment_key"
  | "segment_value"
>;

export type PromoteGamePredictionModelVersionResult = {
  promoted: boolean;
  reasons: string[];
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  promotedAt: string | null;
  retiredProductionRows: number;
};

export type PreviewGamePredictionModelVersionPromotionResult = {
  wouldPromote: boolean;
  reasons: string[];
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  persistedEvidenceChecked: boolean;
};

export function parseGamePredictionPromotionReceipt(receipts: unknown): number {
  if (!Array.isArray(receipts) || receipts.length !== 1) {
    throw new Error(
      "Atomic game-prediction promotion returned an invalid receipt count.",
    );
  }
  const receipt = asRecord(receipts[0]);
  const retiredProductionRows = receipt.retired_production_rows;
  if (
    receipt.promoted !== true ||
    typeof retiredProductionRows !== "number" ||
    !Number.isFinite(retiredProductionRows) ||
    !Number.isInteger(retiredProductionRows) ||
    retiredProductionRows < 0
  ) {
    throw new Error(
      "Atomic game-prediction promotion returned an invalid receipt.",
    );
  }
  return retiredProductionRows;
}

type PromotionGateEvidence = {
  modelVersion: PromotionGateModelVersionRow | null;
  persistedOverallMetric: PromotionOverallMetricRow | null;
  persistedMonitoredSegmentKeys: string[];
  decision: PromotionDecision;
};

type ServingModelVersionPersistenceAction =
  | "bootstrap_current_compiled_baseline"
  | "use_existing_production";

export function canBootstrapCurrentCompiledBaseline(args: {
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
}): boolean {
  return (
    args.modelName === BASELINE_MODEL_NAME &&
    args.modelVersion === BASELINE_MODEL_VERSION &&
    args.featureSetVersion === GAME_PREDICTION_FEATURE_SET_VERSION
  );
}

export async function ensureGamePredictionModelVersion(args: {
  client: SupabaseClient<Database>;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  algorithm: string;
  status?: "candidate" | "production" | "retired" | "rejected";
  trainingRunId?: string | null;
  validationMetrics?: Json;
}): Promise<void> {
  const { error } = await args.client.from("game_prediction_model_versions").upsert(
    {
      model_name: args.modelName,
      model_version: args.modelVersion,
      feature_set_version: args.featureSetVersion,
      algorithm: args.algorithm,
      status: args.status ?? "candidate",
      training_run_id: args.trainingRunId ?? null,
      validation_metrics: args.validationMetrics ?? {},
      git_sha: process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GIT_SHA ?? null,
      updated_at: new Date().toISOString(),
    },
    {
      onConflict: "model_name,model_version,feature_set_version",
    }
  );
  if (error) throw error;
}

export async function ensureGamePredictionModelVersionForScoring(args: {
  client: SupabaseClient<Database>;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
}): Promise<"existing" | "created_candidate"> {
  const { data, error } = await args.client
    .from("game_prediction_model_versions")
    .select("status")
    .eq("model_name", args.modelName)
    .eq("model_version", args.modelVersion)
    .eq("feature_set_version", args.featureSetVersion)
    .maybeSingle();
  if (error) throw error;
  if (data) return "existing";

  await ensureGamePredictionModelVersion({
    ...args,
    algorithm: "regularized_logistic_baseline",
    status: "candidate",
  });
  return "created_candidate";
}

export function servingModelVersionPersistenceAction(args: {
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  existingStatus?: string | null;
  allowBaselineBootstrap?: boolean;
}): ServingModelVersionPersistenceAction {
  if (args.allowBaselineBootstrap && canBootstrapCurrentCompiledBaseline(args)) {
    return "bootstrap_current_compiled_baseline";
  }

  if (args.existingStatus === "production") {
    return "use_existing_production";
  }

  throw new NoProductionModelVersionError(
    [
      "Refusing to persist serving game prediction for non-production model version",
      `${args.modelName}/${args.modelVersion}/${args.featureSetVersion}.`,
      "Promote the model version before serving predictions.",
    ].join(" "),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function toFiniteNumber(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : [];
}

function evaluatedGamesForModelVersion(
  row: Pick<GamePredictionModelVersionRow, "metadata" | "validation_metrics">,
): number {
  const validationMetrics = asRecord(row.validation_metrics);
  const validationSummary = asRecord(validationMetrics.summary);
  const metadata = asRecord(row.metadata);
  const validationWindow = asRecord(metadata.validation_window);
  return (
    toFiniteNumber(validationSummary.evaluatedGames) ??
    toFiniteNumber(validationWindow.evaluated_games) ??
    0
  );
}

function hasPromotionMetricEvidence(value: unknown): boolean {
  const metric = asRecord(value);
  return (
    toFiniteNumber(metric.logLoss) != null &&
    toFiniteNumber(metric.brierScore) != null &&
    toFiniteNumber(metric.evaluatedGames) != null
  );
}

function promotionEvidenceMetadataGateReasons(args: {
  metadata: Record<string, unknown>;
  validationStartDate: string | null;
  validationEndDate: string | null;
  evaluatedGames: number;
}): string[] {
  const reasons: string[] = [];
  const validationWindow = asRecord(args.metadata.validation_window);
  const promotionEvidence = asRecord(args.metadata.promotion_evidence);

  if (
    validationWindow.start_date !== args.validationStartDate ||
    validationWindow.end_date !== args.validationEndDate ||
    toFiniteNumber(validationWindow.evaluated_games) !== args.evaluatedGames
  ) {
    reasons.push(
      "Promotion evidence metadata must include a validation window matching the model version.",
    );
  }

  if (Object.keys(promotionEvidence).length === 0) {
    reasons.push("Promotion evidence metadata is required before promotion.");
  } else {
    if (
      !hasPromotionMetricEvidence(promotionEvidence.current) ||
      !hasPromotionMetricEvidence(promotionEvidence.candidate)
    ) {
      reasons.push(
        "Promotion evidence metadata must include current and candidate probability metrics.",
      );
    }
    if (
      !isRecord(promotionEvidence.simpleBaselineFloor) &&
      !isRecord(args.metadata.baseline_floor)
    ) {
      reasons.push(
        "Promotion evidence metadata must include strongest simple-baseline comparison metadata.",
      );
    }
  }

  if (!Array.isArray(args.metadata.excluded_feature_keys)) {
    reasons.push(
      "Promotion evidence metadata must include excluded feature keys.",
    );
  }

  return reasons;
}

function hasCompleteTrustedMarketSnapshotSourceCoverage(
  sourceAudit: Record<string, unknown>,
): boolean {
  const readiness = asRecord(sourceAudit.market_source_readiness);
  const requiredGames = toFiniteNumber(readiness.requiredGames);
  const trustedSnapshotSourceGames = toFiniteNumber(
    readiness.trustedSnapshotSourceGames,
  );
  const trustedSnapshotSourceCoveragePct = toFiniteNumber(
    readiness.trustedSnapshotSourceCoveragePct,
  );
  const acceptedSourceNames = stringArray(readiness.acceptedSourceNames);
  const trustedSnapshotSourceNames = stringArray(
    readiness.trustedSnapshotSourceNames,
  );
  const hasTrustedAcceptedSourceNames =
    trustedSnapshotSourceNames.length > 0 &&
    trustedSnapshotSourceNames.every((sourceName) =>
      acceptedSourceNames.includes(sourceName),
    );

  return (
    requiredGames != null &&
    requiredGames > 0 &&
    trustedSnapshotSourceGames != null &&
    trustedSnapshotSourceGames >= requiredGames &&
    trustedSnapshotSourceCoveragePct != null &&
    trustedSnapshotSourceCoveragePct >= 1 &&
    hasTrustedAcceptedSourceNames
  );
}

export function evaluatePersistedModelVersionPromotionGate(args: {
  modelVersion: Pick<
    GamePredictionModelVersionRow,
    | "metadata"
    | "source_audit_metadata"
    | "status"
    | "validation_end_date"
    | "validation_metrics"
      | "validation_start_date"
  >;
  persistedOverallMetric?: PromotionOverallMetricRow | null;
  persistedMonitoredSegmentKeys?: readonly string[];
  minEvaluatedGames?: number;
}): PromotionDecision {
  const row = args.modelVersion;
  const minEvaluatedGames = args.minEvaluatedGames ?? 100;
  const reasons: string[] = [];
  const metadata = asRecord(row.metadata);
  const promotionDecision = asRecord(metadata.promotion_decision);
  const sourceAudit = asRecord(row.source_audit_metadata);
  const explanationBlockers = Array.isArray(sourceAudit.explanation_blockers)
    ? sourceAudit.explanation_blockers
    : [];
  const segmentRegressionCount =
    toFiniteNumber(sourceAudit.segment_regression_count) ?? 0;
  const evaluatedGames = evaluatedGamesForModelVersion(row);
  const persistedOverallMetric = args.persistedOverallMetric ?? null;
  const persistedMonitoredSegmentKeys = new Set(
    args.persistedMonitoredSegmentKeys ?? [],
  );

  if (row.status !== "candidate") {
    reasons.push("Only candidate model versions can be promoted manually.");
  }

  if (metadata.promotion_status !== "eligible_for_manual_promotion") {
    reasons.push("Persisted promotion evidence is not eligible for promotion.");
  }

  if (promotionDecision.promote !== true) {
    reasons.push("Persisted promotion decision does not approve promotion.");
  }

  reasons.push(
    ...promotionEvidenceMetadataGateReasons({
      metadata,
      validationStartDate: row.validation_start_date,
      validationEndDate: row.validation_end_date,
      evaluatedGames,
    }),
  );

  if (!row.validation_start_date || !row.validation_end_date) {
    reasons.push("Validation date range is required before promotion.");
  }

  if (evaluatedGames < minEvaluatedGames) {
    reasons.push(`Candidate evaluated games below minimum ${minEvaluatedGames}.`);
  }

  if (!persistedOverallMetric) {
    reasons.push("Persisted overall model metric row is required before promotion.");
  } else {
    if (
      persistedOverallMetric.segment_key !== "overall" ||
      persistedOverallMetric.segment_value !== "all"
    ) {
      reasons.push("Persisted promotion metric row must be the overall/all segment.");
    }
    if (
      row.validation_start_date &&
      row.validation_end_date &&
      (
        persistedOverallMetric.evaluation_start_date !== row.validation_start_date ||
        persistedOverallMetric.evaluation_end_date !== row.validation_end_date
      )
    ) {
      reasons.push("Persisted overall metric window must match validation window.");
    }
    if (persistedOverallMetric.evaluated_games !== evaluatedGames) {
      reasons.push(
        "Persisted overall metric row does not match promotion evaluated-game count.",
      );
    }
    if (
      persistedOverallMetric.log_loss == null ||
      persistedOverallMetric.brier_score == null
    ) {
      reasons.push("Persisted overall metric row must include log loss and Brier score.");
    }
  }

  const missingMonitoredSegmentKeys =
    REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS.filter(
      (segmentKey) => !persistedMonitoredSegmentKeys.has(segmentKey),
    );
  if (missingMonitoredSegmentKeys.length > 0) {
    reasons.push(
      `Persisted monitored segment metric rows are required before promotion: ${missingMonitoredSegmentKeys.join(", ")}.`,
    );
  }

  if (
    sourceAudit.uses_market_features === true &&
    sourceAudit.market_feature_training_eligible !== true
  ) {
    reasons.push(
      "Market features require historical odds snapshots captured before prediction cutoff and puck drop.",
    );
  }

  if (
    sourceAudit.uses_market_features === true &&
    !hasCompleteTrustedMarketSnapshotSourceCoverage(sourceAudit)
  ) {
    reasons.push(
      "Market feature promotion requires trusted row-level odds snapshot source provenance for every evaluated game.",
    );
  }

  if (sourceAudit.public_explanation_ready !== true) {
    reasons.push(
      "Public explanation metadata is not ready for every promoted feature.",
    );
  }

  if (explanationBlockers.length > 0) {
    reasons.push("Promotion evidence still has public explanation blockers.");
  }

  if (segmentRegressionCount > 0) {
    reasons.push(
      `${segmentRegressionCount} evaluation segment(s) regressed beyond guardrails.`,
    );
  }

  return {
    promote: reasons.length === 0,
    reasons,
  };
}

async function loadPromotionGateEvidence(args: {
  client: SupabaseClient<Database>;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  minEvaluatedGames?: number;
}): Promise<PromotionGateEvidence> {
  const { data: modelVersion, error } = await args.client
    .from("game_prediction_model_versions")
    .select(
      "model_name,model_version,feature_set_version,status,validation_start_date,validation_end_date,validation_metrics,source_audit_metadata,metadata",
    )
    .eq("model_name", args.modelName)
    .eq("model_version", args.modelVersion)
    .eq("feature_set_version", args.featureSetVersion)
    .maybeSingle();
  if (error) throw error;

  if (!modelVersion) {
    return {
      modelVersion: null,
      persistedOverallMetric: null,
      persistedMonitoredSegmentKeys: [],
      decision: {
        promote: false,
        reasons: ["Model version not found."],
      },
    };
  }

  let persistedOverallMetric: PromotionOverallMetricRow | null = null;
  let persistedMonitoredSegmentKeys: string[] = [];
  if (modelVersion.validation_start_date && modelVersion.validation_end_date) {
    const { data: metric, error: metricError } = await args.client
      .from("game_prediction_model_metrics")
      .select(
        "accuracy,brier_score,evaluated_games,evaluation_end_date,evaluation_start_date,log_loss,segment_key,segment_value",
      )
      .eq("model_name", args.modelName)
      .eq("model_version", args.modelVersion)
      .eq("feature_set_version", args.featureSetVersion)
      .eq("evaluation_start_date", modelVersion.validation_start_date)
      .eq("evaluation_end_date", modelVersion.validation_end_date)
      .eq("segment_key", "overall")
      .eq("segment_value", "all")
      .maybeSingle();
    if (metricError) throw metricError;
    persistedOverallMetric = metric as PromotionOverallMetricRow | null;

    const { data: segmentMetrics, error: segmentMetricError } = await args.client
      .from("game_prediction_model_metrics")
      .select("segment_key")
      .eq("model_name", args.modelName)
      .eq("model_version", args.modelVersion)
      .eq("feature_set_version", args.featureSetVersion)
      .eq("evaluation_start_date", modelVersion.validation_start_date)
      .eq("evaluation_end_date", modelVersion.validation_end_date)
      .in("segment_key", [...REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS])
      .limit(200);
    if (segmentMetricError) throw segmentMetricError;
    persistedMonitoredSegmentKeys = Array.from(
      new Set((segmentMetrics ?? []).map((row) => row.segment_key)),
    );
  }

  const decision = evaluatePersistedModelVersionPromotionGate({
    modelVersion,
    persistedOverallMetric,
    persistedMonitoredSegmentKeys,
    minEvaluatedGames: args.minEvaluatedGames,
  });

  return {
    modelVersion,
    persistedOverallMetric,
    persistedMonitoredSegmentKeys,
    decision,
  };
}

export async function previewGamePredictionModelVersionPromotion(args: {
  client: SupabaseClient<Database>;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  minEvaluatedGames?: number;
}): Promise<PreviewGamePredictionModelVersionPromotionResult> {
  const evidence = await loadPromotionGateEvidence(args);

  return {
    wouldPromote: evidence.decision.promote,
    reasons: evidence.decision.reasons,
    modelName: args.modelName,
    modelVersion: args.modelVersion,
    featureSetVersion: args.featureSetVersion,
    persistedEvidenceChecked: evidence.modelVersion != null,
  };
}

export async function promoteGamePredictionModelVersion(args: {
  client: SupabaseClient<Database>;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  promotedAt?: string;
  minEvaluatedGames?: number;
}): Promise<PromoteGamePredictionModelVersionResult> {
  const promotedAt = args.promotedAt ?? new Date().toISOString();
  const evidence = await loadPromotionGateEvidence(args);
  const { modelVersion, decision } = evidence;

  if (!modelVersion) {
    return {
      promoted: false,
      reasons: decision.reasons,
      modelName: args.modelName,
      modelVersion: args.modelVersion,
      featureSetVersion: args.featureSetVersion,
      promotedAt: null,
      retiredProductionRows: 0,
    };
  }

  if (!decision.promote) {
    return {
      promoted: false,
      reasons: decision.reasons,
      modelName: args.modelName,
      modelVersion: args.modelVersion,
      featureSetVersion: args.featureSetVersion,
      promotedAt: null,
      retiredProductionRows: 0,
    };
  }

  const promotionMetadata = {
    ...asRecord(modelVersion.metadata),
    manual_promotion: {
      promoted_at: promotedAt,
      evidence_verified_at: promotedAt,
      min_evaluated_games: args.minEvaluatedGames ?? 100,
      promotion_gate: decision,
    },
  } as unknown as Json;

  const { data: promotionReceipts, error: promoteError } =
    await args.client.rpc(
      "promote_game_prediction_model_version_atomic" as never,
      {
        p_model_name: args.modelName,
        p_model_version: args.modelVersion,
        p_feature_set_version: args.featureSetVersion,
        p_promoted_at: promotedAt,
        p_metadata: promotionMetadata,
      } as never,
    );
  if (promoteError) throw promoteError;

  const retiredProductionRows =
    parseGamePredictionPromotionReceipt(promotionReceipts);

  return {
    promoted: true,
    reasons: [],
    modelName: args.modelName,
    modelVersion: args.modelVersion,
    featureSetVersion: args.featureSetVersion,
    promotedAt,
    retiredProductionRows,
  };
}

async function ensureServingModelVersion(args: {
  client: SupabaseClient<Database>;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  allowBaselineBootstrap?: boolean;
}): Promise<void> {
  if (args.allowBaselineBootstrap && canBootstrapCurrentCompiledBaseline(args)) {
    await ensureGamePredictionModelVersion({
      client: args.client,
      modelName: args.modelName,
      modelVersion: args.modelVersion,
      featureSetVersion: args.featureSetVersion,
      algorithm: "regularized_logistic_baseline",
      status: "production",
    });
    return;
  }

  const { data, error } = await args.client
    .from("game_prediction_model_versions")
    .select("status")
    .eq("model_name", args.modelName)
    .eq("model_version", args.modelVersion)
    .eq("feature_set_version", args.featureSetVersion)
    .maybeSingle();
  if (error) throw error;

  if (data?.status !== "production") {
    // This server serves only the compiled baseline identity. If a different
    // version is promoted, its artifact cannot be loaded here: that is a
    // serving fault, not "no production model" (BC W1-10 A misc).
    const { data: promoted, error: promotedError } = await args.client
      .from("game_prediction_model_versions")
      .select("model_name,model_version,feature_set_version")
      .eq("status", "production")
      .maybeSingle();
    if (promotedError) throw promotedError;
    if (promoted) {
      throw new Error(
        [
          `Production game model ${promoted.model_name}/${promoted.model_version}/${promoted.feature_set_version}`,
          `is promoted, but this server serves only the compiled ${args.modelName}/${args.modelVersion}`,
          "and cannot load that artifact; nothing was persisted.",
        ].join(" "),
      );
    }
  }

  servingModelVersionPersistenceAction({
    ...args,
    existingStatus: data?.status ?? null,
  });
}

/**
 * One check before a window reads any game data. Only a confirmed absence stops
 * the window: after any other answer, including a failed lookup, each game still
 * checks for itself before it writes. A bootstrap run creates its model there too.
 */
async function confirmsNoProductionModel(
  args: Parameters<typeof ensureServingModelVersion>[0],
): Promise<boolean> {
  if (args.allowBaselineBootstrap) return false;
  try {
    await ensureServingModelVersion(args);
    return false;
  } catch (error) {
    return error instanceof NoProductionModelVersionError;
  }
}

export function historicalPregamePredictionCutoffAt(
  game: { date: string; startTime?: string | null },
  hoursBeforeStart = 1,
): string {
  const boundedHours = Math.max(0, Math.min(48, hoursBeforeStart));
  const startTime = parseDateTimeWithGameDate(game.startTime, game.date);
  if (startTime != null) {
    return new Date(startTime - boundedHours * 3_600_000).toISOString();
  }
  return `${game.date}T16:00:00.000Z`;
}

function parseDateTimeWithGameDate(
  value: string | null | undefined,
  gameDate: string | null | undefined,
): number | null {
  if (!value) return null;
  const direct = Date.parse(value);
  if (Number.isFinite(direct)) return direct;
  if (!gameDate || !/^\d{4}-\d{2}-\d{2}$/.test(gameDate)) return null;
  const normalized = value.trim();
  if (!normalized) return null;
  const hasTimeZone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  const parsed = Date.parse(
    `${gameDate}T${normalized}${hasTimeZone ? "" : "Z"}`,
  );
  return Number.isFinite(parsed) ? parsed : null;
}

export function isPregamePredictionCutoff(args: {
  game: { date: string; startTime?: string | null };
  predictionCutoffAt: string;
}): boolean {
  const cutoffMs = parseDateTimeWithGameDate(
    args.predictionCutoffAt,
    args.game.date,
  );
  if (cutoffMs == null) return false;
  const startMs = parseDateTimeWithGameDate(
    args.game.startTime,
    args.game.date,
  );
  // Unknown start time is not verified pregame timing (rule 10): refuse.
  return startMs != null && cutoffMs < startMs;
}

export function sourceAsOfDateForPredictionCutoff(
  predictionCutoffAt: string,
): string {
  return predictionCutoffAt.slice(0, 10);
}

const H0_CAPTURE_FEATURE_SET = "game_features_v7_confirmed_lines_goalies";
const H0_CAPTURE_PROTOCOL = "game-prediction-h0-feature-only-v1";
const H0_CAPTURE_MODEL_VERSION = `${BASELINE_MODEL_VERSION}_h0_shadow_v1`;
// Much larger than an attended request's maximum lifetime. This margin and the
// pre-puck readback qualify evidence; they are not a transactional cutoff.
const H0_CAPTURE_MIN_PREGAME_MARGIN_MS = 15 * 60_000;
const H0_CAPTURE_WRITE_TIMEOUT_MS = 5_000;
const h0HockeyDayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});
function h0HockeyDay(ms: number): string {
  const parts = h0HockeyDayFormatter.formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

type H0CaptureRefusal =
  | "not_live_h0"
  | "production_model_present"
  | "snapshot_identity_or_timing_unverified";

export type H0FeatureCaptureResult =
  | { status: "captured_not_published"; gameId: number; featureSnapshotId: string; duplicate: boolean }
  | { status: "refused"; gameId: number; reason: H0CaptureRefusal };

function h0CaptureSnapshotId(gameId: number): string {
  // One immutable insert per game/protocol/version, including concurrent requests.
  // The ID is independent of request time; the actual observed cutoff is retained separately.
  const hex = createHash("sha256")
    .update(JSON.stringify([H0_CAPTURE_PROTOCOL, H0_CAPTURE_FEATURE_SET, H0_CAPTURE_MODEL_VERSION, gameId]))
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Explicit operator canary: feature-only, without registry/forecast/history/output writes. */
export async function captureLiveH0FeaturesWithoutPublishing(args: {
  client: SupabaseClient<Database>;
  gameId: number;
}): Promise<H0FeatureCaptureResult> {
  const { client, gameId } = args;
  const refuse = (reason: H0CaptureRefusal): H0FeatureCaptureResult =>
    ({ status: "refused", gameId, reason });
  const requestDay = h0HockeyDay(Date.now());
  if (!Number.isSafeInteger(gameId) || gameId <= 0 || GAME_PREDICTION_FEATURE_SET_VERSION !== H0_CAPTURE_FEATURE_SET) {
    return refuse("not_live_h0");
  }

  const production = await client.from("game_prediction_model_versions")
    .select("status").eq("status", "production").limit(1);
  if (production.error) throw production.error;
  if (!Array.isArray(production.data)) throw new Error("Production game model registry read is unverified.");
  if (production.data.length) return refuse("production_model_present");

  const selectedGame = await client.from("games")
    .select("id,date,startTime,seasonId,homeTeamId,awayTeamId,type").eq("id", gameId).maybeSingle();
  if (selectedGame.error) throw selectedGame.error;
  const game = selectedGame.data;
  if (!game || game.id !== gameId || game.date !== requestDay || (game.type !== 2 && game.type !== 3)) {
    return refuse("not_live_h0");
  }
  const startMs = parseDateTimeWithGameDate(game.startTime, game.date);
  if (startMs == null || Date.now() + H0_CAPTURE_MIN_PREGAME_MARGIN_MS >= startMs) return refuse("not_live_h0");

  const snapshotId = h0CaptureSnapshotId(gameId);
  const readSnapshot = () => client.from("game_prediction_feature_snapshots")
    .select("feature_snapshot_id,game_id,snapshot_date,prediction_scope,prediction_cutoff_at,model_name,model_version,feature_set_version,home_team_id,away_team_id,created_at,metadata")
    .eq("feature_snapshot_id", snapshotId).maybeSingle();
  type SnapshotReceipt = NonNullable<Awaited<ReturnType<typeof readSnapshot>>["data"]>;
  const verify = (row: SnapshotReceipt, duplicate: boolean): H0FeatureCaptureResult => {
    const metadata = asRecord(row.metadata);
    const cutoff = Date.parse(row.prediction_cutoff_at);
    const created = Date.parse(row.created_at);
    const sourceFinished = typeof metadata.source_read_finished_at === "string" ? Date.parse(metadata.source_read_finished_at) : NaN;
    return row.feature_snapshot_id === snapshotId && row.game_id === gameId && row.snapshot_date === requestDay
      && row.prediction_scope === "pregame" && row.home_team_id === game.homeTeamId && row.away_team_id === game.awayTeamId
      && row.model_name === BASELINE_MODEL_NAME && row.model_version === H0_CAPTURE_MODEL_VERSION
      && row.feature_set_version === H0_CAPTURE_FEATURE_SET && metadata.capture_protocol === H0_CAPTURE_PROTOCOL
      && metadata.publishable === false
      && Number.isFinite(cutoff) && Number.isFinite(created) && Number.isFinite(sourceFinished)
      && cutoff <= sourceFinished && sourceFinished <= created && created < startMs && Date.now() < startMs
      && h0HockeyDay(cutoff) === requestDay && h0HockeyDay(created) === requestDay
      ? { status: "captured_not_published", gameId, featureSnapshotId: snapshotId, duplicate }
      : refuse("snapshot_identity_or_timing_unverified");
  };
  const existing = await readSnapshot();
  if (existing.error) throw existing.error;
  if (existing.data) return verify(existing.data, true);

  const cutoffMs = Date.now();
  const cutoffAt = new Date(cutoffMs).toISOString();
  if (h0HockeyDay(cutoffMs) !== requestDay) return refuse("not_live_h0");
  const inputs = await fetchGamePredictionFeatureInputs(client, gameId, {
    sourceAsOfDate: requestDay,
    predictionCutoffAt: cutoffAt,
    admitTargetGameLineup: true,
  });
  if (inputs.game.id !== gameId || inputs.game.date !== requestDay || inputs.game.startTime !== game.startTime
    || inputs.game.type !== game.type || inputs.game.seasonId !== game.seasonId
    || inputs.game.homeTeamId !== game.homeTeamId || inputs.game.awayTeamId !== game.awayTeamId) {
    return refuse("not_live_h0");
  }
  const payload = buildGamePredictionFeatureSnapshotPayload(inputs);
  if (payload.featureSetVersion !== H0_CAPTURE_FEATURE_SET) return refuse("snapshot_identity_or_timing_unverified");
  const row = buildFeatureSnapshotInsert({
    payload, modelName: BASELINE_MODEL_NAME, modelVersion: H0_CAPTURE_MODEL_VERSION, predictionCutoffAt: cutoffAt,
  });
  const captureReadFinishedMs = Date.now();
  if (captureReadFinishedMs + H0_CAPTURE_MIN_PREGAME_MARGIN_MS >= startMs
    || h0HockeyDay(captureReadFinishedMs) !== requestDay) return refuse("not_live_h0");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), H0_CAPTURE_WRITE_TIMEOUT_MS);
  const inserted = await (async () => {
    try {
      return await client.from("game_prediction_feature_snapshots")
        .insert({
          ...row,
          feature_snapshot_id: snapshotId,
          metadata: { ...asRecord(row.metadata), capture_protocol: H0_CAPTURE_PROTOCOL, publishable: false,
            source_read_finished_at: new Date(captureReadFinishedMs).toISOString() } as Json,
        })
        .abortSignal(controller.signal);
    } finally {
      clearTimeout(timeout);
    }
  })();
  if (inserted.error && inserted.error.code !== "23505") throw inserted.error;

  // Whether inserted here or won by a concurrent request, require the exact persisted pregame row.
  const persisted = await readSnapshot();
  if (persisted.error) throw persisted.error;
  return persisted.data ? verify(persisted.data, Boolean(inserted.error)) : refuse("snapshot_identity_or_timing_unverified");
}

export async function generatePregamePredictionForGame(args: {
  client: SupabaseClient<Database>;
  gameId: number;
  predictionCutoffAt?: string;
  sourceAsOfDate?: string;
  model?: BinaryLogisticModel;
  modelName?: string;
  modelVersion?: string;
  runId?: string | null;
  allowBaselineBootstrap?: boolean;
  dryRun?: boolean;
  /** The inputs are read now, at the cutoff (see admitTargetGameLineup). */
  liveIssuance?: boolean;
}): Promise<GeneratePregamePredictionResult> {
  const model = args.model ?? INITIAL_BASELINE_MODEL;
  const modelName = args.modelName ?? BASELINE_MODEL_NAME;
  const modelVersion = args.modelVersion ?? BASELINE_MODEL_VERSION;
  const predictionCutoffAt = args.predictionCutoffAt ?? new Date().toISOString();
  const inputs = await fetchGamePredictionFeatureInputs(args.client, args.gameId, {
    sourceAsOfDate: args.sourceAsOfDate,
    predictionCutoffAt,
    admitTargetGameLineup: args.liveIssuance === true,
  });
  if (!isPregamePredictionCutoff({ game: inputs.game, predictionCutoffAt })) {
    throw new Error(
      "Refusing to generate pregame prediction at or after puck drop.",
    );
  }
  const payload = buildGamePredictionFeatureSnapshotPayload(inputs);
  const prediction = predictGameWithBaselineModel({
    payload,
    model,
    modelName,
    modelVersion,
    predictionCutoffAt,
  });

  if (args.dryRun) {
    return {
      gameId: args.gameId,
      featureSnapshotId: null,
      predictionId: null,
      homeWinProbability: prediction.homeWinProbability,
      awayWinProbability: prediction.awayWinProbability,
      skippedReason: null,
      dryRun: true,
    };
  }

  await ensureServingModelVersion({
    client: args.client,
    modelName,
    modelVersion,
    featureSetVersion: payload.featureSetVersion,
    allowBaselineBootstrap: args.allowBaselineBootstrap,
  });

  const featureSnapshotId = await persistGamePredictionFeatureSnapshot(
    args.client,
    buildFeatureSnapshotInsert({
      payload,
      modelName,
      modelVersion,
      predictionCutoffAt,
    })
  );
  const { data, error } = await args.client
    .from("game_prediction_history")
    .insert(
      buildGamePredictionHistoryInsert({
        prediction,
        featureSnapshotId,
        runId: args.runId,
      })
    )
    .select("prediction_id")
    .single();
  if (error) throw error;

  const { error: latestError } = await args.client
    .from("game_prediction_outputs")
    .upsert(buildGamePredictionOutputUpsert(prediction), {
      onConflict: "snapshot_date,game_id,model_name,model_version,prediction_scope",
    });
  if (latestError) throw latestError;
  await upsertGamePredictionSourceProvenanceRows({
    client: args.client,
    payload,
    prediction,
  });

  return {
    gameId: args.gameId,
    featureSnapshotId,
    predictionId: data.prediction_id,
    homeWinProbability: prediction.homeWinProbability,
    awayWinProbability: prediction.awayWinProbability,
    skippedReason: null,
    dryRun: false,
  };
}

/** The stored snapshot a backfill may reuse, or null to rebuild it (exported for its proof tests). */
export async function existingFeatureSnapshotId(args: {
  client: SupabaseClient<Database>;
  gameId: number;
  predictionCutoffAt: string;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
}): Promise<string | null> {
  const { data, error } = await args.client
    .from("game_prediction_feature_snapshots")
    .select("feature_snapshot_id,home_forge_run_id:feature_payload->home->forgeProjection->>runId,away_forge_run_id:feature_payload->away->forgeProjection->>runId")
    .eq("game_id", args.gameId)
    .eq("prediction_scope", "pregame")
    .eq("prediction_cutoff_at", args.predictionCutoffAt)
    .eq("model_name", args.modelName)
    .eq("model_version", args.modelVersion)
    .eq("feature_set_version", args.featureSetVersion)
    .limit(1);
  if (error) throw error;
  const existing = data?.[0] as { feature_snapshot_id?: string; home_forge_run_id?: string | null; away_forge_run_id?: string | null } | undefined;
  if (!existing?.feature_snapshot_id) return null;
  // A stored snapshot is reused only while its FORGE team projections stay admissible now (Astra F4): a fixed writer
  // does not requalify old features, so a contradicted (claim withheld or malformed capture) or, with the proof flag,
  // unproven run's snapshot is rebuilt.
  const runIds = [existing.home_forge_run_id, existing.away_forge_run_id].filter((id): id is string => typeof id === "string" && id.length > 0);
  if (runIds.length) {
    // Without a readable proof the snapshot is not reused (C7 R42 A2): it is rebuilt, and the rebuild leaves out FORGE
    // team rows it cannot classify.
    let proof: Map<string, ClassifiedRunProof>;
    try {
      proof = await classifyExternalInputProof(args.client, runIds);
    } catch {
      return null;
    }
    if (runIds.some((runId) => !forgeProjectionAdmissible(proof.get(runId)?.status ?? "unproven"))) return null;
  }
  return existing.feature_snapshot_id;
}

export async function backfillGamePredictionFeatureSnapshotsForWindow(args: {
  client: SupabaseClient<Database>;
  fromDate: string;
  toDate: string;
  modelName?: string;
  modelVersion?: string;
  cutoffHoursBeforeStart?: number;
  limit?: number;
  maxRuntimeMs?: number;
  skipExisting?: boolean;
  dryRun?: boolean;
}): Promise<BackfillFeatureSnapshotWindowResult> {
  const modelName = args.modelName ?? BASELINE_MODEL_NAME;
  const modelVersion = args.modelVersion ?? BASELINE_MODEL_VERSION;
  const limit = Math.min(Math.max(args.limit ?? 32, 1), 250);
  const maxRuntimeMs = Math.min(
    Math.max(args.maxRuntimeMs ?? 240_000, 1_000),
    260_000,
  );
  const deadline = Date.now() + maxRuntimeMs;
  const skipExisting = args.skipExisting ?? true;

  const { data, error } = await args.client
    .from("games")
    .select("id,date,startTime,seasonId,homeTeamId,awayTeamId,type")
    .gte("date", args.fromDate)
    .lte("date", args.toDate)
    .order("date", { ascending: true })
    .order("startTime", { ascending: true })
    .limit(limit);
  if (error) throw error;

  const games = ((data ?? []) as GameRow[]).filter(
    (game) => game.type == null || game.type === 2 || game.type === 3,
  );
  const results: BackfillFeatureSnapshotResult[] = [];
  let stoppedForDeadline = false;

  for (const game of games) {
    if (Date.now() >= deadline) {
      stoppedForDeadline = true;
      break;
    }

    const predictionCutoffAt = historicalPregamePredictionCutoffAt(
      game,
      args.cutoffHoursBeforeStart,
    );
    const sourceAsOfDate =
      sourceAsOfDateForPredictionCutoff(predictionCutoffAt);

    try {
      const existingId = skipExisting
        ? await existingFeatureSnapshotId({
            client: args.client,
            gameId: game.id,
            predictionCutoffAt,
            modelName,
            modelVersion,
            featureSetVersion: GAME_PREDICTION_FEATURE_SET_VERSION,
          })
        : null;
      if (existingId) {
        results.push({
          gameId: game.id,
          gameDate: game.date,
          predictionCutoffAt,
          sourceAsOfDate,
          featureSnapshotId: existingId,
          warningCount: 0,
          missingFeatureCount: 0,
          marketOddsAvailable: false,
          skippedReason: "existing_snapshot",
          dryRun: Boolean(args.dryRun),
        });
        continue;
      }

      const payload = buildGamePredictionFeatureSnapshotPayload(
        await fetchGamePredictionFeatureInputs(args.client, game.id, {
          sourceAsOfDate,
          predictionCutoffAt,
        }),
      );
      const featureSnapshotId = args.dryRun
        ? null
        : await persistGamePredictionFeatureSnapshot(
            args.client,
            buildFeatureSnapshotInsert({
              payload,
              modelName,
              modelVersion,
              predictionCutoffAt,
            }),
          );

      results.push({
        gameId: game.id,
        gameDate: game.date,
        predictionCutoffAt,
        sourceAsOfDate,
        featureSnapshotId,
        warningCount: payload.warnings.length,
        missingFeatureCount: payload.missingFeatures.length,
        marketOddsAvailable: payload.market != null,
        skippedReason: null,
        dryRun: Boolean(args.dryRun),
      });
    } catch (error) {
      results.push({
        gameId: game.id,
        gameDate: game.date,
        predictionCutoffAt,
        sourceAsOfDate,
        featureSnapshotId: null,
        warningCount: 0,
        missingFeatureCount: 0,
        marketOddsAvailable: false,
        skippedReason:
          error instanceof Error ? error.message : "snapshot_backfill_failed",
        dryRun: Boolean(args.dryRun),
      });
    }
  }

  return {
    fromDate: args.fromDate,
    toDate: args.toDate,
    requestedGames: games.length,
    processedGames: results.filter((result) => !result.skippedReason).length,
    skippedGames: results.filter(
      (result) => result.skippedReason === "existing_snapshot",
    ).length,
    failedGames: results.filter(
      (result) =>
        result.skippedReason != null &&
        result.skippedReason !== "existing_snapshot",
    ).length,
    stoppedForDeadline,
    dryRun: Boolean(args.dryRun),
    results,
  };
}

export async function generatePregamePredictionsForWindow(args: {
  client: SupabaseClient<Database>;
  fromDate: string;
  toDate: string;
  sourceAsOfDate?: string;
  predictionCutoffAt?: string;
  model?: BinaryLogisticModel;
  modelName?: string;
  modelVersion?: string;
  allowBaselineBootstrap?: boolean;
  limit?: number;
  maxRuntimeMs?: number;
  dryRun?: boolean;
  liveIssuance?: boolean;
}): Promise<GeneratePredictionWindowResult> {
  const limit = Math.min(Math.max(args.limit ?? 16, 1), 64);
  const maxRuntimeMs = Math.min(Math.max(args.maxRuntimeMs ?? 240_000, 1_000), 260_000);
  const deadline = Date.now() + maxRuntimeMs;
  const sourceAsOfDate =
    args.sourceAsOfDate ?? args.predictionCutoffAt?.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
  const predictionCutoffAt = args.predictionCutoffAt ?? new Date().toISOString();

  const { data, error } = await args.client
    .from("games")
    .select("id,date,startTime,seasonId,homeTeamId,awayTeamId,type")
    .gte("date", args.fromDate)
    .lte("date", args.toDate)
    .order("date", { ascending: true })
    .order("startTime", { ascending: true })
    .limit(limit);
  if (error) throw error;

  const games = ((data ?? []) as GameRow[]).filter(
    (game) => game.type == null || game.type === 2 || game.type === 3,
  );
  const results: GeneratePregamePredictionResult[] = [];
  let stoppedForDeadline = false;
  const isPregame = (game: GameRow) =>
    isPregamePredictionCutoff({ game, predictionCutoffAt });
  const noProductionModel =
    !args.dryRun &&
    games.some(isPregame) &&
    (await confirmsNoProductionModel({
      client: args.client,
      modelName: args.modelName ?? BASELINE_MODEL_NAME,
      modelVersion: args.modelVersion ?? BASELINE_MODEL_VERSION,
      featureSetVersion: GAME_PREDICTION_FEATURE_SET_VERSION,
      allowBaselineBootstrap: args.allowBaselineBootstrap,
    }));

  for (const game of games) {
    if (Date.now() >= deadline) {
      stoppedForDeadline = true;
      break;
    }

    if (noProductionModel || !isPregame(game)) {
      results.push({
        gameId: game.id,
        featureSnapshotId: null,
        predictionId: null,
        homeWinProbability: null,
        awayWinProbability: null,
        skippedReason: isPregame(game)
          ? NO_PRODUCTION_MODEL_VERSION_SKIP_REASON
          : PREDICTION_CUTOFF_SKIP_REASON,
        dryRun: Boolean(args.dryRun),
      });
      continue;
    }

    try {
      results.push(
        await generatePregamePredictionForGame({
          client: args.client,
          gameId: game.id,
          predictionCutoffAt,
          sourceAsOfDate,
          model: args.model,
          modelName: args.modelName,
          modelVersion: args.modelVersion,
          allowBaselineBootstrap: args.allowBaselineBootstrap,
          dryRun: args.dryRun,
          liveIssuance: args.liveIssuance,
        }),
      );
    } catch (error) {
      results.push({
        gameId: game.id,
        featureSnapshotId: null,
        predictionId: null,
        homeWinProbability: null,
        awayWinProbability: null,
        skippedReason:
          error instanceof NoProductionModelVersionError
            ? NO_PRODUCTION_MODEL_VERSION_SKIP_REASON
            : gameErrorReason(error),
        dryRun: Boolean(args.dryRun),
      });
    }
  }

  const processedGames = results.filter((result) => !result.skippedReason).length;
  return {
    fromDate: args.fromDate,
    toDate: args.toDate,
    sourceAsOfDate,
    requestedGames: games.length,
    processedGames,
    skippedGames: games.length - processedGames,
    stoppedForDeadline,
    dryRun: Boolean(args.dryRun),
    results,
  };
}

export async function scoreGamePredictions(args: {
  client: SupabaseClient<Database>;
  modelName: string;
  modelVersion: string;
  featureSetVersion: string;
  evaluationStartDate: string;
  evaluationEndDate: string;
  runId?: string | null;
  dryRun?: boolean;
}) {
  const { data, error } = await args.client
    .from("game_prediction_history")
    .select(
      "prediction_id,game_id,snapshot_date,model_name,model_version,feature_set_version,home_team_id,away_team_id,home_win_probability,away_win_probability,predicted_winner_team_id,confidence_label,metadata,computed_at"
    )
    .eq("model_name", args.modelName)
    .eq("model_version", args.modelVersion)
    .eq("feature_set_version", args.featureSetVersion)
    .gte("snapshot_date", args.evaluationStartDate)
    .lte("snapshot_date", args.evaluationEndDate);
  if (error) throw error;

  const predictions = (data ?? []) as GamePredictionHistoryRow[];
  const outcomes = await fetchCompletedGameOutcomes(
    args.client,
    Array.from(new Set(predictions.map((prediction) => prediction.game_id)))
  );
  const evaluated = attachOutcomesToPredictions(predictions, outcomes);
  const metricRows = buildMetricInserts({
    evaluated,
    modelName: args.modelName,
    modelVersion: args.modelVersion,
    featureSetVersion: args.featureSetVersion,
    evaluationStartDate: args.evaluationStartDate,
    evaluationEndDate: args.evaluationEndDate,
    runId: args.runId,
  });

  if (!args.dryRun) {
    await ensureGamePredictionModelVersionForScoring({
      client: args.client,
      modelName: args.modelName,
      modelVersion: args.modelVersion,
      featureSetVersion: args.featureSetVersion,
    });
    await persistMetricInserts(args.client, metricRows);
  }

  return {
    predictions: predictions.length,
    evaluatedGames: evaluated.length,
    metrics: metricRows,
    dryRun: Boolean(args.dryRun),
  };
}

export function buildWalkForwardSplits<T extends { snapshotDate: string }>(
  examples: T[],
  minTrainExamples: number,
  validationWindowExamples: number
): Array<{ train: T[]; validation: T[] }> {
  const sorted = [...examples].sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate));
  const splits: Array<{ train: T[]; validation: T[] }> = [];

  for (
    let trainEnd = minTrainExamples;
    trainEnd + validationWindowExamples <= sorted.length;
    trainEnd += validationWindowExamples
  ) {
    splits.push({
      train: sorted.slice(0, trainEnd),
      validation: sorted.slice(trainEnd, trainEnd + validationWindowExamples),
    });
  }

  return splits;
}

export function trainCandidateBaselineModel(
  examples: GamePredictionBaselineExample[]
): BinaryLogisticModel {
  return trainGamePredictionBaselineModel(examples, {
    iterations: 1000,
    learningRate: 0.03,
    l2: 0.02,
  });
}

export function decidePromotion(args: {
  current: PromotionMetricSummary;
  candidate: PromotionMetricSummary;
  simpleBaselineFloor?: PromotionMetricSummary | null;
  minEvaluatedGames?: number;
  minLogLossImprovement?: number;
  maxCalibrationGap?: number;
  maxCalibrationRegression?: number;
  usesMarketFeatures?: boolean;
  marketFeatureTrainingEligible?: boolean;
  segmentRegressionCount?: number;
  publicExplanationReady?: boolean;
}): PromotionDecision {
  const reasons: string[] = [];
  const minEvaluatedGames = args.minEvaluatedGames ?? 100;
  const minLogLossImprovement = args.minLogLossImprovement ?? 0.002;
  const maxCalibrationGap = args.maxCalibrationGap ?? 0.05;
  const maxCalibrationRegression = args.maxCalibrationRegression ?? 0.005;

  if (args.candidate.evaluatedGames < minEvaluatedGames) {
    reasons.push(`Candidate evaluated games below minimum ${minEvaluatedGames}.`);
  }

  if (args.current.logLoss == null || args.candidate.logLoss == null) {
    reasons.push("Current and candidate log loss are required for promotion.");
  } else if (args.current.logLoss - args.candidate.logLoss < minLogLossImprovement) {
    reasons.push(`Candidate log loss improvement is below ${minLogLossImprovement}.`);
  }

  if (
    args.candidate.calibrationMaxGap != null &&
    args.candidate.calibrationMaxGap > maxCalibrationGap
  ) {
    reasons.push(`Candidate calibration gap exceeds ${maxCalibrationGap}.`);
  }

  if (
    args.current.calibrationMaxGap != null &&
    args.candidate.calibrationMaxGap != null &&
    args.candidate.calibrationMaxGap - args.current.calibrationMaxGap >
      maxCalibrationRegression
  ) {
    reasons.push(
      `Candidate calibration gap regressed by more than ${maxCalibrationRegression}.`,
    );
  }

  if (
    args.current.brierScore != null &&
    args.candidate.brierScore != null &&
    args.candidate.brierScore > args.current.brierScore
  ) {
    reasons.push("Candidate Brier score is worse than current production.");
  }

  if (
    args.simpleBaselineFloor?.evaluatedGames != null &&
    args.candidate.evaluatedGames > 0 &&
    args.simpleBaselineFloor.evaluatedGames <
      Math.ceil(args.candidate.evaluatedGames * 0.95)
  ) {
    reasons.push("Simple baseline coverage is too low for promotion comparison.");
  }

  if (
    args.simpleBaselineFloor?.logLoss != null &&
    args.candidate.logLoss != null &&
    args.candidate.logLoss > args.simpleBaselineFloor.logLoss
  ) {
    reasons.push("Candidate log loss is worse than the strongest simple baseline.");
  }

  if (
    args.simpleBaselineFloor?.brierScore != null &&
    args.candidate.brierScore != null &&
    args.candidate.brierScore > args.simpleBaselineFloor.brierScore
  ) {
    reasons.push("Candidate Brier score is worse than the strongest simple baseline.");
  }

  if (args.usesMarketFeatures && !args.marketFeatureTrainingEligible) {
    reasons.push(
      "Market features require historical odds snapshots captured before prediction cutoff and puck drop.",
    );
  }

  if ((args.segmentRegressionCount ?? 0) > 0) {
    reasons.push(
      `${args.segmentRegressionCount} evaluation segment(s) regressed beyond guardrails.`,
    );
  }

  if (args.publicExplanationReady === false) {
    reasons.push(
      "Public explanation metadata is not ready for every promoted feature.",
    );
  }

  return {
    promote: reasons.length === 0,
    reasons,
  };
}

export function buildPredictionHealthChecks(args: {
  staleSourceCount: number;
  missingPredictionCount: number;
  failedJobCount: number;
  staleModelAgeDays: number | null;
  recentLogLoss: number | null;
  referenceLogLoss: number | null;
}): PredictionHealthCheck[] {
  const checks: PredictionHealthCheck[] = [];

  if (args.staleSourceCount > 0) {
    checks.push({
      status: "warn",
      code: "stale_sources",
      message: `${args.staleSourceCount} source groups are stale for current prediction generation.`,
    });
  }

  if (args.missingPredictionCount > 0) {
    checks.push({
      status: "warn",
      code: "missing_predictions",
      message: `${args.missingPredictionCount} scheduled games are missing predictions.`,
    });
  }

  if (args.failedJobCount > 0) {
    checks.push({
      status: "warn",
      code: "failed_jobs",
      message: `${args.failedJobCount} prediction jobs failed in the monitored window.`,
    });
  }

  if (args.staleModelAgeDays != null && args.staleModelAgeDays > 14) {
    checks.push({
      status: "warn",
      code: "stale_model",
      message: `Production model is ${args.staleModelAgeDays} days old.`,
    });
  }

  if (
    args.recentLogLoss != null &&
    args.referenceLogLoss != null &&
    args.recentLogLoss - args.referenceLogLoss > 0.02
  ) {
    checks.push({
      status: "warn",
      code: "metric_degradation",
      message: "Recent log loss degraded by more than 0.02 versus reference.",
    });
  }

  if (checks.length === 0) {
    checks.push({
      status: "pass",
      code: "healthy",
      message: "No prediction workflow health warnings detected.",
    });
  }

  return checks;
}
