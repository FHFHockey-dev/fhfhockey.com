import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PlayerMatrixResponse } from "lib/rankings/playerMatrix";

import PlayerMatrixTable from "./PlayerMatrixTable";
import { getMatrixMetricColumns, getDefaultMatrixMetricColumns, MATRIX_METRIC_GROUPS } from "lib/rankings/matrixMetricRegistry";

// Score labels render the % sign in its own span (hidden in the compact heatmap).
const scoreText = (label: string) => (_content: string, element: Element | null) =>
  element?.tagName === "STRONG" && element.textContent === label;

afterEach(() => {
  cleanup();
});

const payload: PlayerMatrixResponse = {
  success: true,
  request: {
    entity: "skaters",
    season: 20252026,
    asOfDate: null,
    window: "last20",
    position: "F",
    deployment: "L2",
    strength: "5v5",
    minGp: 1,
    minToiSeconds: 300,
    teamId: null,
    search: null,
    peerGroupType: "deployment",
    sortMetric: "points_per_60",
    sortDirection: "desc",
    sampleConfidence: "all",
    page: 1,
    pageSize: 10,
    selectedPlayerId: 1,
    rankingSourcePreference: "fallback",
  },
  selectedPlayerId: 1,
  rows: [
    {
      entity: {
        id: 1,
        name: "Matt Savoie",
        position: "C",
        positionGroup: "forward",
        imageUrl: "https://example.test/matt-savoie.png",
      },
      team: {
        id: 7,
        abbreviation: "BUF",
        name: "Buffalo Sabres",
      },
      deployment: {
        ev: "L2",
        pp: "PP1",
        pk: null,
        confidence: "medium",
      },
      sample: {
        gamesPlayed: 12,
        toiSeconds: 8400,
        toiPerGameSeconds: 700,
        allStrengthsToiPerGameSeconds: 900,
        confidence: "high",
        minimumSampleMet: true,
      },
      peerGroup: {
        type: "deployment",
        key: "L2",
      },
      tags: ["L2", "PP1"],
      warnings: [],
      sort: {
        metricKey: "points_per_60",
        rank: 2,
        percentile: 92.2,
        rankScopes: {
          overall: {
            rank: 2,
            percentile: 92.2,
            qualifiedPeerCount: 18,
            peerGroupKey: "all_skaters",
          },
          deployment: {
            rank: 1,
            percentile: 98.5,
            qualifiedPeerCount: 6,
            peerGroupKey: "L2",
          },
        },
      },
      composite: null,
      metrics: {
        points_per_60: {
          metricKey: "points_per_60",
          shortLabel: "P/60",
          fullLabel: "Points/60",
          groupKey: "offense",
          rawValue: 3.2,
          formattedValue: "3.20",
          rank: 2,
          percentile: 92.2,
          qualifiedPeerCount: 18,
          lowerIsBetter: false,
          availabilityState: "available",
          availabilityReason: null,
          sampleConfidence: "high",
          sourceQualityFlags: [],
          denominatorKey: "toi_seconds",
          denominatorDescription: "TOI seconds",
          methodologyVersion: "contextual_rankings_v1",
          snapshotDate: "2026-04-16",
          warnings: [],
          rankScopes: {
            overall: {
              rank: 2,
              percentile: 92.2,
              qualifiedPeerCount: 18,
              peerGroupKey: "all_skaters",
            },
            deployment: {
              rank: 1,
              percentile: 98.5,
              qualifiedPeerCount: 6,
              peerGroupKey: "L2",
            },
          },
        },
        xga_per_60: {
          metricKey: "xga_per_60",
          shortLabel: "xGA/60",
          fullLabel: "xGA/60",
          groupKey: "defense_on_ice",
          rawValue: 1.7,
          formattedValue: "1.70",
          rank: 4,
          percentile: 84.1,
          qualifiedPeerCount: 18,
          lowerIsBetter: true,
          availabilityState: "available",
          availabilityReason: null,
          sampleConfidence: "high",
          sourceQualityFlags: ["context_influenced_unadjusted_on_ice"],
          denominatorKey: "toi_seconds",
          denominatorDescription: "TOI seconds",
          methodologyVersion: "contextual_rankings_v1",
          snapshotDate: "2026-04-16",
          warnings: [],
          rankScopes: {
            overall: {
              rank: 4,
              percentile: 84.1,
              qualifiedPeerCount: 18,
              peerGroupKey: "all_skaters",
            },
            deployment: {
              rank: 2,
              percentile: 88.4,
              qualifiedPeerCount: 6,
              peerGroupKey: "L2",
            },
          },
        },
      },
    },
  ],
  meta: {
    generatedAt: "2026-06-07T12:00:00.000Z",
    rowCount: 1,
    totalRankedRows: 18,
    page: 1,
    pageSize: 10,
    pageCount: 2,
    sortMetric: "points_per_60",
    sortDirection: "desc",
    metricGroups: [
      { key: "offense", label: "Offense", description: "Offense" },
      {
        key: "defense_on_ice",
        label: "Defense / On-Ice",
        description: "Defense",
      },
    ],
    metricColumns: [
      {
        metricKey: "points_per_60",
        groupKey: "offense",
        shortLabel: "P/60",
        fullLabel: "Points/60",
        tooltip: "Points",
        defaultVisible: true,
        playerTypes: ["skater"],
        definition: undefined,
        availabilityState: "available",
        lowerIsBetter: false,
        sourceQualityFlags: [],
        denominatorKey: "toi_seconds",
        denominatorDescription: "TOI seconds",
        methodologyVersion: "contextual_rankings_v1",
      },
      {
        metricKey: "xga_per_60",
        groupKey: "defense_on_ice",
        shortLabel: "xGA/60",
        fullLabel: "xGA/60",
        tooltip: "Lower is better",
        defaultVisible: true,
        playerTypes: ["skater"],
        definition: undefined,
        availabilityState: "available",
        lowerIsBetter: true,
        sourceQualityFlags: ["context_influenced_unadjusted_on_ice"],
        denominatorKey: "toi_seconds",
        denominatorDescription: "TOI seconds",
        methodologyVersion: "contextual_rankings_v1",
      },
    ],
    plannedMetrics: [],
    unavailableMetrics: [],
    colorScaleBands: [{ label: "90-94", min: 90, max: 94.999, tone: "elite" }],
    activePeerGroupDescription: "L2 deployment",
    snapshotDate: "2026-04-16",
    latestAvailableSnapshotDate: "2026-04-16",
    snapshotUpdatedAt: "2026-04-16T06:00:00.000Z",
    snapshotSelectionReason: "latest_available",
    sourceTable: "rolling_player_game_metrics",
    message: null,
  },
};

