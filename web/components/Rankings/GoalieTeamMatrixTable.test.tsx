import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GoalieMatrixResponse } from "lib/rankings/goalieMatrix";
import type { TeamMatrixResponse } from "lib/rankings/teamMatrix";
import {
  TEAM_ADJUSTED_STYLE_SOURCE_CONTRACTS,
  TEAM_STYLE_SOURCE_CONTRACT,
} from "lib/rankings/teamStyleMethodology";

import GoalieMatrixTable from "./GoalieMatrixTable";
import TeamMatrixTable from "./TeamMatrixTable";

// Score labels render the % sign in its own span (hidden in the compact heatmap).
const scoreText = (label: string) => (_content: string, element: Element | null) =>
  element?.tagName === "STRONG" && element.textContent === label;

afterEach(() => {
  cleanup();
});

function goalieCell(
  metricKey: keyof GoalieMatrixResponse["rows"][number]["metrics"],
  overrides: Partial<GoalieMatrixResponse["rows"][number]["metrics"][typeof metricKey]> = {},
) {
  return {
    metricKey,
    rawValue: 0.925,
    formattedValue: ".925",
    rank: 3,
    percentile: 88.4,
    qualifiedPeerCount: 42,
    lowerIsBetter: false,
    ...overrides,
  };
}

const goaliePayload: GoalieMatrixResponse = {
  success: true,
  request: {
    season: 20252026,
    asOfDate: null,
    window: "season",
    strength: "all",
    metric: "save_percentage",
    sortDirection: "desc",
    role: "all",
    minStarts: 1,
    minShots: 300,
    team: null,
    search: null,
    page: 1,
    pageSize: 10,
  },
  rows: [
    {
      entity: {
        id: 31,
        name: "Test Goalie",
        position: "G",
        imageUrl: null,
      },
      team: {
        id: 1,
        abbreviation: "TST",
        name: "Test Team",
      },
      sample: {
        gamesPlayed: 12,
        gamesStarted: 10,
        shotsAgainst: 320,
        toiSeconds: 36000,
        minimumSampleMet: true,
        confidence: "high",
      },
      role: {
        deploymentBucket: "g1_workhorse",
        deploymentLabel: "G1 Workhorse",
        deploymentSource: "goalie_start_projections.season_start_pct",
        rawStartShare: 0.83,
        adjustedStartShare: 1,
        coreStartShare: 1,
        coreGoalieIds: [31, 32],
        excludedTeamStarts: 2,
        roleConfidence: "high",
        roleNotes: [
          "Raw window share uses 10 starts out of 12 team starts.",
          "Adjusted core share uses inferred top-two goalie starts only (10 starts).",
          "Projected season start share is available and remains the primary role source.",
        ],
        windowStartShare: 0.83,
        startShareLast10: 0.7,
        seasonStartShare: 0.65,
        startProbability: 0.7,
        projectedGsaaPer60: 0.2,
        confirmedStatus: true,
      },
      sort: {
        metricKey: "save_percentage",
        rank: 3,
        percentile: 88.4,
      },
      metrics: {
        save_percentage: goalieCell("save_percentage"),
        relative_save_percentage: goalieCell("relative_save_percentage", {
          rawValue: 0.027,
          formattedValue: "2.7%",
          rank: 7,
          percentile: 84,
        }),
        gsax: goalieCell("gsax", {
          rawValue: null,
          formattedValue: null,
          rank: null,
          percentile: null,
        }),
        gsaa_per_60: goalieCell("gsaa_per_60", {
          rawValue: 0,
          formattedValue: "0.00",
          rank: 18,
          percentile: 50,
        }),
        xga_per_shot_against: goalieCell("xga_per_shot_against", {
          rawValue: 0.092,
          formattedValue: "0.092",
          rank: 12,
          percentile: 70,
        }),
        goalie_value_signal: goalieCell("goalie_value_signal", {
          rawValue: 1.4,
          formattedValue: "1.4",
          rank: 8,
          percentile: 82,
        }),
        high_danger_save_percentage: goalieCell("high_danger_save_percentage", {
          rawValue: 0.818,
          formattedValue: "81.8%",
          rank: 9,
          percentile: 78,
        }),
        quality_start_pct: goalieCell("quality_start_pct"),
        really_bad_start_rate: goalieCell("really_bad_start_rate", {
          rawValue: 0.1,
          formattedValue: "10.0%",
          rank: 5,
          percentile: 80,
          lowerIsBetter: true,
        }),
        fhfh_5v5_bad_start_rate: goalieCell("fhfh_5v5_bad_start_rate", {
          rawValue: null,
          formattedValue: null,
          rank: null,
          percentile: null,
          qualifiedPeerCount: 0,
        }),
        steal_rate: goalieCell("steal_rate"),
        start_share: goalieCell("start_share"),
      },
      warnings: [],
    },
  ],
  meta: {
    generatedAt: "2026-06-13T12:00:00.000Z",
    rowCount: 1,
    totalRankedRows: 42,
    page: 1,
    pageSize: 10,
    pageCount: 1,
    snapshotDate: "2026-06-13",
    latestAvailableSnapshotDate: "2026-06-13",
    sourceTables: ["goalie_stats_unified"],
    metricColumns: [
      {
        metricKey: "really_bad_start_rate",
        label: "RBS%",
        description: "Really bad start rate",
        lowerIsBetter: true,
        source: "goalieMethodology",
      },
      {
        metricKey: "save_percentage",
        label: "SV%",
        description: "Save percentage",
        lowerIsBetter: false,
        source: "goalie_stats_unified",
      },
      {
        metricKey: "relative_save_percentage",
        label: "Rel SV%",
        description: "Relative save percentage",
        lowerIsBetter: false,
        source: "goalie_stats_unified same-team baseline",
      },
      {
        metricKey: "gsax",
        label: "GSAx",
        description: "Goals saved above expected",
        lowerIsBetter: false,
        source: "goalie_stats_unified",
      },
      {
        metricKey: "xga_per_shot_against",
        label: "xGA/Shot",
        description: "Shot-quality workload",
        lowerIsBetter: false,
        source:
          "goalie_stats_unified.nst_5v5_counts_xg_against / nst_5v5_counts_shots_against",
      },
      {
        metricKey: "high_danger_save_percentage",
        label: "HD SV%",
        description: "High-danger save percentage",
        lowerIsBetter: false,
        source: "goalie_stats_unified.nst_5v5_counts_hd_sv_percentage",
      },
    ],
    sourceWarnings: [],
    sourcePendingMetricContracts: [
      {
        metricKey: "under_pressure_profile",
        label: "Under Pressure",
        status: "source_pending",
        reason: "Pressure-quadrant source rows are not published.",
        requiredFields: ["pressure labels", "save outcomes"],
      },
    ],
  },
};

