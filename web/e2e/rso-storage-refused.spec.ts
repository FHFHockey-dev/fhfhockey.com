import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { routeCurrentPlanning, setPlanningTime } from "./roster-schedule-optimizer-fixtures";
import { compactWorkspace } from "./fixtures/rso-continuity";

/** Chromium's own setting "don't allow sites to save data on your device", set before the page loads: nothing about storage
 * is faked, and merely touching `window.localStorage` throws. */
const { players } = compactWorkspace(6);
const week = { startDate: "2026-10-05", endDate: "2026-10-11" }, after = { startDate: "2026-10-12", endDate: "2026-10-18" }, later = { startDate: "2026-10-19", endDate: "2026-10-25" };
const matchupWeeks = [week, after, later].map((dates, index) => ({ gameKey: "nhl", week: index + 1, ...dates }));

for (const width of [1440, 390]) test(`the planner opens and works when the browser refuses storage at page load, at ${width}px`, async ({ baseURL }, testInfo) => {
  const profile = testInfo.outputPath("profile"); mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ profile: { default_content_setting_values: { cookies: 2 } } }));
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", baseURL, viewport: { width, height: width < 768 ? 844 : 900 } });
  try {
    const page = context.pages()[0] ?? await context.newPage(), errors: string[] = []; page.on("pageerror", error => errors.push(`${error.name}: ${error.message}`));
    await setPlanningTime(page, "2026-10-14T14:00:00Z");
    await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games: [], matchupWeeks, forecasts: [], evidence: {} } } }));
    await page.goto("/roster-schedule-optimizer");
    // The sign-in library's own lock is refused too, on every page. Next's development error box would cover this one; a real build has none.
    await page.addStyleTag({ content: "nextjs-portal { display: none; }" });
    const refused = await page.evaluate(() => [() => window.localStorage, () => window.sessionStorage].map(touch => { try { touch(); return "allowed"; } catch (error) { return (error as DOMException).name; } }));
    expect(refused, "the browser really refuses").toEqual(["SecurityError", "SecurityError"]);
    const fields = page.locator("#rso-custom-dates input"), onWeek = async (dates: typeof week) => { await expect(fields.nth(0)).toHaveValue(dates.startDate); await expect(fields.nth(1)).toHaveValue(dates.endDate); };
    const step = (name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click(), stayed = page.getByText("Your Oct 12–18 plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing.").filter({ visible: true }).first();
    await expect(page.getByRole("heading", { name: "Optimized Week" })).toBeVisible(); await onWeek(after); await expect(page.getByText(/preservation session|writers are paused/)).toHaveCount(0);
    // Nothing was changed yet, so every week can be looked at.
    await step("Next matchup week"); await onWeek(later); await step("Previous matchup week"); await onWeek(after); await expect(stayed).toHaveCount(0);
    // Picking a day (a button on the phone) says nothing about the day that couldn't be remembered.
    if (width < 768) { const day = page.getByRole("button", { name: /Oct 15/ }).filter({ visible: true }).and(page.locator("[aria-pressed]")).first(); await day.click(); await expect(day).toHaveAttribute("aria-pressed", "true"); }
    await page.getByText("Add opponent totals", { exact: true }).evaluate((button: HTMLElement) => button.click()); await expect(page.getByText("Opponent totals so far")).toBeAttached();
    await step("Next matchup week"); await expect(stayed).toBeVisible(); await expect(page.locator("#rso-week-kept")).toContainText("cleared nothing. Your edits are only in this tab. Allow this site to save data in your browser settings, then try saving again. If a reload is required, record your edits first. Reloading will discard unsaved changes."); await onWeek(after); await expect(page.getByText("Opponent totals so far")).toBeAttached();
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/storage-refused-${width}.png` });
    expect(errors.filter(text => /storage/i.test(text))).toEqual([]); await expect(page.getByRole("group", { name: "Status messages" })).not.toContainText(/denied/i);
  } finally { await context.close(); }
});
