// TJ #322 (blueprint B05/B06): the early plan, the offered better plan and the 15-second stop, in the real page and worker.
// Made-up players, every API mocked, loopback only. The worker's later answers are held back to stand in for a slow device.
import { expect, test, type Page } from "@playwright/test";
import { manualLineupConfirmation } from "../lib/rosterScheduleOptimizer/inputReadiness";
import { compactWorkspace, fixtureForecast, fixtureGame, fixturePlayer, isolateNetwork, seedWorkspace } from "./fixtures/rso-continuity";
import { routeCurrentPlanning, setPlanningTime } from "./roster-schedule-optimizer-fixtures";

const days = [5, 6, 7, 8, 9, 10, 11].map(day => `2026-10-${String(day).padStart(2, "0")}`);
type Row = [id: number, name: string, team: string, own: boolean, on: number[], value: number];
// One pickup is worth 9 points; the two who play the same nights are worth 18 together, which only a two-spot plan finds.
const rows: Row[] = [[1, "First Out", "BUF", true, [0], 1], [2, "Second Out", "NJD", true, [0], 1], [11, "Pickup One", "TOR", false, [1, 2, 5], 3], [12, "Pickup Two", "MTL", false, [1, 2, 5], 3]];
const shot = (page: Page, name: string) => process.env.SHOT_DIR ? page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) : undefined;

async function open(page: Page, { holdMs = 0, readMs = 0 }: { holdMs?: number; readMs?: number }) {
  await isolateNetwork(page);
  await page.addInitScript(hold => {
    const Real = window.Worker;
    window.Worker = class extends Real {
      set onmessage(handler: ((event: MessageEvent) => void) | null) {
        super.onmessage = handler && (event => event.data?.stage && event.data.stage !== "first" ? void setTimeout(() => handler.call(this, event), hold) : handler.call(this, event));
      }
    };
  }, holdMs);
  const base = compactWorkspace(2).workspace;
  const players = rows.map(([id, name, team, own]) => ({ ...fixturePlayer(id, name, team), eligiblePositions: ["C"], availability: own ? "rostered" as const : "free_agent" as const, canDrop: true, ownership: 5 }));
  const games = rows.flatMap(([, , team, , on]) => on.map(day => fixtureGame(`${team}-${days[day]}`, days[day], team)));
  const forecasts = rows.flatMap(([, , team, , on, value], index) => on.map(day => fixtureForecast(players[index], games.find(game => game.id === `${team}-${days[day]}`)!, value)));
  const workspace = { ...base, manualPlayers: players, roster: players.slice(0, 2).map(player => ({ playerId: player.id, position: "active" as const })), context: { ...base.context, startDate: days[0], endDate: days[6] },
    intent: { ...base.intent, steps: [], objective: "outcome" as const, protectedPlayerIds: [] },
    rules: { ...base.rules, rosterSlots: { C: 2, BN: 0 }, scoring: { mode: "points" as const, weights: { GOALS: 1 }, categories: [] },
      periods: base.rules.periods.map(period => ({ ...period, start: "2026-10-05T00:00:00Z", end: "2026-10-12T00:00:00Z", remaining: 2, source: "manager" as const })) } };
  workspace.managerRuleOverrides = { ...(workspace.managerRuleOverrides ?? {}), confirmedRuleNotes: [manualLineupConfirmation(workspace)] };
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: false, capabilities: [], grantingSources: [], expiresAt: null, reason: "manual" } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
  await setPlanningTime(page, "2026-10-05T12:00:00Z");
  let reads = 0;
  await routeCurrentPlanning(page, async route => { reads++; if (readMs) await new Promise(resolve => setTimeout(resolve, readMs)); await route.fulfill({ json: { success: true, data: { players, games, forecasts, evidence: {} } } }).catch(() => {}); });
  await seedWorkspace(page, workspace as never, null as never);
  await page.goto("/roster-schedule-optimizer");
  return { reads: () => reads, week: page.getByRole("region", { name: "Week", exact: true }), suggested: page.getByRole("region", { name: "Suggested plan" }),
    openPlan: () => page.getByRole("group", { name: "Schedule view" }).getByRole("button", { name: "Plan", exact: true }).click() };
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`offers a better plan beside the early one and keeps the chosen plan at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  const { week, suggested, openPlan, reads } = await open(page, { holdMs: 6_000 });
  if (width < 1101) await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: /Week|Lineup|Itinerary/ }).first().click();
  await expect(week.getByText("Still searching.")).toBeVisible({ timeout: 60_000 });
  await openPlan();
  await expect(suggested.getByRole("button", { name: /Pickup (One|Two)/ }).first()).toBeVisible();
  await shot(page, `early-${width}`);
  const early = await suggested.innerText();
  await expect(week.getByText(/Better plan found:/)).toBeVisible({ timeout: 20_000 });
  await expect(week.getByText(/Better plan found:/).locator("xpath=..")).toContainText("projected points");
  // Offered, not swapped in.
  expect(await suggested.innerText()).toBe(early);
  await shot(page, `offer-${width}`);
  await week.getByRole("button", { name: "Show better plan" }).click();
  await expect(suggested.getByRole("button", { name: /Pickup One/ }).first()).toBeVisible(); await expect(suggested.getByRole("button", { name: /Pickup Two/ }).first()).toBeVisible();
  await expect(week.getByRole("button", { name: "Show better plan" })).toHaveCount(0);
  await shot(page, `taken-${width}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  expect(reads()).toBe(1);
  // The two times TJ reads after a release (ACCEPTANCE-CHECK.md): first plan, then the whole search.
  const [firstPlan, finished] = await page.evaluate(() => ["rso-plan-first", "rso-plan-finished"].map(name => performance.getEntriesByName(name).at(-1)?.duration ?? null));
  expect(firstPlan).toBeGreaterThan(0); expect(finished).toBeGreaterThan(firstPlan!);
});