function teamCell(
  metricKey: keyof TeamMatrixResponse["rows"][number]["metrics"],
  overrides: Partial<TeamMatrixResponse["rows"][number]["metrics"][typeof metricKey]> = {},
) {
  return {
    rawValue: 2.85,
    formattedValue: "2.85",
    rank: 4,
    percentile: 84.2,
    qualifiedPeerCount: 32,
    lowerIsBetter: false,
    ...overrides,
  };
}

const teamUnitCoverage: TeamMatrixResponse["rows"][number]["unitUsage"]["coverage"] = {
  forwardTopLoad: {
    games: 20,
    latestDate: "2026-06-13",
    snapshotDate: "2026-06-22",
    status: "complete",
    warnings: [],
  },
  defensePairTopLoad: {
    games: 20,
    latestDate: "2026-06-13",
    snapshotDate: "2026-06-22",
    status: "complete",
    warnings: [],
  },
  pp1Pp2UsageShare: {
    games: 20,
    latestDate: "2026-06-13",
    snapshotDate: "2026-06-22",
    status: "complete",
    warnings: [],
  },
};

const teamUnitLabels: TeamMatrixResponse["rows"][number]["unitUsage"]["labels"] = {
  forwardTopLoad: {
    label: "Forward top load coverage-qualified",
    coverageQualified: true,
    minimumGames: 3,
    reason: "20 complete resolved games support this unit-usage label.",
  },
  defensePairTopLoad: {
    label: "Defense pair top load coverage-qualified",
    coverageQualified: true,
    minimumGames: 3,
    reason: "20 complete resolved games support this unit-usage label.",
  },
  pp1Pp2UsageShare: {
    label: "PP1/PP2 usage share coverage-qualified",
    coverageQualified: true,
    minimumGames: 3,
    reason: "20 complete resolved games support this unit-usage label.",
  },
};

