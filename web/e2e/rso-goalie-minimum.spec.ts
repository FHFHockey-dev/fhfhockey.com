// A points league that takes every goalie point away below a minimum (V-08; TJ, Dec 28, 2026), in the real page and worker.
// Made-up players, every API mocked, loopback only.
import { expect, test, type Page } from "@playwright/test";
import { manualLineupConfirmation } from "../lib/rosterScheduleOptimizer/inputReadiness";
import { compactWorkspace, fixtureForecast, fixtureGame, fixturePlayer, isolateNetwork, seedWorkspace } from "./fixtures/rso-continuity";
import { closeSettings, installPlanningClock, routeCurrentPlanning } from "./roster-schedule-optimizer-fixtures";

test.use({ timezoneId: "America/New_York" });
const days = [5, 6, 7, 8, 9, 10, 11].map(day => `2026-10-${String(day).padStart(2, "0")}`), at = "2026-10-06T19:00:00Z", LABEL = "if you reach your goalie minimum";
type Row = [id: number, name: string, team: string, own: boolean, on: number[], value: number, chance?: number];
const rows: Row[] = [[1, "Steady Holder", "BUF", true, [1, 3, 5], 3], [2, "Depth Center", "CAR", true, [2, 4], 1], [3, "Own Keeper", "NYI", true, [2, 4], 4, .9],
  [11, "Busy Skater", "TOR", false, [1, 4, 6], 3], [12, "Week Skater", "MTL", false, [3, 5], 2], [13, "Hot Keeper", "NJD", false, [1, 3, 6], 5, .9], [14, "Spare Keeper", "SJS", false, [1, 5], 3, .8]];
const shot = (page: Page, name: string) => process.env.SHOT_DIR ? page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) : undefined;

/** Three starts are needed; how many were played so far isn't entered. */
async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 768 ? 844 : 900 }); await isolateNetwork(page); await installPlanningClock(page, { time: new Date(at) });
  const base = compactWorkspace(2).workspace;
  const players = rows.map(([id, name, team, own, , , chance]) => ({ ...fixturePlayer(id, name, team), eligiblePositions: [chance ? "G" : "C"], playerClass: chance ? "goalie" as const : "skater" as const, availability: own ? "rostered" as const : "free_agent" as const, canDrop: true, ownership: 5 }));
  const games = rows.flatMap(([, , team, , on]) => on.map(day => ({ ...fixtureGame(`${team}-${days[day]}`, days[day] as never, team), date: days[day], startsAt: `${days[day]}T23:00:00Z` })));
  const forecasts = rows.flatMap(([, , team, , on, value, chance], index) => on.map(day => { const game = games.find(row => row.id === `${team}-${days[day]}`)!; return { ...fixtureForecast(players[index], game as never, value), startProbability: chance ?? null, expiresAt: game.startsAt }; }));
  const workspace = { ...base, manualPlayers: players, roster: players.slice(0, 3).map(player => ({ playerId: player.id, position: "active" as const })), context: { ...base.context, startDate: days[0], endDate: days[6] },
    intent: { ...base.intent, steps: [], objective: "outcome" as const, goalieCoverage: "accept_risk" as const, protectedPlayerIds: [] },
    rules: { ...base.rules, rosterSlots: { C: 2, G: 1, BN: 0 }, scoring: { mode: "points" as const, weights: { GOALS: 1 }, categories: [] }, goalieMinimum: { required: 3, credited: null, counts: "starts" as const, penalty: "lose_goalie_points" as const, periodStart: days[0], periodEnd: "2026-10-12" },
      periods: base.rules.periods.map(period => ({ ...period, start: "2026-10-05T07:00:00Z", end: "2026-10-12T07:00:00Z", remaining: 2, source: "manager" as const })) } };
  workspace.managerRuleOverrides = { ...(workspace.managerRuleOverrides ?? {}), confirmedRuleNotes: [manualLineupConfirmation(workspace)] };
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: false, capabilities: [], grantingSources: [], expiresAt: null, reason: "manual" } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
  await routeCurrentPlanning(page, async route => route.fulfill({ json: { success: true, data: { players, games, forecasts, evidence: {} }, read: { evaluatedAt: await page.evaluate(() => new Date().toISOString()) } } }));
  await seedWorkspace(page, workspace as never, null as never); await page.goto("/roster-schedule-optimizer");
  const phone = width < 1101, browser = page.getByRole("region", { name: "Candidate browser" });
  const tab = async (name: string) => { if (phone) await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name, exact: true }).click(); };
  await tab("Candidates"); await expect(browser.getByRole("article").first()).toBeVisible({ timeout: 60_000 }); await page.waitForTimeout(1500);
  const horizon = (name: string) => browser.getByRole("group", { name: "Moves for" }).getByRole("button", { name, exact: true }).click();
  const week = async (view: string) => { await tab("Week"); await page.getByRole("group", { name: "Schedule view" }).getByRole("button", { name: view, exact: true }).click(); await page.waitForTimeout(500); };
  return { browser, tab, horizon, week };
}

