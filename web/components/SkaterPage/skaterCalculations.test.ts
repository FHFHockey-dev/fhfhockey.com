import { describe, expect, it } from "vitest";

import {
  attachSkaterFantasyPoints,
  buildSkaterBucketWeeklyAverages,
  buildSkaterValueOverviewRows,
  buildSkaterWeeklyAggregates,
  calculateSkaterGameFantasyPoints,
  calculateStandardDeviation,
  calculateWeeklyOwnershipAverage,
  classifySkaterWeek,
  getAdpBucket,
  getOwnershipBucket,
  getWeeklyOwnershipValue
} from "./skaterCalculations";
import {
  buildSkaterAdvancedMetricsRows,
  buildSkaterMetricsRows,
  DEFAULT_SELECTED_SKATER_SCORING_KEYS,
  DEFAULT_SKATER_SCORING_SETTINGS
} from "./skaterMetrics";
import type {
  SkaterBucketWeeklyAverage,
  SkaterGameRow,
  SkaterGameWithFantasyPoints,
  SkaterWeek,
  YahooSkaterRow
} from "./skaterTypes";

const week: SkaterWeek = {
  key: "2025:1",
  season: "2025",
  weekNumber: 1,
  startDate: "2025-10-06",
  endDate: "2025-10-12"
};

describe("calculateSkaterGameFantasyPoints", () => {
  it("uses default selected skater scoring categories", () => {
    const row = {
      goals: 1,
      assists: 2,
      pp_points: 1,
      shots: 5,
      hits: 3,
      blocked_shots: 2
    } as SkaterGameRow;

    expect(
      calculateSkaterGameFantasyPoints(
        row,
        DEFAULT_SKATER_SCORING_SETTINGS,
        DEFAULT_SELECTED_SKATER_SCORING_KEYS
      )
    ).toBeCloseTo(10.1);
  });

  it("supports custom scoring categories and point values", () => {
    expect(
      calculateSkaterGameFantasyPoints(
        { penalty_minutes: 4, plus_minus: -1 } as SkaterGameRow,
        { PENALTY_MINUTES: 0.5, PLUS_MINUS: 1 },
        ["PENALTY_MINUTES", "PLUS_MINUS"]
      )
    ).toBe(1);
  });
});

describe("ownership buckets", () => {
  it("averages ownership timeline entries inside a week", () => {
    expect(
      calculateWeeklyOwnershipAverage(
        [
          { date: "2025-10-05", value: 20 },
          { date: "2025-10-06", value: 30 },
          { date: "2025-10-08", value: 40 },
          { date: "2025-10-13", value: 80 }
        ],
        week
      )
    ).toBe(35);
  });

  it("falls back to closest prior ownership and then current ownership", () => {
    expect(
      getWeeklyOwnershipValue(
        {
          player_id: "1",
          ownership_timeline: [{ date: "2025-10-05", value: 22 }],
          percent_ownership: 55
        },
        week
      )
    ).toBe(22);

    expect(
      getWeeklyOwnershipValue(
        {
          player_id: "1",
          ownership_timeline: [],
          percent_ownership: 55
        },
        week
      )
    ).toBe(55);
  });

  it("handles ownership bucket boundaries", () => {
    expect(getOwnershipBucket(0).label).toBe("0-9%");
    expect(getOwnershipBucket(9).label).toBe("0-9%");
    expect(getOwnershipBucket(10).label).toBe("10-19%");
    expect(getOwnershipBucket(99).label).toBe("90-100%");
    expect(getOwnershipBucket(100).label).toBe("90-100%");
  });

  it("labels unknown ownership Ownership unavailable, apart from a known 0%", () => {
    expect(getOwnershipBucket(null)).toMatchObject({ key: "ownership-unknown", label: "Ownership unavailable", kind: "unknown" });
    const rows = buildSkaterValueOverviewRows(
      [1, 2, 3].map((player_id): SkaterGameRow => ({ player_id, player_name: `P${player_id}`, date: "2025-10-06", goals: 1 })),
      {
        valuationMode: "ownership",
        scoringSettings: { GOALS: 1 },
        selectedScoringKeys: ["GOALS"],
        yahooRows: [{ player_id: "1", percent_ownership: 0 }, { player_id: "2", percent_ownership: null }]
      }
    );
    expect(Object.fromEntries(rows.map((row) => [row.playerId, row.tier]))).toEqual({
      1: "0-9%",
      2: "Ownership unavailable",
      3: "Ownership unavailable"
    });
  });
});

