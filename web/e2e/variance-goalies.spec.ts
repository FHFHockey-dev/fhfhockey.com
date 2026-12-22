import { expect, test, type Page } from "@playwright/test";

// Made-up data only: every outside request is refused, and the page's own reads are answered here.
const GOALIES = Array.from({ length: 64 }, (_, i) => ({
  playerId: 8470001 + i,
  goalieFullName: i === 0 ? "Maximilian Featherstonehaugh-Vandenberg" : `Fixture Goalie ${i + 1}`,
  teamAbbrev: ["BOS", "NYR", "COL", "UTA"][i % 4],
}));
const line = (i: number, games: number) => {
  const shots = 28 * games + (i % 9);
  const goals = 2 * games + (i % 3);
  return {
    ...GOALIES[i], gamesPlayed: games, gamesStarted: games, wins: i % 2 ? games : 0, losses: i % 2 ? 0 : games, otLosses: 0,
    saves: shots - goals, shotsAgainst: shots, goalsAgainst: goals, shutouts: i % 7 === 0 ? 1 : 0, timeOnIce: 3600 * games,
    savePct: (shots - goals) / shots, goalsAgainstAverage: goals / games, goals: 0, assists: 0,
  };
};

async function openPage(page: Page) {
  const origin = new URL(test.info().project.use.baseURL as string).origin;
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/rest/v1/goalie_stats_unified")) {
      const fields = (url.searchParams.get("select") ?? "").split(",");
      const rows = GOALIES.map((goalie, i) => ({
        ...Object.fromEntries(fields.map((field) => [field, 1 + (i % 5)])),
        player_id: goalie.playerId, player_name: goalie.goalieFullName, date: "2026-10-06", games_played: 1, games_started: 1, quality_start: i % 2,
      }));
      return route.fulfill({ json: rows, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const nhl = decodeURIComponent(url.searchParams.get("url") ?? "");
    if (nhl.includes("/season?")) return route.fulfill({ json: { data: [{ id: 20262027, startDate: "2026-09-29T17:00:00", regularSeasonEndDate: "2027-04-10T00:00:00" }] } });
    if (!nhl.includes("/goalie/summary")) return route.fulfill({ json: {} });
    if (nhl.includes("isAggregate=true")) return route.fulfill({ json: { data: GOALIES.map((_, i) => line(i, 1 + (i % 3))) } });
    const start = Number(/start=(\d+)/.exec(nhl)?.[1] ?? 0);
    const games = GOALIES.flatMap((_, i) => Array.from({ length: 6 }, (__, g) => ({ ...line(i, 1), gameDate: `2026-10-${String(2 + g * 3).padStart(2, "0")}` })));
    return route.fulfill({ json: { data: games.slice(start, start + 100) } });
  });
  await page.goto("/variance/goalies");
  await expect(page.getByLabel("End", { exact: true }).locator("option", { hasText: "Week 28 (partial)" })).toHaveCount(1);
  await expect(page.locator("tbody tr").first()).toBeVisible();
}

/** Page scroll, controls outside their panel, and (on phones, where they stack) filter rows much taller than their control. */
const problems = (page: Page) => page.evaluate(() => {
  const found: string[] = [];
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width) found.push(`page scrolls sideways by ${document.documentElement.scrollWidth - width}px`);
  for (const section of document.querySelectorAll<HTMLElement>('[class*="controlsSection"]')) {
    const panel = section.getBoundingClientRect();
    for (const control of section.querySelectorAll<HTMLElement>("select, input, button, label")) {
      const box = control.getBoundingClientRect();
      if (box.width && (box.right > panel.right + 1 || box.left < panel.left - 1)) found.push(`${control.tagName} ${control.id || control.textContent} leaves its panel`);
    }
  }
  if (width <= 700) for (const select of document.querySelectorAll<HTMLElement>('[class*="controlsSection"] select')) {
    const row = select.parentElement!.getBoundingClientRect().height;
    if (row > select.getBoundingClientRect().height * 2) found.push(`${select.id} sits in a ${Math.round(row)}px row`);
  }
  return found;
});

for (const width of [320, 360, 390, 768]) {
  test(`goalie variance filters and full tables fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openPage(page);
    await expect(page.locator("tbody tr")).not.toHaveCount(0);
    expect(await problems(page)).toEqual([]);
    const reachesLastColumn = async () => {
      const table = page.locator("table").first();
      await expect(table.locator("tbody tr").nth(20)).toBeAttached();
      await table.evaluate((element) => { let box = element.parentElement; while (box && box.scrollWidth <= box.clientWidth) box = box.parentElement; if (box) box.scrollLeft = box.scrollWidth; });
      const last = await table.locator("thead tr").last().locator("th").last().boundingBox();
      expect(last!.x + last!.width).toBeLessThanOrEqual(width + 1);
      expect(await problems(page)).toEqual([]);
    };
    await reachesLastColumn();
    await page.getByRole("tab", { name: "Metrics" }).click();
    await reachesLastColumn();
    await page.getByRole("button", { name: "Advanced Analytics" }).click();
    await reachesLastColumn();
    await page.getByRole("button", { name: "Single Week" }).click();
    await expect(page.getByLabel("Week", { exact: true })).toBeVisible();
    expect(await problems(page)).toEqual([]);
  });
}
