// The Today view in the real page and worker (blueprint D2, D3; TJ #334, #343). Made-up players, every API mocked, loopback only.
import { expect, test, type Page } from "@playwright/test";
import { manualLineupConfirmation } from "../lib/rosterScheduleOptimizer/inputReadiness";
import { compactWorkspace, fixtureForecast, fixtureGame, fixturePlayer, isolateNetwork, seedWorkspace } from "./fixtures/rso-continuity";
import { installPlanningClock, routeCurrentPlanning } from "./roster-schedule-optimizer-fixtures";

test.use({ timezoneId: "America/Chicago" });
// Mon Oct 5 to Sun Oct 11, 2026, with nothing Wednesday to Friday, like the holiday break (whose own dates are in the unit
// tests: the worker keeps the real clock, so the page's has to be in the past).
const days = [5, 6, 7, 8, 9, 10, 11].map(day => `2026-10-${String(day).padStart(2, "0")}`);
type Row = [id: number, name: string, team: string, own: boolean, on: number[], value: number];
const rows: Row[] = [[1, "Steady Holder", "BUF", true, [0, 1, 5, 6], 3], [11, "Tonight Pickup", "TOR", false, [1], 5], [12, "Week Pickup", "MTL", false, [5, 6], 6], [13, "Saturday Pickup", "NJD", false, [5], 4]];
const shot = (page: Page, name: string) => process.env.SHOT_DIR ? page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) : undefined;

