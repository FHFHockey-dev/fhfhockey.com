import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { routeCurrentPlanning, setPlanningTime } from "./roster-schedule-optimizer-fixtures";
import { compactWorkspace } from "./fixtures/rso-continuity";
import type { PlanningWorkspace } from "../lib/rosterScheduleOptimizer/planningTypes";
import { workspaceStorageKey } from "../lib/rosterScheduleOptimizer/workspace";

/** Real tabs of one browser: they share storage, its events and the writer lock, which one page can't imitate. */
const { workspace, players, games } = compactWorkspace(6);
async function openTab(context: BrowserContext, width: number) {
  const page = await context.newPage(); await page.setViewportSize({ width, height: width < 768 ? 844 : 900 }); await setPlanningTime(page, "2026-10-07T14:00:00Z");
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: workspaceStorageKey(null), value: JSON.stringify(workspace) });
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games, forecasts: [], evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer"); await expect(page.getByRole("region", { name: "Week", exact: true })).toBeAttached(); await expect(box(page, 0)).toBeAttached();
  return page;
}
const box = (page: Page, index: number) => page.locator(`input[aria-label="Drop ${players[index].name}"]`).first();
/** The tick may sit in another phone view, so it is pressed in place. */
const toggle = (page: Page, index: number) => box(page, index).evaluate((input: HTMLInputElement) => input.click());
const notice = (page: Page) => page.getByRole("region", { name: "Newer plan" });
const kept = (page: Page) => page.evaluate(key => (JSON.parse(localStorage.getItem(key)!) as PlanningWorkspace).intent.protectedPlayerIds.filter(id => !id.startsWith("rso:")).sort(), workspaceStorageKey(null));
const shot = async (page: Page, name: string) => { if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }); };

for (const width of [1440, 390]) {
  test(`two tabs on one plan ask before replacing each other, by keyboard at ${width}px`, async ({ context }) => {
    const errors: string[] = [], a = await openTab(context, width), b = await openTab(context, width); for (const page of [a, b]) page.on("pageerror", error => errors.push(error.message));
    await b.waitForTimeout(500); await expect(notice(a)).toHaveCount(0); await expect(notice(b)).toHaveCount(0);
    const before = await kept(a); await toggle(b, 0); await expect.poll(() => kept(a)).not.toEqual(before); const theirs = await kept(a);
    await expect(notice(a)).toContainText("This plan changed in another tab."); await expect(notice(b)).toHaveCount(0);
    await toggle(a, 1); await expect(notice(a)).toContainText("Your changes here aren't saved yet."); expect(await kept(a)).toEqual(theirs); await shot(a, `tabs-${width}`);
    expect(await a.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    if (width === 390) for (const button of await notice(a).getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await notice(a).getByRole("button", { name: "Keep mine" }).focus(); await a.keyboard.press("Enter"); await expect(notice(a)).toHaveCount(0); await expect(a.locator('[aria-label="Workspace actions"] button').first()).toBeFocused();
    const mine = await kept(a); expect(mine).not.toEqual(theirs);
    // The other tab is told in its turn, and loading brings both to the same plan.
    await expect(notice(b)).toContainText("This plan changed in another tab."); await notice(b).getByRole("button", { name: "Load newer" }).click(); await expect(notice(b)).toHaveCount(0); expect(await kept(b)).toEqual(mine);
    for (const index of [0, 1]) expect(await box(b, index).isChecked()).toBe(await box(a, index).isChecked());
    await b.waitForTimeout(500); await expect(notice(a)).toHaveCount(0); await expect(notice(b)).toHaveCount(0); expect(errors).toEqual([]);
  });

  test(`an unsaved plan survives a reload with the choice still open at ${width}px`, async ({ context }) => {
    const a = await openTab(context, width), b = await openTab(context, width); a.on("dialog", dialog => void dialog.accept());
    const before = await kept(a); await toggle(b, 0); await expect.poll(() => kept(a)).not.toEqual(before); const theirs = await kept(a); await toggle(a, 1); await expect(notice(a)).toContainText("aren't saved yet"); const mine = await box(a, 1).isChecked();
    await a.reload(); await expect(notice(a)).toContainText("aren't saved yet"); expect(await box(a, 1).isChecked()).toBe(mine); expect(await kept(a)).toEqual(theirs);
    await notice(a).getByRole("button", { name: "Load newer" }).click(); await expect(notice(a)).toHaveCount(0); expect(await box(a, 1).isChecked()).toBe(!mine);
    await a.locator('[aria-label="Workspace actions"] button').first().click(); await expect.poll(() => box(a, 1).isChecked()).toBe(mine);
  });
}

test("three tabs: the latest save is the one offered", async ({ context }) => {
  const [a, b, c] = [await openTab(context, 1440), await openTab(context, 1440), await openTab(context, 1440)];
  await toggle(b, 0); await expect(notice(a)).toBeVisible(); await expect(notice(c)).toBeVisible(); await notice(c).getByRole("button", { name: "Load newer" }).click(); await expect(notice(c)).toHaveCount(0); await toggle(c, 2); await expect(notice(b)).toBeVisible();
  const latest = await kept(c); await notice(a).getByRole("button", { name: "Load newer" }).click(); await expect(notice(a)).toHaveCount(0); expect(await kept(a)).toEqual(latest);
  for (const index of [0, 1, 2]) expect(await box(a, index).isChecked()).toBe(await box(c, index).isChecked());
});

test("a slider drag in progress finishes before the notice moves the page", async ({ context }) => {
  const a = await openTab(context, 1440), b = await openTab(context, 1440); await a.bringToFront(); const slider = a.getByRole("slider", { name: "Plan from day" }).filter({ visible: true }).first(); await slider.scrollIntoViewIfNeeded();
  const track = (await slider.boundingBox())!, y = track.y + track.height / 2, value = await slider.inputValue(), thumb = track.x + track.width * (Number(value) + .5) / 7;
  await a.mouse.move(thumb, y); await a.mouse.down(); await a.mouse.move(track.x + track.width * .75, y, { steps: 5 }); const dragged = await slider.inputValue(); expect(dragged).not.toBe(value);
  const before = await kept(b); await toggle(b, 0); await expect.poll(() => kept(b)).not.toEqual(before); await a.waitForTimeout(500); await expect(notice(a)).toHaveCount(0); expect((await slider.boundingBox())!.y).toBeCloseTo(track.y, 0);
  await a.mouse.up(); await expect(notice(a)).toBeVisible(); await expect(slider).toHaveValue(dragged);
});
