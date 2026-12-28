import { expect, test } from "@playwright/test";
import { expectNoSidewaysScroll, picture, serveMadeUpData, WIDTHS } from "./fixtures/visitor-pictures";

const TEAMS = ["BOS", "MTL", "TOR", "EDM", "DAL", "CAR"];
const candles = (stored: boolean) => Array.from({ length: 8 }, (_, i) => {
  const home = 0.5 + ((i % 5) - 2) * 0.05, picksHome = home > 0.5, homeWon = i % 3 !== 0;
  return {
    gameId: i + 1, snapshotDate: `2026-04-${10 + i}`, startTime: null, homeTeamId: 1, awayTeamId: 2,
    homeTeamAbbreviation: TEAMS[i % 6], awayTeamAbbreviation: TEAMS[(i + 1) % 6],
    openHomeWinProbability: home - 0.03, lowHomeWinProbability: home - 0.05, highHomeWinProbability: home + 0.04,
    finalHomeWinProbability: home, actualHomeWinProbability: homeWon ? 1 : 0, probabilitySpread: 0.09, predictionCount: 3,
    finalPredictionId: stored ? `made-up-${i}` : null, finalPredictionCutoffAt: `2026-04-${10 + i}T22:00:00Z`,
    predictedWinnerTeamId: home === 0.5 ? null : picksHome ? 1 : 2, actualWinnerTeamId: homeWon ? 1 : 2,
    predictedWinnerCorrect: home === 0.5 ? null : picksHome === homeWon, homeScore: 3, awayScore: 2,
  };
});
const record = (stored: boolean) => ({
  success: true, generatedAt: "2026-04-27T12:00:00.000Z", modelName: "made_up", modelVersion: "made-up-v1", featureSetVersion: "f",
  summary: { evaluatedGames: 8, correctGames: 4, wrongGames: 2, tieGames: 2, accuracy: 0.67, rolling10Accuracy: 0.67, rolling25Accuracy: 0.67, rolling50Accuracy: 0.67, brierScore: 0.231, logLoss: 0.655 },
  daily: [], candles: candles(stored),
});

for (const width of WIDTHS) {
  for (const kind of ["backtest", "stored"] as const) {
    test(`${width}px: the ${kind} record says what it is, and Model Performance is source unverified`, async ({ page }, testInfo) => {
      // Tall enough for a whole panel below the site's header, which would cover its first lines in a picture.
      await page.setViewportSize({ width, height: 2600 });
      await serveMadeUpData(page, {
        "/api/v1/game-predictions/accountability": (url: URL) =>
          kind === "stored" && url.searchParams.get("latestBacktest") ? { ...record(false), candles: [] } : record(kind === "stored"),
        "/api/v1/game-predictions/latest": {
          success: true, generatedAt: "2026-04-27T12:00:00.000Z", count: 0, predictions: [],
          performance: { modelName: "made_up", modelVersion: "made-up-v1", featureSetVersion: "f", evaluatedGames: 100, evaluationStartDate: "2025-10-01", evaluationEndDate: "2026-04-20", accuracy: 0.58, logLoss: 0.67, brierScore: 0.23, calibrationSummary: null, computedAt: "2026-04-27T09:00:00.000Z" },
        },
        "/api/v1/game-predictions/espn-odds": { success: true, count: 0, odds: [] },
      });
      await page.goto("/nhl-predictions");
      const section = (name: string) => page.locator("section").filter({ has: page.getByRole("heading", { name, exact: true }) });
      const index = section("Accountability Index"), performance = section("Model Performance");
      await expect(index).toContainText("4 correct / 2 wrong / 2 even (no pick)");
      await expect(performance).toContainText("58%");
      await picture(index, testInfo, `nhl-predictions-${kind}-${width}`);
      await picture(performance, testInfo, `nhl-predictions-performance-${width}`);

      const label = kind === "backtest" ? "Historical simulated results" : "Source unverified";
      await expect(index).toContainText(`${label}: 4 correct`);
      await expect(index.getByText(new RegExp(`^${kind === "backtest" ? "Simulated" : "Unverified"}: (Correct|Wrong|Even)`))).toHaveCount(8);
      await expect(performance).toContainText("Source unverified:");
      await expectNoSidewaysScroll(page);
    });
  }
}