describe("ADP buckets", () => {
  it("converts ADP to 12-team round buckets", () => {
    expect(getAdpBucket(1, 1).label).toBe("1st Rd");
    expect(getAdpBucket(13, 1).label).toBe("2nd Rd");
    expect(getAdpBucket(25, 1).label).toBe("3rd Rd");
  });

  it("keeps a missing pick as Pick unavailable, never waiver-wire, late or undrafted", () => {
    for (const [adp, drafted] of [[null, null], [null, 0], [0, 0.9], [-1, null]] as const) {
      expect(getAdpBucket(adp, drafted)).toMatchObject({ key: "adp-unknown", label: "Pick unavailable", kind: "unknown-cost" });
    }
  });

  it("calls a player undrafted only when a source says so, and a real pick outranks that", () => {
    expect(getAdpBucket(null, null, 0.5, true)).toMatchObject({ key: "adp-undrafted", label: "Undrafted", kind: "undrafted" });
    expect(getAdpBucket(25, 0.9, 0.5, true).label).toBe("3rd Rd");
  });

  it("keeps drafted, undrafted and unknown players in separate groups, from Yahoo row to table row", () => {
    const tiers = (yahooRows: YahooSkaterRow[]) =>
      Object.fromEntries(buildSkaterValueOverviewRows(
        [1, 2, 3, 4].map((player_id): SkaterGameRow => ({ player_id, player_name: `P${player_id}`, date: "2025-10-06", goals: 1 })),
        { valuationMode: "adp", scoringSettings: { GOALS: 1 }, selectedScoringKeys: ["GOALS"], yahooRows }
      ).map((row) => [row.playerId, row.tier]));
    const noPick = { average_pick: "-", percent_drafted: "-" };
    const drafted: YahooSkaterRow = { player_id: "1", draft_analysis: { average_pick: "25", percent_drafted: "0.9" } };

    expect(tiers([drafted, { player_id: "2", undrafted: true, draft_analysis: noPick }, { player_id: "3", draft_analysis: noPick }]))
      .toEqual({ 1: "3rd Rd", 2: "Undrafted", 3: "Pick unavailable", 4: "Pick unavailable" });
    // What Yahoo really sends has no such statement, so nobody lands in the undrafted group: not at 0% drafted, not after a failed read.
    expect(tiers([drafted, { player_id: "2", percent_drafted: 0, draft_analysis: { average_pick: "-", percent_drafted: "0" } }, { player_id: "3", draft_analysis: null }]))
      .toEqual({ 1: "3rd Rd", 2: "Pick unavailable", 3: "Pick unavailable", 4: "Pick unavailable" });
    expect(new Set(Object.values(tiers([])))).toEqual(new Set(["Pick unavailable"]));
  });

  it("labels low percent drafted as LOW %D", () => {
    expect(getAdpBucket(8, 0.4, 0.5).label).toBe("LOW %D");
  });
});