describe("PlayerMatrixTable", () => {
  it("renders grouped headers, metric cells, selection, sorting, and legend", () => {
    const onSelectPlayer = vi.fn();
    const onSortMetric = vi.fn();

    const { rerender } = render(
      <PlayerMatrixTable
        payload={payload}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={onSelectPlayer}
        onSortMetric={onSortMetric}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByText("Offense")).toBeTruthy();
    expect(screen.getByText("Defense / On-Ice")).toBeTruthy();
    expect(screen.getByText("Rank")).toBeTruthy();
    expect(screen.getByText("Matt Savoie")).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "Team" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Pos" })).toBeNull();
    expect(screen.getByText("11:40")).toBeTruthy();
    expect(screen.getByText("15:00")).toBeTruthy();
    expect(screen.queryByText("Val")).toBeNull();
    // Desktop and phone copies of the badge (CSS shows one at a time).
    expect(screen.getAllByLabelText("Deployment L2 / PP1")).toHaveLength(2);
    expect(screen.getByText(scoreText("92%"))).toBeTruthy();
    expect(screen.getByText(scoreText("84%"))).toBeTruthy();
    expect(screen.getAllByText("#2").length).toBeGreaterThan(0);
    expect(screen.getByText("#4")).toBeTruthy();
    expect(
      screen.getByLabelText(
        /Points\/60.*Value 3\.20.*Overall Rank 2.*Overall Percentile 92%/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(
        /xGA\/60.*Value 1\.70.*Overall Rank 4.*Overall Percentile 84%/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(
        /xGA\/60.*Caveats: On-ice result, not adjusted for teammates or opponents/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Showing 1 of 18")).toBeTruthy();
    expect(
      screen.getByText("Percentile vs peers"),
    ).toBeTruthy();
    expect(screen.getByText("95-100")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /P\/60/i }));
    expect(onSortMetric).toHaveBeenCalledWith("points_per_60", "asc");

    const playerRow = screen.getByRole("row", { name: /Matt Savoie/i });
    const selectPlayer = within(playerRow).getByRole("button", {
      name: "Select Matt Savoie",
    });

    fireEvent.click(playerRow);
    expect(onSelectPlayer).not.toHaveBeenCalled();

    fireEvent.click(selectPlayer);
    expect(selectPlayer.getAttribute("aria-pressed")).toBe("true");
    expect(onSelectPlayer).toHaveBeenCalledWith(1);

    rerender(
      <PlayerMatrixTable
        payload={payload}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={onSelectPlayer}
        onSortMetric={onSortMetric}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        rankMode="deployment"
      />,
    );
    expect(screen.getAllByText("#1").length).toBeGreaterThan(0);
    expect(screen.getByText(scoreText("99%"))).toBeTruthy();
    expect(
      screen.getByLabelText(
        /Points\/60.*Deployment Rank 1.*Deployment Percentile 99%/,
      ),
    ).toBeTruthy();
  });

  it("renders loading and unavailable metric notices", () => {
    const { rerender } = render(
      <PlayerMatrixTable
        payload={null}
        isLoading
        selectedPlayerId={null}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByText("Loading matrix...")).toBeTruthy();

    rerender(
      <PlayerMatrixTable
        payload={{
          ...payload,
          rows: [],
          meta: {
            ...payload.meta,
            rowCount: 0,
            unavailableMetrics: [
              {
                metricKey: "xga_per_60",
                label: "xGA/60",
                reason: "Metric is not available for ALL strength.",
              },
            ],
            message: "No players matched the matrix filters.",
          },
        }}
        isLoading={false}
        selectedPlayerId={null}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Some requested metrics are unavailable/i),
    ).toBeTruthy();
    expect(
      screen.getByText("No players matched the matrix filters."),
    ).toBeTruthy();
  });

  it("toggles metric cells to the novel score value display mode", () => {
    render(
      <PlayerMatrixTable
        payload={payload}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        displayMode="metric_value"
      />,
    );

    expect(screen.queryByText(scoreText("92%"))).toBeNull();
    expect(screen.queryByText("#4")).toBeNull();
    expect(screen.getByRole("button", { name: "P/60 Val descending" })).toBeTruthy();
    expect(screen.getByText("xGA/60 Val · lower is better")).toBeTruthy();
    expect(screen.getByText("3.20")).toBeTruthy();
    expect(screen.getByText("1.70")).toBeTruthy();
    expect(screen.getByLabelText("Points/60 value 3.20")).toBeTruthy();
  });

  it("says how many games a season shooting rate knows", () => {
    const [row] = payload.rows;
    const cell = { ...row.metrics.points_per_60, gamesKnown: { known: 11, games: 12 } };
    render(
      <PlayerMatrixTable
        payload={{ ...payload, rows: [{ ...row, metrics: { ...row.metrics, points_per_60: cell } }] }}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
        displayMode="metric_value"
      />,
    );

    expect(screen.getAllByTitle(/Shot data known for 11 of 12 games this season\./)).toHaveLength(1);
  });

  it("renders planned, unavailable, low-sample, true-zero, and stale-source states", () => {
    const statePayload: PlayerMatrixResponse = {
      ...payload,
      rows: [
        {
          ...payload.rows[0],
          sample: {
            ...payload.rows[0].sample,
            confidence: "low",
            minimumSampleMet: false,
          },
          metrics: {
            points_per_60: {
              ...payload.rows[0].metrics.points_per_60,
              rawValue: 0,
              formattedValue: "0.00",
              percentile: 0,
              rank: 18,
              sampleConfidence: "low",
              warnings: ["small_peer_group"],
              snapshotDate: "2026-04-15",
              rankScopes: {
                overall: {
                  rank: 18,
                  percentile: 0,
                  qualifiedPeerCount: 18,
                  peerGroupKey: "all_skaters",
                },
                deployment: {
                  rank: 6,
                  percentile: 0,
                  qualifiedPeerCount: 6,
                  peerGroupKey: "L2",
                },
              },
            },
            xga_per_60: {
              ...payload.rows[0].metrics.xga_per_60,
              percentile: 84.1,
              sampleConfidence: "low",
              warnings: ["small_peer_group"],
            },
            goals_per_60: {
              ...payload.rows[0].metrics.points_per_60,
              metricKey: "goals_per_60",
              shortLabel: "G/60",
              fullLabel: "Goals/60",
              rawValue: 0,
              formattedValue: "0.00",
              rank: 18,
              percentile: 5,
              snapshotDate: "2026-04-16",
              rankScopes: {
                overall: {
                  rank: 18,
                  percentile: 5,
                  qualifiedPeerCount: 18,
                  peerGroupKey: "all_skaters",
                },
                deployment: {
                  rank: 6,
                  percentile: 5,
                  qualifiedPeerCount: 6,
                  peerGroupKey: "L2",
                },
              },
            },
            results_luck_index: {
              ...payload.rows[0].metrics.points_per_60,
              metricKey: "results_luck_index",
              shortLabel: "Luck",
              fullLabel: "Results Luck Index",
              rawValue: null,
              formattedValue: null,
              rank: null,
              percentile: null,
              qualifiedPeerCount: 0,
              availabilityState: "unavailable",
              availabilityReason:
                "No verified Results Luck value for this row.",
            },
            rel_5v5_gf_percentage: {
              ...payload.rows[0].metrics.points_per_60,
              metricKey: "rel_5v5_gf_percentage",
              shortLabel: "Rel GF%",
              fullLabel: "Relative 5v5 GF%",
              rawValue: null,
              formattedValue: null,
              rank: null,
              percentile: null,
              qualifiedPeerCount: 0,
              availabilityState: "unavailable",
              availabilityReason: "Metric row was not returned.",
            },
          },
        },
      ],
      meta: {
        ...payload.meta,
        latestAvailableSnapshotDate: "2026-04-16",
        metricGroups: [
          ...payload.meta.metricGroups,
          {
            key: "overall_context",
            label: "Overall / Context",
            description: "Overall",
          },
        ],
        metricColumns: [
          ...payload.meta.metricColumns,
          {
            metricKey: "goals_per_60",
            groupKey: "offense",
            shortLabel: "G/60",
            fullLabel: "Goals/60",
            tooltip: "Goals",
            defaultVisible: true,
            playerTypes: ["skater"],
            definition: undefined,
            availabilityState: "available",
            lowerIsBetter: false,
            sourceQualityFlags: [],
            denominatorKey: "toi_seconds",
            denominatorDescription: "TOI seconds",
            methodologyVersion: "contextual_rankings_v1",
          },
          {
            metricKey: "results_luck_index",
            groupKey: "overall_context",
            shortLabel: "Luck",
            fullLabel: "Results Luck Index",
            tooltip:
              "Results Luck live, sparse until all verified components are available.",
            defaultVisible: false,
            playerTypes: ["skater"],
            definition: undefined,
            availabilityState: "available",
            lowerIsBetter: false,
            sourceQualityFlags: [],
            denominatorKey: null,
            denominatorDescription: null,
            methodologyVersion: null,
          },
          {
            metricKey: "rel_5v5_gf_percentage",
            groupKey: "overall_context",
            shortLabel: "Rel GF%",
            fullLabel: "Relative 5v5 GF%",
            tooltip: "Unavailable",
            defaultVisible: false,
            playerTypes: ["skater"],
            definition: undefined,
            availabilityState: "unavailable",
            lowerIsBetter: false,
            sourceQualityFlags: [],
            denominatorKey: null,
            denominatorDescription: null,
            methodologyVersion: null,
          },
        ],
      },
    };

    render(
      <PlayerMatrixTable
        payload={statePayload}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByText(scoreText("0%"))).toBeTruthy();
    expect(screen.queryByText("Low sample")).toBeNull();
    expect(screen.queryByText("True zero")).toBeNull();
    expect(
      screen.getByLabelText(
        /Snapshot is older than latest available matrix snapshot/,
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("N/A").length).toBeGreaterThan(0);
    expect(
      screen.getByLabelText(/xGA\/60.*Lower raw values are better/).className,
    ).toContain("scoreToneStrong");
  });

  it("shows a composite as its 0–100 score, never as a percentile (decision 74)", () => {
    const mcmColumn = {
      ...payload.meta.metricColumns[0],
      metricKey: "mcm_score",
      groupKey: "overall_context",
      shortLabel: "MCM",
      fullLabel: "MCM Score",
    } as PlayerMatrixResponse["meta"]["metricColumns"][number];
    const scoredPayload: PlayerMatrixResponse = {
      ...payload,
      rows: payload.rows.map((row) => ({
        ...row,
        metrics: {
          ...row.metrics,
          mcm_score: {
            ...row.metrics.points_per_60,
            metricKey: "mcm_score",
            shortLabel: "MCM",
            fullLabel: "MCM Score",
            rawValue: 61.4,
            formattedValue: "61.4",
            // Cohort mid-rank percentile, a separate field from the score.
            percentile: 37.5,
            rank: 6,
            rankScopes: undefined,
          },
        },
      })),
      meta: { ...payload.meta, metricColumns: [...payload.meta.metricColumns, mcmColumn] },
    };

    render(
      <PlayerMatrixTable
        payload={scoredPayload}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByText(scoreText("61"))).toBeTruthy();
    expect(screen.queryByText(scoreText("61%"))).toBeNull();
    expect(screen.queryByText(scoreText("38%"))).toBeNull();
    expect(screen.getByLabelText(/MCM Score \| Score 61\.4 of 100 \(a weighted score, not a percentile\)/)).toBeTruthy();
  });

  it("hides composite columns that are unpublished on every row and says so in the footer", () => {
    const mcmColumn = {
      ...payload.meta.metricColumns[0],
      metricKey: "mcm_score",
      groupKey: "overall_context",
      shortLabel: "MCM",
      fullLabel: "MCM Score",
    } as PlayerMatrixResponse["meta"]["metricColumns"][number];
    const unpublishedPayload: PlayerMatrixResponse = {
      ...payload,
      rows: payload.rows.map((row) => ({
        ...row,
        metrics: {
          ...row.metrics,
          mcm_score: {
            ...row.metrics.points_per_60,
            metricKey: "mcm_score",
            shortLabel: "MCM",
            fullLabel: "MCM Score",
            rawValue: null,
            formattedValue: null,
            percentile: null,
            rank: null,
            availabilityState: "unavailable",
          },
        },
      })),
      meta: {
        ...payload.meta,
        metricColumns: [...payload.meta.metricColumns, mcmColumn],
      },
    };

    render(
      <PlayerMatrixTable
        payload={unpublishedPayload}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /MCM/ })).toBeNull();
    expect(screen.getByText("MCM not published for 2025\u201326 yet")).toBeTruthy();
  });

  it.each(["BEAST+", "BEAST", "MCM", "MCM Watch"])("shows the tier's name %s as a badge", (tier) => {
    const column = { ...payload.meta.metricColumns[0], metricKey: "beast_tier", groupKey: "overall_context", shortLabel: "BEAST", fullLabel: "BEAST Tier" } as PlayerMatrixResponse["meta"]["metricColumns"][number];
    const row = payload.rows[0];
    const tiered: PlayerMatrixResponse = {
      ...payload,
      rows: [{ ...row, metrics: { beast_tier: { ...row.metrics.points_per_60, metricKey: "beast_tier", shortLabel: "BEAST", fullLabel: "BEAST Tier",
        rawValue: 84.2, formattedValue: tier, percentile: null, rank: null, rankScopes: undefined, qualifiedPeerCount: 0, availabilityState: "available", availabilityReason: null } } }],
      meta: { ...payload.meta, metricColumns: [column] },
    };
    for (const displayMode of ["both", "metric_value"] as const) {
      const { unmount } = render(
        <PlayerMatrixTable payload={tiered} isLoading={false} selectedPlayerId={1} displayMode={displayMode}
          onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />,
      );
      const cell = screen.getByLabelText(`BEAST Tier: ${tier}`);
      expect(cell.textContent).toBe(tier);
      expect(cell.closest("td")!.textContent).toBe(tier);
      unmount();
    }
  });

  it("shows a muted dash, not N/A, for scored players without a BEAST tier", () => {
    const beastColumn = {
      ...payload.meta.metricColumns[0],
      metricKey: "beast_tier",
      groupKey: "overall_context",
      shortLabel: "BEAST",
      fullLabel: "BEAST Tier",
    } as PlayerMatrixResponse["meta"]["metricColumns"][number];
    const tierPayload: PlayerMatrixResponse = {
      ...payload,
      rows: payload.rows.map((row) => ({
        ...row,
        metrics: {
          ...row.metrics,
          beast_tier: {
            ...row.metrics.points_per_60,
            metricKey: "beast_tier",
            shortLabel: "BEAST",
            fullLabel: "BEAST Tier",
            rawValue: 76.01,
            formattedValue: null,
            percentile: 76.01,
            rank: null,
            availabilityState: "unavailable",
            availabilityReason: "Composite metric is not available for this player/context.",
          },
        },
      })),
      meta: {
        ...payload.meta,
        metricColumns: [...payload.meta.metricColumns, beastColumn],
      },
    };

    render(
      <PlayerMatrixTable
        payload={tierPayload}
        isLoading={false}
        selectedPlayerId={1}
        onSelectPlayer={vi.fn()}
        onSortMetric={vi.fn()}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("BEAST Tier: no tier").textContent).toBe("–");
  });
});

