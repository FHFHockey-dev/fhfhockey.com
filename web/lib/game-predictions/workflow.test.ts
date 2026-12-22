import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PREGAME_PREDICTION_REFRESH_POLICY,
  REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS,
  buildPredictionHealthChecks,
  buildWalkForwardSplits,
  canBootstrapCurrentCompiledBaseline,
  decidePromotion,
  ensureGamePredictionModelVersionForScoring,
  evaluatePersistedModelVersionPromotionGate,
  existingFeatureSnapshotId,
  generatePregamePredictionsForWindow,
  historicalPregamePredictionCutoffAt,
  isPregamePredictionCutoff,
  parseGamePredictionPromotionReceipt,
  previewGamePredictionModelVersionPromotion,
  promoteGamePredictionModelVersion,
  servingModelVersionPersistenceAction,
  sourceAsOfDateForPredictionCutoff,
} from "./workflow";
import {
  BASELINE_MODEL_NAME,
  BASELINE_MODEL_VERSION,
} from "./baselineModel";
import { GAME_PREDICTION_FEATURE_SET_VERSION } from "./featureSources";
import { provenSnapshotRow, unprovenSnapshotRow } from "lib/projections/externalInputProof.fixtures";

const promotionMigrationSql = readFileSync(
  resolve(
    process.cwd(),
    "../supabase/migrations/20260728235000_make_game_prediction_promotion_atomic.sql",
  ),
  "utf8",
);

function eligiblePromotionMetadata(overrides?: Record<string, unknown>) {
  return {
    promotion_status: "eligible_for_manual_promotion",
    promotion_decision: {
      promote: true,
    },
    validation_window: {
      start_date: "2026-01-01",
      end_date: "2026-04-01",
      evaluated_games: 240,
    },
    promotion_evidence: {
      current: {
        logLoss: 0.66,
        brierScore: 0.23,
        calibrationMaxGap: 0.04,
        evaluatedGames: 240,
      },
      candidate: {
        logLoss: 0.64,
        brierScore: 0.21,
        calibrationMaxGap: 0.03,
        evaluatedGames: 240,
      },
      simpleBaselineFloor: {
        key: "goal_differential",
        label: "Goal differential baseline",
        logLoss: 0.65,
        brierScore: 0.22,
        calibrationMaxGap: null,
        evaluatedGames: 240,
        accuracy: 0.56,
      },
    },
    baseline_floor: {
      key: "goal_differential",
      label: "Goal differential baseline",
      logLoss: 0.65,
      brierScore: 0.22,
      calibrationMaxGap: null,
      evaluatedGames: 240,
      accuracy: 0.56,
    },
    excluded_feature_keys: [],
    ...overrides,
  };
}

function queryBuilder(result: unknown, terminal: "maybeSingle" | "limit") {
  const builder: any = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    in: vi.fn(() => builder),
    limit: vi.fn(() =>
      terminal === "limit" ? Promise.resolve(result) : builder,
    ),
    maybeSingle: vi.fn(() =>
      terminal === "maybeSingle" ? Promise.resolve(result) : builder,
    ),
  };
  return builder;
}

