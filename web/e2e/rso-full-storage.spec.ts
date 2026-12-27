import { expect, test, type Page } from "@playwright/test";
import { routeCurrentPlanning, setPlanningTime } from "./roster-schedule-optimizer-fixtures";
import { compactWorkspace } from "./fixtures/rso-continuity";
import type { PlanningWorkspace } from "../lib/rosterScheduleOptimizer/planningTypes";
import { contextStorageKey, workspaceStorageKey } from "../lib/rosterScheduleOptimizer/workspace";

/** TJ, Dec 27, 2026: "A failed save must leave the old plan and unsaved edits intact." The browser's own storage limit is
 * reached here for real; nothing about storage is faked. */
const { workspace, players, games } = compactWorkspace(6);
const week = { startDate: "2026-10-05", endDate: "2026-10-11" }, after = { startDate: "2026-10-12", endDate: "2026-10-18" }, later = { startDate: "2026-10-19", endDate: "2026-10-25" };
const matchupWeeks = [week, after, later].map((dates, index) => ({ gameKey: "nhl", week: index + 1, ...dates }));
const season = [0, 7, 14].flatMap(days => games.map(game => { const move = (value: string) => new Date(Date.parse(value) + days * 86_400_000).toISOString(); return { ...game, id: `${game.id}-${days}`, date: move(`${game.date}T12:00:00Z`).slice(0, 10), startsAt: game.startsAt && move(game.startsAt) }; }));
const at = (dates: typeof week): PlanningWorkspace => ({ ...workspace, context: { ...workspace.context, ...dates } }), own = (dates: typeof week) => contextStorageKey(at(dates).context, null);
const box = (page: Page, index: number) => page.locator(`input[aria-label="Drop ${players[index].name}"]`).first();
const toggle = (page: Page, index: number) => box(page, index).evaluate((input: HTMLInputElement) => input.click());
const stored = (page: Page, dates: typeof week) => page.evaluate(key => localStorage.getItem(key), own(dates));
const plans = (page: Page) => page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([key]) => /workspace:v1|matchup-turn/.test(key)).sort()));
const warning = (page: Page, dates: string) => page.getByText(`Your ${dates} plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing.`).filter({ visible: true }).first();
const currentWeek = (page: Page) => page.getByRole("button", { name: "Current week", exact: true }).filter({ visible: true }).first().click();
/** The dates on screen, from the date fields themselves. */
const onWeek = async (page: Page, dates: typeof week) => { const fields = page.locator("#rso-custom-dates input"); await expect(fields.nth(0)).toHaveValue(dates.startDate); await expect(fields.nth(1)).toHaveValue(dates.endDate); };
/** What matters first: the page stayed, the edit is still in its box, and what was stored is as it was. Only then the words. */
async function staysWith(page: Page, dates: typeof week, unticked: number, before: string, text: string) {
  await page.waitForTimeout(600); await onWeek(page, dates); await expect(box(page, unticked)).not.toBeChecked(); expect(await plans(page), "stored plans").toBe(before);
  await expect(warning(page, text)).toBeVisible(); await expect(page.getByText(/then reload/)).toHaveCount(0);
}