// CW1932: the semantic category comes from the existing skater definitions.
// A matrix presentation group (such as Offense) does not distinguish a result
// from its underlying process, and no label may be invented for an unknown key.
describe("skater matrix metric header help categories", () => {
  const expectedTitles: Record<string, {category: string; old: string[]; new: string[]}> = {
    "goals_per_60": {
      "category": "Results",
      "old": [
        "Goals per 60 minutes in the selected window.",
        "Goals/60 novel score value"
      ],
      "new": [
        "Results: Goals per 60 minutes in the selected window.",
        "Results: Goals/60 novel score value"
      ]
    },
    "points_per_60": {
      "category": "Results",
      "old": [
        "Total points per 60 minutes in the selected window.",
        "Points/60 novel score value"
      ],
      "new": [
        "Results: Total points per 60 minutes in the selected window.",
        "Results: Points/60 novel score value"
      ]
    },
    "pp_points_per_60": {
      "category": "Special Teams",
      "old": [
        "Power-play points per 60 minutes in the selected PP window.",
        "PP Points/60 novel score value"
      ],
      "new": [
        "Power-play points per 60 minutes in the selected PP window.",
        "PP Points/60 novel score value"
      ]
    },
    "ixg_per_60": {
      "category": "Process",
      "old": [
        "Individual expected goals per 60 minutes.",
        "Individual xG/60 novel score value"
      ],
      "new": [
        "Process: Individual expected goals per 60 minutes.",
        "Process: Individual xG/60 novel score value"
      ]
    },
    "assists_per_60": {
      "category": "Results",
      "old": [
        "Total assists per 60 minutes.",
        "Assists/60 novel score value"
      ],
      "new": [
        "Results: Total assists per 60 minutes.",
        "Results: Assists/60 novel score value"
      ]
    },
    "primary_assists_per_60": {
      "category": "Process",
      "old": [
        "Primary assists per 60 minutes.",
        "Primary Assists/60 novel score value"
      ],
      "new": [
        "Process: Primary assists per 60 minutes.",
        "Process: Primary Assists/60 novel score value"
      ]
    },
    "sog_per_60": {
      "category": "Process",
      "old": [
        "Shots on goal per 60 minutes.",
        "Shots/60 novel score value"
      ],
      "new": [
        "Process: Shots on goal per 60 minutes.",
        "Process: Shots/60 novel score value"
      ]
    },
    "shot_attempts_per_60": {
      "category": "Process",
      "old": [
        "Individual shot attempts per 60 minutes.",
        "Shot Attempts/60 novel score value"
      ],
      "new": [
        "Process: Individual shot attempts per 60 minutes.",
        "Process: Shot Attempts/60 novel score value"
      ]
    },
    "xga_per_60": {
      "category": "Defense",
      "old": [
        "Raw on-ice expected goals against per 60 minutes. Lower raw values are better.",
        "xGA/60 novel score value"
      ],
      "new": [
        "Raw on-ice expected goals against per 60 minutes. Lower raw values are better.",
        "xGA/60 novel score value"
      ]
    },
    "on_ice_gf_percentage": {
      "category": "Results",
      "old": [
        "Share of on-ice goals that were goals for.",
        "On-ice GF% novel score value"
      ],
      "new": [
        "Results: Share of on-ice goals that were goals for.",
        "Results: On-ice GF% novel score value"
      ]
    },
    "on_ice_xgf_percentage": {
      "category": "Process",
      "old": [
        "Share of on-ice expected goals that were expected goals for.",
        "On-ice xGF% novel score value"
      ],
      "new": [
        "Process: Share of on-ice expected goals that were expected goals for.",
        "Process: On-ice xGF% novel score value"
      ]
    },
    "hits_per_60": {
      "category": "Fantasy composite",
      "old": [
        "Hits per 60 minutes.",
        "Hits/60 novel score value"
      ],
      "new": [
        "Hits per 60 minutes.",
        "Hits/60 novel score value"
      ]
    },
    "blocks_per_60": {
      "category": "Fantasy composite",
      "old": [
        "Blocked shots per 60 minutes.",
        "Blocks/60 novel score value"
      ],
      "new": [
        "Blocked shots per 60 minutes.",
        "Blocks/60 novel score value"
      ]
    },
    "expected_shooting_percentage": {
      "category": "Regression",
      "old": [
        "Individual xG divided by individual unblocked attempts (Fenwick), 0–100.",
        "Expected Shooting % novel score value"
      ],
      "new": [
        "Regression: Individual xG divided by individual unblocked attempts (Fenwick), 0–100.",
        "Regression: Expected Shooting % novel score value"
      ]
    },
    "sax_percentage": {
      "category": "Regression",
      "old": [
        "Goals minus individual xG, per 100 unblocked attempts (Fenwick), on the same games.",
        "Shooting Above Expected novel score value"
      ],
      "new": [
        "Regression: Goals minus individual xG, per 100 unblocked attempts (Fenwick), on the same games.",
        "Regression: Shooting Above Expected novel score value"
      ]
    },
    "goals_above_expected": {
      "category": "Regression",
      "old": [
        "Goals minus individual expected goals over the window, counted in goals.",
        "Goals Above Expected (goals) novel score value"
      ],
      "new": [
        "Regression: Goals minus individual expected goals over the window, counted in goals.",
        "Regression: Goals Above Expected (goals) novel score value"
      ]
    },
    "unrealized_xg": {
      "category": "Regression",
      "old": [
        "Individual expected goals minus goals over the window, counted in goals.",
        "Unrealized xG (goals) novel score value"
      ],
      "new": [
        "Regression: Individual expected goals minus goals over the window, counted in goals.",
        "Regression: Unrealized xG (goals) novel score value"
      ]
    },
    "goals_above_expected_per_60": {
      "category": "Regression",
      "old": [
        "Goals minus individual expected goals per 60 minutes on the same games.",
        "Goals Above Expected/60 novel score value"
      ],
      "new": [
        "Regression: Goals minus individual expected goals per 60 minutes on the same games.",
        "Regression: Goals Above Expected/60 novel score value"
      ]
    },
    "unrealized_xg_per_60": {
      "category": "Regression",
      "old": [
        "Individual expected goals minus goals per 60 minutes on the same games.",
        "Unrealized xG/60 novel score value"
      ],
      "new": [
        "Regression: Individual expected goals minus goals per 60 minutes on the same games.",
        "Regression: Unrealized xG/60 novel score value"
      ]
    },
    "penalties_taken_per_60": {
      "category": "Discipline",
      "old": [
        "Total penalties taken per 60 minutes. Lower raw values are better.",
        "Penalties Taken/60 novel score value"
      ],
      "new": [
        "Total penalties taken per 60 minutes. Lower raw values are better.",
        "Penalties Taken/60 novel score value"
      ]
    },
    "rel_5v5_gf_percentage": {
      "category": "Results",
      "old": [
        "Planned team-without-player relative goal-share metric.",
        "Relative 5v5 GF% novel score value"
      ],
      "new": [
        "Results: Planned team-without-player relative goal-share metric.",
        "Results: Relative 5v5 GF% novel score value"
      ]
    },
    "rel_5v5_xgf_percentage": {
      "category": "Process",
      "old": [
        "Planned team-without-player relative xG-share metric.",
        "Relative 5v5 xGF% novel score value"
      ],
      "new": [
        "Process: Planned team-without-player relative xG-share metric.",
        "Process: Relative 5v5 xGF% novel score value"
      ]
    },
    "results_luck_index": {
      "category": "Regression",
      "old": [
        "Current 100-centered Results Luck Index; values above 100 mean current results are running hotter than a selected-window-excluded baseline.",
        "Results Luck Index novel score value"
      ],
      "new": [
        "Regression: Current 100-centered Results Luck Index; values above 100 mean current results are running hotter than a selected-window-excluded baseline.",
        "Regression: Results Luck Index novel score value"
      ]
    },
    "offense_rating": {
      "category": "Composite",
      "old": [
        "Offensive output composite in context; describes production, not isolated impact.",
        "Offense Rating novel score value"
      ],
      "new": [
        "Offensive output composite in context; describes production, not isolated impact.",
        "Offense Rating novel score value"
      ]
    },
    "defense_rating": {
      "category": "Composite",
      "old": [
        "Defensive results in context from raw on-ice inputs; not isolated defensive talent.",
        "Defensive Impact novel score value"
      ],
      "new": [
        "Defensive results in context from raw on-ice inputs; not isolated defensive talent.",
        "Defensive Impact novel score value"
      ]
    },
    "mcm_score": {
      "category": "Fantasy composite",
      "old": [
        "Multi-category fantasy score from percentile components, including power-play points where available.",
        "MCM Score novel score value"
      ],
      "new": [
        "Multi-category fantasy score from percentile components, including power-play points where available.",
        "MCM Score novel score value"
      ]
    },
    "beast_tier": {
      "category": "Fantasy composite",
      "old": [
        "Fantasy tier from MCM score thresholds, including power-play points where available.",
        "BEAST Tier novel score value"
      ],
      "new": [
        "Fantasy tier from MCM score thresholds, including power-play points where available.",
        "BEAST Tier novel score value"
      ]
    }
  };
  const expected5v5 = [
    "goals_per_60",
    "points_per_60",
    "ixg_per_60",
    "assists_per_60",
    "primary_assists_per_60",
    "sog_per_60",
    "shot_attempts_per_60",
    "xga_per_60",
    "on_ice_gf_percentage",
    "on_ice_xgf_percentage",
    "hits_per_60",
    "blocks_per_60",
    "expected_shooting_percentage",
    "sax_percentage",
    "goals_above_expected",
    "unrealized_xg",
    "penalties_taken_per_60",
    "offense_rating",
    "defense_rating",
    "mcm_score",
    "beast_tier"
  ];
  it.each([
    ["both", "all"], ["metric_value", "all"],
    ["both", "5v5"], ["metric_value", "5v5"],
  ] as const)("keeps exact old/new header titles in %s mode for %s", (displayMode, scope) => {
      const all = getMatrixMetricColumns().filter((column) => column.playerTypes.includes("skater"));
      expect(all.map((column) => column.metricKey)).toEqual(Object.keys(expectedTitles));
      const registry = scope === "5v5" ? getDefaultMatrixMetricColumns({strength: "5v5"}) : all;
      if (scope === "5v5") expect(registry.map((column) => column.metricKey)).toEqual(expected5v5);
      const unknown = {
        ...registry[0],
        metricKey: "invented_unknown_metric",
        shortLabel: "Unknown fixture",
        fullLabel: "Unknown fixture metric",
        tooltip: "Original unknown help",
        definition: undefined,
      } as unknown as PlayerMatrixResponse["meta"]["metricColumns"][number];
      const columns = scope === "all" ? [...registry, unknown] : registry;
      const fixture: PlayerMatrixResponse = {
        ...payload,
        rows: [],
        selectedPlayerId: null,
        meta: {
          ...payload.meta,
          rowCount: 0,
          totalRankedRows: 0,
          metricGroups: MATRIX_METRIC_GROUPS,
          metricColumns: columns,
        },
      };
      const { container } = render(
        <PlayerMatrixTable
          payload={fixture}
          isLoading={false}
          selectedPlayerId={null}
          onSelectPlayer={vi.fn()}
          onSortMetric={vi.fn()}
          onPageChange={vi.fn()}
          onPageSizeChange={vi.fn()}
          displayMode={displayMode}
        />,
      );
      const buttons = [...container.querySelectorAll("thead tr:last-child th button")];
      expect(buttons).toHaveLength(columns.length);
      const modeIndex = displayMode === "metric_value" ? 1 : 0;
      const expected = columns.map((column) => {
        const previous = displayMode === "metric_value"
          ? `${column.fullLabel} novel score value`
          : column.tooltip;
        const contract = expectedTitles[column.metricKey];
        if (contract) expect(previous).toBe(contract.old[modeIndex]);
        return contract ? contract.new[modeIndex] : previous;
      });
      expect(buttons.map(button => button.getAttribute("title")?.split("\n")[0])).toEqual(expected.map(text => text.replace(" novel score value", ". Shows the metric's value instead of its percentile or rank.")));
      buttons.forEach((button,index) => {
        const title = button.getAttribute("title") ?? "";
        const key = columns[index].metricKey;
        const rawDenominator = columns[index].definition?.denominatorDescription;
        const denominator = ["offense_rating", "defense_rating", "mcm_score", "beast_tier"].includes(key) ? "none, this is a rating" : ["goals_above_expected", "unrealized_xg"].includes(key) ? "none, this is a difference" : key === "results_luck_index" ? undefined : key === "on_ice_gf_percentage" ? "On-ice goals for plus against" : key === "on_ice_xgf_percentage" ? "On-ice expected goals for plus against" : rawDenominator === "Total TOI seconds in the selected player-production window." ? "60 minutes of ice time at the selected strength" : ["expected_shooting_percentage", "sax_percentage"].includes(key) ? rawDenominator?.replace(" (iFF)", "").replace(" (decision 17)", "") : rawDenominator;
        if (denominator) expect(title).toContain(`\nPer: ${denominator}`);
        else expect(title).not.toContain("\nPer:");
        expect(title).toContain("\nMinimum:");
        expect(title).toContain("\nStrengths:");
        expect(title).not.toContain(" | ");
      });
      columns.forEach((column, index) => {
        const label = displayMode === "metric_value" ? `${column.shortLabel} Val` : column.shortLabel;
        expect(buttons[index].querySelector("span")?.textContent).toBe(label + (displayMode === "metric_value" && column.lowerIsBetter ? " · lower is better" : ""));
      });
    },
  );
});


