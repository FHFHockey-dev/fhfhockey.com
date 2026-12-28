import { expect, test } from "@playwright/test";
import { expectNoSidewaysScroll, picture, serveMadeUpData, WIDTHS } from "./fixtures/visitor-pictures";

const COLUMNS = [["off_rating", "Off Rating"], ["def_rating", "Def Rating"], ["xgf60", "xGF/60"], ["xgf_percentage", "xGF% (NST)"]];
const NAMES = [["BOS", "Boston Bruins"], ["CAR", "Carolina Hurricanes"], ["DAL", "Dallas Stars"], ["EDM", "Edmonton Oilers"]];
const NOTE = "Off, Def, Pace, Special, Trend, xGF/60 and xGA/60 favor recent games. Other columns use the season so far.";
const coverage = { games: 0, latestDate: null, snapshotDate: null, status: "source_gap", warnings: [] };
const unitLabel = (label: string) => ({ label, reason: "Made-up data" });
const teams = {
  success: true,
  request: { season: 20262027, asOfDate: null, metric: "off_rating", sortDirection: "desc", search: null, page: 1, pageSize: 10, minGp: 5 },
  rows: NAMES.map(([abbreviation, name], i) => ({
    team: { id: i + 1, abbreviation, name },
    record: { latestPowerDate: "2026-12-20", styleSnapshotDate: "2026-12-20", styleGames: 30, ppTier: 1, pkTier: 2, trend10: 1 },
    style: { label: "Made-up style", descriptorType: "raw_contextual", displayLabel: "Made-up style", adjustedTargetLabel: "", adjustedStatus: "source_pending", interpretation: "", paceAxis: "balanced_event", controlAxis: "controls_play", xgForPercentage: 50, eventRate: 5, shotQuality: 0.08, source: "made-up", adjusted: false },
    luck: { finishingLuck: 0, saveLuck: 0, netGoalsAboveExpected: 0 },
    context: { games: 30, latestDate: "2026-12-20", oneGoalGameRate: 40, homeRoadPointPctGap: 1, powerPlayOpportunityRate: 3, penaltiesTakenPer60: 3 },
    unitUsage: { games: 0, latestDate: null, snapshotDate: null, forwardTopLoadIndex: null, defensePairTopLoadIndex: null, pp1Pp2UsageShare: null, coverage: { forwardTopLoad: coverage, defensePairTopLoad: coverage, pp1Pp2UsageShare: coverage }, labels: { forwardTopLoad: unitLabel("Forward"), defensePairTopLoad: unitLabel("Defense"), pp1Pp2UsageShare: unitLabel("Power play") } },
    sort: { metricKey: "off_rating", rank: i + 1, percentile: 95 - i * 10 },
    metrics: Object.fromEntries(COLUMNS.map(([key], c) => [key, { rawValue: 120 - i * 3 - c, formattedValue: String(120 - i * 3 - c), rank: i + 1, percentile: 95 - i * 10, qualifiedPeerCount: 32, lowerIsBetter: false }])),
    warnings: [],
  })),
  meta: {
    metricColumns: COLUMNS.map(([metricKey, label]) => ({ metricKey, label, lowerIsBetter: false, source: "made-up", description: label })),
    sourceTables: ["made-up"], sourceWarnings: [], sourceQualityFlags: [], sourcePendingMetricContracts: [], snapshotDate: "2026-12-20", latestAvailableSnapshotDate: "2026-12-20", styleSnapshotDate: "2026-12-20",
    generatedAt: "2026-12-20T12:00:00Z", totalRankedRows: 4, rowCount: 4, page: 1, pageSize: 10, pageCount: 1, sortMetric: "off_rating",
  },
};

for (const width of WIDTHS) {
  test(`${width}px: the team Window menu is disabled with a reason, and the link keeps its window`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await serveMadeUpData(page, { "/api/v1/contextual-rankings/teams": teams, "/api/v1/season": { seasonId: 20262027 } });
    await page.goto("/rankings?entity=teams&season=20262027&window=last10");
    const filters = page.getByRole("region", { name: "Ranking filters" });
    const controls = page.getByRole("button", { name: /^(Show|Hide) controls$/ });
    await expect(controls).toBeVisible();
    if ((await controls.textContent()) === "Show controls") await controls.click();
    await expect(filters).toBeVisible();
    await expect(page.getByText("Carolina Hurricanes").first()).toBeAttached();
    await picture(filters, testInfo, `rankings-teams-filters-${width}`);
    await picture(page, testInfo, `rankings-teams-page-${width}`);

    const menu = filters.locator('label:has(> span:text-is("Window")) select');
    await expect(menu).toBeDisabled();
    await expect(menu.locator("option:checked")).toHaveText("By metric");
    // The menu's words fit in the space between its icons.
    expect(await menu.evaluate((select: HTMLSelectElement) => {
      const style = getComputedStyle(select), pen = document.createElement("canvas").getContext("2d")!;
      pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return room - pen.measureText(select.selectedOptions[0].text).width;
    })).toBeGreaterThan(0);
    await expect(menu).toHaveAccessibleDescription(NOTE);
    await expect(filters.getByText(NOTE)).toBeVisible();
    await filters.locator('label:has(> span:text-is("Min GP")) input').fill("6");
    await expect(page).toHaveURL(/team_min_gp=6/);
    expect(new URL(page.url()).searchParams.get("window")).toBe("last10");
    await expectNoSidewaysScroll(page);
  });
}