const teamPayload: TeamMatrixResponse = {
  success: true,
  request: {
    season: 20252026,
    asOfDate: null,
    metric: "off_rating",
    sortDirection: "desc",
    search: null,
    page: 1,
    pageSize: 10,
  },
  rows: [
    {
      team: {
        id: 1,
        abbreviation: "TST",
        name: "Test Team",
      },
      record: {
        latestPowerDate: "2026-06-13",
        styleSnapshotDate: "2026-06-13",
        styleGames: 20,
        ppTier: 1,
        pkTier: 2,
        trend10: 1.2,
      },
      style: {
        label: "High Event",
        descriptorType: "raw_contextual",
        displayLabel: "High Event (raw/contextual)",
        adjustedTargetLabel: "Score- and venue-adjusted 5v5 team style",
        adjustedStatus: "source_pending",
        interpretation:
          "Environment descriptor from current raw/contextual 5v5 inputs; not a coach/system claim.",
        paceAxis: "Fast",
        controlAxis: "Control",
        xgForPercentage: 0.55,
        eventRate: 6.1,
        shotQuality: null,
        source: "team_underlying_stats_summary",
        adjusted: false,
      },
      luck: {
        finishingLuck: 2,
        saveLuck: -1,
        netGoalsAboveExpected: 1,
      },
      context: {
        games: 20,
        latestDate: "2026-06-13",
        oneGoalGameRate: 45,
        homeRoadPointPctGap: 12.5,
        powerPlayOpportunityRate: 3.4,
        penaltiesTakenPer60: 4.2,
      },
      unitUsage: {
        games: 20,
        latestDate: "2026-06-13",
        snapshotDate: "2026-06-22",
        forwardTopLoadIndex: 56.2,
        defensePairTopLoadIndex: 49.4,
        pp1Pp2UsageShare: 91.5,
        coverage: teamUnitCoverage,
        labels: teamUnitLabels,
      },
      sort: {
        metricKey: "off_rating",
        rank: 4,
        percentile: 84.2,
      },
      metrics: {
        off_rating: teamCell("off_rating"),
        def_rating: teamCell("def_rating"),
        xgf60: teamCell("xgf60"),
        xga60: teamCell("xga60", {
          lowerIsBetter: true,
          rawValue: 2.2,
          formattedValue: "2.20",
          rank: 5,
          percentile: 80,
        }),
        xgf_percentage: teamCell("xgf_percentage"),
        shot_quality: teamCell("shot_quality", {
          rawValue: null,
          formattedValue: null,
          rank: null,
          percentile: null,
        }),
        event_rate: teamCell("event_rate"),
        finishing_luck: teamCell("finishing_luck"),
        save_luck: teamCell("save_luck"),
        net_luck: teamCell("net_luck"),
        pace_rating: teamCell("pace_rating"),
        special_rating: teamCell("special_rating"),
        one_goal_game_rate: teamCell("one_goal_game_rate", {
          rawValue: 45,
          formattedValue: "45.0%",
          rank: 10,
          percentile: 70,
        }),
        home_road_point_pct_gap: teamCell("home_road_point_pct_gap", {
          rawValue: 12.5,
          formattedValue: "12.50",
          rank: 7,
          percentile: 78,
        }),
        pp_opportunity_rate: teamCell("pp_opportunity_rate", {
          rawValue: 3.4,
          formattedValue: "3.40",
          rank: 5,
          percentile: 84,
        }),
        penalties_taken_per_60: teamCell("penalties_taken_per_60", {
          rawValue: 4.2,
          formattedValue: "4.20",
          rank: 15,
          percentile: 55,
          lowerIsBetter: true,
        }),
        forward_top_load_index: teamCell("forward_top_load_index", {
          rawValue: 56.2,
          formattedValue: "56.2%",
          rank: 8,
          percentile: 76,
        }),
        defense_pair_top_load_index: teamCell("defense_pair_top_load_index", {
          rawValue: 49.4,
          formattedValue: "49.4%",
          rank: 11,
          percentile: 66,
        }),
        pp1_pp2_usage_share: teamCell("pp1_pp2_usage_share", {
          rawValue: 91.5,
          formattedValue: "91.5%",
          rank: 4,
          percentile: 88,
        }),
      },
      warnings: ["raw score-and-venue adjustment unavailable"],
    },
  ],
  meta: {
    generatedAt: "2026-06-13T12:00:00.000Z",
    rowCount: 1,
    totalRankedRows: 32,
    page: 1,
    pageSize: 10,
    pageCount: 1,
    snapshotDate: "2026-06-13",
    latestAvailableSnapshotDate: "2026-06-13",
    styleSnapshotDate: "2026-06-13",
    sourceTables: ["team_power_ratings_daily", "wgo_team_stats", "games", "team_unit_toi"],
    sourceWarnings: [],
    teamStyleContract: TEAM_STYLE_SOURCE_CONTRACT,
    sourcePendingMetricContracts: TEAM_ADJUSTED_STYLE_SOURCE_CONTRACTS,
    metricColumns: [
      {
        metricKey: "off_rating",
        label: "Off Rating",
        description: "Offensive rating",
        lowerIsBetter: false,
        source: "team_power_ratings_daily",
      },
      {
        metricKey: "xga60",
        label: "xGA/60",
        description: "Expected goals against",
        lowerIsBetter: true,
        source: "team_power_ratings_daily",
      },
      {
        metricKey: "shot_quality",
        label: "Shot Quality",
        description: "Shot quality",
        lowerIsBetter: false,
        source: "teamStyleMethodology",
      },
      {
        metricKey: "one_goal_game_rate",
        label: "1-Goal%",
        description: "One-goal game rate",
        lowerIsBetter: false,
        source: "wgo_team_stats + games",
      },
      {
        metricKey: "home_road_point_pct_gap",
        label: "Home Edge",
        description: "Home point gap",
        lowerIsBetter: false,
        source: "wgo_team_stats",
      },
      {
        metricKey: "pp_opportunity_rate",
        label: "PP Opp/G",
        description: "Power-play opportunities",
        lowerIsBetter: false,
        source: "wgo_team_stats",
      },
      {
        metricKey: "penalties_taken_per_60",
        label: "Pen/60",
        description: "Penalties taken",
        lowerIsBetter: true,
        source: "wgo_team_stats",
      },
      {
        metricKey: "forward_top_load_index",
        label: "Fwd Top Load",
        description: "Forward top load",
        lowerIsBetter: false,
        source: "team_unit_toi",
      },
      {
        metricKey: "defense_pair_top_load_index",
        label: "Pair Top Load",
        description: "Defense pair top load",
        lowerIsBetter: false,
        source: "team_unit_toi",
      },
      {
        metricKey: "pp1_pp2_usage_share",
        label: "PP1/PP2 Share",
        description: "PP1/PP2 usage",
        lowerIsBetter: false,
        source: "team_unit_toi",
      },
    ],
  },
};