it("T28 R2 rank view shows normalized higher direction only and distinguishes missing reasons", () => {
  const row = payload.rows[0];
  const clone = { ...payload, rows: [{ ...row, metrics: { ...row.metrics,
    points_per_60: { ...row.metrics.points_per_60, rank: null, percentile: null, rankScopes: undefined, rankUnavailableReason: "too_few_games" },
    xga_per_60: { ...row.metrics.xga_per_60, rawValue: null, formattedValue: null, rank: null, percentile: null, rankScopes: undefined, sampleConfidence: "low" as const },
  }}] } as PlayerMatrixResponse;
  render(<PlayerMatrixTable payload={clone} isLoading={false} selectedPlayerId={1} onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />);
  expect(screen.getByText("Higher percentiles are always better.")).toBeTruthy();
  expect(screen.queryByText(/lower is better/i)).toBeNull();
  expect(screen.getByText("Too few games")).toBeTruthy();
  expect(screen.getByLabelText(/Points\/60.*Too few games/)).toBeTruthy();
  expect(screen.getByText("Not available")).toBeTruthy();
});

it("T28 raw values keep actual zero and never call an available value missing for its GP rank", () => {
  const row = payload.rows[0];
  const clone = {...payload,rows:[{...row,metrics:{...row.metrics,
    points_per_60:{...row.metrics.points_per_60,rawValue:0,formattedValue:"0.00",percentile:null,rank:null,rankScopes:undefined,rankUnavailableReason:"too_few_games" as const},
    xga_per_60:{...row.metrics.xga_per_60,rawValue:null,formattedValue:null,rank:null,percentile:null,rankScopes:undefined},
  }}]};
  render(<PlayerMatrixTable payload={clone} isLoading={false} selectedPlayerId={1} displayMode="metric_value" onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} />);
  expect(screen.getByText("0.00")).toBeTruthy();
  expect(screen.getByText("Higher is better unless a column says otherwise.")).toBeTruthy();
  expect(screen.getByText(/xGA\/60 Val.*lower is better/i)).toBeTruthy();
  expect(screen.queryByText("Higher percentiles are always better.")).toBeNull();
  expect(screen.queryByText("Too few games")).toBeNull();
  expect(screen.getByText("Not available")).toBeTruthy();
});

