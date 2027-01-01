import { describe, expect, it } from "vitest";

import {
  AVAILABLE_CONTEXTUAL_RANKING_METRIC_KEYS,
  CONTEXTUAL_RANKING_METRIC_DEFINITIONS,
  getContextualRankingMetricDefinition,
} from "./metricDefinitions";

describe("metricDefinitions", () => {
  it("publishes shot attempts only through the selected-window ICF rolling family", () => {
    const definition = getContextualRankingMetricDefinition(
      "shot_attempts_per_60",
    );

    expect(definition?.availabilityStatus).toBe("available");
    expect(AVAILABLE_CONTEXTUAL_RANKING_METRIC_KEYS).toContain(
      "shot_attempts_per_60",
    );
    expect(definition?.sourceTable).toBe("rolling_player_game_metrics");
    expect(definition?.sourceFields).toContain(
      "shot_attempts_per_60_{window}",
    );
    expect(definition?.sourceFields).not.toContain(
      "rolling_player_game_metrics.cf_*",
    );
    expect(definition?.sourceFields).not.toContain(
      "wgo_skater_stats.sat_for",
    );
    expect(definition?.metadata).toMatchObject({
      semanticSource: "nst_icf",
      windowSource: "player_last_n_games_played",
    });
    expect(definition?.denominatorKey).toBe("toi_seconds");
    expect(definition?.denominatorDescription).toMatch(/TOI seconds/);
    expect(definition?.methodologyVersion).toBe("contextual_rankings_v1");
  });

  it("publishes denominator, sample, methodology, and source quality metadata for every metric", () => {
    for (const definition of CONTEXTUAL_RANKING_METRIC_DEFINITIONS) {
      expect(definition.applicableStrengthStates.length).toBeGreaterThan(0);
      expect(definition.denominatorKey).not.toBe("");
      expect(definition.denominatorDescription).not.toBe("");
      expect(definition.sampleRequirements.minimumGp).toBeGreaterThanOrEqual(0);
      expect(definition.sampleRequirements.minimumToiSeconds).toBeGreaterThanOrEqual(0);
      expect(definition.sampleRequirements.windowSource).not.toBe("");
      expect(definition.methodologyVersion).toBe(
        ["expected_shooting_percentage", "sax_percentage"].includes(definition.metricKey) ? "contextual_rankings_v2" : "contextual_rankings_v1",
      );
      expect(Array.isArray(definition.sourceQualityFlags)).toBe(true);
    }

    expect(
      getContextualRankingMetricDefinition("hits_per_60")?.sourceQualityFlags,
    ).toContain("rink_scorekeeper_sensitive_unadjusted");
    expect(
      getContextualRankingMetricDefinition("blocks_per_60")?.sourceQualityFlags,
    ).toContain("rink_scorekeeper_sensitive_unadjusted");
    expect(
      getContextualRankingMetricDefinition("mcm_score")?.sourceQualityFlags,
    ).toContain("rink_scorekeeper_sensitive_unadjusted");
    expect(
      getContextualRankingMetricDefinition("beast_tier")?.sourceQualityFlags,
    ).toContain("rink_scorekeeper_sensitive_unadjusted");
  });

  it("keeps xG shot-quality metrics available and denominator-matched to unblocked attempts", () => {
    const ixg = getContextualRankingMetricDefinition("ixg_per_60");
    const expectedShooting = getContextualRankingMetricDefinition(
      "expected_shooting_percentage",
    );
    const sax = getContextualRankingMetricDefinition("sax_percentage");

    expect(ixg?.availabilityStatus).toBe("available");
    expect(ixg?.sourceTable).toBe("rolling_player_game_metrics");
    expect(ixg?.sourceTable).not.toBe("expected_goals");
    expect(ixg?.sourceFields.join(" ")).not.toContain("expected_goals");
    expect(ixg?.metadata).toMatchObject({
      xgSemantic: "shot_quality_probability_sum",
      xgShotUniverse: "fenwick_unblocked",
      sourceExcludes: ["expected_goals"],
    });
    expect(expectedShooting?.availabilityStatus).toBe("available");
    // D5: the provenance is the L6 window-count contract (ixG ÷ iFF), not an
    // iCF alias labelled "verified Fenwick".
    expect(expectedShooting?.metadata).toMatchObject({
      denominatorStatus: "rolling_window_counts_v1",
      xgShotUniverse: "fenwick_unblocked",
    });
    expect(expectedShooting?.denominatorKey).toBe(
      "individual_unblocked_attempts",
    );
    expect(expectedShooting?.sourceFields.join(" ")).not.toContain(
      "shot_attempts_per_60",
    );
    expect(expectedShooting?.sourceFields).toContain(
      "rolling_player_metric_support_payloads.windowCountSupport.last{n}.expected_sh_pct",
    );
    expect(expectedShooting?.sourceQualityFlags).toEqual([
      "rolling_window_counts_v1_fenwick",
    ]);
    expect(sax?.denominatorKey).toBe("individual_unblocked_attempts");
    expect(sax?.availabilityStatus).toBe("available");
    expect(sax?.metadata).toMatchObject({
      denominatorStatus: "rolling_window_counts_v1",
      xgShotUniverse: "fenwick_unblocked",
    });
    expect(sax?.sourceFields.join(" ")).not.toContain("shot_attempts_per_60");
    expect(sax?.sourceQualityFlags).toEqual(["rolling_window_counts_v1_fenwick"]);
  });

  it("labels GAx and Unrealized xG as goal counts with separate per-60 metrics (decision 75)", () => {
    for (const key of ["goals_above_expected", "unrealized_xg"]) {
      const definition = getContextualRankingMetricDefinition(key);
      expect(definition?.isRateStat).toBe(false);
      expect(definition?.metadata).toMatchObject({ unit: "goals" });
      expect(definition?.sourceFields.join(" ")).not.toContain("_total_{window}");
    }
    for (const key of ["goals_above_expected_per_60", "unrealized_xg_per_60"]) {
      const definition = getContextualRankingMetricDefinition(key);
      expect(definition?.isRateStat).toBe(true);
      expect(definition?.availabilityStatus).toBe("available");
      expect(definition?.metadata).toMatchObject({ unit: "goals_per_60" });
    }
  });

  it("publishes penalties taken as a selected-window lower-is-better rolling metric", () => {
    const definition = getContextualRankingMetricDefinition(
      "penalties_taken_per_60",
    );

    expect(definition?.availabilityStatus).toBe("available");
    expect(definition?.higherIsBetter).toBe(false);
    expect(definition?.sourceTable).toBe("rolling_player_game_metrics");
    expect(definition?.sourceFields).toContain(
      "rolling_player_game_metrics.penalties_taken_per_60_{window}",
    );
    expect(definition?.metadata).toMatchObject({
      numeratorSource: "NST total_penalties",
    });
  });

  it("publishes PP points through verified rolling PP point and PP TOI fields", () => {
    const definition = getContextualRankingMetricDefinition("pp_points_per_60");

    expect(definition?.availabilityStatus).toBe("available");
    expect(AVAILABLE_CONTEXTUAL_RANKING_METRIC_KEYS).toContain(
      "pp_points_per_60",
    );
    expect(definition?.defaultStrengthState).toBe("pp");
    expect(definition?.applicableStrengthStates).toEqual(["pp"]);
    expect(definition?.sourceTable).toBe("rolling_player_game_metrics");
    expect(definition?.sourceFields).toContain("pp_points_total_last{n}");
    expect(definition?.sourceFields).toContain("pp_toi_seconds_total_last{n}");
    expect(definition?.denominatorKey).toBe("pp_toi_seconds");
    expect(definition?.sourceQualityFlags).not.toContain("source_pending");
    expect(definition?.metadata).toMatchObject({
      sourcePromotedAt: "2026-06-24",
    });
  });

  it("labels MCM and BEAST as live composites with PP points included", () => {
    const mcm = getContextualRankingMetricDefinition("mcm_score");
    const beast = getContextualRankingMetricDefinition("beast_tier");

    expect(mcm?.description).not.toContain("Current-contract");
    expect(mcm?.formulaDescription).toContain("including power-play points");
    expect(mcm?.metadata?.componentMetrics).toEqual([
      "sog_per_60",
      "hits_per_60",
      "blocks_per_60",
      "goals_per_60",
      "primary_assists_per_60",
      "points_per_60",
      "pp_points_per_60",
    ]);
    expect(mcm?.metadata?.sourcePendingComponents).toEqual([]);
    expect(beast?.description).not.toContain("Current-contract");
    expect(beast?.formulaDescription).toContain("including power-play points");
    expect(beast?.metadata?.sourcePendingComponents).toEqual([]);
  });

  it("keeps team-without-player relative 5v5 metrics planned until baselines exist", () => {
    const relGf = getContextualRankingMetricDefinition("rel_5v5_gf_percentage");
    const relXgf = getContextualRankingMetricDefinition("rel_5v5_xgf_percentage");

    expect(relGf?.availabilityStatus).toBe("planned");
    expect(relGf?.sourceTable).toBeNull();
    expect(relGf?.metadata).toMatchObject({
      requiresTeamWithoutPlayerBaseline: true,
      blockedFromLiveMatrix: true,
      requiredFields: [
        "player_5v5_goals_for",
        "player_5v5_goals_against",
        "team_without_player_5v5_goals_for",
        "team_without_player_5v5_goals_against",
        "matched_team_without_player_toi_seconds",
      ],
    });
    expect(relXgf?.availabilityStatus).toBe("planned");
    expect(relXgf?.sourceTable).toBeNull();
    expect(relXgf?.metadata).toMatchObject({
      requiresTeamWithoutPlayerBaseline: true,
      blockedFromLiveMatrix: true,
      requiredFields: [
        "player_5v5_xgf",
        "player_5v5_xga",
        "team_without_player_5v5_xgf",
        "team_without_player_5v5_xga",
        "matched_team_without_player_toi_seconds",
      ],
    });
  });

  it("publishes offense and defensive impact as live composite metric contracts", () => {
    const offense = getContextualRankingMetricDefinition("offense_rating");
    const defense = getContextualRankingMetricDefinition("defense_rating");

    expect(offense?.availabilityStatus).toBe("available");
    expect(offense?.sourceTable).toBe("skater_composite_ratings");
    expect(offense?.denominatorKey).toBe("component_percentiles");
    expect(offense?.metadata).toMatchObject({
      signalType: "contextual_descriptive_composite",
      adjustedImpactStatus: "not_adjusted_impact",
    });
    expect(offense?.sourceFields).toContain(
      "skater_composite_ratings.offense_rating_overall",
    );
    expect(defense?.availabilityStatus).toBe("available");
    expect(defense?.displayName).toBe("Defensive Impact");
    expect(defense?.sourceTable).toBe("skater_composite_ratings");
    expect(defense?.denominatorKey).toBe("component_percentiles");
    expect(defense?.metadata).toMatchObject({
      signalType: "contextual_descriptive_composite",
      adjustedImpactStatus: "blocked_missing_controls",
    });
    expect(String(defense?.metadata?.adjustedImpactBoundary)).toMatch(
      /defense-target controls pass the promotion gate/,
    );
    expect(defense?.sourceQualityFlags).toContain(
      "context_influenced_unadjusted_on_ice",
    );
  });

  it("labels raw on-ice defensive metrics as context influenced until adjusted models exist", () => {
    const xga = getContextualRankingMetricDefinition("xga_per_60");
    const onIceGf = getContextualRankingMetricDefinition("on_ice_gf_percentage");
    const onIceXgf = getContextualRankingMetricDefinition(
      "on_ice_xgf_percentage",
    );

    expect(xga?.availabilityStatus).toBe("available");
    expect(xga?.defaultStrengthState).toBe("5v5");
    expect(xga?.applicableStrengthStates).toEqual(["5v5"]);
    expect(xga?.sourceTable).toBe("rolling_player_game_metrics");
    expect(xga?.metadata).toMatchObject({
      labelScope: "Defensive Impact in Context",
    });
    expect(xga?.metadata?.caveat).toMatch(/teammates/);
    expect(xga?.metadata?.caveat).toMatch(/opponents/);
    expect(xga?.metadata?.caveat).toMatch(/score state/);
    expect(xga?.sourceQualityFlags).toContain(
      "context_influenced_unadjusted_on_ice",
    );
    expect(onIceGf?.availabilityStatus).toBe("available");
    expect(onIceGf?.defaultStrengthState).toBe("ev");
    expect(onIceGf?.applicableStrengthStates).toEqual(["5v5", "ev"]);
    expect(onIceGf?.sourceTable).toBe("rolling_player_game_metrics");
    expect(onIceGf?.sourceQualityFlags).toContain(
      "context_influenced_unadjusted_on_ice",
    );
    expect(onIceXgf?.availabilityStatus).toBe("available");
    expect(onIceXgf?.applicableStrengthStates).toEqual(["5v5"]);
    expect(onIceXgf?.sourceTable).toBe("rolling_player_game_metrics");
    expect(onIceXgf?.sourceQualityFlags).toContain(
      "context_influenced_unadjusted_on_ice",
    );
  });
});

it("T68 CW2403 public metric formula describes the same component-aware blend", () => {
  const copy=getContextualRankingMetricDefinition("results_luck_index")?.formulaDescription;
  expect(copy).toContain("100 × current / baseline");
  expect(copy).toContain("100 + 100 × (current − baseline) / scale");
  expect(copy).toContain("0–200");
  expect(copy).toContain("weighted average of available components");
  expect(copy).toContain("Limit each component to 0–200");
  expect(copy).toContain("A score is shown only when all required weight is present and the baseline passes its checks.");
});