describe("GoalieMatrixTable and TeamMatrixTable", () => {
  it("renders goalie metric cells with percentile, rank, raw value, and source-pending state", () => {
    const onSelectGoalie = vi.fn();
    render(
      <GoalieMatrixTable
        payload={goaliePayload}
        isLoading={false}
        selectedGoalieId={31}
        onSelectGoalie={onSelectGoalie}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByText("Rank")).toBeTruthy();
    expect(screen.getByText("Test Goalie")).toBeTruthy();
    expect(screen.getByText(/Roles use this season/).textContent).toContain("selected game window. Workload notes");
    expect(screen.getByLabelText(/^G1 Workhorse role/)).toBeTruthy();
    expect(screen.getByText("83.0%")).toBeTruthy();
    expect(screen.getByText("100.0%")).toBeTruthy();
    expect(screen.getByLabelText("G1 Workhorse role, high confidence")).toBeTruthy();
    expect(screen.getByText(scoreText("88%"))).toBeTruthy();
    expect(screen.getByText("xGA/Shot")).toBeTruthy();
    expect(screen.getByText("0.092")).toBeTruthy();
    expect(screen.getByText("HD SV%")).toBeTruthy();
    expect(screen.getByText("81.8%")).toBeTruthy();
    expect(
      screen.getByText(/Not published yet: Under Pressure/),
    ).toBeTruthy();
    expect(screen.getAllByText("#3").length).toBeGreaterThan(0);
    expect(screen.getByText(".925")).toBeTruthy();
    expect(screen.getAllByLabelText("Source pending").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Goalie source state legend")).toBeTruthy();
    expect(screen.getAllByText("N/A").length).toBeGreaterThan(0);
    expect(screen.getByLabelText(/SV%.*Value \.925.*Rank 3.*Percentile 88%/)).toBeTruthy();
    const selectGoalie = screen.getByRole("button", {
      name: "Select Test Goalie",
    });
    expect(selectGoalie.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(selectGoalie);
    expect(onSelectGoalie).toHaveBeenCalledWith(31);
  });

  it("labels a row below the visible sample floor as insufficient, not source pending (decision 98)", () => {
    const row = goaliePayload.rows[0];
    render(
      <GoalieMatrixTable
        payload={{
          ...goaliePayload,
          rows: [{
            ...row,
            sample: { ...row.sample, gamesStarted: 3, minimumSampleMet: false, confidence: "low" },
            sort: { ...row.sort, rank: null, percentile: null },
            metrics: {
              ...row.metrics,
              save_percentage: goalieCell("save_percentage", {
                rank: null, percentile: null, qualifiedPeerCount: 0,
              }),
            },
            warnings: ["sample_below_minimum"],
          }],
          meta: {
            ...goaliePayload.meta,
            sampleFloor: {
              minStarts: 5,
              minShots: 100,
              label: 'Ranked at 5+ starts and 100+ shots against; lower rows show "Insufficient sample".',
            },
          },
        }}
        isLoading={false}
        selectedGoalieId={null}
        onSelectGoalie={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getAllByLabelText("Insufficient sample").length).toBeGreaterThan(0);
    expect(screen.queryAllByLabelText("Source pending")).toHaveLength(0);
    expect(screen.queryAllByLabelText("No sample")).toHaveLength(0);
    // The raw value stays visible; only rank and percentile are withheld.
    expect(screen.getByText(".925")).toBeTruthy();
    expect(screen.getByText(/Ranked at 5\+ starts and 100\+ shots against/)).toBeTruthy();
  });

  it("renders goalie stale-source state from matrix freshness metadata", () => {
    render(
      <GoalieMatrixTable
        payload={{
          ...goaliePayload,
          meta: {
            ...goaliePayload.meta,
            snapshotDate: "2026-06-12",
            latestAvailableSnapshotDate: "2026-06-13",
          },
        }}
        isLoading={false}
        selectedGoalieId={31}
        onSelectGoalie={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getAllByLabelText("Stale source").length).toBeGreaterThan(0);
    expect(
      screen.getAllByLabelText(
        /Snapshot is older than latest available goalie matrix snapshot/,
      ).length,
    ).toBeGreaterThan(0);
  });

  it("renders team metric cells with lower-is-better semantics and source-pending state", () => {
    const onSelectTeam = vi.fn();
    render(
      <TeamMatrixTable
        payload={teamPayload}
        isLoading={false}
        selectedTeam="TST"
        onSelectTeam={onSelectTeam}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByText("Rank")).toBeTruthy();
    expect(screen.getByText("High Event")).toBeTruthy();
    expect(screen.getByTitle(/not a coach\/system claim/)).toBeTruthy();
    expect(screen.getAllByText(scoreText("84%")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("#4").length).toBeGreaterThan(0);
    expect(screen.getByText("2.85")).toBeTruthy();
    expect(screen.getByText(scoreText("80%"))).toBeTruthy();
    expect(screen.getAllByText("#5").length).toBeGreaterThan(0);
    expect(screen.getByText("2.20")).toBeTruthy();
    expect(screen.getByText("1-Goal%")).toBeTruthy();
    expect(screen.getByText("45.0%")).toBeTruthy();
    expect(screen.getByText("Home Edge")).toBeTruthy();
    expect(screen.getByText("12.50")).toBeTruthy();
    expect(screen.getByText("PP Opp/G")).toBeTruthy();
    expect(screen.getByText("3.40")).toBeTruthy();
    expect(screen.getByText("Pen/60")).toBeTruthy();
    expect(screen.getByText("4.20")).toBeTruthy();
    expect(screen.getByText("Fwd Top Load")).toBeTruthy();
    expect(screen.getByText("56.2%")).toBeTruthy();
    expect(screen.getByText("Pair Top Load")).toBeTruthy();
    expect(screen.getByText("49.4%")).toBeTruthy();
    expect(screen.getByText("PP1/PP2 Share")).toBeTruthy();
    expect(screen.getByText("91.5%")).toBeTruthy();
    expect(screen.getByText(/Not published yet:/)).toBeTruthy();
    expect(screen.getAllByLabelText("Source pending").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Team style is not adjusted for score or venue.").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Team source state legend")).toBeTruthy();
    expect(screen.getByLabelText(/xGA\/60.*Value 2\.20.*Rank 5.*Lower raw values are better/)).toBeTruthy();
    const selectTeam = screen.getByRole("button", {
      name: "Select Test Team",
    });
    expect(selectTeam.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(selectTeam);
    expect(onSelectTeam).toHaveBeenCalledWith("TST");
  });

  it("renders team stale-source state when style source lags power snapshot", () => {
    render(
      <TeamMatrixTable
        payload={{
          ...teamPayload,
          rows: [
            {
              ...teamPayload.rows[0],
              record: {
                ...teamPayload.rows[0].record,
                latestPowerDate: "2026-06-13",
                styleSnapshotDate: "2026-06-11",
              },
              metrics: {
                ...teamPayload.rows[0].metrics,
                shot_quality: teamCell("shot_quality", {
                  rawValue: 0.092,
                  formattedValue: "0.092",
                  rank: 12,
                  percentile: 58,
                }),
              },
            },
          ],
        }}
        isLoading={false}
        selectedTeam="TST"
        onSelectTeam={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Stale source")).toBeTruthy();
    expect(
      screen.getByLabelText(
        /Team style source 2026-06-11 differs from team power snapshot 2026-06-13/,
      ),
    ).toBeTruthy();
  });

  it("distinguishes missing team unit coverage from a low top-load value", () => {
    render(
      <TeamMatrixTable
        payload={{
          ...teamPayload,
          request: {
            ...teamPayload.request,
            metric: "forward_top_load_index",
          },
          rows: [
            {
              ...teamPayload.rows[0],
              unitUsage: {
                ...teamPayload.rows[0].unitUsage,
                forwardTopLoadIndex: null,
                coverage: {
                  ...teamPayload.rows[0].unitUsage.coverage,
                  forwardTopLoad: {
                    games: 0,
                    latestDate: null,
                    snapshotDate: "2026-06-22",
                    status: "source_gap",
                    warnings: ["forward_lines_unresolved"],
                  },
                },
              },
              metrics: {
                ...teamPayload.rows[0].metrics,
                forward_top_load_index: teamCell("forward_top_load_index", {
                  rawValue: null,
                  formattedValue: null,
                  rank: null,
                  percentile: null,
                }),
              },
            },
          ],
        }}
        isLoading={false}
        selectedTeam="TST"
        onSelectTeam={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("No unit coverage")).toBeTruthy();
    expect(
      screen.getByLabelText(
        /Fwd Top Load.*Line usage no data; 0 resolved games; latest none.*Line-usage coverage: Forward lines unresolved/,
      ),
    ).toBeTruthy();
  });
});

describe("C8 goalie percentile display",()=>{
  it.each([[4,99.6,"N/A"],[5,99.6,"99%"],[9,0.4,"1%"],[10,49.5,"50%"],[10,100,"100%"],[10,0,"0%"],[undefined,90,"N/A"],[NaN,90,"N/A"],[-1,90,"N/A"]] as const)("keeps honest goalie presentation %s %s", (count,percentile,label)=>{
    const fixture=structuredClone(goaliePayload), cell=fixture.rows[0].metrics.save_percentage;
    Object.assign(cell,{qualifiedPeerCount:count,percentile,rank:3});
    const before=JSON.stringify(fixture);
    render(<GoalieMatrixTable payload={fixture} isLoading={false} selectedGoalieId={31} onSelectGoalie={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} displayMode="both"/>);
    const element=screen.getByLabelText(/SV%.*Value \.925.*Rank 3/);
    expect(element.querySelector("strong")?.textContent).toBe(label);
    expect(element.textContent).toContain("#3");
    expect(element.textContent).toContain(".925");
    expect(element.getAttribute("title")).toContain("Percentile "+label);
    if(label==="N/A") expect(element.className).toMatch(/scoreToneMuted/);
    if(count===4 || count===5 || count===9) expect(element.textContent).toContain(count+" peers");
    if(count===undefined || count===-1 || Number.isNaN(count)) expect(element.textContent).toContain("Peer count unknown");
    expect(JSON.stringify(fixture)).toBe(before);
  });
});

describe("C8 team percentile display",()=>{
  it.each([[4,99.6,"N/A"],[5,99.6,"99%"],[9,0.4,"1%"],[10,49.5,"50%"],[10,100,"100%"],[10,0,"0%"],[undefined,90,"N/A"],[NaN,90,"N/A"],[-1,90,"N/A"]] as const)("keeps honest team presentation %s %s", (count,percentile,label)=>{
    const fixture=structuredClone(teamPayload), cell=fixture.rows[0].metrics.off_rating;
    Object.assign(cell,{qualifiedPeerCount:count,percentile,rank:3});
    const before=JSON.stringify(fixture);
    render(<TeamMatrixTable payload={fixture} isLoading={false} selectedTeam="TST" onSelectTeam={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} displayMode="both"/>);
    const element=screen.getByLabelText(/Off Rating.*Value.*Rank 3.*Percentile/);
    expect(element.querySelector("strong")?.textContent).toBe(label);
    expect(element.textContent).toContain("#3");
    expect(element.textContent).toContain(cell.formattedValue);
    expect(element.getAttribute("title")).toContain("Percentile "+label);
    if(label==="N/A") expect(element.className).toMatch(/scoreToneMuted/);
    if(count===4 || count===5 || count===9) expect(element.textContent).toContain(count+" peers");
    if(count===undefined || count===-1 || Number.isNaN(count)) expect(element.textContent).toContain("Peer count unknown");
    expect(JSON.stringify(fixture)).toBe(before);
  });
});


it("T56 gives truthful PP unit coverage, not a guarantee; leaves 5v5 wording intact",()=>{
  render(<TeamMatrixTable payload={teamPayload} isLoading={false} selectedTeam="TST" onSelectTeam={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  expect(screen.getByLabelText(/PP1\/PP2 Share.*Recorded PP unit usage; 20 games with a recorded share; latest 2026-06-13. Full coverage not verified\./)).toBeTruthy();
  expect(screen.getByLabelText(/Fwd Top Load.*Line usage complete; 20 resolved games/)).toBeTruthy();
});

it("T68 goalie row explanation shows only already-loaded value, rank, sample and source", () => {
  const onSelectGoalie=vi.fn();
  render(<GoalieMatrixTable payload={goaliePayload} isLoading={false} selectedGoalieId={31} onSelectGoalie={onSelectGoalie} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  const button=screen.getByRole("button",{name:"Explain Test Goalie"});
  expect(button.closest('[class*="playerIdentity"]')?.querySelector("strong")?.textContent).toBe("Test Goalie");
  fireEvent.click(button);
  const detail=screen.getByRole("region",{name:"Explanation for Test Goalie"});
  expect(detail.textContent).toContain(".925");
  expect(detail.textContent).toContain("Rank 3");
  expect(detail.textContent).toContain("88%");
  expect(detail.textContent).toContain("Source");
  expect(onSelectGoalie).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(screen.queryByRole("region",{name:"Explanation for Test Goalie"})).toBeNull();
});
it("T68 team row explanation withholds small-group percentile while retaining the actual metric", () => {
  const fixture=structuredClone(teamPayload);
  const cell=fixture.rows[0].metrics.off_rating;
  cell.qualifiedPeerCount=4;
  const onSelectTeam=vi.fn();
  render(<TeamMatrixTable payload={fixture} isLoading={false} selectedTeam="TST" onSelectTeam={onSelectTeam} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  const button=screen.getByRole("button",{name:"Explain Test Team"});
  expect(button.closest('[class*="playerIdentity"]')?.querySelector("strong")?.textContent).toBe("TST");
  fireEvent.click(button);
  const detail=screen.getByRole("region",{name:"Explanation for Test Team"});
  expect(detail.textContent).toContain("N/A");
  expect(detail.textContent).not.toContain("84%");
  expect(detail.textContent).toContain(cell.formattedValue!);
  expect(detail.textContent).toContain("Source");
  expect(onSelectTeam).not.toHaveBeenCalled();
});

describe("T68 R2 row explanation qualification parity", () => {
  function goalieDetails(sampleMinimumMet: boolean, percentile: number | null, stale = false) {
    const payload = structuredClone(goaliePayload);
    const row=payload.rows[0];
    row.sample.minimumSampleMet=sampleMinimumMet;
    row.metrics.save_percentage.percentile=percentile;
    if(stale) payload.meta.latestAvailableSnapshotDate="2090-01-01";
    render(<GoalieMatrixTable payload={payload} isLoading={false} selectedGoalieId={31} onSelectGoalie={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:"Explain Test Goalie"}));
    return screen.getByRole("region",{name:"Explanation for Test Goalie"}).textContent!;
  }
  it("does not expose partial goalie raw/rank when the existing tile is source pending", () => {
    const detail=goalieDetails(true,null);
    expect(detail).toContain("Value: N/A");
    expect(detail).toContain("Rank N/A · Percentile N/A");
    expect(detail).not.toContain(".925");
    expect(detail).toContain("Source pending");
  });
  it("keeps the existing below-floor raw observation but no rank/percentile", () => {
    const detail=goalieDetails(false,null);
    expect(detail).toContain("Value: .925");
    expect(detail).toContain("Rank N/A · Percentile N/A");
    expect(detail).toContain("Insufficient sample");
  });
  it("reports the existing stale goalie snapshot source state", () => {
    const detail=goalieDetails(true,88.4,true);
    expect(detail).toContain("Value: .925");
    expect(detail).toContain("Rank 3 · Percentile 88%");
    expect(detail).toContain("Stale source");
  });
  it("does not expose partial team raw/rank when the existing tile is source pending", () => {
    const payload=structuredClone(teamPayload);
    payload.rows[0].metrics.off_rating.percentile=null;
    render(<TeamMatrixTable payload={payload} isLoading={false} selectedTeam="TST" onSelectTeam={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:"Explain Test Team"}));
    const detail=screen.getByRole("region",{name:"Explanation for Test Team"}).textContent!;
    expect(detail).toContain("Value: N/A");
    expect(detail).toContain("Rank N/A · Percentile N/A");
    expect(detail).toContain("Source pending");
  });
  it("reports stale style source when the team matrix itself is fresh", () => {
    const payload=structuredClone(teamPayload);
    const row=payload.rows[0];
    row.sort.metricKey="shot_quality";
    row.record.latestPowerDate="2026-06-13";
    row.record.styleSnapshotDate="2026-06-11";
    payload.meta.latestAvailableSnapshotDate=payload.meta.snapshotDate;
    row.metrics.shot_quality=teamCell("shot_quality",{rawValue:0.092,formattedValue:"0.092",rank:12,percentile:58});
    render(<TeamMatrixTable payload={payload} isLoading={false} selectedTeam="TST" onSelectTeam={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:"Explain Test Team"}));
    const detail=screen.getByRole("region",{name:"Explanation for Test Team"}).textContent!;
    expect(detail).toContain("Value: 0.092");
    expect(detail).toContain("Rank 12 · Percentile 58%");
    expect(detail).toContain("Stale source");
  });
});

describe("H672 plain source labels in row explanations", () => {
  it("shows Natural Stat Trick 5-on-5 in goalie detail without raw schema names", () => {
    const data=structuredClone(goaliePayload);
    const column=data.meta.metricColumns.find(c=>c.metricKey==="save_percentage")!;
    column.source="goalie_stats_unified.nst_5v5_counts_saves / nst_5v5_counts_shots_against";
    render(<GoalieMatrixTable payload={data} isLoading={false} selectedGoalieId={31} onSelectGoalie={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
    fireEvent.click(screen.getByRole("button",{name:"Explain Test Goalie"}));
    const detail=screen.getByRole("region",{name:"Explanation for Test Goalie"});
    expect(detail.textContent).toContain("Source: Natural Stat Trick, 5-on-5");
    expect(detail.textContent).not.toMatch(/_|goalie_stats_unified|high sample/i);
  });
  it("shows verified team style date in plain source words and omits unknown source", () => {
    const data=structuredClone(teamPayload);
    data.rows[0].sort.metricKey="shot_quality";
    data.rows[0].record.styleSnapshotDate="2026-12-31";
    const column=data.meta.metricColumns.find(c=>c.metricKey==="shot_quality")!;
    // The fixture may use a different visible metric list; use an actual column contract.
    const props={payload:data,isLoading:false,selectedTeam:"TST",onSelectTeam:vi.fn(),onSortMetric:vi.fn(),onPageChange:vi.fn(),onPageSizeChange:vi.fn()};
    column.source="nst_team_5v5 xgf / ff";
    const view=render(<TeamMatrixTable {...props}/>);
    fireEvent.click(screen.getByRole("button",{name:"Explain Test Team"}));
    let detail=screen.getByRole("region",{name:"Explanation for Test Team"});
    expect(detail.textContent).toContain("Source: Natural Stat Trick, 5-on-5, through Dec 31");
    expect(detail.textContent).not.toMatch(/_|nst_team_5v5/);
    const unknown=structuredClone(data);
    unknown.meta.metricColumns.find(c=>c.metricKey==="shot_quality")!.source="unknown_private_pipeline";
    view.rerender(<TeamMatrixTable {...props} payload={unknown}/>);
    detail=screen.getByRole("region",{name:"Explanation for Test Team"});
    expect(detail.textContent).not.toContain("Source:");
    expect(detail.textContent).not.toContain("unknown_private_pipeline");
  });
});

it("H672 warning source aliases retain meaning without internal names", () => {
  const goalie=structuredClone(goaliePayload);
  goalie.meta.sourceWarnings=["goalie_stats_unified source is incomplete"];
  const goalieView=render(<GoalieMatrixTable payload={goalie} isLoading={false} selectedGoalieId={31} onSelectGoalie={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  expect(screen.getByText(/Goalie game statistics source is incomplete/)).toBeTruthy();
  expect(goalieView.container.textContent).not.toContain("goalie_stats_unified");
  goalieView.unmount();
});
it("H672 warning source aliases team retains exact caveat wording", () => {
  const team=structuredClone(teamPayload);
  team.meta.sourceWarnings=["team_unit_toi source rows are unavailable for team usage metrics"];
  const teamView=render(<TeamMatrixTable payload={team} isLoading={false} selectedTeam="TST" onSelectTeam={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  expect(screen.getByText(/Team unit-usage data source rows are unavailable for team usage metrics/)).toBeTruthy();
  expect(teamView.container.textContent).not.toContain("team_unit_toi");
});