describe("matrix peer presentation", () => {
  it.each([[4,"N/A"], [5,"99%"],[9,"99%"],[10,"99%"]] as const)("renders honest visible rank %i", (count, label) => {
    const invented = structuredClone(payload);
    const cell = invented.rows[0].metrics.points_per_60;
    Object.assign(cell.rankScopes!.overall!,{rank:1,percentile:99.6,qualifiedPeerCount:count});
    const before=JSON.stringify(invented);
    render(<PlayerMatrixTable payload={invented} isLoading={false} selectedPlayerId={1} onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()} rankMode="overall" />);
    const rendered=screen.getByLabelText(/Points\/60.*Value 3\.20.*Overall Rank 1/);
    expect(rendered.textContent).toContain(label);
    expect(rendered.textContent).toContain("#1");
    if(count<10) expect(rendered.textContent).toContain((count<5?"Very small: ":"Small: ")+count+" peers");
    expect(JSON.stringify(invented)).toBe(before);
  });
});

it("CW1604 includes the exact served scope, denominator and caveats in every column help, and uses plain Metric Value wording", () => {
  const rowFixture = {...payload, meta: {...payload.meta, sourceQualityFlags: ["context_influenced_unadjusted_on_ice"], sourceWarnings: ["partial_source_coverage"]}};
  const props = {payload: rowFixture, isLoading: false, selectedPlayerId: 1, onSelectPlayer: vi.fn(), onSortMetric: vi.fn(), onPageChange: vi.fn(), onPageSizeChange: vi.fn()};
  const {container, rerender} = render(<PlayerMatrixTable {...props}/>);
  const help = (name: string) => [...container.querySelectorAll("thead button")].find(button=>button.textContent?.startsWith(name))?.getAttribute("title") ?? "";
  for (const metric of ["P/60", "xGA/60"]) {
    const title = help(metric);
    expect(title).toContain("Per:");
    expect(title).toContain("Min 1 GP · Min 5:00 TOI");
    expect(title).toContain("Strengths:");
    expect(title).toContain("selected 5V5");
    expect(title).toContain("On-ice result, not adjusted for teammates or opponents");
    expect(title).toContain("Partial source coverage");
  }
  rerender(<PlayerMatrixTable {...props} displayMode="metric_value"/>);
  expect(help("P/60")).toContain("Shows the metric's value instead of its percentile or rank.");
  expect(help("P/60")).not.toContain("novel score value");
  expect(help("P/60")).toContain("Min 1 GP · Min 5:00 TOI");
  const stale = { ...rowFixture, request: {...rowFixture.request, minGp: 10} };
  rerender(<PlayerMatrixTable {...props} payload={stale} methodologyFilters={{tab:"rankings", season:"20252026", window:"last20", strength:"5v5", minGp:"2", minToi:"0", matrixSortMetric:"points_per_60", metric:"points_per_60"}}/>);
  expect(help("P/60")).toContain("Selected: Min 2 GP · Min 0:00 TOI");
  expect(help("P/60")).not.toContain("Min 10 GP");
});