describe("weekly aggregation and ratings", () => {
  const yahooRows: YahooSkaterRow[] = [
    {
      player_id: "1",
      ownership_timeline: [{ date: "2025-10-06", value: 31 }],
      draft_analysis: { average_pick: "25", percent_drafted: "0.9" }
    },
    {
      player_id: "2",
      ownership_timeline: [{ date: "2025-10-06", value: 32 }],
      draft_analysis: { average_pick: "26", percent_drafted: "0.9" }
    },
    {
      player_id: "3",
      ownership_timeline: [{ date: "2025-10-06", value: 33 }],
      draft_analysis: { average_pick: "27", percent_drafted: "0.9" }
    }
  ];

  it("aggregates weekly fantasy points and bucket averages", () => {
    const rows: SkaterGameWithFantasyPoints[] = [
      {
        player_id: 1,
        player_name: "A",
        date: "2025-10-06",
        games_played: 1,
        fantasyPoints: 12
      },
      {
        player_id: 1,
        player_name: "A",
        date: "2025-10-08",
        games_played: 1,
        fantasyPoints: 8
      },
      {
        player_id: 2,
        player_name: "B",
        date: "2025-10-06",
        games_played: 1,
        fantasyPoints: 10
      },
      {
        player_id: 3,
        player_name: "C",
        date: "2025-10-06",
        games_played: 1,
        fantasyPoints: 16
      }
    ];

    const aggregates = buildSkaterWeeklyAggregates(rows, {
      valuationMode: "ownership",
      yahooRows,
      matchupWeeks: [week]
    });
    const averages = buildSkaterBucketWeeklyAverages(aggregates);

    expect(aggregates.find((row) => row.playerId === 1)).toMatchObject({
      gamesPlayed: 2,
      fantasyPoints: 20,
      fantasyPointsPerGame: 10
    });
    expect(averages[0]).toMatchObject({
      playerCount: 3,
      averageFantasyPoints: expect.any(Number)
    });
  });

  it("classifies weeks using standard deviation bands", () => {
    const average = {
      playerCount: 3,
      averageFantasyPoints: 10,
      weeklyStandardDeviation: 2
    } as SkaterBucketWeeklyAverage;

    expect(classifySkaterWeek(13, average)).toBe("Elite");
    expect(classifySkaterWeek(11, average)).toBe("Quality");
    expect(classifySkaterWeek(10, average)).toBe("Average");
    expect(classifySkaterWeek(9, average)).toBe("Bad");
    expect(classifySkaterWeek(7, average)).toBe("Really Bad");
  });

  it("falls back to Average for low-sample buckets", () => {
    const average = {
      playerCount: 2,
      averageFantasyPoints: 10,
      weeklyStandardDeviation: 2
    } as SkaterBucketWeeklyAverage;

    expect(classifySkaterWeek(99, average)).toBe("Average");
  });

  const lateWeeks: SkaterWeek[] = [
    { key: "2026:9", startDate: "2026-11-30", endDate: "2026-12-06" },
    { key: "2026:10", startDate: "2026-12-07", endDate: "2026-12-13" },
    { key: "2026:12", startDate: "2026-12-21", endDate: "2026-12-27" }
  ];
  const lateGames: SkaterGameRow[] = [
    { player_id: 1, player_name: "Riser", team_abbrev: "SEA", date: "2026-12-01", goals: 1 },
    { player_id: 1, player_name: "Riser", team_abbrev: "SEA", date: "2026-12-08", goals: 1 },
    { player_id: 1, player_name: "Riser", team_abbrev: "BOS", date: "2026-12-22", goals: 1 },
    { player_id: 2, player_name: "Injured", team_abbrev: "NYR", date: "2026-12-01", goals: 1 },
    { player_id: 2, player_name: "Injured", team_abbrev: "NYR", date: "2026-12-08", goals: 1 }
  ];
  const lateOwnership = [1, 2].map((id) => ({
    player_id: String(id),
    ownership_timeline: [
      { date: "2026-12-01", value: 45 },
      { date: "2026-12-08", value: 58 },
      { date: "2026-12-22", value: 72 }
    ]
  })) as YahooSkaterRow[];

  it("takes tier, team and ownership from the last week a skater played, also from week 10 on", () => {
    const options = {
      valuationMode: "ownership" as const,
      scoringSettings: { GOALS: 3 },
      selectedScoringKeys: ["GOALS" as const],
      yahooRows: lateOwnership,
      matchupWeeks: lateWeeks,
      minimumPercentDrafted: 0.5,
      averageComparisonBasis: "weekly" as const
    };
    const aggregates = buildSkaterWeeklyAggregates(
      attachSkaterFantasyPoints(lateGames, options.scoringSettings, options.selectedScoringKeys),
      options
    );
    for (const weekly of [aggregates, [...aggregates].reverse()]) {
      for (const rows of [
        buildSkaterMetricsRows(lateGames, weekly, "ownership"),
        buildSkaterAdvancedMetricsRows(lateGames, weekly, "ownership")
      ]) {
        const shown = Object.fromEntries(rows.map((row) => [row.playerName, [row.bucket.label, row.valuation]]));
        expect(shown).toEqual({ Riser: ["70-79%", 72], Injured: ["50-59%", 58] });
      }
    }
    const overview = buildSkaterValueOverviewRows(lateGames, options);
    expect(overview.find((row) => row.playerId === 1)).toMatchObject({ tier: "70-79%", valuation: 72, team: "BOS" });
    // Not in the lineup since week 10: his last week stays the one shown.
    expect(overview.find((row) => row.playerId === 2)).toMatchObject({ tier: "50-59%", valuation: 58, team: "NYR" });
  });

  it("knows no spread below two games or two weeks, and a real zero from two equal games", () => {
    const overview = (games: Array<[id: number, date: string, goals: number]>) =>
      buildSkaterValueOverviewRows(
        games.map(([player_id, date, goals]) => ({ player_id, player_name: `P${player_id}`, date, goals })),
        {
          valuationMode: "ownership",
          scoringSettings: { GOALS: 3 },
          selectedScoringKeys: ["GOALS"],
          yahooRows: [],
          matchupWeeks: lateWeeks,
          minimumPercentDrafted: 0.5,
          averageComparisonBasis: "weekly"
        }
      );
    const rows = overview([
      [1, "2026-12-01", 2],
      [2, "2026-12-01", 1], [2, "2026-12-03", 1],
      [3, "2026-12-01", 0], [3, "2026-12-08", 2]
    ]);
    const spread = (id: number) => {
      const row = rows.find((entry) => entry.playerId === id)!;
      return [row.weeklyVariance, row.gameToGameVariance];
    };
    expect(spread(1)).toEqual([null, null]);
    expect(spread(2)).toEqual([null, 0]);
    expect(spread(3)[0]).toBeCloseTo(Math.sqrt(18));
    expect(spread(3)[1]).toBeCloseTo(Math.sqrt(18));
    // The week grades keep their own 0: a week alone in its group still counts as Average.
    expect(calculateStandardDeviation([6])).toBe(0);
    expect(rows.find((row) => row.playerId === 3)!.weekCounts).toMatchObject({ Average: 1, Bad: 1 });
  });

  it("assembles value overview rows", () => {
    const rows = buildSkaterValueOverviewRows(
      [
        {
          player_id: 1,
          player_name: "A",
          date: "2025-10-06",
          games_played: 1,
          goals: 1
        },
        {
          player_id: 2,
          player_name: "B",
          date: "2025-10-06",
          games_played: 1,
          goals: 0
        },
        {
          player_id: 3,
          player_name: "C",
          date: "2025-10-06",
          games_played: 1,
          goals: 2
        }
      ],
      {
        valuationMode: "adp",
        scoringSettings: { GOALS: 3 },
        selectedScoringKeys: ["GOALS"],
        yahooRows,
        matchupWeeks: [week],
        minimumPercentDrafted: 0.5,
        averageComparisonBasis: "weekly"
      }
    );

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      rowType: "player",
      valuationLabel: "ADP",
      gamesPlayed: 1
    });
  });
});