for (const width of [1440, 390]) test(`gains that need the goalie minimum say so and stand apart in Today, until the starts so far are entered, at ${width}px`, async ({ page }) => {
  const { browser, tab, horizon, week } = await open(page, width), ask = page.getByText("Your goalie starts so far aren't entered, so these gains count only if you reach your goalie minimum.").filter({ visible: true });
  // Full Week keeps its order; the goalie's card says it and the skater's doesn't.
  const card = (name: string) => browser.getByRole("article", { name: `${name} compared acquisition` }); await expect(card("Hot Keeper")).toContainText(LABEL); await expect(card("Hot Keeper").getByLabel("Net plan comparison")).toContainText(LABEL); await expect(card("Week Skater")).not.toContainText(LABEL); await expect(ask).toHaveCount(1);
  expect(await card("Hot Keeper").evaluate(node => { const box = node.getBoundingClientRect(); return [...node.querySelectorAll("[aria-label='Net plan comparison'] :is(strong, small)")].filter(item => { const at = item.getBoundingClientRect(); return at.left < box.left + 28 || at.right > box.right; }).length; }), "every number and label stands inside its card").toBe(0);
  await shot(page, `full-week-${width}`);
  await horizon("Today"); const apart = browser.getByRole("region", { name: "If you reach your goalie minimum", exact: true }); await expect(apart).toContainText("Hot Keeper"); await expect(ask).toHaveCount(1);
  await expect(browser.getByRole("region", { name: "Best for the rest of the matchup", exact: true })).not.toContainText("Hot Keeper"); await expect(apart.getByRole("button", { name: /^Choose this move/ }).first()).toBeEnabled(); await shot(page, `today-${width}`);
  await apart.scrollIntoViewIfNeeded(); await shot(page, `today-apart-${width}`);
  expect(await browser.locator("dd").evaluateAll(cells => { const panel = cells[0].closest("section[aria-label='Candidate browser']")!.getBoundingClientRect(); return cells.filter(cell => cell.getBoundingClientRect().right > panel.right + 1 || cell.scrollWidth > cell.clientWidth + 1).length; }), "no gain is cut off").toBe(0); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await week("Plan"); await expect(page.getByRole("group", { name: "Plan against Hold" })).toContainText(LABEL); await shot(page, `week-plan-${width}`);
  // The prompt leads to the field. None played yet is an answer too: the real gains, ranked together, without the words.
  await tab("Candidates"); await ask.getByRole("button", { name: "Enter starts so far" }).first().click(); const field = page.getByLabel("Played so far"); await expect(field).toBeFocused(); await field.fill("0"); await closeSettings(page); await page.waitForTimeout(2500);
  await tab("Candidates"); await expect(browser.getByText(LABEL)).toHaveCount(0, { timeout: 30_000 }); await expect(apart).toHaveCount(0); await shot(page, `today-entered-${width}`);
});
