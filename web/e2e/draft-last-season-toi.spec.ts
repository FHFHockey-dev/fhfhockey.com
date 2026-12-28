import { expect, test } from "@playwright/test";
import { installDraftProFreeFixtures } from "./draft-pro-fixtures";
import { serveSiteFonts } from "./fixtures/site-fonts";
import { picture, WIDTHS } from "./fixtures/visitor-pictures";

const SECONDS: Record<string, number | null> = { "1001": 1125.4, "1002": 0, "1003": null };
const SHOWN = { "Fixture Center": "18:45", "Fixture Center Two": "0:00", "Fixture Center Three": "-" };

for (const width of WIDTHS) {
  test(`${width}px: last season's TOI/G reads as minutes and seconds, zero as 0:00, missing as -`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route((url) => !["127.0.0.1", "localhost"].includes(url.hostname), (route) => route.abort());
    await serveSiteFonts(page);
    await installDraftProFreeFixtures(page);
    await page.route("**/rest/v1/wgo_skater_stats_totals**", (route) => {
      const ids = /in\.\(([^)]*)\)/.exec(new URL(route.request().url()).searchParams.get("player_id") ?? "")?.[1].split(",") ?? [];
      return route.fulfill({ json: ids.map((id) => ({
        player_id: Number(id), season: "20252026", games_played: 82, goals: 30, assists: 45, points: 75, shots: 220, hits: 60,
        blocked_shots: 40, pp_points: 20, toi_per_game: SECONDS[id], plus_minus: 5, shooting_percentage: 0.136, gw_goals: 4,
      })) });
    });
    await page.goto("/draft-dashboard", { waitUntil: "domcontentloaded" });
    const done = page.getByRole("button", { name: "Done", exact: true });
    const expand = (name: string) => page.getByRole("button", { name: `Expand details for ${name}`, exact: true });
    await expect(expand("Fixture Center").or(done).first()).toBeVisible({ timeout: 60_000 });
    if (await done.isVisible()) await done.click();
    for (const name of Object.keys(SHOWN)) await expand(name).click();
    const pills = page.locator('[aria-label^="TOI/G "]');
    await expect(pills).toHaveCount(3);
    await pills.first().scrollIntoViewIfNeeded();
    await picture(page, testInfo, `draft-toi-${width}`);
    for (const [i, shown] of Object.values(SHOWN).entries()) {
      await picture(pills.nth(i), testInfo, `draft-toi-pill-${i + 1}-${width}`);
      expect.soft(await pills.nth(i).textContent()).toBe(`TOI/G${shown}`);
    }
  });
}