async function open(page: Page, dates: typeof week, instant: string, width = 1440) {
  await page.setViewportSize({ width, height: width < 768 ? 844 : 900 }); await setPlanningTime(page, instant);
  await page.addInitScript(({ key, pointer, value }) => { if (!localStorage.getItem(pointer)) { localStorage.setItem(key, value); localStorage.setItem(pointer, value); } }, { key: own(dates), pointer: workspaceStorageKey(null), value: JSON.stringify(at(dates)) });
  await routeCurrentPlanning(page, route => { const asked = new URL(route.request().url()).searchParams;
    return route.fulfill({ json: { success: true, data: { players, games: season.filter(game => game.date >= asked.get("startDate")! && game.date <= asked.get("endDate")!), matchupWeeks, forecasts: [], evidence: {} } } }); });
  await page.goto("/roster-schedule-optimizer"); await expect(box(page, 0)).toBeAttached();
  await page.getByRole("button", { name: /^Planner setup/ }).filter({ visible: true }).first().click(); await page.waitForTimeout(500);
}
/** Fills localStorage to its last character, and proves that not one more fits. */
const fill = (page: Page) => page.evaluate(() => {
  let text = "", size = 1 << 22, refused = "";
  while (size >= 1) { try { localStorage.setItem("fill", text + "x".repeat(size)); text += "x".repeat(size); } catch (error) { refused = (error as DOMException).name; size >>= 1; } }
  try { localStorage.setItem("fill", `${text}x`); return "still room"; } catch { return refused; }
});
const free = (page: Page) => page.evaluate(() => localStorage.removeItem("fill"));
/** Three ticks are stored while there is room: taking one or two away again makes the plan longer. */
async function tickThree(page: Page) { for (const index of [0, 1, 2]) { if (!await box(page, index).isChecked()) await toggle(page, index); await expect(box(page, index)).toBeChecked(); } await page.waitForTimeout(400); }
async function untick(page: Page, index: number) { await toggle(page, index); await expect(box(page, index)).not.toBeChecked(); await page.waitForTimeout(400); }