it("T56 gives the SAX% column dedicated width without changing column order",()=>{
  const columns=getDefaultMatrixMetricColumns({strength:"5v5"});
  const fixture={...payload,rows:[],selectedPlayerId:null,meta:{...payload.meta,rowCount:0,totalRankedRows:0,metricGroups:MATRIX_METRIC_GROUPS,metricColumns:columns}};
  const {container}=render(<PlayerMatrixTable payload={fixture} isLoading={false} selectedPlayerId={null} density="compact" onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  const sax=container.querySelector('col[data-metric="sax_percentage"]');
  expect(sax).toBeTruthy();
  expect([...container.querySelectorAll('col[data-metric]')].map(col=>col.getAttribute('data-metric'))).toEqual(columns.map(column=>column.metricKey));
});

it("T68 low sample label is visible beside a genuine raw zero, distinct from unavailable and qualified", () => {
  const row=payload.rows[0];
  const data={...payload,rows:[{...row,metrics:{...row.metrics,
    points_per_60:{...row.metrics.points_per_60,rawValue:0,formattedValue:"0.00",sampleConfidence:"low" as const},
    xga_per_60:{...row.metrics.xga_per_60,rawValue:null,formattedValue:null,sampleConfidence:"low" as const},
  }}]};
  const props={payload:data,isLoading:false,selectedPlayerId:1,onSelectPlayer:vi.fn(),onSortMetric:vi.fn(),onPageChange:vi.fn(),onPageSizeChange:vi.fn()};
  const view=render(<PlayerMatrixTable {...props} displayMode="metric_value"/>);
  const raw=screen.getByText("0.00").closest("td")!;
  expect(within(raw).getByText("Low sample")).toBeTruthy();
  expect(within(screen.getByText("Not available").closest("td")!).queryByText("Low sample")).toBeNull();
  const qualified={...data,rows:[{...data.rows[0],metrics:{...data.rows[0].metrics,points_per_60:{...data.rows[0].metrics.points_per_60,sampleConfidence:"high" as const}}}]};
  view.rerender(<PlayerMatrixTable {...props} payload={qualified} displayMode="metric_value"/>);
  expect(within(screen.getByText("0.00").closest("td")!).queryByText("Low sample")).toBeNull();
});

it("T68 row explanation toggles the actual selected metric and leaves row selection unchanged", () => {
  const onSelectPlayer=vi.fn();
  render(<PlayerMatrixTable payload={payload} isLoading={false} selectedPlayerId={1} onSelectPlayer={onSelectPlayer} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  const button=screen.getByRole("button",{name:"Explain Matt Savoie"});
  expect(button.closest('[class*="playerIdentity"]')?.querySelector("strong")?.textContent).toBe("Matt Savoie");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  const region=screen.getByRole("region",{name:"Explanation for Matt Savoie"});
  expect(region.textContent).toContain("Points/60");
  expect(region.textContent).toContain("3.20");
  expect(region.textContent).toContain("Rank 2");
  expect(region.textContent).toContain("92%");
  expect(region.textContent).toContain("12 games");
  expect(onSelectPlayer).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(screen.queryByRole("region",{name:"Explanation for Matt Savoie"})).toBeNull();
});

it("H672 skater row gives plain source and compact observed sample, not internal names", () => {
  const data=structuredClone(payload);
  data.rows[0].sample.gamesPlayed=39; data.rows[0].sample.toiPerGameSeconds=829;
  render(<PlayerMatrixTable payload={data} isLoading={false} selectedPlayerId={1} onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
  fireEvent.click(screen.getByRole("button",{name:"Explain Matt Savoie"}));
  const detail=screen.getByRole("region",{name:"Explanation for Matt Savoie"});
  expect(detail.textContent).toContain("Sample: 39 games, 13:49 per game");
  expect(detail.textContent).toContain("Skater game data");
  expect(detail.textContent).not.toMatch(/_|rolling_player_game_metrics|high sample|Metric sample: high/i);
  expect(detail.textContent).not.toContain("Low sample");
});

describe("V154 R4 skater Explain and matrix rank agreement", () => {
  const sortable = getMatrixMetricColumns().filter(column => column.playerTypes.includes("skater") && column.availabilityState === "available");
  it.each(sortable.map(column=>[column.metricKey,column] as const))("uses rendered fallback with empty rank scopes for %s", (_key,column) => {
    const data=structuredClone(payload);
    const row=data.rows[0];
    const key=column.metricKey;
    const cell={...row.metrics.points_per_60,metricKey:key,fullLabel:column.fullLabel,shortLabel:column.shortLabel,
      rawValue:61.4,formattedValue:key==="beast_tier"?"BEAST":"61.4",rank:6,percentile:37.5,qualifiedPeerCount:18,rankScopes:{overall:null,deployment:null}};
    row.metrics={ [key]:cell } as typeof row.metrics;
    row.sort={metricKey:key,rank:6,percentile:37.5,rankScopes:{overall:null,deployment:null}};
    data.request.sortMetric=key;
    data.meta.sortMetric=key;
    data.meta.metricColumns=[column];
    const args={payload:data,isLoading:false,selectedPlayerId:1,onSelectPlayer:vi.fn(),onSortMetric:vi.fn(),onPageChange:vi.fn(),onPageSizeChange:vi.fn()};
    const view=render(<PlayerMatrixTable {...args} rankMode="overall"/>);
    fireEvent.click(screen.getByRole("button",{name:"Explain Matt Savoie"}));
    for(const mode of ["overall","deployment"] as const){
      view.rerender(<PlayerMatrixTable {...args} rankMode={mode}/>);
      expect(screen.getByRole("button",{name:"Select Matt Savoie"}).textContent).toBe("6");
      if(key!=="beast_tier") expect(screen.getByText("#6")).toBeTruthy();
      const detail=screen.getByRole("region",{name:"Explanation for Matt Savoie"});
      expect(detail.textContent).toContain("Rank 6 · Percentile 38%");
    }
  });
  it("names the same older loaded snapshot in Explain and the active cell hover", () => {
    const data=structuredClone(payload);
    data.rows[0].metrics.points_per_60.snapshotDate="2026-04-15";
    data.meta.latestAvailableSnapshotDate="2026-04-16";
    render(<PlayerMatrixTable payload={data} isLoading={false} selectedPlayerId={1} onSelectPlayer={vi.fn()} onSortMetric={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}/>);
    expect(screen.getByLabelText(/Points\/60.*Snapshot is older than latest available matrix snapshot/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Explain Matt Savoie"}));
    const detail=screen.getByRole("region",{name:"Explanation for Matt Savoie"});
    expect(detail.textContent).toContain("Snapshot 2026-04-15");
    expect(detail.textContent).toContain("Snapshot is older than latest available matrix snapshot");
  });
});