async function open(page: Page, at: string, addsEnd = "2026-10-12T07:00:00Z", weeks: Array<{ gameKey: string; week: number; startDate: string; endDate: string }> = []) {
  await isolateNetwork(page);
  await installPlanningClock(page, { time: new Date(at) });
  const base = compactWorkspace(2).workspace;
  const players = rows.map(([id, name, team, own]) => ({ ...fixturePlayer(id, name, team), eligiblePositions: ["C"], availability: own ? "rostered" as const : "free_agent" as const, canDrop: true, ownership: 5 }));
  // Tuesday starts at 7:00 p.m. ET, with one more at 10:00 p.m. ET.
  const games = rows.flatMap(([, , team, , on]) => on.map(day => ({ ...fixtureGame(`${team}-${days[day]}`, days[day] as never, team), date: days[day], startsAt: team === "BUF" && day === 1 ? "2026-10-07T02:00:00Z" : `${days[day]}T23:00:00Z` })))
    .map(game => Date.parse(game.startsAt) < Date.parse(at) - 12 * 3_600_000 ? { ...game, status: "final" as const } : game);
  const forecasts = rows.flatMap(([, , team, , on, value], index) => on.filter(day => games.find(row => row.id === `${team}-${days[day]}`)!.status === "scheduled").map(day => { const game = games.find(row => row.id === `${team}-${days[day]}`)!; return { ...fixtureForecast(players[index], game as never, value), expiresAt: game.startsAt }; }));
  const workspace = { ...base, manualPlayers: players, roster: [{ playerId: players[0].id, position: "active" as const }], context: { ...base.context, startDate: days[0], endDate: days[6] },
    intent: { ...base.intent, steps: [], objective: "outcome" as const, protectedPlayerIds: [] },
    rules: { ...base.rules, rosterSlots: { C: 2, BN: 0 }, scoring: { mode: "points" as const, weights: { GOALS: 1 }, categories: [] },
      periods: base.rules.periods.map(period => ({ ...period, start: "2026-10-05T07:00:00Z", end: addsEnd, remaining: 1, source: "manager" as const })) } };
  workspace.managerRuleOverrides = { ...(workspace.managerRuleOverrides ?? {}), confirmedRuleNotes: [manualLineupConfirmation(workspace)] };
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: false, capabilities: [], grantingSources: [], expiresAt: null, reason: "manual" } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
  let reads = 0;
  await routeCurrentPlanning(page, route => { reads++; const asked = new URL(route.request().url()).searchParams, inside = games.filter(game => game.date >= asked.get("startDate")! && game.date <= asked.get("endDate")!);
    return route.fulfill({ json: { success: true, // The server serves no projection for a game that has begun, and only the dates asked for.
    data: { players, games: inside, forecasts: forecasts.filter(row => row.expiresAt! > serverTime && inside.some(game => game.id === row.gameId)), matchupWeeks: weeks, evidence: {} }, read: { evaluatedAt: serverTime } } }); });
  let serverTime = new Date(at).toISOString();
  await seedWorkspace(page, workspace as never, null as never);
  await page.goto("/roster-schedule-optimizer");
  const phone = (page.viewportSize()?.width ?? 0) < 1101;
  if (phone) await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Candidates", exact: true }).click();
  const browser = page.getByRole("region", { name: "Candidate browser" });
  await expect(browser.getByRole("button", { name: "Today", exact: true })).toBeVisible({ timeout: 60_000 });
  // It opens on Full Week, as before.
  await expect(browser.getByRole("button", { name: "Full Week", exact: true })).toHaveAttribute("aria-pressed", "true");
  await browser.getByRole("button", { name: "Today", exact: true }).click();
  return { browser, reads: () => reads, setServerTime: (value: string) => { serverTime = value; },
    list: (name: string) => browser.getByRole("region", { name, exact: true }).getByRole("listitem"), uses: () => browser.getByRole("button", { name: /^Choose this move/ }) };
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`ranks the matchup and tonight, closes at the first lock and previews Saturday, at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  const { browser, list, uses, reads } = await open(page, "2026-10-06T19:00:00Z");
  await expect(browser.getByText("Closes at 6:00 PM, when the first game locks.")).toBeVisible();
  await expect(list("Best for the rest of the matchup")).toHaveCount(3, { timeout: 60_000 });
  await expect(list("Best for the rest of the matchup").first()).toContainText("Week Pickup");
  await expect(list("Best for the rest of the matchup").first()).toContainText("+2 starts, +12 pts");
  await expect(list("Best for the rest of the matchup").first()).toContainText("0 starts, 0 pts");
  await expect(list("Best tonight")).toHaveCount(1);
  await expect(list("Best tonight").first()).toContainText("+1 start, +5 pts");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, `open-${width}`);
  // One second past the first puck drop, with the page left open: closed, though Buffalo plays later.
  await page.clock.fastForward(Date.parse("2026-10-06T23:00:01Z") - await page.evaluate(() => Date.now()));
  await expect(browser.getByText(/^Today is closed\. The first game locked at 6:00 PM\. Today reopens at 3:00 a\.m\. ET \(2:00 AM your time\)\.$/)).toBeVisible();
  await expect(browser.getByText("Games later tonight still count in Full Week.")).toBeVisible();
  await expect(browser.getByRole("region", { name: "Preview of Sat, Oct 10" })).toContainText("Not today");
  await expect(list("Best on Sat, Oct 10").first()).toContainText("Week Pickup");
  await expect(uses()).toHaveCount(0);
  expect(reads()).toBe(1);
  await shot(page, `closed-${width}`);
});

test("using a Today move selects it, and it is still selected after the day turns by itself", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { browser, list, uses, reads, setServerTime } = await open(page, "2026-10-06T19:00:00Z");
  await expect(list("Best tonight")).toHaveCount(1, { timeout: 60_000 });
  await browser.getByRole("region", { name: "Best tonight" }).getByRole("button", { name: "Choose this move: Tonight Pickup in" }).click();
  await page.getByRole("group", { name: "Schedule view" }).getByRole("button", { name: "Plan", exact: true }).click();
  const chosen = page.getByRole("region", { name: "Plan details" }).getByText("ADD Tonight Pickup").first();
  await expect(chosen).toBeVisible({ timeout: 30_000 });
  await expect.poll(reads).toBe(1);
  setServerTime("2026-10-07T07:01:10.000Z");
  await page.clock.fastForward(Date.parse("2026-10-07T07:01:10Z") - await page.evaluate(() => Date.now()));
  await expect.poll(reads, { timeout: 45_000 }).toBeGreaterThanOrEqual(2);
  await expect(browser.getByText(/^No games today \(Wed, Oct 7\)\.$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Out of date/)).toHaveCount(0);
  await expect(browser.getByRole("region", { name: "Preview of Sat, Oct 10" })).toBeVisible({ timeout: 30_000 });
  await expect(chosen).toBeVisible();
  await expect(uses()).toHaveCount(0);
  await shot(page, "after-turn-1440");
});

test("explains the holiday break and adds that run out before the next game", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { browser, list, uses } = await open(page, "2026-10-08T16:00:00Z", "2026-10-10T07:00:00Z");
  await expect(browser.getByText("No games today (Thu, Oct 8).")).toBeVisible();
  await expect(browser.getByText("The next games are Sat, Oct 10, from 6:00 PM.")).toBeVisible();
  await expect(browser.getByRole("list", { name: "Before the next games" })).toHaveText("Your 1 add left expires Sat, Oct 10, 2:00 AM your time (3:00 a.m. ET), before the next game.");
  await expect(browser.getByRole("region", { name: "Preview of Sat, Oct 10" })).toBeVisible({ timeout: 60_000 });
  await expect(list("Best for the rest of the matchup").first()).toContainText("Week Pickup");
  await expect(uses()).toHaveCount(0);
  await shot(page, "holiday-1440");
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`follows the "Plan from" slider: today's games, or the games on that day as a preview, at ${width}px (F-042)`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  const { browser, list, uses, setServerTime } = await open(page, "2026-10-06T19:00:00Z"), phone = width < 1101;
  const tab = (name: string) => phone ? page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name, exact: true }).click() : undefined;
  /** Moves the slider by days with the keyboard and comes back to the moves. */
  const slide = async (keys: string[]) => { await tab("Week"); const slider = page.getByRole("slider", { name: "Plan from day" }); await slider.focus(); setServerTime(await page.evaluate(() => new Date().toISOString())); for (const key of keys) await page.keyboard.press(key); await page.waitForTimeout(900); await tab("Candidates"); };
  const switched = browser.getByRole("group", { name: "Moves for" }).getByRole("button").first();
  await expect(browser.getByText("Today's games", { exact: true })).toBeVisible(); await expect(list("Best tonight")).toHaveCount(1, { timeout: 60_000 }); await expect(uses().first()).toBeVisible();
  await slide(["End", "ArrowLeft"]);
  await expect(switched).toHaveText("Games on 10/10"); await expect(browser.getByText("Games on 10/10: 3 games, the first at 6:00 PM.")).toBeVisible(); await expect(browser.getByText(/No games today|Closes at/)).toHaveCount(0);
  await expect(browser.getByRole("region", { name: "Preview of Sat, Oct 10" })).toContainText("Not today", { timeout: 60_000 }); await expect(list("Best on Sat, Oct 10").first()).toContainText("Week Pickup"); await expect(uses()).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); await shot(page, `plan-from-saturday-${width}`);
  await slide(["ArrowLeft", "ArrowLeft"]);
  await expect(switched).toHaveText("Games on 10/08"); await expect(browser.getByText("No games on 10/08.")).toBeVisible(); await expect(browser.getByText("The next games are Sat, Oct 10, from 6:00 PM.")).toBeVisible(); await expect(uses()).toHaveCount(0); await shot(page, `plan-from-thursday-${width}`);
  await slide(["Home"]);
  await expect(switched).toHaveText("Today"); await expect(list("Best tonight")).toHaveCount(1, { timeout: 60_000 }); await expect(uses().first()).toBeVisible();
});

test("on a coming week the slider's own day counts (F-042)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const weeks = [["2026-09-28", "2026-10-04"], ["2026-10-05", "2026-10-11"]].map(([startDate, endDate], index) => ({ gameKey: "nhl", week: index + 1, startDate, endDate }));
  const { browser, uses } = await open(page, "2026-10-01T16:00:00Z", undefined, weeks);
  await page.getByRole("button", { name: "Next matchup week", exact: true }).filter({ visible: true }).first().click();
  await browser.getByRole("button", { name: "Games on 10/05", exact: true }).click({ timeout: 30_000 }); await expect(browser.getByText(/No games today/)).toHaveCount(0);
  await expect(browser.getByText("Games on 10/05: 1 game, at 6:00 PM.")).toBeVisible(); await expect(browser.getByRole("region", { name: "Preview of Mon, Oct 5" })).toContainText("Not today", { timeout: 60_000 }); await expect(uses()).toHaveCount(0); await shot(page, "coming-week-1440");
});