test("a week that ends while storage is full: stays, warns and keeps the edit; a reload shows the plan as last stored", async ({ page }) => {
  await open(page, week, "2026-10-11T14:00:00Z"); await tickThree(page); const last = await stored(page, week); expect(await fill(page)).toBe("QuotaExceededError"); const before = await plans(page);
  await untick(page, 0); expect(await plans(page), "the edit didn't fit").toBe(before);
  await setPlanningTime(page, "2026-10-14T14:00:00Z");
  await page.evaluate(now => { const Native = Date; window.Date = class extends Native { constructor(...args: any[]) { super(...(args.length ? args : [now]) as [any]); } static now() { return now; } } as DateConstructor; document.dispatchEvent(new Event("visibilitychange")); }, Date.parse("2026-10-14T14:00:00Z"));
  await currentWeek(page); await staysWith(page, week, 0, before, "Oct 5–11");
  await expect(page.getByRole("group", { name: "Status messages" }).locator(":scope > :not([hidden])").first()).toContainText("Your Oct 5–11 plan");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/full-storage-stays.png` });
  await page.reload(); await expect(box(page, 0)).toBeAttached(); await page.waitForTimeout(800);
  // A reload goes to this week (section 2); the old one is as it was last stored, one ‹ Prev away.
  expect(await stored(page, week)).toBe(last); await onWeek(page, after); await page.getByRole("button", { name: "Previous matchup week" }).filter({ visible: true }).first().click(); await onWeek(page, week); await expect(box(page, 0)).toBeChecked();
});

test("after space is freed, Current week stores the latest draft and turns", async ({ page }) => {
  await open(page, week, "2026-10-11T14:00:00Z"); await tickThree(page); expect(await fill(page)).toBe("QuotaExceededError"); const before = await plans(page); await untick(page, 0); await setPlanningTime(page, "2026-10-14T14:00:00Z");
  await page.evaluate(now => { const Native = Date; window.Date = class extends Native { constructor(...args: any[]) { super(...(args.length ? args : [now]) as [any]); } static now() { return now; } } as DateConstructor; document.dispatchEvent(new Event("visibilitychange")); }, Date.parse("2026-10-14T14:00:00Z"));
  await currentWeek(page); await staysWith(page, week, 0, before, "Oct 5–11"); await free(page); await currentWeek(page);
  await onWeek(page, after); await expect(warning(page, "Oct 5–11")).toHaveCount(0); const kept = JSON.parse((await stored(page, week))!) as PlanningWorkspace;
  expect(kept.context).toMatchObject(week); expect(kept.intent.protectedPlayerIds).toContain(players[0].id);
});

test("an edit made after the first attempt is in the copy the next one stores", async ({ page }) => {
  await open(page, after, "2026-10-14T14:00:00Z");
  await page.getByRole("button", { name: "Next matchup week" }).filter({ visible: true }).first().click(); await onWeek(page, later); await tickThree(page);
  expect(await fill(page)).toBe("QuotaExceededError"); const before = await plans(page); await untick(page, 0); await currentWeek(page);
  await staysWith(page, later, 0, before, "Oct 19–25"); await untick(page, 1); expect(await plans(page), "the second edit didn't fit either").toBe(before);
  await free(page); await currentWeek(page); await onWeek(page, after); const kept = JSON.parse((await stored(page, later))!) as PlanningWorkspace;
  expect(kept.intent.protectedPlayerIds).toEqual(expect.arrayContaining([players[0].id, players[1].id])); expect(kept.intent.protectedPlayerIds).not.toContain(players[2].id);
  await page.getByRole("button", { name: "Next matchup week" }).filter({ visible: true }).first().click(); await onWeek(page, later); await expect(box(page, 0)).not.toBeChecked(); await expect(box(page, 1)).not.toBeChecked(); await expect(box(page, 2)).toBeChecked();
});

for (const width of [1440, 390]) test(`the whole warning stands above the week's grid, on a coming week too, at ${width}px`, async ({ page }) => {
  await open(page, after, "2026-10-14T14:00:00Z", width); await page.getByRole("button", { name: "Next matchup week" }).filter({ visible: true }).first().click(); await onWeek(page, later); await tickThree(page);
  expect(await fill(page)).toBe("QuotaExceededError"); await untick(page, 0); await currentWeek(page); await onWeek(page, later);
  const whole = page.locator("#rso-week-kept"); await expect(whole).toBeVisible(); await expect(whole).toContainText("Unsaved edits are only in this tab, so keep it open. Free up browser storage, then press Current week to try again.");
  expect(await whole.evaluate(node => [node.scrollHeight - node.clientHeight, node.scrollWidth - node.clientWidth]), "nothing of it is cut off").toEqual([0, 0]);
  await expect(page.locator("#rso-week-over")).toHaveCount(0); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await whole.scrollIntoViewIfNeeded(); if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/whole-warning-${width}.png` });
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
/** Digits as a person types them into the field (US order), then Enter, or a click somewhere else. */
async function typeDate(page: Page, index: number, digits: string, leave: "Enter" | "click" = "Enter") { await page.locator("#rso-custom-dates input").nth(index).click({ position: { x: 14, y: 12 } }); await page.keyboard.type(digits, { delay: 40 }); if (leave === "Enter") await page.keyboard.press("Enter"); else await page.getByRole("heading", { name: "Optimized Week" }).click(); await page.waitForTimeout(300); }

test("only looking around with full storage: every way back works and nothing is written", async ({ page }) => {
  await open(page, after, "2026-10-14T14:00:00Z"); await tickThree(page); expect(await fill(page)).toBe("QuotaExceededError"); const before = await plans(page);
  const list = (index: string) => page.getByRole("group", { name: "Matchup week" }).filter({ visible: true }).first().getByRole("combobox").selectOption(index);
  const dates = page.getByRole("button", { name: "Custom dates" }).filter({ visible: true }).first();
  const ways: Array<[string, () => Promise<unknown>]> = [["‹ Prev", () => button(page, "Previous matchup week").click()], ["Current week", () => currentWeek(page)], ["the week list", () => list("1")],
    ["typed dates", async () => { if (await page.locator("#rso-custom-dates input").first().isHidden()) await dates.click(); await typeDate(page, 0, "10122026"); await typeDate(page, 1, "10182026", "click"); }]];
  for (const [name, back] of ways) await test.step(`from next week: ${name}`, async () => { await button(page, "Next matchup week").click(); await onWeek(page, later); await back(); await onWeek(page, after); });
  for (const [name, back] of [["Next", () => button(page, "Next matchup week").click()], ways[1], ways[2]] as typeof ways) await test.step(`from last week: ${name}`, async () => { await button(page, "Previous matchup week").click(); await onWeek(page, week); await back(); await onWeek(page, after); });
  await expect(page.getByText(/couldn't be saved on this device/)).toHaveCount(0); expect(await plans(page)).toBe(before); await expect(box(page, 0)).toBeChecked();
});

test("an edit that doesn't fit holds the week against the arrow and a typed date, and goes along once it fits", async ({ page }) => {
  await open(page, after, "2026-10-14T14:00:00Z"); await tickThree(page); await page.getByRole("button", { name: "Custom dates" }).filter({ visible: true }).first().click(); expect(await fill(page)).toBe("QuotaExceededError"); const before = await plans(page); await untick(page, 0);
  await button(page, "Next matchup week").click(); await staysWith(page, after, 0, before, "Oct 12–18"); await expect(page.locator("#rso-week-kept")).toContainText("Free up browser storage, then try again.");
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/arrow-stays.png` });
  await typeDate(page, 0, "10132026"); await staysWith(page, after, 0, before, "Oct 12–18");
  await free(page); const slots = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.includes(":context:") && !key.endsWith(":undo")).length), had = await slots();
  await typeDate(page, 0, "10132026"); await onWeek(page, { startDate: "2026-10-13", endDate: "2026-10-18" }); await expect(page.getByText(/couldn't be saved on this device/)).toHaveCount(0);
  expect(await slots(), "one new plan, none for a half-typed date").toBe(had + 1); expect((JSON.parse((await stored(page, after))!) as PlanningWorkspace).intent.protectedPlayerIds).toContain(players[0].id);
});