describe("game prediction workflow", () => {
  it("preserves an existing production model-version row during scoring setup", async () => {
    const upsert = vi.fn();
    const builder: any = {
      select: vi.fn(() => builder),
      eq: vi.fn(() => builder),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { status: "production" },
        error: null,
      }),
    };
    const from = vi.fn(() => ({ ...builder, upsert }));

    await expect(
      ensureGamePredictionModelVersionForScoring({
        client: { from } as any,
        modelName: BASELINE_MODEL_NAME,
        modelVersion: BASELINE_MODEL_VERSION,
        featureSetVersion: GAME_PREDICTION_FEATURE_SET_VERSION,
      }),
    ).resolves.toBe("existing");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("defines repeated same-day pregame refresh windows", () => {
    expect(PREGAME_PREDICTION_REFRESH_POLICY).toMatchObject({
      allowMultipleSameDayRefreshes: true,
      route: "/api/v1/game-predictions/generate",
      scoringRoute: "/api/v1/game-predictions/score",
    });
    expect(PREGAME_PREDICTION_REFRESH_POLICY.windowsBeforeStartHours).toEqual([24, 6, 1]);
  });

  it("builds walk-forward splits without random shuffling", () => {
    const examples = [
      { snapshotDate: "2026-01-05", id: 5 },
      { snapshotDate: "2026-01-01", id: 1 },
      { snapshotDate: "2026-01-02", id: 2 },
      { snapshotDate: "2026-01-03", id: 3 },
      { snapshotDate: "2026-01-04", id: 4 },
    ];
    const splits = buildWalkForwardSplits(examples, 2, 1);

    expect(splits).toHaveLength(3);
    expect(splits[0].train.map((row) => row.id)).toEqual([1, 2]);
    expect(splits[0].validation.map((row) => row.id)).toEqual([3]);
    expect(splits[1].train.map((row) => row.id)).toEqual([1, 2, 3]);
  });

  it("derives historical feature-snapshot cutoffs before puck drop", () => {
    const cutoff = historicalPregamePredictionCutoffAt(
      {
        date: "2026-01-10",
        startTime: "2026-01-11T00:00:00.000Z",
      },
      2,
    );

    expect(cutoff).toBe("2026-01-10T22:00:00.000Z");
    expect(sourceAsOfDateForPredictionCutoff(cutoff)).toBe("2026-01-10");
    expect(
      historicalPregamePredictionCutoffAt({
        date: "2026-01-10",
        startTime: null,
      }),
    ).toBe("2026-01-10T16:00:00.000Z");
    expect(
      historicalPregamePredictionCutoffAt(
        {
          date: "2026-01-10",
          startTime: "19:00:00",
        },
        2,
      ),
    ).toBe("2026-01-10T17:00:00.000Z");
  });

  it("rejects pregame prediction cutoffs at or after puck drop", () => {
    expect(
      isPregamePredictionCutoff({
        game: { date: "2026-01-10", startTime: "2026-01-10T23:00:00.000Z" },
        predictionCutoffAt: "2026-01-10T22:59:59.000Z",
      }),
    ).toBe(true);
    expect(
      isPregamePredictionCutoff({
        game: { date: "2026-01-10", startTime: "2026-01-10T23:00:00.000Z" },
        predictionCutoffAt: "2026-01-10T23:00:00.000Z",
      }),
    ).toBe(false);
    expect(
      isPregamePredictionCutoff({
        game: { date: "2026-01-10", startTime: "19:00:00" },
        predictionCutoffAt: "2026-01-10T20:00:00.000Z",
      }),
    ).toBe(false);
    expect(
      isPregamePredictionCutoff({
        game: { date: "2026-01-10", startTime: "19:00:00" },
        predictionCutoffAt: "2026-01-10T18:59:59.000Z",
      }),
    ).toBe(true);
  });

  it("skips post-start games in forecast windows without aborting the run", async () => {
    const limit = vi.fn().mockResolvedValue({
      data: [
        {
          id: 1,
          date: "2026-01-10",
          startTime: "19:00:00",
          seasonId: 20252026,
          homeTeamId: 10,
          awayTeamId: 20,
          type: 2,
        },
      ],
      error: null,
    });
    const secondOrder = vi.fn(() => ({ limit }));
    const firstOrder = vi.fn(() => ({ order: secondOrder }));
    const lte = vi.fn(() => ({ order: firstOrder }));
    const gte = vi.fn(() => ({ lte }));
    const select = vi.fn(() => ({ gte }));
    const from = vi.fn(() => ({ select }));

    const result = await generatePregamePredictionsForWindow({
      client: { from } as any,
      fromDate: "2026-01-10",
      toDate: "2026-01-10",
      predictionCutoffAt: "2026-01-10T20:00:00.000Z",
      dryRun: true,
    });

    expect(result).toMatchObject({
      requestedGames: 1,
      processedGames: 0,
      skippedGames: 1,
      dryRun: true,
      results: [
        {
          gameId: 1,
          homeWinProbability: null,
          awayWinProbability: null,
          skippedReason: "prediction_cutoff_at_or_after_puck_drop",
        },
      ],
    });
    expect(from).toHaveBeenCalledTimes(1);
  });

  it("separates no-production-model skips from per-game failures in forecast windows", async () => {
    vi.resetModules();
    const readGameInputs = vi.fn(async (_client: unknown, gameId: number) => ({
      game: { id: gameId, date: "2026-01-10", startTime: "2026-01-11T00:00:00.000Z" },
    }));
    vi.doMock("./featureBuilder", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./featureBuilder")>()),
      fetchGamePredictionFeatureInputs: readGameInputs,
      buildGamePredictionFeatureSnapshotPayload: vi.fn(() => ({
        featureSetVersion: GAME_PREDICTION_FEATURE_SET_VERSION,
      })),
    }));
    vi.doMock("./baselineModel", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./baselineModel")>()),
      predictGameWithBaselineModel: vi.fn(() => ({
        homeWinProbability: 0.55,
        awayWinProbability: 0.45,
      })),
    }));
    let workflow: typeof import("./workflow");
    try {
      workflow = await import("./workflow");
    } finally {
      vi.doUnmock("./featureBuilder");
      vi.doUnmock("./baselineModel");
    }

    const games = [1, 2].map((id) => ({
      id,
      date: "2026-01-10",
      startTime: "2026-01-11T00:00:00.000Z",
      seasonId: 20252026,
      homeTeamId: 10,
      awayTeamId: 20,
      type: 2,
    }));
    const createClient = (modelVersionLookups: Array<{ data: unknown; error: unknown }>) => ({
      from() {
        const query: Record<string, unknown> = {};
        for (const method of ["select", "gte", "lte", "order", "eq"]) {
          query[method] = () => query;
        }
        query.limit = async () => ({ data: games, error: null });
        query.maybeSingle = async () => modelVersionLookups.shift();
        return query;
      },
    });
    const runWindow = (client: unknown) =>
      workflow.generatePregamePredictionsForWindow({
        client: client as any,
        fromDate: "2026-01-10",
        toDate: "2026-01-10",
        predictionCutoffAt: "2026-01-10T12:00:00.000Z",
      });

    // Production today: the compiled baseline has no production model row.
    // One check for the window, before any game data is read: the compiled
    // identity's status, then any other production row.
    const noModelLookups = [
      { data: { status: "candidate" }, error: null },
      { data: null, error: null },
    ];
    const noModel = await runWindow(createClient(noModelLookups));
    expect(noModelLookups).toEqual([]);
    expect(readGameInputs).not.toHaveBeenCalled();
    expect(noModel.results.map((row) => row.skippedReason)).toEqual([
      workflow.NO_PRODUCTION_MODEL_VERSION_SKIP_REASON,
      workflow.NO_PRODUCTION_MODEL_VERSION_SKIP_REASON,
    ]);
    expect(workflow.summarizePredictionWindowOutcome(noModel)).toEqual({
      status: "no_production_model",
      persistedPredictions: 0,
      skippedGames: 2,
      noProductionModelGames: 2,
      failedGames: 0,
    });

    // A failed window check proves nothing, so each game still checks for itself.
    const lookupFailure = await runWindow(
      createClient([
        { data: null, error: { message: "model version lookup failed" } },
        { data: null, error: null },
        { data: null, error: null },
        { data: null, error: { message: "model version lookup failed" } },
      ]),
    );
    expect(workflow.summarizePredictionWindowOutcome(lookupFailure)).toEqual({
      status: "failed",
      persistedPredictions: 0,
      skippedGames: 2,
      noProductionModelGames: 1,
      failedGames: 1,
    });

    // The database client returns plain objects, not Error instances; their message is kept.
    expect(lookupFailure.results[1]?.skippedReason).toBe("model version lookup failed");
    expect(workflow.firstFailedGame(lookupFailure)).toEqual({ gameId: 2, reason: "model version lookup failed" });
    expect(workflow.firstFailedGame(noModel)).toBeNull();

    // BC W1-10 A misc: a different promoted version is not "no model". The
    // server serves only the compiled baseline, so it cannot load that
    // artifact: the run fails loudly instead of reporting a quiet skip.
    const otherProduction = { model_name: "nhl_game_baseline_logistic", model_version: "fitted-v9", feature_set_version: GAME_PREDICTION_FEATURE_SET_VERSION };
    const unloadable = await runWindow(
      createClient([
        { data: { status: "candidate" }, error: null },
        { data: otherProduction, error: null },
        { data: { status: "candidate" }, error: null },
        { data: otherProduction, error: null },
        { data: { status: "candidate" }, error: null },
        { data: otherProduction, error: null },
      ]),
    );
    expect(workflow.summarizePredictionWindowOutcome(unloadable)).toMatchObject({
      status: "failed",
      noProductionModelGames: 0,
      failedGames: 2,
    });
    expect(unloadable.results[0]?.skippedReason).toContain("fitted-v9");
  });

  it("summarizes empty, cutoff-only, dry-run and persisted forecast windows", async () => {
    const { summarizePredictionWindowOutcome } = await import("./workflow");
    const window = {
      fromDate: "2026-01-10",
      toDate: "2026-01-10",
      sourceAsOfDate: "2026-01-10",
      stoppedForDeadline: false,
      dryRun: false,
    };
    const row = {
      featureSnapshotId: null,
      predictionId: null,
      homeWinProbability: null,
      awayWinProbability: null,
      skippedReason: null,
      dryRun: false,
    };

    expect(
      summarizePredictionWindowOutcome({
        ...window,
        requestedGames: 0,
        processedGames: 0,
        skippedGames: 0,
        results: [],
      }).status,
    ).toBe("no_games");
    expect(
      summarizePredictionWindowOutcome({
        ...window,
        requestedGames: 1,
        processedGames: 0,
        skippedGames: 1,
        results: [
          { ...row, gameId: 1, skippedReason: "prediction_cutoff_at_or_after_puck_drop" },
        ],
      }),
    ).toMatchObject({ status: "nothing_persisted", failedGames: 0 });
    expect(
      summarizePredictionWindowOutcome({
        ...window,
        dryRun: true,
        requestedGames: 1,
        processedGames: 1,
        skippedGames: 0,
        results: [{ ...row, gameId: 1, homeWinProbability: 0.5, awayWinProbability: 0.5, dryRun: true }],
      }),
    ).toMatchObject({ status: "dry_run", persistedPredictions: 0 });
    expect(
      summarizePredictionWindowOutcome({
        ...window,
        requestedGames: 1,
        processedGames: 1,
        skippedGames: 0,
        results: [{ ...row, gameId: 1, featureSnapshotId: "snap", predictionId: "pred" }],
      }),
    ).toMatchObject({ status: "persisted", persistedPredictions: 1 });
  });

  it("requires meaningful metric improvement before promotion", () => {
    expect(
      decidePromotion({
        current: { logLoss: 0.66, brierScore: 0.23, calibrationMaxGap: 0.04, evaluatedGames: 300 },
        candidate: { logLoss: 0.655, brierScore: 0.228, calibrationMaxGap: 0.03, evaluatedGames: 300 },
      })
    ).toEqual({ promote: true, reasons: [] });

    expect(
      decidePromotion({
        current: { logLoss: 0.66, brierScore: 0.23, calibrationMaxGap: 0.04, evaluatedGames: 300 },
        candidate: { logLoss: 0.655, brierScore: 0.228, calibrationMaxGap: 0.03, evaluatedGames: 300 },
        simpleBaselineFloor: {
          logLoss: 0.65,
          brierScore: 0.225,
          calibrationMaxGap: null,
          evaluatedGames: 300,
        },
      }).reasons
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("strongest simple baseline"),
      ]),
    );

    const rejected = decidePromotion({
      current: { logLoss: 0.66, brierScore: 0.23, calibrationMaxGap: 0.04, evaluatedGames: 300 },
      candidate: { logLoss: 0.659, brierScore: 0.24, calibrationMaxGap: 0.08, evaluatedGames: 20 },
      usesMarketFeatures: true,
      marketFeatureTrainingEligible: false,
      segmentRegressionCount: 1,
      publicExplanationReady: false,
    });

    expect(rejected.promote).toBe(false);
    expect(rejected.reasons.length).toBeGreaterThan(4);
    expect(rejected.reasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Market features require historical odds snapshots"),
        expect.stringContaining("Public explanation metadata"),
      ]),
    );
  });

  it("promotes only from persisted eligible model-version evidence", () => {
    expect(
      evaluatePersistedModelVersionPromotionGate({
        modelVersion: {
          status: "candidate",
          validation_start_date: "2026-01-01",
          validation_end_date: "2026-04-01",
          validation_metrics: {
            summary: {
              evaluatedGames: 240,
            },
          },
          metadata: eligiblePromotionMetadata(),
          source_audit_metadata: {
            uses_market_features: false,
            public_explanation_ready: true,
            explanation_blockers: [],
            segment_regression_count: 0,
          },
        },
        persistedOverallMetric: {
          segment_key: "overall",
          segment_value: "all",
          evaluation_start_date: "2026-01-01",
          evaluation_end_date: "2026-04-01",
          evaluated_games: 240,
          log_loss: 0.64,
          brier_score: 0.21,
          accuracy: 0.58,
        },
        persistedMonitoredSegmentKeys: REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS,
      }),
    ).toEqual({ promote: true, reasons: [] });

    const blocked = evaluatePersistedModelVersionPromotionGate({
      modelVersion: {
        status: "rejected",
        validation_start_date: null,
        validation_end_date: null,
        validation_metrics: {
          summary: {
            evaluatedGames: 20,
          },
        },
        metadata: {
          promotion_status: "rejected_by_guardrails",
          promotion_decision: {
            promote: false,
          },
        },
        source_audit_metadata: {
          uses_market_features: true,
          market_feature_training_eligible: false,
          public_explanation_ready: false,
          explanation_blockers: ["active_unexplained_feature_keys"],
          segment_regression_count: 1,
        },
      },
    });

    expect(blocked.promote).toBe(false);
    expect(blocked.reasons).toEqual(
      expect.arrayContaining([
        "Only candidate model versions can be promoted manually.",
        "Persisted promotion evidence is not eligible for promotion.",
        "Persisted promotion decision does not approve promotion.",
        "Promotion evidence metadata must include a validation window matching the model version.",
        "Promotion evidence metadata is required before promotion.",
        "Promotion evidence metadata must include excluded feature keys.",
        "Validation date range is required before promotion.",
        "Candidate evaluated games below minimum 100.",
        "Persisted overall model metric row is required before promotion.",
        "Persisted monitored segment metric rows are required before promotion: season_phase, goalie_confirmation_state, has_stale_source, market_edge_bucket.",
        expect.stringContaining("Market features require historical odds"),
        "Public explanation metadata is not ready for every promoted feature.",
        "Promotion evidence still has public explanation blockers.",
        "1 evaluation segment(s) regressed beyond guardrails.",
      ]),
    );
  });

  it("requires trusted persisted odds snapshot source coverage for market-feature promotion", () => {
    const persistedOverallMetric = {
      segment_key: "overall",
      segment_value: "all",
      evaluation_start_date: "2026-01-01",
      evaluation_end_date: "2026-04-01",
      evaluated_games: 240,
      log_loss: 0.64,
      brier_score: 0.21,
      accuracy: 0.58,
    };
    const persistedMonitoredSegmentKeys = REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS;
    const baseModelVersion = {
      status: "candidate",
      validation_start_date: "2026-01-01",
      validation_end_date: "2026-04-01",
      validation_metrics: {
        summary: {
          evaluatedGames: 240,
        },
      },
      metadata: eligiblePromotionMetadata(),
      source_audit_metadata: {
        uses_market_features: true,
        market_feature_training_eligible: true,
        public_explanation_ready: true,
        explanation_blockers: [],
        segment_regression_count: 0,
      },
    };

    const blocked = evaluatePersistedModelVersionPromotionGate({
      modelVersion: baseModelVersion,
      persistedOverallMetric,
      persistedMonitoredSegmentKeys,
    });
    const blockedWithoutSourceNames = evaluatePersistedModelVersionPromotionGate({
      modelVersion: {
        ...baseModelVersion,
        source_audit_metadata: {
          ...baseModelVersion.source_audit_metadata,
          market_source_readiness: {
            requiredGames: 240,
            trustedSnapshotSourceGames: 240,
            trustedSnapshotSourceCoveragePct: 1,
          },
        },
      },
      persistedOverallMetric,
      persistedMonitoredSegmentKeys,
    });
    const eligible = evaluatePersistedModelVersionPromotionGate({
      modelVersion: {
        ...baseModelVersion,
        source_audit_metadata: {
          ...baseModelVersion.source_audit_metadata,
          market_source_readiness: {
            acceptedSourceNames: [
              "espn_site_api_market_odds",
              "historical_market_odds_import",
            ],
            requiredGames: 240,
            trustedSnapshotSourceGames: 240,
            trustedSnapshotSourceCoveragePct: 1,
            trustedSnapshotSourceNames: ["historical_market_odds_import"],
            trustedImportBatchIds: ["market-import-2026-06-15"],
          },
        },
      },
      persistedOverallMetric,
      persistedMonitoredSegmentKeys,
    });

    expect(blocked.promote).toBe(false);
    expect(blocked.reasons).toEqual(
      expect.arrayContaining([
        "Market feature promotion requires trusted row-level odds snapshot source provenance for every evaluated game.",
      ]),
    );
    expect(blockedWithoutSourceNames.promote).toBe(false);
    expect(blockedWithoutSourceNames.reasons).toEqual(
      expect.arrayContaining([
        "Market feature promotion requires trusted row-level odds snapshot source provenance for every evaluated game.",
      ]),
    );
    expect(eligible).toEqual({ promote: true, reasons: [] });
  });

  it("requires persisted promotion evidence metadata before manual promotion", () => {
    const result = evaluatePersistedModelVersionPromotionGate({
      modelVersion: {
        status: "candidate",
        validation_start_date: "2026-01-01",
        validation_end_date: "2026-04-01",
        validation_metrics: {
          summary: {
            evaluatedGames: 240,
          },
        },
        metadata: {
          promotion_status: "eligible_for_manual_promotion",
          promotion_decision: {
            promote: true,
          },
          validation_window: {
            start_date: "2026-01-01",
            end_date: "2026-04-01",
            evaluated_games: 240,
          },
          promotion_evidence: {
            current: {
              logLoss: 0.66,
              brierScore: 0.23,
              evaluatedGames: 240,
            },
          },
        },
        source_audit_metadata: {
          uses_market_features: false,
          public_explanation_ready: true,
          explanation_blockers: [],
          segment_regression_count: 0,
        },
      },
      persistedOverallMetric: {
        segment_key: "overall",
        segment_value: "all",
        evaluation_start_date: "2026-01-01",
        evaluation_end_date: "2026-04-01",
        evaluated_games: 240,
        log_loss: 0.64,
        brier_score: 0.21,
        accuracy: 0.58,
      },
      persistedMonitoredSegmentKeys: REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS,
    });

    expect(result.promote).toBe(false);
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        "Promotion evidence metadata must include current and candidate probability metrics.",
        "Promotion evidence metadata must include strongest simple-baseline comparison metadata.",
        "Promotion evidence metadata must include excluded feature keys.",
      ]),
    );
  });

  it("previews persisted promotion gates without mutating model rows", async () => {
    const modelQuery = queryBuilder(
      {
        data: {
          model_name: "nhl_game_baseline_logistic",
          model_version: "candidate-v1",
          feature_set_version: "game_features_v5_accuracy_candidates",
          status: "candidate",
          validation_start_date: "2026-01-01",
          validation_end_date: "2026-04-01",
          validation_metrics: {
            summary: {
              evaluatedGames: 240,
            },
          },
          metadata: eligiblePromotionMetadata(),
          source_audit_metadata: {
            uses_market_features: false,
            public_explanation_ready: true,
            explanation_blockers: [],
            segment_regression_count: 0,
          },
        },
        error: null,
      },
      "maybeSingle",
    );
    const metricQuery = queryBuilder(
      {
        data: {
          segment_key: "overall",
          segment_value: "all",
          evaluation_start_date: "2026-01-01",
          evaluation_end_date: "2026-04-01",
          evaluated_games: 240,
          log_loss: 0.64,
          brier_score: 0.21,
          accuracy: 0.58,
        },
        error: null,
      },
      "maybeSingle",
    );
    const segmentQuery = queryBuilder(
      {
        data: REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS.map((segment_key) => ({
          segment_key,
        })),
        error: null,
      },
      "limit",
    );
    const metricQueries = [metricQuery, segmentQuery];
    const from = vi.fn((table: string) => {
      if (table === "game_prediction_model_versions") return modelQuery;
      if (table === "game_prediction_model_metrics") {
        return metricQueries.shift();
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const result = await previewGamePredictionModelVersionPromotion({
      client: { from } as any,
      modelName: "nhl_game_baseline_logistic",
      modelVersion: "candidate-v1",
      featureSetVersion: "game_features_v5_accuracy_candidates",
      minEvaluatedGames: 150,
    });

    expect(result).toEqual({
      wouldPromote: true,
      reasons: [],
      modelName: "nhl_game_baseline_logistic",
      modelVersion: "candidate-v1",
      featureSetVersion: "game_features_v5_accuracy_candidates",
      persistedEvidenceChecked: true,
    });
    expect(from).toHaveBeenCalledTimes(3);
    expect(modelQuery).not.toHaveProperty("update");
  });

  it("promotes through one exact transactional receipt", async () => {
    const modelQuery = queryBuilder(
      {
        data: {
          model_name: "nhl_game_baseline_logistic",
          model_version: "candidate-v1",
          feature_set_version: "game_features_v5_accuracy_candidates",
          status: "candidate",
          validation_start_date: "2026-01-01",
          validation_end_date: "2026-04-01",
          validation_metrics: { summary: { evaluatedGames: 240 } },
          metadata: eligiblePromotionMetadata(),
          source_audit_metadata: {
            uses_market_features: false,
            public_explanation_ready: true,
            explanation_blockers: [],
            segment_regression_count: 0,
          },
        },
        error: null,
      },
      "maybeSingle",
    );
    const metricQuery = queryBuilder(
      {
        data: {
          segment_key: "overall",
          segment_value: "all",
          evaluation_start_date: "2026-01-01",
          evaluation_end_date: "2026-04-01",
          evaluated_games: 240,
          log_loss: 0.64,
          brier_score: 0.21,
          accuracy: 0.58,
        },
        error: null,
      },
      "maybeSingle",
    );
    const segmentQuery = queryBuilder(
      {
        data: REQUIRED_PROMOTION_MONITORED_SEGMENT_KEYS.map((segment_key) => ({
          segment_key,
        })),
        error: null,
      },
      "limit",
    );
    const metricQueries = [metricQuery, segmentQuery];
    const from = vi.fn((table: string) => {
      if (table === "game_prediction_model_versions") return modelQuery;
      if (table === "game_prediction_model_metrics")
        return metricQueries.shift();
      throw new Error(`Unexpected table ${table}`);
    });
    const rpc = vi.fn().mockResolvedValue({
      data: [{ promoted: true, retired_production_rows: 1 }],
      error: null,
    });

    const result = await promoteGamePredictionModelVersion({
      client: { from, rpc } as any,
      modelName: "nhl_game_baseline_logistic",
      modelVersion: "candidate-v1",
      featureSetVersion: "game_features_v5_accuracy_candidates",
      promotedAt: "2026-06-15T12:00:00.000Z",
      minEvaluatedGames: 150,
    });

    expect(result).toMatchObject({
      promoted: true,
      promotedAt: "2026-06-15T12:00:00.000Z",
      retiredProductionRows: 1,
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe(
      "promote_game_prediction_model_version_atomic",
    );
  });

  it("defines an additive service-only atomic promotion migration", () => {
    expect(promotionMigrationSql).toContain(
      "create unique index if not exists game_prediction_model_versions_one_production_per_model",
    );
    expect(promotionMigrationSql).toContain("pg_advisory_xact_lock");
    expect(promotionMigrationSql).toContain("for update");
    expect(promotionMigrationSql).toContain(
      "GAME_PREDICTION_PROMOTION_CANDIDATE_NOT_FOUND",
    );
    expect(promotionMigrationSql).toMatch(
      /revoke all on function public\.promote_game_prediction_model_version_atomic\([\s\S]*?from public, anon, authenticated;/,
    );
    expect(promotionMigrationSql).toMatch(
      /grant execute on function public\.promote_game_prediction_model_version_atomic\([\s\S]*?to service_role;/,
    );
    expect(promotionMigrationSql).not.toMatch(
      /\b(drop table|truncate table)\b/i,
    );
  });

  it("rejects missing or malformed atomic promotion receipts", () => {
    expect(() => parseGamePredictionPromotionReceipt([])).toThrow(
      "invalid receipt count",
    );
    expect(() =>
      parseGamePredictionPromotionReceipt([
        { promoted: true, retired_production_rows: -1 },
      ]),
    ).toThrow("invalid receipt");
    expect(() =>
      parseGamePredictionPromotionReceipt([
        { promoted: true, retired_production_rows: "1" },
      ]),
    ).toThrow("invalid receipt");
  });

  it("requires persisted overall metric evidence to match the promotion window", () => {
    const modelVersion = {
      status: "candidate",
      validation_start_date: "2026-01-01",
      validation_end_date: "2026-04-01",
      validation_metrics: {
        summary: {
          evaluatedGames: 240,
        },
      },
      metadata: eligiblePromotionMetadata(),
      source_audit_metadata: {
        uses_market_features: false,
        public_explanation_ready: true,
        explanation_blockers: [],
        segment_regression_count: 0,
      },
    };

    expect(
      evaluatePersistedModelVersionPromotionGate({
        modelVersion,
        persistedOverallMetric: {
          segment_key: "season_phase",
          segment_value: "late",
          evaluation_start_date: "2026-01-02",
          evaluation_end_date: "2026-04-01",
          evaluated_games: 200,
          log_loss: null,
          brier_score: 0.22,
          accuracy: 0.56,
        },
        persistedMonitoredSegmentKeys: ["season_phase"],
      }).reasons,
    ).toEqual(
      expect.arrayContaining([
        "Persisted promotion metric row must be the overall/all segment.",
        "Persisted overall metric window must match validation window.",
        "Persisted overall metric row does not match promotion evaluated-game count.",
        "Persisted overall metric row must include log loss and Brier score.",
        "Persisted monitored segment metric rows are required before promotion: goalie_confirmation_state, has_stale_source, market_edge_bucket.",
      ]),
    );
  });

  it("guards serving writes behind production model-version status", () => {
    const currentBaseline = {
      modelName: BASELINE_MODEL_NAME,
      modelVersion: BASELINE_MODEL_VERSION,
      featureSetVersion: GAME_PREDICTION_FEATURE_SET_VERSION,
    };

    expect(canBootstrapCurrentCompiledBaseline(currentBaseline)).toBe(true);
    expect(() =>
      servingModelVersionPersistenceAction(currentBaseline),
    ).toThrow(/Promote the model version before serving predictions/);
    expect(
      servingModelVersionPersistenceAction({
        ...currentBaseline,
        allowBaselineBootstrap: true,
      }),
    ).toBe("bootstrap_current_compiled_baseline");
    expect(
      servingModelVersionPersistenceAction({
        ...currentBaseline,
        existingStatus: "production",
      }),
    ).toBe(
      "use_existing_production",
    );
    expect(
      servingModelVersionPersistenceAction({
        modelName: "nhl_game_baseline_logistic",
        modelVersion: "candidate-v2",
        featureSetVersion: "game_features_candidate",
        existingStatus: "production",
      }),
    ).toBe("use_existing_production");
    expect(() =>
      servingModelVersionPersistenceAction({
        modelName: "nhl_game_baseline_logistic",
        modelVersion: "candidate-v2",
        featureSetVersion: "game_features_candidate",
        existingStatus: "rejected",
      }),
    ).toThrow(/non-production model version/);
    expect(() =>
      servingModelVersionPersistenceAction({
        modelName: "nhl_game_baseline_logistic",
        modelVersion: "candidate-v2",
        featureSetVersion: "game_features_candidate",
        existingStatus: null,
      }),
    ).toThrow(/Promote the model version before serving predictions/);
  });

  it("reports workflow health warnings", () => {
    expect(
      buildPredictionHealthChecks({
        staleSourceCount: 0,
        missingPredictionCount: 0,
        failedJobCount: 0,
        staleModelAgeDays: 2,
        recentLogLoss: 0.66,
        referenceLogLoss: 0.65,
      })
    ).toEqual([{ status: "pass", code: "healthy", message: "No prediction workflow health warnings detected." }]);

    const checks = buildPredictionHealthChecks({
      staleSourceCount: 1,
      missingPredictionCount: 2,
      failedJobCount: 1,
      staleModelAgeDays: 21,
      recentLogLoss: 0.69,
      referenceLogLoss: 0.65,
    });

    expect(checks.map((check) => check.code)).toEqual([
      "stale_sources",
      "missing_predictions",
      "failed_jobs",
      "stale_model",
      "metric_degradation",
    ]);
  });

  describe("stored feature snapshot reuse re-checks FORGE provenance now (Astra F4)", () => {
    // A snapshot whose home side used FORGE run `runId`; proof rows decide that run's standing.
    function client(runId: string | null, snapshots: Array<Record<string, unknown>>, failProof = false) {
      return { from: (table: string) => {
        const chain: any = { select: () => chain, eq: () => chain, limit: async () => ({ error: null,
          data: [{ feature_snapshot_id: "snap-1", home_forge_run_id: runId, away_forge_run_id: null }] }),
          in: async (_column: string, ids: string[]) => failProof ? { data: null, error: { message: "denied" } }
            : { error: null, data: table === "player_forecast_source_observations" ? snapshots.filter(row => ids.includes(row.entity_key as string)) : [] } };
        return chain;
      } } as never;
    }
    const reuse = (db: never) => existingFeatureSnapshotId({ client: db, gameId: 1, predictionCutoffAt: "2026-01-10T00:00:00Z",
      modelName: "m", modelVersion: "v1", featureSetVersion: "f1" });
    afterEach(() => vi.unstubAllEnvs());

    it("reuses a snapshot whose FORGE run is proven, unproven (by default) or absent", async () => {
      expect(await reuse(client("run", [provenSnapshotRow("run")]))).toBe("snap-1");
      expect(await reuse(client("run", []))).toBe("snap-1");
      expect(await reuse(client(null, []))).toBe("snap-1");
    });

    it("does not reuse a snapshot whose FORGE run cannot be classified now (C7 R42 A2)", async () => {
      expect(await reuse(client("run", [], true))).toBeNull();
      expect(await reuse(client(null, [], true))).toBe("snap-1");
    });

    it("rebuilds a snapshot whose FORGE run is contradicted", async () => {
      const contradicted = { ...unprovenSnapshotRow("run"), snapshot_code_version: "538100d41ee87e721d2764b694f7bac8c2f2bb34" };
      expect(await reuse(client("run", [contradicted]))).toBeNull();
    });

    it("rebuilds an unproven snapshot only with the proof flag on", async () => {
      vi.stubEnv("GAME_PREDICTIONS_REQUIRE_FORGE_PROOF", "true");
      expect(await reuse(client("run", []))).toBeNull();
      expect(await reuse(client("run", [provenSnapshotRow("run")]))).toBe("snap-1");
    });
  });
});


describe("explicit H0 feature-only capture", () => {
  const gameId = 2026020334;
  // Canonical hockey day is still Nov 17 although UTC has rolled over.
  const now = "2026-11-18T00:05:00.000Z";
  const game = { id: gameId, date: "2026-11-17", startTime: "2026-11-18T00:30:00.000Z",
    seasonId: 20262027, homeTeamId: 10, awayTeamId: 20, type: 2 };
  type Insert = Record<string, unknown>;
  const fetchInputs = vi.fn();

  async function loadCapture() {
    vi.resetModules();
    vi.doMock("./featureBuilder", async importOriginal => ({
      ...(await importOriginal<typeof import("./featureBuilder")>()),
      fetchGamePredictionFeatureInputs: fetchInputs,
      buildGamePredictionFeatureSnapshotPayload: () => ({ gameId, featureSetVersion: GAME_PREDICTION_FEATURE_SET_VERSION }),
      buildFeatureSnapshotInsert: ({ modelName, modelVersion, predictionCutoffAt }: { modelName: string; modelVersion: string; predictionCutoffAt: string }) => ({
        game_id: gameId, snapshot_date: game.date, prediction_scope: "pregame", prediction_cutoff_at: predictionCutoffAt,
        model_name: modelName, model_version: modelVersion, feature_set_version: GAME_PREDICTION_FEATURE_SET_VERSION,
        home_team_id: game.homeTeamId, away_team_id: game.awayTeamId, metadata: {},
      }),
    }));
    try {
      return (await import("./workflow")).captureLiveH0FeaturesWithoutPublishing;
    } finally {
      vi.doUnmock("./featureBuilder");
    }
  }

  function fixture({
    production = false, concurrent = false, createdAt = now, selectedGame = game,
  } = {}) {
    let row: Insert | null = null;
    const insert = vi.fn((inserted: Insert) => {
      row = { ...inserted, created_at: createdAt };
      return { abortSignal: async () => ({
        error: concurrent ? { code: "23505", message: "concurrent exact-ID insert" } : null,
      }) };
    });
    const from = vi.fn((table: string) => {
      const builder = {
        select: () => builder,
        eq: () => builder,
        limit: async () => ({ data: production ? [{ status: "production" }] : [], error: null }),
        maybeSingle: async () => ({ data: table === "games" ? selectedGame : row, error: null }),
        insert,
      };
      if (!["game_prediction_model_versions", "games", "game_prediction_feature_snapshots"].includes(table)) {
        throw new Error(`Unexpected capture table: ${table}`);
      }
      return builder;
    });
    return { client: { from } as never, insert, from };
  }

  afterEach(() => {
    vi.useRealTimers();
    fetchInputs.mockReset();
  });

  it("keeps one immutable v7 feature snapshot, with no serving writes, and reuses it across calls", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    fetchInputs.mockResolvedValue({ game });
    const capture = await loadCapture();
    const { client, from, insert } = fixture();
    const first = await capture({ client, gameId });
    const second = await capture({ client, gameId });
    expect(first).toMatchObject({ status: "captured_not_published", duplicate: false });
    expect(second).toEqual({ ...first, duplicate: true });
    expect(fetchInputs).toHaveBeenCalledExactlyOnceWith(client, gameId, {
      sourceAsOfDate: "2026-11-17", predictionCutoffAt: now, admitTargetGameLineup: true,
    });
    expect(insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      feature_set_version: "game_features_v7_confirmed_lines_goalies",
      model_version: expect.stringMatching(/_h0_shadow_v1$/),
      metadata: expect.objectContaining({ publishable: false, source_read_finished_at: now }),
    }));
    expect(new Set(from.mock.calls.map(([table]) => table))).toEqual(new Set([
      "game_prediction_model_versions", "games", "game_prediction_feature_snapshots",
    ]));
  });

  it("reads back and verifies the row if a concurrent request won the same primary key", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    fetchInputs.mockResolvedValue({ game });
    const capture = await loadCapture();
    const { client } = fixture({ concurrent: true });
    expect(await capture({ client, gameId })).toMatchObject({ status: "captured_not_published", duplicate: true });
  });

  it("refuses a late persisted row instead of claiming successful pregame capture", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    fetchInputs.mockResolvedValue({ game });
    const capture = await loadCapture();
    const { client } = fixture({ createdAt: game.startTime });
    expect(await capture({ client, gameId })).toMatchObject({ status: "refused", reason: "snapshot_identity_or_timing_unverified" });
  });

  it("writes nothing if source reads cross puck drop", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    fetchInputs.mockImplementation(async () => {
      vi.setSystemTime(new Date(game.startTime));
      return { game };
    });
    const capture = await loadCapture();
    const { client, insert } = fixture();
    expect(await capture({ client, gameId })).toMatchObject({ status: "refused", reason: "not_live_h0" });
    expect(insert).not.toHaveBeenCalled();
  });

  it("requires a fifteen-minute buffer both before source acquisition and before insert", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-18T00:15:00.000Z"));
    const capture = await loadCapture();
    const lateAtDispatch = fixture();
    expect(await capture({ client: lateAtDispatch.client, gameId })).toMatchObject({ status: "refused", reason: "not_live_h0" });
    expect(fetchInputs).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(now));
    fetchInputs.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-11-18T00:16:00.000Z"));
      return { game };
    });
    const overrun = fixture();
    expect(await capture({ client: overrun.client, gameId })).toMatchObject({ status: "refused", reason: "not_live_h0" });
    expect(overrun.insert).not.toHaveBeenCalled();
  });

  it("refuses another hockey day and existing production without fetching inputs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
    const capture = await loadCapture();
    const wrongDay = fixture({ selectedGame: { ...game, date: "2026-11-18" } });
    expect(await capture({ client: wrongDay.client, gameId })).toMatchObject({ status: "refused", reason: "not_live_h0" });
    const production = fixture({ production: true });
    expect(await capture({ client: production.client, gameId })).toMatchObject({ status: "refused", reason: "production_model_present" });
    expect(fetchInputs).not.toHaveBeenCalled();
    expect(wrongDay.insert).not.toHaveBeenCalled();
    expect(production.insert).not.toHaveBeenCalled();
  });
});
