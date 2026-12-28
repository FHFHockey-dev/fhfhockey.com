import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { answerRankings, SKATERS } from "./fixtures/rankings-answers";

let asked: URL[];

/** The compact table keeps the chosen player and the comparison in a drawer. */
async function openSnapshot(page: Page) {
  await page.getByRole("button", { name: /^Snapshot/ }).click();
  const drawer = page.getByRole("dialog", { name: "Snapshot drawer" });
  await expect(drawer.getByRole("complementary", { name: "Comparison context" })).toBeVisible();
  return drawer;
}
const closeSnapshot = (page: Page) => page.getByRole("button", { name: "Close ×" }).click();

test.describe("/rankings", () => {
  // Under 1100px tall the desktop page starts with its filters collapsed; these specs drive the filters.
  test.use({ viewport: { width: 1280, height: 1200 } });

  test.beforeEach(async ({ page }) => { asked = await answerRankings(page); });

  test("a shared link asks for one set of filters everywhere, and says which", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const chosen = SKATERS[14];
    await page.goto(`/rankings?entity=skaters&season=20252026&window=season&strength=all&min_gp=1&min_toi=600&sort_metric=mcm_score&page_size=10&selected_player=${chosen.id}`);
    await expect(page.getByRole("heading", { name: "Skater Rankings", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Strength" })).toHaveValue("all");
    const summary = "2025–2026 performance · Sorted by MCM Score percentile across all skaters · All strengths · Season · Min 1 GP · Min 10:00 TOI";
    await expect(page.getByText(summary, { exact: true })).toBeVisible();
    // The chosen player is on page 2, so the side panels must fetch them by id.
    const context = (await openSnapshot(page)).getByRole("complementary", { name: "Comparison context" });
    await expect(context.getByText(chosen.name, { exact: true })).toBeVisible();
    await closeSnapshot(page);
    await expect(page.getByRole("table").getByText(chosen.name, { exact: true })).toHaveCount(0);
    const ranked = asked.filter((url) => !/\/(metadata|trending)$/.test(url.pathname));
    expect(new Set(ranked.map((url) => url.pathname.split("/").pop()))).toEqual(new Set(["matrix", "snapshot", "comparison"]));
    for (const url of ranked) {
      expect(Object.fromEntries(["season", "strength", "min_gp", "min_toi"].map((key) => [key, url.searchParams.get(key)])), url.pathname)
        .toEqual({ season: "20252026", strength: "all", min_gp: "1", min_toi: "600" });
    }
    const compared = ranked.filter((url) => url.pathname.endsWith("/comparison")).at(-1)!.searchParams.get("player_ids")!.split(",");
    expect(compared[0]).toBe(String(chosen.id));
    expect(compared).toHaveLength(6);
    await page.getByRole("button", { name: "Hide controls" }).click();
    await expect(page.getByRole("combobox", { name: "Strength" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show controls" })).toBeVisible();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.getByText(summary, { exact: true })).toBeVisible();
      await expect(page.getByText("Dataset snapshot", { exact: true }).locator("..")).toContainText("Apr 16, 2026");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    expect(pageErrors).toEqual([]);
  });

  test("applies and restores the fantasy preset at reference widths", async ({ page }) => {
    for (const width of [1180, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: width <= 390 ? 844 : 900 });
      await page.goto("/rankings?season=20252026&strength=5v5&team=BOS&page=3");
      const preset = page.getByRole("button", { name: "Fantasy preset" });
      await preset.focus();
      await preset.press("Enter");
      await expect(page).toHaveURL(/(?:\?|&)sort_metric=mcm_score(?:&|$)/);
      const params = new URL(page.url()).searchParams;
      expect(params.get("season")).toBe("20252026");
      expect(params.get("strength")).toBe("5v5");
      expect(params.get("min_gp")).toBe("1");
      expect(params.get("min_toi")).toBe("600");
      expect(params.get("columns")).toContain("mcm_score");
      expect(params.get("columns")).not.toContain("pp_points_per_60");
      expect(params.has("team")).toBe(false);
      await page.reload();
      await expect(page.getByRole("combobox", { name: "Strength" })).toHaveValue("5v5");
      await page.locator("summary", { hasText: "About the preset" }).click();
      await expect(page.getByText(/eligibility rules, not reliability guarantees/)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  });

  test("pages through the skater matrix and opens its filters", async ({
    page,
  }) => {
    await page.goto(
      "/rankings?entity=skaters&tab=rankings&strength=5v5&page_size=10",
    );

    await expect(
      page.getByRole("heading", { name: "Skater Rankings", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Rankings Matrix" }),
    ).toBeVisible();
    await expect(page.getByText("Showing 10 of 25", { exact: true })).toBeVisible();
    await expect(page.getByText(/Page 1 of 3/)).toBeVisible();
    await expect(page.getByRole("table")).toContainText(SKATERS[0].name);
    await expect(page.getByRole("table")).toContainText("Player");
    await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
    await openSnapshot(page);
    await closeSnapshot(page);

    await page.getByRole("button", { name: "Next" }).click();
    await expect(page).toHaveURL(/(?:\?|&)page=2(?:&|$)/);
    await expect(page.getByText(/Page 2 of 3/)).toBeVisible();
    await expect(page.getByRole("table")).toContainText(SKATERS[10].name);
    await expect(page.getByRole("button", { name: `Select ${SKATERS[0].name}`, exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "More Filters" }).click();
    await expect(
      page.getByRole("dialog", { name: "More ranking filters" }),
    ).toBeVisible();
    await expect(page.getByText("Metric Groups")).toBeVisible();
    await expect(page.getByText("Columns")).toBeVisible();

    await page.getByRole("button", { name: "Metric Explorer" }).click();
    await expect(page).toHaveURL(/(?:\?|&)tab=metric_explorer(?:&|$)/);
    await expect(
      page.getByRole("heading", { name: "Metric Explorer" }),
    ).toBeVisible();
  });

  test("shows opportunity signals, and says what goalies do not have yet", async ({
    page,
  }) => {
    await page.goto(
      "/rankings?entity=skaters&tab=trending&strength=5v5&page_size=10",
    );

    await expect(
      page.getByRole("heading", { name: "Trending Players" }),
    ).toBeVisible();
    await expect(page.getByRole("table")).toContainText("Opportunity");
    await expect(page.getByText(/^Opportunity contracts: PP1 Promotion$/)).toBeVisible();

    await page.goto(
      "/rankings?entity=goalies&tab=rankings&goalie_metric=relative_save_percentage&page_size=10",
    );
    await expect(
      page.getByRole("heading", { name: "Goalie Rankings", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/Sorted by Rel SV% percentile/),
    ).toBeVisible();
    await openSnapshot(page);
    await closeSnapshot(page);

    await page.getByRole("button", { name: "Trending" }).click();
    await expect(page.getByRole("region", { name: "Trending status" })).toBeVisible();
    await expect(
      page.getByText(/Trending isn't available for goalie rankings yet/),
    ).toBeVisible();
  });

  test("restores a team unit metric from the address", async ({ page }) => {
    await page.goto(
      "/rankings?entity=teams&tab=rankings&team_metric=forward_top_load_index&page_size=10",
    );

    await expect(
      page.getByRole("heading", { name: "Team Rankings", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/Sorted by Fwd Top Load percentile/),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Team Rankings Matrix" }),
    ).toBeVisible();
    await expect(page.getByRole("table")).toContainText("Fwd Top Load");
    await expect(page.getByText(/Team style describes raw 5v5 results; it is not adjusted for score/)).toBeVisible();
    await openSnapshot(page);
    await closeSnapshot(page);
    await expect(page).toHaveURL(/(?:\?|&)team_metric=forward_top_load_index(?:&|$)/);
  });
});

// The only checks of the real rankings data. They run in the "Rankings E2E" workflow on GitHub and nowhere else: a run on
// someone's own computer must not read the live site, so one name set by hand is not enough. They sit in this file because
// that workflow runs this file only.
// No live goalie data before the goalie study is evaluated, Feb 2, 2027 or later: the answer puts start chances beside
// results, and a failed run uploads pictures of it. The made-up checks above cover the goalie view.
const inRankingsWorkflow = process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_WORKFLOW === "Rankings E2E";
test.describe("/rankings with live data", () => {
  test.skip(!inRankingsWorkflow, "Reads live data: only the Rankings E2E workflow on GitHub runs it.");
  test.use({ viewport: { width: 1280, height: 1200 } });

  test("loads the historical fantasy snapshot and comparison without a history-scan timeout", async ({ page }, testInfo) => {
    const pageErrors: string[] = [];
    const requestFailures: Array<{ path: string; error: string | undefined }> = [];
    const rankingRequests: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/v1/contextual-rankings") && !url.pathname.endsWith("/metadata")) rankingRequests.push(url);
    });
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("requestfailed", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/v1/contextual-rankings")) requestFailures.push({ path, error: request.failure()?.errorText });
    });
    const matrixResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/contextual-rankings/matrix" &&
        url.searchParams.get("sort_metric") === "mcm_score" &&
        url.searchParams.get("strength") === "all";
    }, { timeout: 45_000 });
    const snapshotResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/contextual-rankings/snapshot" &&
        url.searchParams.get("selected_player") === "8471215";
    }, { timeout: 45_000 });
    const comparisonResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/contextual-rankings/comparison" &&
        url.searchParams.get("sort_metric") === "mcm_score" &&
        url.searchParams.get("player_ids")?.split(",").length === 6;
    }, { timeout: 45_000 });
    const navigationStartedAt = Date.now();
    await page.goto("/rankings?entity=skaters&season=20252026&window=season&strength=all&min_gp=1&min_toi=600&sort_metric=mcm_score&selected_player=8471215");
    await expect(page.getByRole("heading", { name: "Skater Rankings", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Strength" })).toHaveValue("all");
    const [snapshot, comparison, matrix] = await Promise.all([snapshotResponse, comparisonResponse, matrixResponse]).catch(async (error) => {
      await testInfo.attach("ranking-request-failures", { body: JSON.stringify({ pageErrors, requestFailures }), contentType: "application/json" });
      throw error;
    });
    expect(snapshot.status()).toBe(200);
    expect(comparison.status()).toBe(200);
    expect(matrix.status()).toBe(200);
    const matrixPayload = await matrix.json();
    expect(matrixPayload.meta.sortMetricAvailableRowCount).toEqual(expect.any(Number));
    const contextSummary = matrixPayload.meta.sortMetricAvailableRowCount === 0
      ? "2025–2026 performance · No eligible values for MCM Score across all skaters · All strengths · Season · Min 1 GP · Min 10:00 TOI"
      : "2025–2026 performance · Sorted by MCM Score percentile across all skaters · All strengths · Season · Min 1 GP · Min 10:00 TOI";
    await expect(page.getByText(contextSummary, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Hide controls" }).click();
    await expect(page.getByText(contextSummary, { exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Strength" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show controls" })).toBeVisible();
    await expect(page.getByText("Dataset snapshot", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText(contextSummary, { exact: true })).toBeVisible();
    await expect(page.getByText("Dataset snapshot", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("rankings-context-collapsed-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    const snapshotPayload = await snapshot.json();
    const comparisonPayload = await comparison.json();
    expect(snapshotPayload).toMatchObject({ success: true, status: "available", row: { entity: { id: 8471215 } } });
    expect(comparisonPayload).toMatchObject({ success: true, status: "available", request: { subjectCount: 6 } });
    expect(comparisonPayload.subjects).toHaveLength(6);
    const context = (await openSnapshot(page)).getByRole("complementary", { name: "Comparison context" });
    await expect(context.getByText("Evgeni Malkin", { exact: true })).toBeVisible();
    await expect(context.getByText("Loading comparison...")).toHaveCount(0);
    await expect(page.locator("[data-nextjs-dialog], .vite-error-overlay, #webpack-dev-server-client-overlay")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    for (const url of rankingRequests) {
      expect(url.searchParams.get("season")).toBe("20252026");
      expect(url.searchParams.get("strength")).toBe("all");
      expect(url.searchParams.get("min_gp")).toBe("1");
      expect(url.searchParams.get("min_toi")).toBe("600");
    }
    const summary = { snapshotStatus: snapshot.status(), comparisonStatus: comparison.status(),
      matrixStatus: matrix.status(), sortMetricAvailableRowCount: matrixPayload.meta.sortMetricAvailableRowCount,
      contextSummary,
      snapshotDate: snapshotPayload.source?.snapshotDate, selectedPlayerId: snapshotPayload.row.entity.id,
      comparisonReadyFromNavigationMs: Date.now() - navigationStartedAt,
      requests: rankingRequests.map((url) => `${url.pathname}${url.search}`),
      comparisonSubjects: comparisonPayload.subjects.map((subject: { key: string; status: string }) => ({ key: subject.key, status: subject.status })) };
    await page.screenshot({ path: testInfo.outputPath("rankings-live-timeout-recovery.png"), fullPage: true });
    await writeFile(testInfo.outputPath("ranking-url-ready.json"), JSON.stringify(summary, null, 2));
    await testInfo.attach("live-ranking-response-summary", {
      body: JSON.stringify(summary),
      contentType: "application/json",
    });
  });

  test("pages through the live skater matrix, and page 2 shows other players", async ({ page }) => {
    await page.goto("/rankings?entity=skaters&tab=rankings&strength=5v5&page_size=10");
    await expect(page.getByRole("heading", { name: "Skater Rankings", exact: true })).toBeVisible();
    await expect(page.getByText(/^Showing 10 of \d+$/)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText(/Page 1 of \d+/)).toBeVisible();
    const players = page.getByRole("button", { name: /^Select / });
    const first = await players.first().getAttribute("aria-label");
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText(/Page 2 of \d+/)).toBeVisible();
    await expect(page.getByRole("button", { name: first!, exact: true })).toHaveCount(0);
    await expect(players).toHaveCount(10);
    await openSnapshot(page);
  });

  test("shows live opportunity signals", async ({ page }) => {
    await page.goto("/rankings?entity=skaters&tab=trending&strength=5v5&page_size=10");
    await expect(page.getByRole("heading", { name: "Trending Players" })).toBeVisible();
    await expect(page.getByText(/^Opportunity contracts: \S/)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole("table")).toContainText("Opportunity");
  });

  test("shows live teams by the metric in the address", async ({ page }) => {
    await page.goto("/rankings?entity=teams&tab=rankings&team_metric=forward_top_load_index&page_size=10");
    await expect(page.getByRole("heading", { name: "Team Rankings", exact: true })).toBeVisible();
    await expect(page.getByText(/Sorted by Fwd Top Load percentile/)).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText(/^Showing [1-9]\d* of \d+ teams$/)).toBeVisible();
    await openSnapshot(page);
  });
});