test("a reload with a week in its address that is over goes to this week once the old plan is stored, and stays when it can't be", async ({ page }) => {
  const address = () => new URL(page.url()).searchParams.get("week"), shot = async (name: string) => { if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }); };
  await open(page, week, "2026-10-11T14:00:00Z"); await tickThree(page); await onWeek(page, week); await expect.poll(address).toBe(week.startDate); const old = await stored(page, week);
  await setPlanningTime(page, "2026-10-14T14:00:00Z"); await page.reload(); await onWeek(page, after); await expect.poll(address).toBe(after.startDate); expect(await stored(page, week)).toBe(old); await shot("reload-free");
  await button(page, "Previous matchup week").click(); await onWeek(page, week); await expect(box(page, 0)).toBeChecked(); await expect.poll(address).toBe(week.startDate);
  await page.reload(); await onWeek(page, after); await expect(page.getByText(/couldn't be saved on this device/)).toHaveCount(0);
  // Only the last-opened copy holds the old plan, as after a save that was cut off, and nothing more fits.
  await page.evaluate(({ key, pointer, value }) => { localStorage.removeItem(key); localStorage.removeItem(`${key}:undo`); localStorage.setItem(pointer, value); }, { key: own(week), pointer: workspaceStorageKey(null), value: old! });
  expect(await fill(page)).toBe("QuotaExceededError"); const before = await plans(page); await page.goto(`/roster-schedule-optimizer?week=${week.startDate}`); await expect(box(page, 0)).toBeAttached();
  await page.waitForTimeout(800); await onWeek(page, week); expect(await plans(page)).toBe(before); await expect(warning(page, "Oct 5–11")).toBeVisible(); await expect(box(page, 0)).toBeChecked(); await expect.poll(address).toBe(week.startDate); await shot("reload-full");
  // Planner Setup is folded after a reload, so the button in the week's own note is the one in sight.
  await free(page); await button(page, "Go to current week").click(); await onWeek(page, after); expect(JSON.parse((await stored(page, week))!)).toEqual(JSON.parse(old!)); await expect.poll(address).toBe(after.startDate);
});
