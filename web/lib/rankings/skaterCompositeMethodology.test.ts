import { describe, expect, it } from "vitest";

import {
  BEAST_TIER_GATES,
  BEAST_TIER_GATES_VERSION,
  DEFENSE_RATING_CONTRACT,
  MCM_COMPONENTS,
  MCM_SCORE_CONTRACT,
  MCM_SOURCE_PENDING_COMPONENTS,
  OFFENSE_RATING_CONTRACT,
  RESULTS_LUCK_BASELINE_PERSISTENCE_CONTRACT,
  RESULTS_LUCK_INDEX_CONTRACT,
  RESULTS_LUCK_SIGNAL_COMPONENTS,
  SKATER_ARCHETYPE_TAG_CONTRACTS,
  SKATER_COMPOSITE_METHODOLOGY_VERSION,
  SKATER_COMPOSITE_SOURCE_TABLE,
} from "./skaterCompositeMethodology";

describe("skaterCompositeMethodology", () => {
  it("defines offense and defense ratings as 0–100 score contracts, not percentiles (decision 74)", () => {
    expect(SKATER_COMPOSITE_SOURCE_TABLE).toBe("skater_composite_ratings");
    expect(OFFENSE_RATING_CONTRACT.scale).toBe("weighted_score_0_to_100");
    expect(OFFENSE_RATING_CONTRACT.componentPolicy).toMatch(/insufficient data/);
    expect(OFFENSE_RATING_CONTRACT.formula).toContain("scoring_rate_score");
    expect(OFFENSE_RATING_CONTRACT.components.chance_creation_score).toContain(
      "ixg_per_60",
    );

    expect(DEFENSE_RATING_CONTRACT.scale).toBe("weighted_score_0_to_100");
    expect(DEFENSE_RATING_CONTRACT.components.suppression_score).toContain(
      "xga_per_60",
    );
    expect(DEFENSE_RATING_CONTRACT.sourceQualityFlags).toContain(
      "context_influenced_unadjusted_on_ice",
    );
    expect(DEFENSE_RATING_CONTRACT.caveats.join(" ")).toMatch(/teammates/);
  });

  it("locks MCM and BEAST around multi-category gates", () => {
    expect(MCM_COMPONENTS.riff).toEqual([
      "sog_per_60",
      "hits_per_60",
      "blocks_per_60",
    ]);
    expect(MCM_COMPONENTS.scoring).toEqual([
      "goals_per_60",
      "primary_assists_per_60",
      "points_per_60",
      "pp_points_per_60",
    ]);
    expect(MCM_SOURCE_PENDING_COMPONENTS).toEqual([]);
    expect(MCM_SCORE_CONTRACT.formula).toContain("average(top_2");
    expect(MCM_SCORE_CONTRACT.formula).toContain("scoring_percentiles");
    expect(MCM_SCORE_CONTRACT.requiredOutputFields).toContain("visible_thresholds");
    expect(MCM_SCORE_CONTRACT.caveats.join(" ")).toContain(
      "Power-play points use verified rolling PP points",
    );

    const beastPlus = BEAST_TIER_GATES[0];
    expect(beastPlus.tier).toBe("BEAST+");
    expect(beastPlus.riffThresholds).toEqual({ count: 3, percentile: 80 });
    expect(beastPlus.scoringThresholds).toEqual({ count: 2, percentile: 75 });
    expect(beastPlus.minimumMcmScore).toBe(88);

    const watch = BEAST_TIER_GATES.at(-1);
    expect(watch?.tier).toBe("MCM Watch");
    expect(watch?.minimumMcmScore).toBeNull();
  });

  it("pins the v3 BEAST gate set kept by decision 143", () => {
    // Decision 74 requires versioned gates on a new scale; decision 143 kept
    // these numbers as v3. Changing any value needs a new version.
    expect(BEAST_TIER_GATES_VERSION).toBe("beast_tier_gates_v3");
    expect(MCM_SCORE_CONTRACT.tierGatesVersion).toBe(BEAST_TIER_GATES_VERSION);
    expect(BEAST_TIER_GATES).toEqual([
      {
        tier: "BEAST+",
        minimumMcmScore: 88,
        riffThresholds: { count: 3, percentile: 80 },
        scoringThresholds: { count: 2, percentile: 75 },
        allCategoryThresholds: { count: 4, percentile: 80 },
      },
      {
        tier: "BEAST",
        minimumMcmScore: 80,
        riffThresholds: { count: 2, percentile: 75 },
        scoringThresholds: { count: 1, percentile: 70 },
        allCategoryThresholds: { count: 4, percentile: 70 },
      },
      {
        tier: "MCM",
        minimumMcmScore: 70,
        riffThresholds: { count: 2, percentile: 70 },
        scoringThresholds: { count: 1, percentile: 60 },
        allCategoryThresholds: null,
      },
      {
        tier: "MCM Watch",
        minimumMcmScore: null,
        riffThresholds: { count: 2, percentile: 60 },
        scoringThresholds: { count: 1, percentile: 60 },
        allCategoryThresholds: null,
      },
    ]);
    expect(SKATER_COMPOSITE_METHODOLOGY_VERSION).toBe("contextual_composites_v5");
  });

  it("documents transparent archetype tags and a non-overlapping luck baseline", () => {
    const playDriver = SKATER_ARCHETYPE_TAG_CONTRACTS.find(
      (tag) => tag.key === "play_driver",
    );
    expect(playDriver?.components).toContain("on_ice_xgf_percentage");
    expect(playDriver?.label).toBe("Play Driver Proxy");
    expect(playDriver?.status).toBe("current_proxy");
    expect(playDriver?.rule).toMatch(/percentile/);
    expect(playDriver?.exactFormulaStatus).toBe("source_pending");
    expect(playDriver?.exactRequiredInputs).toContain(
      "relative_5v5_xgf_percentage",
    );
    for (const tag of SKATER_ARCHETYPE_TAG_CONTRACTS) {
      expect(tag.label).toContain("Proxy");
      expect(tag.exactFormulaStatus).toBe("source_pending");
      expect(tag.exactRequiredInputs.length).toBeGreaterThan(0);
    }

    expect(RESULTS_LUCK_INDEX_CONTRACT.centeredAt).toBe(100);
    expect(RESULTS_LUCK_INDEX_CONTRACT.baseline).toMatch(/excludes/);
    expect(RESULTS_LUCK_SIGNAL_COMPONENTS.map((component) => component.key)).toEqual([
      "goals_above_expected",
      "sax_percentage",
      "ipp",
      "on_ice_shooting_context",
    ]);
    expect(
      RESULTS_LUCK_SIGNAL_COMPONENTS.reduce(
        (sum, component) => sum + component.weight,
        0,
      ),
    ).toBe(1);
    expect(
      RESULTS_LUCK_SIGNAL_COMPONENTS.find((component) => component.key === "ipp")
        ?.sourceFields,
    ).toContain("ipp_points_{window}");
    expect(
      RESULTS_LUCK_SIGNAL_COMPONENTS.find(
        (component) => component.key === "on_ice_shooting_context",
      )?.sourceFields,
    ).toContain("on_ice_sh_pct_{window}");
    expect(RESULTS_LUCK_INDEX_CONTRACT.minimumSampleRules.join(" ")).toMatch(
      /non-overlapping baseline/,
    );
    expect(RESULTS_LUCK_INDEX_CONTRACT.interpretationBands[0]).toMatchObject({
      label: "Running hot",
      min: 120,
    });
    expect(RESULTS_LUCK_BASELINE_PERSISTENCE_CONTRACT.storageTable).toBe(
      "skater_composite_ratings",
    );
    expect(
      RESULTS_LUCK_BASELINE_PERSISTENCE_CONTRACT.requiredProvenanceFields,
    ).toContain("baselineWindowExcluded");
    expect(
      RESULTS_LUCK_BASELINE_PERSISTENCE_CONTRACT.blockedSourceTables[0],
    ).toMatchObject({
      table: "player_baselines",
    });
  });
});

it("T68 CW2403 formula copy distinguishes ratio and signed components and weighted available blend", () => {
  const copy=RESULTS_LUCK_INDEX_CONTRACT.formula;
  expect(copy).toContain("100 × current / baseline");
  expect(copy).toContain("100 + 100 × (current − baseline) / scale");
  expect(copy).toContain("0–200");
  expect(copy).toContain("weighted average of available components");
  expect(copy).toContain("Limit each component to 0–200");
  expect(copy).toContain("A score is shown only when all required weight is present and the baseline passes its checks.");
});