test("a chosen early plan survives a better one arriving", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { week, suggested, openPlan } = await open(page, { holdMs: 6_000 });
  await expect(week.getByText("Still searching.")).toBeVisible({ timeout: 60_000 });
  await openPlan();
  await suggested.getByRole("button", { name: "Use this streaming plan" }).click();
  await expect(week.getByText("Your chosen plan won't change.")).toBeVisible({ timeout: 30_000 });
  const chosen = async () => (await page.getByRole("region", { name: "Plan details" }).innerText()).split(/chosen plan/i).at(-1)!, before = await chosen();
  expect(before).toMatch(/ADD Pickup (One|Two)/);
  await shot(page, "chosen-offer-1440");
  await week.getByRole("button", { name: "Show better plan" }).click();
  await expect(suggested.getByRole("button", { name: /Pickup Two/ }).first()).toBeVisible();
  const moves = (text: string) => text.match(/(ADD|DROP) [^·\n]+/g);
  expect(moves(await chosen())).toEqual(moves(before));
});

test("stops at 15 seconds with the best plan found, and says when the data never came", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { week } = await open(page, { holdMs: 60_000 });
  await expect(week.getByText("Still searching.")).toBeVisible({ timeout: 60_000 });
  await expect(week.getByText("Search stopped at 15 seconds, before every better plan was checked. The suggested plan is the best found so far.")).toBeVisible({ timeout: 16_000 });
  await shot(page, "stopped-1440");
});

test("a slow read still shows a first plan when it lands, and searching again uses that same read", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { week, suggested, openPlan, reads } = await open(page, { readMs: 18_000 });
  await expect(week.getByText(/^Still loading your schedule and projections/)).toBeVisible({ timeout: 60_000 });
  await shot(page, "slow-read-1440");
  // The read lands at 18 seconds: its first plan appears by itself, marked as not fully searched.
  await expect(week.getByText(/^Search stopped at 15 seconds, before every better plan was checked/)).toBeVisible({ timeout: 10_000 });
  await openPlan();
  await expect(suggested.getByRole("button", { name: /Pickup (One|Two)/ }).first()).toBeVisible();
  await shot(page, "late-first-plan-1440");
  await week.getByRole("button", { name: "Search again" }).click();
  await expect(suggested.getByRole("button", { name: /Pickup Two/ }).first()).toBeVisible({ timeout: 10_000 });
  await expect(suggested.getByRole("button", { name: /Pickup One/ }).first()).toBeVisible();
  await expect(week.getByRole("button", { name: "Search again" })).toHaveCount(0);
  expect(reads()).toBe(1);
});
