import { expect, test } from "@playwright/test";
import { expectNoSidewaysScroll, picture, serveMadeUpData, WIDTHS } from "./fixtures/visitor-pictures";

const DATE = "2026-12-20", LINK = `/forge/command-center?date=${DATE}&slate=all&team=all&position=all&mode=tonight`;
const rating = (teamAbbr: string, off: number) => ({ teamAbbr, date: DATE, offRating: off, defRating: 100, paceRating: 99, ppTier: 1, pkTier: 2, trend10: 1 });
const BUILDER_TEXT = /canonical|rebuild|route boundary|build surface|active context|command-center module|fallback|mixed data|data state|show (empty|no slate)/i;
const loaded = {
  "/api/team-ratings": [rating("CAR", 108), rating("TBL", 103)],
  "/api/v1/trends/team-ctpi": { generatedAt: `${DATE}T12:00:00Z`, teams: [{ team: "CAR", ctpi_0_to_100: 71, offense: 70, defense: 72, luck: 50 }] },
  "/api/v1/start-chart": { requestedDate: DATE, dateUsed: "2026-12-21", fallbackApplied: true, games: [{ id: 1, date: "2026-12-21", homeTeamId: 12, awayTeamId: 14, homeGoalies: [], awayGoalies: [], homeRating: rating("CAR", 108), awayRating: rating("TBL", 103) }] },
  "/api/v1/forge/players": { requestedDate: DATE, asOfDate: DATE, fallbackApplied: false, data: [] },
  "/api/v1/forge/goalies": { requestedDate: DATE, asOfDate: DATE, fallbackApplied: false, data: [] },
  "/api/v1/transactions": { success: true, risers: [], fallers: [], rows: [] },
  "/api/v1/sustainability/trends": { snapshot_date: DATE, rows: [{ player_id: 1, player_name: "Made-Up Skater", position_group: "F", window_code: "l10", s_100: 82, luck_pressure: 0.3 }] },
  "/api/v1/trends/skater-power": { requestedDate: DATE, dateUsed: DATE, categories: {}, playerMetadata: {} },
  "/api/v1/runs/latest": { success: true, latestRun: { runId: "made-up" } },
};
const empty = {
  ...loaded, "/api/team-ratings": [], "/api/v1/trends/team-ctpi": { teams: [] },
  "/api/v1/start-chart": { requestedDate: DATE, dateUsed: DATE, games: [] }, "/api/v1/sustainability/trends": { snapshot_date: DATE, rows: [] },
};

for (const width of WIDTHS) {
  for (const [state, answers] of [["loaded", loaded], ["empty", empty], ["error", {}]] as const) {
    test(`${width}px, ${state}: no slate menu, no builder text, and an old slate link still opens`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await serveMadeUpData(page, answers);
      await page.goto(LINK);
      const main = page.getByRole("main");
      await expect(main.getByText(/^Loading /)).toHaveCount(0);
      await expect(main).toContainText({ loaded: "Made-Up Skater", empty: "Empty", error: "is unavailable right now." }[state]);
      await picture(main, testInfo, `command-center-${state}-${width}`);
      if (state === "loaded") await picture(page, testInfo, `command-center-top-${width}`);

      await expect(main.getByLabel("Slate", { exact: true })).toHaveCount(0);
      await expect(main.getByLabel("Date", { exact: true })).toHaveValue(DATE);
      await expect(main).not.toContainText(BUILDER_TEXT);
      await expect(main.getByRole("heading", { name: "More tools" })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });
  }
}
