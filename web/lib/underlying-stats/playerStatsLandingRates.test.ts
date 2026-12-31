import { describe, expect, it } from "vitest";
import { createDefaultLandingFilterState } from "./playerStatsFilters";
import { buildLandingApiResultFromAggregationRows, buildPlayerStatsLandingAggregationFromSummaryRows, type PlayerStatsSourceGameRow } from "./playerStatsLandingServer";

type SummaryRow = Parameters<typeof buildPlayerStatsLandingAggregationFromSummaryRows>[0]["rows"][number];
// Minimal invented skater fixture follows the existing summary schema. Zero
// goalie fields are unused structural placeholders; no goalie scenario/reader.
function createSummaryMetrics(args?: {
    toiSeconds?: number;
    gamesPlayed?: number;
    goals?: number;
    totalAssists?: number;
    shots?: number;
  }) {
    return {
      toiSeconds: args?.toiSeconds ?? 900,
      gamesPlayed: args?.gamesPlayed ?? 1,
      onIceGoalsForForIpp: 1,
      hasUnknownToi: false,
      hasUnknownOnIceGoalDenominator: false,
      individual: {
        goals: args?.goals ?? 1,
        totalAssists: args?.totalAssists ?? 1,
        firstAssists: args?.totalAssists ?? 1,
        secondAssists: 0,
        shots: args?.shots ?? 3,
        ixg: 0.4,
        iCf: 4,
        iFf: 3,
        iScf: 2,
        iHdcf: 1,
        rushAttempts: 0,
        reboundsCreated: 0,
        pim: 0,
        totalPenalties: 0,
        minorPenalties: 0,
        majorPenalties: 0,
        misconductPenalties: 0,
        penaltiesDrawn: 0,
        giveaways: 0,
        takeaways: 0,
        hits: 0,
        hitsTaken: 0,
        shotsBlocked: 0,
        faceoffsWon: 0,
        faceoffsLost: 0,
      },
      onIce: {
        cf: 5,
        ca: 4,
        ff: 4,
        fa: 3,
        sf: 3,
        sa: 2,
        gf: 1,
        ga: 0,
        xgf: 0.8,
        xga: 0.4,
        scf: 2,
        sca: 1,
        hdcf: 1,
        hdca: 0,
        hdgf: 1,
        hdga: 0,
        mdcf: 1,
        mdca: 1,
        mdgf: 0,
        mdga: 0,
        ldcf: 1,
      },
      goalies: {
        shotsAgainst: 0,
        saves: 0,
        goalsAgainst: 0,
        xgAgainst: null,
        hdShotsAgainst: 0,
        hdSaves: 0,
        hdGoalsAgainst: 0,
        hdXgAgainst: null,
        mdShotsAgainst: 0,
        mdSaves: 0,
        mdGoalsAgainst: 0,
        mdXgAgainst: null,
        ldShotsAgainst: 0,
        ldSaves: 0,
        ldGoalsAgainst: 0,
        ldXgAgainst: null,
        rushAttemptsAgainst: 0,
        reboundAttemptsAgainst: 0,
        shotDistanceTotal: 0,
        shotDistanceCount: 0,
        goalDistanceTotal: 0,
        goalDistanceCount: 0,
      },
    };
  }
const seasonId = 20262027;
const games: PlayerStatsSourceGameRow[] = [
  { id: 91001, seasonId, date: "2026-10-10", startTime: "2026-10-10T23:00:00Z", homeTeamId: 6, awayTeamId: 14, type: 2, created_at: "2026-10-10T00:00:00Z" },
  { id: 91002, seasonId, date: "2026-10-12", startTime: "2026-10-12T23:00:00Z", homeTeamId: 6, awayTeamId: 14, type: 2, created_at: "2026-10-12T00:00:00Z" },
];
function row(game: PlayerStatsSourceGameRow, seconds: number, goals: number, shots: number, unknown = false): SummaryRow {
  return {
    kind: "individual", mode: "individual", strength: "fiveOnFive",
    supportedDisplayModes: ["counts", "rates"], playerId: 99001,
    playerName: "Invented Skater", positionCode: "C", gameId: game.id,
    seasonId, gameDate: game.date, teamId: 6, teamAbbrev: "BOS",
    opponentTeamId: 14, isHome: true, hasReliableToi: !unknown,
    metrics: { ...createSummaryMetrics({ toiSeconds: seconds, goals, totalAssists: 0, shots }), hasUnknownToi: unknown }
  };
}
function result(rows: SummaryRow[], mode: "counts" | "rates") {
  const state = createDefaultLandingFilterState({ currentSeasonId: seasonId });
  state.primary.statMode = "individual";
  state.primary.strength = "fiveOnFive";
  state.primary.displayMode = mode;
  state.expandable.minimumToiSeconds = null;
  const response = buildLandingApiResultFromAggregationRows({
    state, rows: buildPlayerStatsLandingAggregationFromSummaryRows({ state, games, rows })
  });
  expect(response.rows).toHaveLength(1);
  return response.rows[0];
}

describe("CW12107 skater landing rates through the real summary reader", () => {
  it("calculates 2 goals / 600 seconds as 12 G/60, retains zero and leaves ratio unchanged", () => {
    const one = [row(games[0], 600, 2, 4)];
    expect(result(one, "rates")).toMatchObject({ goals: 2, goalsPer60: 12, shootingPct: 0.5, toiSeconds: 600 });
    expect(result(one, "counts")).toMatchObject({ goals: 2, shootingPct: 0.5 });
    expect(result([row(games[0], 600, 0, 4)], "rates")).toMatchObject({ goals: 0, goalsPer60: 0, shootingPct: 0 });
  });

  it("pools uneven exposures, and never turns missing/zero ice time into a finite rate", () => {
    const both = [row(games[0], 600, 2, 4), row(games[1], 1200, 0, 2)];
    expect(result(both, "rates")).toMatchObject({ goals: 2, toiSeconds: 1800, goalsPer60: 4 });
    expect(result(both, "rates").shootingPct).toBeCloseTo(1/3, 10);
    expect(result(both, "counts").shootingPct).toBeCloseTo(1/3, 10);
    expect(result([row(games[0], 0, 0, 0)], "rates")).toMatchObject({ goalsPer60: null });
    expect(result([row(games[0], 0, 0, 0, true)], "rates")).toMatchObject({ goalsPer60: null });
  });
});
