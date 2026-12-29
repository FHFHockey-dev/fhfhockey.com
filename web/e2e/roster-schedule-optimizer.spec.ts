import { expect, test } from "@playwright/test";
import { routeCurrentPlanning, showScheduleView, openDisclosure, openSetupTab, expectQualityReadiness, setPlanningTime, installPlanningClock, RSO_FIXTURE_BRIDGE, RSO_FIXTURE_PRINCIPAL } from "./roster-schedule-optimizer-fixtures";
import { writeFile } from "node:fs/promises";
import { installDraftProAuthenticatedFixtures } from "./draft-pro-fixtures";
import type { GameForecast, LeagueRules, PlanningPlayer, PlanningSnapshot, PlanningWorkspace } from "../lib/rosterScheduleOptimizer/planningTypes";
import { resolvePlanningContributions } from "../lib/player-forecasts/planningContributions";
import { saveWorkspaceSchema, snapshotSchema } from "../lib/in-season/workspaceSchema";
import { forecastCalendarPolicy } from "../lib/player-forecasts/contributions";
import { currentRsoUsePolicy } from "../lib/player-forecasts/rsoUsePolicy";
import { applyProviderGoalieStarts } from "../lib/rosterScheduleOptimizer/providerGoalieStarts";
import { compactBridgeForecasts, unpackPlanningSnapshots } from "../lib/rosterScheduleData/bridgeForecastWire";
import { workspaceContextKey, workspaceStorageKey } from "../lib/rosterScheduleOptimizer/workspace";
import { manualLineupConfirmation } from "../lib/rosterScheduleOptimizer/inputReadiness";
import * as continuity from "./fixtures/rso-continuity";

const player = { id: "fhfh:1", nhlId: 1, name: "Alpha Center", teamAbbreviation: "CAR", eligiblePositions: ["C"], playerClass: "skater" as const, availability: "unknown" as const, ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] };
const date = (day: number) => `2026-10-0${day}`;
const fixturePlayer = (id: number, name: string, team: string): PlanningPlayer => ({ ...player, id: `fhfh:${id}`, nhlId: id, nhlTeamId: [...team].reduce((value, char) => value * 31 + char.charCodeAt(0), 1), rosterRevision: `roster-${id}-${team}`, name, teamAbbreviation: team, eligibilityVerified: true, availability: "manager_available", canDrop: true });
const fixtureGame = (id: string, day: number, team: string): PlanningSnapshot["games"][number] => ({ id, scheduleRevision: `schedule-${id}`, date: date(day), startsAt: `${date(day)}T23:00:00Z`, teamAbbreviation: team, opponent: "NYR", home: true, status: "scheduled" });
const fixtureForecast = (member: PlanningPlayer, game: PlanningSnapshot["games"][number], goals: number): GameForecast => ({
  playerId: member.id, gameId: game.id, stats: { GOALS: goals }, sourceKind: "detailed", sourceWatermark: "fixture-inputs",
  allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, conditioning: "unconditional",
  startProbability: null, confirmedStart: false, revisionId: RSO_FIXTURE_BRIDGE, modelVersion: "fixture", limitations: [],
  cutoffAt: "2026-09-26T00:00:00Z", issuedAt: "2026-09-26T00:00:00Z", expiresAt: game.startsAt!,
  issuedContext: { version: "forge-issued-context-v1", playerId: member.id, gameId: game.id, nhlPlayerId: member.nhlId!,
    seasonId: 20262027, teamId: member.nhlTeamId!, scheduledAt: game.startsAt!, scheduleRevision: game.scheduleRevision!,
    rosterRevision: member.rosterRevision!, observedAt: "2026-09-26T00:00:00Z", scheduleSourceUpdatedAt: null,
    scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] } });
const fixtureRules: LeagueRules = { lineupMode: "daily", rosterSlots: { C: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [{ id: "Week", start: "2026-10-05T00:00:00Z", end: "2026-10-09T00:00:00Z", remaining: 2, source: "manager" }], lineupPeriods: [], scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] }, goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "unknown" }, unsupported: [] };
function fixtureWorkspace(players: PlanningPlayer[], rules: LeagueRules = fixtureRules): PlanningWorkspace {
  return { version: 1, context: { provider: "manual", seasonId: 20262027, leagueId: "manual", teamId: "manual", startDate: date(5), endDate: date(7), timeZone: "UTC", asOf: "2026-09-26T00:00:00Z" }, rules, managerRuleOverrides: {}, roster: [{ playerId: players[0].id, position: "active" }], lockedAssignments: [], intent: { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 10 }, manualPlayers: players, unresolvedNames: [], realized: {}, opponent: null };
}
/** Seeds the local slot of `principal` (default: the anonymous manual slot). */
async function seedWorkspace(page: import("@playwright/test").Page, workspace: PlanningWorkspace, principal: string | null = null) {
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(value)); }, { key: workspaceStorageKey(principal), value: workspace });
}
/** Opens the roster entry tools: the "+ Add roster" row while the roster is empty, ☰ › Add players once it is not. */
async function openRosterEntry(page: import("@playwright/test").Page) {
  if (await page.getByRole("textbox", { name: "Paste roster names" }).isVisible()) return;
  const summary = page.locator("summary").filter({ hasText: "Add roster" });
  if (await summary.isVisible()) { await summary.click(); return; }
  await page.locator('summary[aria-label="Settings and tools"]').click();
  await page.getByRole("button", { name: /^Add players/ }).click();
}
async function openPlanDetails(page: import("@playwright/test").Page) {
  await showScheduleView(page, "details");
}
async function openPlanningSetup(page: import("@playwright/test").Page) {
  // Desktop opens setup from the date range; phones (no range row) from the source control. Both share aria-expanded.
  await openSetupTab(page, "Workspace");
}
async function expectDesktopFrameVisible(page: import("@playwright/test").Page) {
  const frame = await page.evaluate(() => {
    const banner = document.querySelector("header")?.getBoundingClientRect();
    const title = document.querySelector("h1")?.getBoundingClientRect();
    const setupElement = document.querySelector('[aria-label="Planning setup"]');
    const setup = (setupElement?.getBoundingClientRect().height ? setupElement : [...document.querySelectorAll('[aria-controls="rso-setup-body"]')].find(node => node.getClientRects().length))?.getBoundingClientRect();
    const summary = document.querySelector('[aria-label="Plan summary"]')?.getBoundingClientRect();
    return { scrollY: window.scrollY, htmlScroll: document.documentElement.scrollHeight, bodyScroll: document.body.scrollHeight, height: window.innerHeight, bannerBottom: banner?.bottom ?? 0, titleTop: title?.top ?? -1, setupTop: setup?.top ?? -1, summaryTop: summary?.top ?? -1 };
  });
  expect(frame.scrollY).toBe(0);
  expect(frame.htmlScroll).toBeLessThanOrEqual(frame.height + 1);
  expect(frame.bodyScroll).toBeLessThanOrEqual(frame.height + 1);
  expect(frame.titleTop).toBeGreaterThanOrEqual(frame.bannerBottom - 1);
  expect(frame.setupTop).toBeGreaterThanOrEqual(frame.bannerBottom - 1);
  expect(frame.summaryTop).toBeGreaterThanOrEqual(frame.bannerBottom - 1);
}

test("connected refresh fixtures preserve nonzero intent through offline, cooldown, Undo and reopen", async ({ page }, testInfo) => {
  await installPlanningClock(page, { time: new Date("2026-10-12T11:50:00Z") });
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(key => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")]; players[1].availability = "free_agent";
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 1, BN: 2 }, periods: [{ id: "fixture-week", start: "2026-10-11T00:00:00Z", end: "2026-10-19T00:00:00Z", remaining: 2, source: "manager" }] });
  workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "fixture-league", teamId: "fixture-team", startDate: "2026-10-12", endDate: "2026-10-18", asOf: "2026-10-11T12:00:00Z" };
  workspace.intent.steps = [{ id: "fixture-add", type: "add", playerId: players[1].id, at: "2026-10-12T12:00:00Z", effectiveAt: "2026-10-12T12:00:00Z", conditional: false, dependsOn: [] }]; workspace.intent.protectedPlayerIds = [players[0].id];
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: true, capabilities: ["rso_sync", "rso_auto_upkeep"] } } }));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games: [], forecasts: [], evidence: {} } } }));
  let reads = 0;
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => {
    const read = ++reads;
    const snapshot: PlanningSnapshot = { id: `fixture-refresh-${read}`, context: { ...workspace.context, asOf: read === 1 ? "2026-10-11T12:00:00Z" : "2026-10-11T12:01:00Z" }, players, roster: workspace.roster, rules: workspace.rules, lockedAssignments: [], games: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
    return route.fulfill({ json: { success: true, snapshot, capabilities: { roster: true, availability: read !== 2, limitations: [] }, ...(read === 2 ? { code: "yahoo_rate_limited", retryAfterSeconds: 1200 } : {}) } });
  });
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!) as PlanningWorkspace);
  const visibility = (value: "visible" | "hidden") => page.evaluate(value => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value }); document.dispatchEvent(new Event("visibilitychange")); }, value);
  const network = (value: boolean) => page.evaluate(value => { Object.defineProperty(navigator, "onLine", { configurable: true, get: () => value }); window.dispatchEvent(new Event(value ? "online" : "offline")); }, value);
  await page.setViewportSize({ width: 1440, height: 900 }); await page.goto("/roster-schedule-optimizer");
  await expect.poll(() => reads).toBe(1); await expect(page.getByText("Updated from Yahoo. Your selected moves are kept.")).toBeVisible();
  await openSetupTab(page, "League & Scoring"); await page.getByRole("combobox", { name: "Plan for the minimum" }).selectOption("cover"); const p2 = (await saved()).intent;
  await visibility("hidden"); await visibility("visible"); expect(reads).toBe(1);
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click(); await expect(page.getByText(/but some league details are still missing/)).toBeVisible(); expect(reads).toBe(2); expect((await saved()).intent).toEqual(p2);
  // A false navigator.onLine alone never blocks an explicit refresh.
  await openSetupTab(page, "Workspace"); await network(false); await page.clock.fastForward(5 * 60_000); await expect(page.getByRole("button", { name: "Refresh provider" })).toBeEnabled(); expect(reads).toBe(2);
  await openSetupTab(page, "Workspace"); await network(true); await visibility("hidden"); await visibility("visible"); await page.getByRole("button", { name: "Refresh provider" }).click(); await expect(page.getByText(/Refresh paused until/)).toBeVisible(); expect(reads).toBe(2);
  await page.clock.fastForward(30 * 60_000 + 1000); expect(reads).toBe(2);
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click(); await expect.poll(() => reads).toBe(3);
  await page.getByRole("button", { name: "Undo" }).click(); await expect.poll(async () => (await saved()).intent.goalieCoverage).toBe(workspace.intent.goalieCoverage); expect((await saved()).intent).toMatchObject({ steps: workspace.intent.steps, protectedPlayerIds: workspace.intent.protectedPlayerIds, goalieCoverage: workspace.intent.goalieCoverage });
  await page.reload(); await expect.poll(() => reads).toBe(4); expect((await saved()).intent.steps).toEqual(workspace.intent.steps); expect((await saved()).context.asOf).toBe("2026-10-11T12:01:00Z");
  await page.screenshot({ path: testInfo.outputPath("rso-refresh-fixture.png") });
  await writeFile(testInfo.outputPath("refresh-fixture-receipt.json"), JSON.stringify({ reads, scope: "Fictional intercepted session/provider and local storage; controlled online/visibility/time. Authentic isolation and account saves not accepted.", nonzeroP2: p2 }, null, 2));
});

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ status: 503, json: { error: "fixture: unmocked API" } }));
  await page.route("**/*", route => {
    const host = new URL(route.request().url()).hostname;
    return ["127.0.0.1", "localhost"].includes(host) ? route.fallback() : route.abort();
  });
  await setPlanningTime(page, new Date("2026-10-05T12:00:00Z"));
  await routeCurrentPlanning(page, (route) => route.fulfill({ json: { success: true, data: { players: [player], games: [], forecasts: [], evidence: {} } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/access", (route) => route.fulfill({ json: { data: { eligible: false, capabilities: [], grantingSources: [], expiresAt: null, reason: "manual" } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", (route) => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
});

test("manual workspace retains reviewed intent, protections and locks through recalculation and reload", async ({ page }) => {
  const members = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")];
  const saved = fixtureWorkspace(members);
  saved.lockedAssignments = [{ date: date(6), playerId: members[0].id, slotId: "C#1" }];
  saved.intent = { ...saved.intent, protectedPlayerIds: [members[0].id], steps: [{
    id: "selected-add", type: "add", playerId: members[1].id, at: `${date(6)}T00:00:00Z`,
    effectiveAt: `${date(6)}T00:00:00Z`, conditional: true, dependsOn: [],
  }] };
  await seedWorkspace(page, saved);
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/roster-schedule-optimizer");
    await expect(page.getByRole("heading", { name: "Roster Schedule Optimizer" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Roster and setup" }).getByRole("button", { name: "Alpha Center CAR · C", exact: true })).toBeVisible();
    const manage = page.getByLabel("Manage Alpha Center", { exact: true });
    await manage.click();
    await expect(page.getByRole("button", { name: "Remove Alpha Center" })).toBeVisible();
    await manage.click();
    await openSetupTab(page, "League & Scoring");
    const confirm = page.locator("#rso-rule-settings").getByRole("button", { name: "Confirm manual lineup settings", exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.focus();
    await page.keyboard.press("Enter");
    await expect(confirm).toHaveCount(0);
    await page.getByRole("combobox", { name: "Lineup mode", exact: true }).selectOption("weekly");
    await expect(page.getByRole("combobox", { name: "Lineup mode", exact: true })).toHaveValue("weekly");
    if (width === 1440) await expect(confirm).toBeEnabled();
    await openSetupTab(page, "League & Scoring");
    const weight = width === 1440 ? 2 : 3;
    await openSetupTab(page, "League & Scoring");
    await page.getByRole("spinbutton", { name: "Weight", exact: true }).fill(String(weight));
    await expect(page.getByRole("spinbutton", { name: "Weight", exact: true })).toHaveValue(String(weight));
    await openSetupTab(page, "League & Scoring");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!))).toMatchObject({
      intent: saved.intent, lockedAssignments: saved.lockedAssignments, roster: saved.roster,
      rules: { scoring: { weights: { GOALS: weight } } },
    });
    await expectDesktopFrameVisible(page);
    await page.reload();
    await page.getByLabel("Manage Alpha Center", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Remove Alpha Center" })).toBeVisible();
    await page.getByLabel("Manage Alpha Center", { exact: true }).click();
    await openSetupTab(page, "League & Scoring");
    if (width === 1440) await expect(confirm).toBeEnabled();
    else await expect(confirm).toHaveCount(0);
    await openSetupTab(page, "League & Scoring");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!))).toMatchObject({
      intent: saved.intent, lockedAssignments: saved.lockedAssignments, roster: saved.roster,
      rules: { lineupMode: "weekly", scoring: { weights: { GOALS: weight } } },
    });
    await expectDesktopFrameVisible(page);
  }
});

test("mobile tabs keep selection and expose the matchup and player details", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/roster-schedule-optimizer");
  await expect(page.getByRole("region", { name: "Week" })).toBeVisible();
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Roster" }).click();
  await openRosterEntry(page);
  await page.getByRole("textbox", { name: "Paste roster names" }).fill("Alpha Center");
  await page.getByRole("button", { name: "Review pasted names" }).click();
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Matchup" }).click();
  await expect(page.getByText(/Add your opponent's totals under Matchup totals/)).toBeVisible();
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Roster" }).click();
  await page.getByLabel("Manage Alpha Center", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove Alpha Center" })).toBeVisible();
  await page.getByLabel("Manage Alpha Center", { exact: true }).click();
  await openRosterEntry(page);
  await page.getByRole("textbox", { name: "Paste roster names" }).fill("Alpha Center");
  await page.getByRole("button", { name: "Review pasted names" }).click();
  await expect(page.locator("#rso-action-status")).toHaveText("Roster review complete: 0 added, 1 already rostered, 0 unresolved. No new roster players were added.");
  const retained = await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"));
  const detail = page.getByRole("region", { name: "Player details for Alpha Center", exact: true });
  await page.getByRole("region", { name: "Roster and setup" }).getByRole("button", { name: /^Alpha Center/ }).click();
  await expect(page.getByRole("region", { name: "Candidates and detail" })).toBeVisible();
  await expect(detail).toBeVisible();
  await expect(detail).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"))).toBe(retained);
  await page.screenshot({ path: testInfo.outputPath("player-detail-mobile.png") });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Matchup", exact: true }).click();
  await expect(page.getByRole("region", { name: "Candidates and detail" })).toBeHidden();
  await showScheduleView(page, "player");
  await expect(page.getByRole("table", { name: "Individual player weekly schedule" })).toBeVisible();
  const schedulePlayer = page.getByRole("button", { name: /^Schedule details for Alpha Center,/ });
  if (!(await schedulePlayer.isVisible())) await page.getByRole("button", { name: /^Bench \d+, expand/ }).click();
  await schedulePlayer.click();
  await expect(page.getByRole("region", { name: "Candidates and detail" })).toBeVisible();
  await expect(detail).toBeVisible();
  await expect(detail).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"))).toBe(retained);
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath("player-detail-desktop.png") });
});

test("readiness controls reach existing inputs across the required viewports", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await routeCurrentPlanning(page, route => {
    const day = route.request().method() === "POST" ? route.request().postDataJSON().endDate : new URL(route.request().url()).searchParams.get("endDate")!;
    return route.fulfill({ json: { success: true, data: { players: [player],
      games: [{ ...fixtureGame("empty-roster-game", 2, "CAR"), date: day, startsAt: `${day}T23:00:00Z` }], forecasts: [], evidence: {} } } });
  });
  for (const [width, height] of [[1180, 757], [1024, 768], [768, 1024], [720, 450], [390, 844], [320, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/roster-schedule-optimizer");
    await openDisclosure(page, /^More tools$/);
    const readiness = page.locator("details").filter({ has: page.locator(":scope > summary").getByText("Setup checklist", { exact: true }) });
    await readiness.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    await expect(readiness).toHaveAttribute("open", "");
    await expect(readiness).toContainText("Add your players to start.");
    await expect(readiness).toContainText("Some league rules are missing");
    await expect(readiness).toContainText("Add your roster to get a plan.");
    await expect(readiness).toContainText("Add players to see projections for your lineup.");
    await expect(readiness).not.toContainText("Projections are ready for your lineup");
    await page.keyboard.press("Tab");
    const rosterAction = page.getByRole("button", { name: "Review roster", exact: true });
    await expect(rosterAction).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("searchbox", { name: "Find a player" })).toBeFocused();
    await page.getByRole("button", { name: "Review rules", exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(page.locator("#rso-rule-settings")).toBeFocused();
    await expect(page.getByRole("combobox", { name: "Lineup mode", exact: true })).toHaveValue("daily");
    await page.getByRole("button", { name: "See matchup", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#rso-matchup-heading")).toBeFocused();
    await page.getByRole("button", { name: "View plan", exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(page.locator("#rso-itinerary-heading")).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`readiness-${width}x${height}.png`) });
    await rosterAction.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("searchbox", { name: "Find a player" }).fill("Alpha");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("button", { name: "Review rules", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#rso-rule-settings")).toBeFocused();
    const confirm = page.locator("#rso-rule-settings").getByRole("button", { name: "Confirm manual lineup settings", exact: true });
    await expect(confirm).toBeVisible();
    await expect(confirm).toBeEnabled();
    await confirm.focus();
    await page.keyboard.press("Space");
    await expect(confirm).toHaveCount(0);
    await expect(page.getByText(/Inputs reviewed for this session/)).toHaveCount(0);
    await expect(readiness).toContainText("Some league rules are missing");
    await expect(page.getByText(/Fits your league rules/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`input-review-${width}x${height}.png`) });
    await page.evaluate(() => localStorage.removeItem("fhfh:rso:workspace:v1:anonymous"));
  }
  expect(errors).toEqual([]);
});

test("streams A to B to C through successive conditional acquisitions and keeps expanded desktop layout", async ({ page }, testInfo) => {
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD"), fixturePlayer(3, "Charlie Center", "BOS")];
  const workspace = fixtureWorkspace(players);
  workspace.intent.steps = [
    { id: "b", type: "add", playerId: players[1].id, dropPlayerId: players[0].id, at: `${date(6)}T07:00:00Z`, effectiveAt: `${date(6)}T07:00:00Z`, conditional: true, dependsOn: [] },
    { id: "c", type: "add", playerId: players[2].id, dropPlayerId: players[1].id, at: `${date(7)}T07:00:00Z`, effectiveAt: `${date(7)}T07:00:00Z`, conditional: true, dependsOn: ["b"] },
  ];
  await seedWorkspace(page, workspace);
  const games = [fixtureGame("g-a", 5, "CAR"), fixtureGame("g-b", 6, "NJD"), fixtureGame("g-c", 7, "BOS")];
  const forecasts = games.map((game, index) => fixtureForecast(players[index], game, index + 1));
  await routeCurrentPlanning(page, (route) => route.fulfill({ json: { success: true, data: { players, games, forecasts, evidence: {} } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  await showScheduleView(page, "itinerary");
  const stream = page.getByRole("region", { name: "Week" }).getByRole("table").first();
  // The grid shows initial + surname ("A. Center"), full name in the title (2026-11-23).
  await expect(stream).toContainText("A. Center");
  await expect(stream).toContainText("B. Center");
  await expect(stream).toContainText("C. Center");
  await expect(stream.getByRole("row", { name: /C#1/ }).getByRole("cell").nth(0)).toContainText("Hold");
  await expect(stream.getByRole("row", { name: /C#1/ }).getByRole("cell").nth(1)).toContainText("Conditional add");
  await expect(stream.getByRole("row", { name: /C#1/ }).getByRole("cell").nth(2)).toContainText("Conditional add");
  await expect(page.getByRole("region", { name: "Plan summary" }).getByRole("article").filter({ has: page.getByText("Active games", { exact: true }) }).locator("strong")).toHaveText("3 / 3");
  await openPlanDetails(page);
  await expect(page.getByRole("region", { name: "Week" }).getByText("ADD Bravo Center", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Week" }).getByText("ADD Charlie Center", { exact: true })).toBeVisible();
  const nextAction = page.getByText("Next selected action: ADD Bravo Center", { exact: true });
  await expect(nextAction).toBeVisible();
  await expect(page.getByText("Review inputs and rule checks before acting.", { exact: false })).toBeVisible();
  await showScheduleView(page, "player");
  await openPlanningSetup(page);
  await openSetupTab(page, "League & Scoring");
  await page.locator("#rso-rule-settings").getByRole("button", { name: "Confirm manual lineup settings", exact: true }).click();
  await openPlanDetails(page);
  await expect(page.getByText("Confirm this selected move with your provider.", { exact: false })).toBeVisible();
  await page.evaluate(() => {
    const retained = JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!);
    retained.rules.unsupported = ["Some league scoring or roster rules are unsupported."];
    localStorage.setItem("fhfh:rso:workspace:v1:anonymous", JSON.stringify(retained));
  });
  await page.reload();
  await openPlanDetails(page);
  await openPlanningSetup(page);
  await openSetupTab(page, "League & Scoring");
  await expect(page.locator("#rso-rule-settings").getByRole("button", { name: "Confirm manual lineup settings", exact: true })).toHaveCount(0);
  await expect(page.getByText("Review inputs and rule checks before acting.", { exact: false })).toBeVisible();
  await expect(page.getByText("Confirm this selected move with your provider.", { exact: false })).toHaveCount(0);
  await openSetupTab(page, "League & Scoring");
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await expectDesktopFrameVisible(page);
    await page.screenshot({ path: testInfo.outputPath(`roster-optimizer-stream-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Week", exact: true }).click();
  await openPlanDetails(page);
  await nextAction.scrollIntoViewIfNeeded();
  await expect(nextAction).toBeInViewport();
  await expect(page.getByText("Review inputs and rule checks before acting.", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!).intent)).toEqual(workspace.intent);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("roster-optimizer-next-action-mobile.png"), fullPage: true });
});

test("weekly lock keeps one fixed occupant across a window, including a confirmed midpoint assignment", async ({ page }) => {
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")];
  const workspace = fixtureWorkspace(players, { ...fixtureRules, lineupMode: "weekly", lineupPeriods: [{ id: "Week", start: `${date(5)}T00:00:00Z`, end: `${date(8)}T00:00:00Z`, lockAt: "2026-10-04T23:00:00Z" }] });
  workspace.roster.push({ playerId: players[1].id, position: "bench" });
  workspace.lockedAssignments = [{ date: date(6), playerId: players[0].id, slotId: "C#1" }];
  await seedWorkspace(page, workspace);
  const games = [fixtureGame("g-a1", 5, "CAR"), fixtureGame("g-b1", 5, "NJD"), fixtureGame("g-a2", 6, "CAR"), fixtureGame("g-b2", 6, "NJD")];
  const forecasts = games.map((game) => fixtureForecast(game.teamAbbreviation === "CAR" ? players[0] : players[1], game, game.teamAbbreviation === "CAR" ? 1 : 10));
  await routeCurrentPlanning(page, (route) => route.fulfill({ json: { success: true, data: { players, games, forecasts, evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  await showScheduleView(page, "itinerary");
  const row = page.getByRole("region", { name: "Week" }).getByRole("table").first().getByRole("row", { name: /C#1/ });
  await expect(row.getByRole("cell").nth(0)).toContainText("A. Center");
  await expect(row.getByRole("cell").nth(1)).toContainText("A. Center");
  await expect(row).not.toContainText("B. Center");
});

for (const { candidateShots, candidateLock, label } of [
  { candidateShots: 2, candidateLock: false, label: "tradeoffs" },
  { candidateShots: 7, candidateLock: false, label: "gains" },
  { candidateShots: 2, candidateLock: true, label: "unavailable baseline" },
]) test(`fixture category ${label} use only startable post-acquisition games on desktop and mobile`, async ({ page }, testInfo) => {
  await setPlanningTime(page, new Date("2026-10-05T12:00:00Z"));
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Drop Center", "BOS"), fixturePlayer(3, "Candidate Center", "NJD")];
  const rules: LeagueRules = { ...fixtureRules, rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "next_day",
    periods: [{ id: "Before reset", start: `${date(5)}T07:00:00Z`, end: `${date(6)}T07:00:00Z`, remaining: 1, source: "manager" },
      { id: "After reset", start: `${date(6)}T07:00:00Z`, end: `${date(8)}T07:00:00Z`, remaining: 0, source: "manager" }],
    scoring: { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }, { key: "SHOTS", direction: "higher" }] } };
  const workspace = fixtureWorkspace(players, rules);
  workspace.context.asOf = `${date(5)}T12:00:00Z`;
  workspace.roster.push({ playerId: players[1].id, position: "bench" });
  workspace.realized = { GOALS: 0, SHOTS: 0 };
  workspace.opponent = { roster: [], realized: { GOALS: 2.5, SHOTS: 10 }, remaining: { GOALS: 0, SHOTS: 0 } };
  workspace.lockedAssignments = [{ date: date(6), playerId: players[0].id, slotId: "C#1" }];
  if (candidateLock) workspace.lockedAssignments.push({ date: date(7), playerId: players[2].id, slotId: "C#1" });
  workspace.intent.protectedPlayerIds = [players[0].id];
  workspace.intent.steps = [{ id: "manager-selected", type: "add", playerId: players[2].id, dropPlayerId: players[1].id,
    at: `${date(5)}T22:00:00Z`, effectiveAt: `${date(6)}T07:00:00Z`, conditional: true, dependsOn: [] }];
  const games = [fixtureGame("a6", 6, "CAR"), fixtureGame("a7", 7, "CAR"), fixtureGame("c5", 5, "NJD"), fixtureGame("c6", 6, "NJD"), fixtureGame("c7", 7, "NJD")];
  const forecasts = games.map(game => {
    const member = players.find(row => row.teamAbbreviation === game.teamAbbreviation)!;
    return { ...fixtureForecast(member, game, 0), stats: game.teamAbbreviation === "CAR" ? { GOALS: 1, SHOTS: 6 }
      : game.date === date(5) ? { GOALS: 99, SHOTS: 99 } : { GOALS: 3, SHOTS: candidateShots } };
  });
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: {
    success: true, data: { players, games, forecasts, evidence: {} },
  } }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const [width, height] of [[1440, 900], [390, 844], [320, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/roster-schedule-optimizer");
    await openPlanDetails(page);
    const itinerary = page.getByRole("region", { name: "Week", exact: true });
    const gains = page.getByText("Selected plan: categories vs. no moves", { exact: true }).locator("..");
    await gains.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    if (candidateLock) {
      // The selected acquisition owns Candidate; the no-acquisition baseline cannot satisfy that lock.
      await expect(gains.getByText(/your lineup locks don't work without moves/)).toBeVisible();
      await expect(gains.getByText("Not known yet", { exact: true })).toHaveCount(2);
      await expect(gains.getByText(/No moves \d+ → with plan/)).toHaveCount(0);
    } else {
      // Opposed gains retain the neutral assignment; componentwise gains can improve it.
      await expect(gains.getByText(candidateShots === 2 ? "No moves 2 → with plan 2 (no change)" : "No moves 2 → with plan 4 (+2)")).toBeVisible();
      await expect(gains.getByText(candidateShots === 2 ? "No moves 12 → with plan 12 (no change)" : "No moves 12 → with plan 13 (+1)")).toBeVisible();
      await expect(gains.getByText(candidateShots === 2 ? "Opponent 2.5 · losing → losing" : "Opponent 2.5 · losing → winning")).toBeVisible();
      await expect(gains.getByText("Opponent 10 · winning → winning")).toBeVisible();
    }
    await expect(gains).toContainText("not chances to win");
    if (width < 1101) await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Candidates", exact: true }).click();
    await expect(page.getByRole("region", { name: "Candidate browser" }).getByText("Ranked by more starts. Each card shows the category gains and losses for the whole swap.", { exact: true })).toBeVisible();
    await expect(itinerary.getByText(/Best found ·/)).toHaveCount(0);
    await showScheduleView(page, "player");
    await expect(itinerary.getByRole("button", { name: "Show category lineup comparison" })).toHaveAttribute("aria-pressed", "true");
    await openPlanDetails(page);
    await expect(gains.getByText("Can't compare categories yet: some projections or league rules are missing.", { exact: true })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!))).toMatchObject({
      intent: workspace.intent, lockedAssignments: workspace.lockedAssignments,
    });
    if (width >= 1101) await expectDesktopFrameVisible(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`fixture-category-gains-${width}.png`) });
  }
  expect(errors).toEqual([]);
});

for (const opponentKnown of [true, false]) test(`category guide ${opponentKnown ? "names what to chase, defend and concede" : "keeps manual focus when the opponent's rest of week is missing"}, then ranks a specialist who costs a start (TJ #344)`, async ({ page }, testInfo) => {
  await setPlanningTime(page, new Date("2026-10-05T12:00:00Z"));
  const goalie = (id: number, name: string, team: string) => ({ ...fixturePlayer(id, name, team), eligiblePositions: ["G"], playerClass: "goalie" as const, ownership: 5 });
  const players = [{ ...fixturePlayer(1, "Depth Center", "CAR"), ownership: 5 }, goalie(2, "Own Keeper", "NYI"),
    { ...fixturePlayer(3, "Shot Specialist", "NJD"), availability: "free_agent" as const }, { ...fixturePlayer(4, "Busy Center", "BOS"), availability: "free_agent" as const }];
  const higher = (key: string) => ({ key, direction: "higher" as const });
  const rules: LeagueRules = { ...fixtureRules, rosterSlots: { C: 1, G: 1 }, scoring: { mode: "categories", weights: {}, categories: [higher("GOALS"), higher("SHOTS_ON_GOAL"), higher("HITS"), higher("ASSISTS"),
    { key: "SAVE_PERCENTAGE", direction: "higher", numerator: "SAVES_GOALIE", denominator: "SHOTS_AGAINST_GOALIE" },
    { key: "GOALS_AGAINST_AVERAGE", direction: "lower", numerator: "GOALS_AGAINST_GOALIE", denominator: "GOALIE_MINUTES", multiplier: 60 }] } };
  const workspace = fixtureWorkspace(players, rules);
  workspace.context.asOf = `${date(5)}T12:00:00Z`;
  workspace.roster.push({ playerId: players[1].id, position: "active" });
  workspace.realized = { GOALS: 6, SHOTS_ON_GOAL: 30, HITS: 10, ASSISTS: 4, SAVES_GOALIE: 50, SHOTS_AGAINST_GOALIE: 55, GOALS_AGAINST_GOALIE: 5, GOALIE_MINUTES: 120 };
  workspace.rules.periods = [{ id: "Week", start: "2026-10-05T07:00:00Z", end: "2026-10-12T07:00:00Z", remaining: 2, source: "manager" }];
  workspace.managerRuleOverrides = { ...(workspace.managerRuleOverrides ?? {}), confirmedRuleNotes: [manualLineupConfirmation(workspace)] };
  const none = Object.fromEntries(Object.keys(workspace.realized).map(key => [key, 0]));
  workspace.opponent = { roster: [], realized: { GOALS: 3, SHOTS_ON_GOAL: 40, HITS: 90, ASSISTS: 4, SAVES_GOALIE: 0, SHOTS_AGAINST_GOALIE: 0, GOALS_AGAINST_GOALIE: 12, GOALIE_MINUTES: 120 },
    remaining: opponentKnown ? { ...none, SHOTS_ON_GOAL: 8, GOALS: 1, ASSISTS: 1.5 } : null };
  const games = [5, 6, 7].flatMap(day => [fixtureGame(`car${day}`, day, "CAR"), fixtureGame(`bos${day}`, day, "BOS")]).concat(fixtureGame("nyi7", 7, "NYI"), fixtureGame("njd6", 6, "NJD"));
  const lines: Record<string, Record<string, number>> = { CAR: { GOALS: 0.5, ASSISTS: 0.5, SHOTS_ON_GOAL: 3, HITS: 1 }, BOS: { GOALS: 0.4, ASSISTS: 0.6, SHOTS_ON_GOAL: 4, HITS: 2 }, NJD: { GOALS: 1, ASSISTS: 0.2, SHOTS_ON_GOAL: 20, HITS: 0 },
    NYI: { SAVES_GOALIE: 27, SHOTS_AGAINST_GOALIE: 30, GOALS_AGAINST_GOALIE: 3, GOALIE_MINUTES: 60 } };
  const forecasts = games.map(game => { const member = players.find(row => row.teamAbbreviation === game.teamAbbreviation)!;
    return { ...fixtureForecast(member, game, 0), stats: lines[game.teamAbbreviation], startProbability: member.playerClass === "goalie" ? 1 : null }; });
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games, forecasts, evidence: { schedule: { source: "Fixture", asOf: workspace.context.asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } } } }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
    const shot = (name: string) => page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/category-${opponentKnown ? "known" : "missing"}-${name}-${width}.png` : testInfo.outputPath(`${name}-${width}.png`) });
    await page.setViewportSize({ width, height });
    await page.goto("/roster-schedule-optimizer");
    await page.getByRole("button", { name: "Matchup", exact: true }).filter({ visible: true }).first().click();
    const guide = page.getByRole("region", { name: "Category guide" }), row = (name: string) => guide.getByRole("article", { name: `${name} guide`, exact: true });
    await expect(row("SOG")).toBeVisible();
    if (opponentKnown) {
      await expect(row("SOG")).toContainText("Chase");
      await expect(row("SOG")).toContainText("Behind by 9.");
      await expect(row("G")).toContainText("Defend");
      await expect(row("HIT")).toContainText("Concede");
      await expect(row("A")).toContainText("Close");
      await expect(row("SV%")).toContainText("They have no shots yet");
      await expect(row("GAA")).toContainText("Defend");
    } else {
      await expect(guide.getByText(/rest-of-week totals are missing, so who's ahead isn't known/)).toHaveCount(1);
      await expect(guide.getByText("Not clear", { exact: true })).toHaveCount(0);
      await expect(row("SOG")).toContainText("So far 30 v 40");
    }
    expect(await guide.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await shot("guide");
    await row("SOG").getByRole("button", { name: "Rank swaps for SOG" }).click();
    await expect(page.getByRole("combobox", { name: "Rank for" })).toHaveValue("SHOTS_ON_GOAL");
    await expect(page.getByRole("combobox", { name: "Rank for" })).toBeFocused();
    const first = page.getByRole("region", { name: "Candidate browser" }).getByRole("article").first();
    await expect(first).toHaveAttribute("data-rso-candidate-id", players[2].id);
    await expect(first).toContainText(/for SOG\. Costs you 1 start/);
    await expect(first.getByRole("button", { name: /^Choose this move.*for SOG$/ })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await shot("ranked");
    // Asking for a category from the guide leaves Today for Full Week, where the ranking is.
    const candidates = page.getByRole("region", { name: "Candidate browser" });
    await candidates.getByRole("button", { name: "Today", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Rank for" })).toHaveCount(0);
    await page.getByRole("button", { name: "Matchup", exact: true }).filter({ visible: true }).first().click();
    await row("HIT").getByRole("button", { name: "Rank swaps for HIT" }).click();
    await expect(candidates.getByRole("button", { name: "Full Week", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("combobox", { name: "Rank for" })).toHaveValue("HITS");
    await expect(page.getByRole("combobox", { name: "Rank for" })).toBeFocused();
    await page.getByRole("combobox", { name: "Rank for" }).selectOption("");
    await expect(page.getByRole("region", { name: "Candidate browser" }).getByText(/^Ranked by more starts/)).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("provider refresh proposes repairs while keeping a selected move", async ({ page }, testInfo) => {
  let reads = 0;
  let holdRefresh = false, failRefresh = false;
  let releaseRefresh!: () => void, releaseSave!: () => void;
  const pendingRefresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
  const pendingSave = new Promise<void>(resolve => { releaseSave = resolve; });
  let saves = 0;
  const authenticatedRequests: string[] = [];
  const lockedPlayer = { ...player, id: "fhfh:locked", nhlId: 3, name: "Locked Player" };
  const retained = fixtureWorkspace([player, lockedPlayer]);
  retained.context = { ...retained.context, provider: "yahoo", leagueId: "league", teamId: "team" };
  retained.lockedAssignments = [{ date: date(6), playerId: lockedPlayer.id, slotId: "C#1" }];
  retained.intent.protectedPlayerIds = [player.id];
  await seedWorkspace(page, retained, RSO_FIXTURE_PRINCIPAL);
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript((key) => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  await page.route("**/rest/v1/**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace**", async (route) => {
    authenticatedRequests.push(route.request().headers().authorization ?? "");
    if (route.request().method() === "PUT") { saves += 1; await pendingSave; }
    return route.request().method() === "PUT"
      ? route.fulfill({ json: { data: { workspace: route.request().postDataJSON().workspace, snapshot: route.request().postDataJSON().snapshot, version: 1, updatedAt: new Date().toISOString() } } })
      : route.fulfill({ json: { data: null } });
  });
  await page.route("**/api/v1/roster-schedule-optimizer/access", (route) => {
    authenticatedRequests.push(route.request().headers().authorization ?? "");
    return route.fulfill({ json: { data: { eligible: true, capabilities: ["rso_sync", "rso_auto_upkeep", "rso_account_save"], grantingSources: ["test"], expiresAt: null, reason: null } } });
  });
  await page.route("**/api/v1/roster-schedule-optimizer/provider", async (route) => {
    authenticatedRequests.push(route.request().headers().authorization ?? "");
    reads += 1;
    if (holdRefresh) await pendingRefresh;
    if (failRefresh) {
      failRefresh = false;
      return route.fulfill({ status: 503, json: { success: false, error: { message: "Provider temporarily unavailable." } } });
    }
    const request = route.request().postDataJSON() as { startDate: string; endDate: string; timeZone: string };
    const snapshot = {
      id: `provider-${reads}`,
      context: { provider: "yahoo", seasonId: 20262027, leagueId: "league", teamId: "team", startDate: request.startDate, endDate: request.endDate, timeZone: request.timeZone, asOf: new Date().toISOString() },
      players: [{ ...player, availability: reads === 1 ? "free_agent" : "rostered" }, ...(reads === 1 ? [{ ...lockedPlayer, availability: "rostered" }] : [])],
      roster: [{ playerId: reads === 1 ? lockedPlayer.id : player.id, position: "active" }], games: [], forecasts: [],
      rules: { lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: null, periods: [], lineupPeriods: [], scoring: { mode: "points", weights: {}, categories: [] }, goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "unknown" }, unsupported: [] },
      lockedAssignments: [], realized: {}, opponent: null, evidence: {},
    };
    await route.fulfill({ json: { success: true, snapshot, capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: false, limitations: ["Available-player discovery did not reach the end of the provider list."] } } });
  });
  await page.goto("/roster-schedule-optimizer");
  await openPlanDetails(page);
  const health = page.locator("#rso-league-checks");
  await expect(health.locator("p").first()).toContainText("1 item to review");
  await expect(health.getByRole("list")).toBeHidden();
  // Signed in with setup unfinished, the bar is at its fullest: a message, league checks, the steps ring and Save to account.
  const size = page.viewportSize()!;
  for (const width of [1101, 1180, 1280, 1366, 1440, 1600, 1728, 1920]) { await page.setViewportSize({ width, height: size.height }); await expectBarApart(page, `${width}px`); }
  await page.setViewportSize(size);
  await openSetupTab(page, "League & Scoring");
  // Yahoo leagues use the browser's time zone; there is no day-boundary question to answer (TJ 2026-12-19).
  await expect(health).not.toContainText("time zone");
  const confirm = page.locator("#rso-rule-settings").getByRole("button", { name: /^Confirm .* (day boundary|time zone)$/ });
  await expect(confirm).toHaveCount(0);
  await openSetupTab(page, "League & Scoring");
  await openSetupTab(page, "Filters");
  await page.getByRole("searchbox", { name: "Find candidate" }).fill("Alpha");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  await page.getByRole("button", { name: "Select add" }).click();
  await expect(page.getByText("ADD Alpha Center", { exact: true })).toBeVisible();
  // Local persistence is asynchronous; capture the intent once the selected add is stored.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!).intent.steps.length)).toBe(1);
  const selected = await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!).intent);
  // The seeded protect list predates the Drop boxes: it reads as Locked Player ticked. The refresh drops him from the
  // roster, so his tick leaves with him and the planner picks again (dropMarks carry rule, approved 2026-12-06).
  const refreshed = { ...selected, protectedPlayerIds: [] };
  await openPlanningSetup(page);
  holdRefresh = true;
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click();
  await openSetupTab(page, "Workspace"); await expect(page.getByRole("button", { name: "Refresh provider" })).toBeDisabled();
  await expect(page.locator("#rso-provider-refresh-status")).toHaveText("Refreshing provider inputs…");
  await expect.poll(() => reads).toBe(2);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!).intent)).toEqual(selected);
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath("provider-refresh-pending-desktop.png"), fullPage: true });
  holdRefresh = false; releaseRefresh();
  await expect(page.getByText(/appears on the actual roster; review whether this selected add is complete/)).toBeVisible();
  await expect(page.locator("#rso-provider-refresh-status")).toHaveText("Updated from Yahoo. Your selected moves are kept.");
  await expect(page.getByText("ADD Alpha Center", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!))).toMatchObject({
    intent: refreshed, lockedAssignments: retained.lockedAssignments,
    manualPlayers: expect.arrayContaining([expect.objectContaining({ id: lockedPlayer.id, name: "Locked Player", availability: "unknown" })]),
  });
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click();
  await expect(page.locator("#rso-provider-refresh-status")).toHaveText("Yahoo has no changes. Your selected moves are kept.");
  const beforeFailure = await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!));
  failRefresh = true;
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Provider temporarily unavailable." })).toBeVisible();
  await openSetupTab(page, "Workspace"); await expect(page.getByRole("button", { name: "Refresh provider" })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!))).toEqual(beforeFailure);
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click();
  await expect(page.locator("#rso-provider-refresh-status")).toHaveText("Yahoo has no changes. Your selected moves are kept.");
  expect(reads).toBe(5);
  await openSetupTab(page, "League & Scoring");
  await expect(confirm).toHaveCount(0);
  await page.getByRole("button", { name: "Save to account" }).click();
  await expect(page.getByRole("button", { name: /Save to account|Saving/ })).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: /Saving/ })).toBeVisible();
  await expect.poll(() => saves).toBe(1);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!).intent)).toEqual(refreshed);
  releaseSave();
  await expect(page.getByText("Saved to account.")).toBeVisible();
  await page.getByRole("button", { name: "View account save" }).click();
  await expect(confirm).toHaveCount(0);
  await page.locator('[class*="navStatus"]').hover();
  await page.getByRole("button", { name: "Continue manually" }).click();
  await expect(page.locator("#rso-rule-settings").getByRole("button", { name: "Confirm manual lineup settings", exact: true })).toBeEnabled();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!))).toMatchObject({
    context: { provider: "manual" }, intent: refreshed, lockedAssignments: retained.lockedAssignments,
  });
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(authenticatedRequests.length).toBeGreaterThanOrEqual(3);
  expect(authenticatedRequests.every((value) => value.startsWith("Bearer "))).toBe(true);
});

test("connected manager bench locks constrain the worker and preserve provider authority through undo and reload", async ({ page }) => {
  const members = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")];
  const workspace = fixtureWorkspace(members, { ...fixtureRules, rosterSlots: { C: 1, BN: 1 } });
  // Pinned inside the seeded week (TJ #171 opens on the current week): the provider evidence is observed at the planning time.
  workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", endDate: date(6), asOf: "2026-10-05T12:00:00Z" };
  workspace.roster = members.map(member => ({ playerId: member.id, position: "active" }));
  workspace.lockedAssignments = [{ date: date(6), playerId: members[0].id, slotId: null }];
  workspace.intent.protectedPlayerIds = [members[0].id];
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  // The app reads its session from the configured project's storage key; mirror the fixture session there.
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(key => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: true, capabilities: ["rso_sync", "rso_account_save"], grantingSources: ["test"], expiresAt: null, reason: null } } }));
  let accountSnapshot: PlanningSnapshot | null = null;
  await page.route("**/api/v1/roster-schedule-optimizer/workspace**", route => {
    if (route.request().method() !== "PUT") return route.fulfill({ json: { data: null } });
    const request = saveWorkspaceSchema.parse(route.request().postDataJSON());
    accountSnapshot = request.snapshot!;
    return route.fulfill({ json: { data: { ...request, version: 1, updatedAt: workspace.context.asOf } } });
  });
  const games = [5, 6].flatMap(day => members.map(member => fixtureGame(`${member.id}:${day}`, day, member.teamAbbreviation!)));
  const forecasts = games.map(game => {
    const member = members.find(member => member.teamAbbreviation === game.teamAbbreviation)!;
    return fixtureForecast(member, game, member.id === members[0].id ? 4 : 1);
  });
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: members, games, forecasts, evidence: {} } } }));
  let providerConflict = false;
  const providerLock = { date: date(6), playerId: members[0].id, slotId: "C#1" };
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => route.fulfill({ json: { success: true,
    snapshot: { id: providerConflict ? "provider-conflict" : "provider-open", context: workspace.context,
      players: members, roster: workspace.roster, games, forecasts, rules: workspace.rules,
      lockedAssignments: providerConflict ? [providerLock] : [], realized: {}, opponent: null, evidence: { schedule: { source: "Complete synthetic provider schedule", asOf: workspace.context.asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } },
    capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: true, limitations: [] } } }));
  await page.goto("/roster-schedule-optimizer");
  const outcome = page.getByRole("region", { name: "Plan summary" }).locator("article").filter({ has: page.getByText("Projected points", { exact: true }) }).locator("strong");
  await expect(outcome).toHaveText("5");
  await page.getByRole("button", { name: "Save to account" }).click();
  await expect(page.getByText("Saved to account.", { exact: true })).toBeVisible();
  expect(accountSnapshot!.lockedAssignments).toEqual([{ ...workspace.lockedAssignments[0], source: "manager" }]);
  await openPlanningSetup(page);
  await openSetupTab(page, "League & Scoring"); await page.getByRole("combobox", { name: "Plan for the minimum", exact: true }).selectOption("cover");
  providerConflict = true;
  await openPlanningSetup(page);
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click();
  await expect(page.getByText(/has its own lineup lock on .+, so your lock for .+ isn't used/)).toBeVisible();
  await expect(outcome).toHaveText("8");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await openSetupTab(page, "League & Scoring"); await expect(page.getByRole("combobox", { name: "Plan for the minimum", exact: true })).toHaveValue("accept_risk");
  await expect(outcome).toHaveText("8");
  await page.getByRole("button", { name: "Save to account" }).click();
  await expect(page.getByText("Saved to account.", { exact: true })).toBeVisible();
  expect(accountSnapshot!.lockedAssignments).toEqual([providerLock]);
  await page.reload();
  await expect(outcome).toHaveText("8");
  await expect(page.getByText(/has its own lineup lock on .+, so your lock for .+ isn't used/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!))).toMatchObject({
    lockedAssignments: workspace.lockedAssignments, intent: { protectedPlayerIds: workspace.intent.protectedPlayerIds, goalieCoverage: "accept_risk" },
  });
});

test("provider refresh adopts the authoritative league timezone and keeps the selected horizon and intent on reload", async ({ page }) => {
  const retained = fixtureWorkspace([player]);
  retained.context = { ...retained.context, provider: "yahoo", leagueId: "league", teamId: "team" };
  retained.roster = [{ playerId: player.id, position: "bench" }];
  retained.intent.protectedPlayerIds = [player.id];
  retained.intent.excludedPlayerIds = ["fhfh:excluded"];
  retained.intent.steps = [{ id: "selected-add", type: "add", playerId: player.id,
    at: `${date(6)}T00:00:00Z`, effectiveAt: `${date(6)}T00:00:00Z`, conditional: true, dependsOn: [] }];
  await seedWorkspace(page, retained, RSO_FIXTURE_PRINCIPAL);
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  // The app reads its session from the configured project's storage key; mirror the fixture session there.
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(key => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  await page.route("**/api/v1/roster-schedule-optimizer/workspace**", route => route.fulfill({ json: { data: null } }));
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: true, capabilities: ["rso_sync"], grantingSources: ["test"], expiresAt: null, reason: null } } }));
  const context = { ...retained.context, timeZone: "America/New_York" };
  const snapshot: PlanningSnapshot = { id: "provider-league-zone", context,
    players: [{ ...player, availability: "rostered" }], roster: [{ playerId: player.id, position: "active" }],
    games: [], forecasts: [], rules: { ...fixtureRules, rosterSlots: { C: 1, BN: 1 } },
    lockedAssignments: [], realized: {}, opponent: null, evidence: {} };
  const requestedZones: string[] = [];
  const dataZones: string[] = [];
  await routeCurrentPlanning(page, route => {
    dataZones.push(route.request().method() === "POST" ? route.request().postDataJSON().timeZone : new URL(route.request().url()).searchParams.get("timeZone")!);
    return route.fulfill({ json: { success: true, data: { players: [player], games: [], forecasts: [], evidence: {} } } });
  });
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => {
    requestedZones.push(route.request().postDataJSON().timeZone);
    return route.fulfill({ json: { success: true, snapshot, capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: false, limitations: [] } } });
  });
  await page.goto("/roster-schedule-optimizer");
  await openPlanDetails(page);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!))).toMatchObject({
    context, roster: snapshot.roster, rules: snapshot.rules, intent: retained.intent,
  });
  await expect(page.locator("#rso-time-zone")).toHaveValue("America/New_York");
  await expect(page.getByText(/Provider inputs do not match/)).toHaveCount(0);
  await expect.poll(() => dataZones).toContain("America/New_York");
  // One Yahoo read per accepted load (b7b76eb45): the reply adopts the league zone, so no second read follows.
  expect(requestedZones).toEqual(["UTC"]);
  await page.reload();
  await openPlanDetails(page);
  await expect(page.locator("#rso-time-zone")).toHaveValue("America/New_York");
  await expect(page.getByText("ADD Alpha Center", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!))).toMatchObject({
    context, intent: retained.intent,
  });
});

test("shows sequential stream occupants with real games and retains workspace layout when details expand", async ({ page }, testInfo) => {
  await routeCurrentPlanning(page, (route) => {
    const start = route.request().method() === "POST" ? route.request().postDataJSON().startDate : new URL(route.request().url()).searchParams.get("startDate")!;
    const next = (days: number) => { const date = new Date(`${start}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + days); return date.toISOString().slice(0, 10); };
    const games = [
      { id: "g1", date: next(1), startsAt: `${next(1)}T23:00:00Z`, teamAbbreviation: "CAR", opponent: "NJD", home: true, status: "scheduled" },
      { id: "g2", date: next(2), startsAt: `${next(2)}T23:00:00Z`, teamAbbreviation: "NJD", opponent: "CAR", home: false, status: "scheduled" },
    ];
    const beta = { ...player, id: "fhfh:2", nhlId: 2, name: "Bravo Center", teamAbbreviation: "NJD" };
    const forecasts = [{ playerId: player.id, gameId: "g1" }, { playerId: beta.id, gameId: "g2" }].map((row) => ({ ...row, stats: { GOALS: 0.4 }, allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, conditioning: "unconditional", startProbability: null, confirmedStart: false, revisionId: "revision", issuedAt: "2026-09-20T00:00:00Z", modelVersion: "test", limitations: [] }));
    return route.fulfill({ json: { success: true, data: { players: [player, beta], games, forecasts, evidence: {} } } });
  });
  // Forecasts are issued before the pinned planning time; the runner's real clock must not reach the fixture.
  // Monday 16:00 UTC is the same Monday in UTC and America/*, so the current week starts on the 21st everywhere.
  await setPlanningTime(page, "2026-09-21T16:00:00Z");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  // Pasted names resolve against the current read's catalog; review them only once it has loaded.
  await expect(page.getByRole("region", { name: "Candidate browser" })).toContainText("Bravo Center");
  await openRosterEntry(page);
  await page.getByRole("textbox", { name: "Paste roster names" }).fill("Alpha Center\nBravo Center");
  await page.getByRole("button", { name: "Review pasted names" }).click();
  await openSetupTab(page, "League & Scoring");
  await page.getByLabel("C", { exact: true }).fill("1");
  await showScheduleView(page, "itinerary");
  await expect(page.getByRole("region", { name: "Week" }).getByRole("table").first()).toContainText("A. Center");
  await expect(page.getByRole("region", { name: "Week" }).getByRole("table").first()).toContainText("B. Center");
  await showScheduleView(page, "player");
  await openSetupTab(page, "League & Scoring");
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath("roster-optimizer-1440.png"), fullPage: true });
});


test("dense roster keeps schedule views and their scrollbars inside the desktop frame", async ({ page }, testInfo) => {
  const players = Array.from({ length: 18 }, (_, i) => fixturePlayer(i + 1, `Roster Player ${i + 1}`, "CAR"));
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 12, BN: 6 } });
  workspace.context.endDate = "2026-10-11";
  workspace.roster = players.map((player) => ({ playerId: player.id, position: "active" }));
  await seedWorkspace(page, workspace);
  const games = Array.from({ length: 7 }, (_, i) => ({ ...fixtureGame(`g-${i}`, 5, "CAR"), date: `2026-10-${String(i + 5).padStart(2, "0")}`, startsAt: `2026-10-${String(i + 5).padStart(2, "0")}T23:00:00Z` }));
  await routeCurrentPlanning(page, (route) => route.fulfill({ json: { success: true, data: { players, games, forecasts: [], evidence: {} } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  const itinerary = page.getByRole("region", { name: "Week", exact: true });
  await showScheduleView(page, "itinerary");
  await expect(itinerary.getByRole("table").locator('strong[title="Roster Player 1"]').first()).toBeVisible();
  for (const [width, height] of [[1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await showScheduleView(page, "itinerary");
    await expectDesktopFrameVisible(page);
    await page.screenshot({ path: testInfo.outputPath(`rso-itinerary-${width}.png`), fullPage: true });
    await showScheduleView(page, "player");
    await expect(itinerary.getByRole("table")).toHaveCount(1);
    await expect(itinerary.getByRole("columnheader", { name: "Slot / player", exact: true })).toBeVisible();
    const nestedVerticalScrolls = await itinerary.evaluate((panel) => Array.from(panel.querySelectorAll("div")).filter((node) => node.scrollHeight > node.clientHeight + 1 && ["auto", "scroll"].includes(getComputedStyle(node).overflowY)).length);
    expect(nestedVerticalScrolls).toBeLessThanOrEqual(1);
    await expect(page.getByRole("region", { name: "Player weekly schedule scroll area" })).toHaveCSS("overflow-y", "auto");
    await expectDesktopFrameVisible(page);
    await page.screenshot({ path: testInfo.outputPath(`rso-lineup-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("group", { name: "Schedule view", exact: true }).getByRole("button", { name: /^Show (lineup by player|category lineup comparison)$/ })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("rso-mobile.png"), fullPage: true });
});

test("Yahoo timeout retains schedule analysis and matchup-week navigation without actionable acquisitions", async ({ page }, testInfo) => {
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript((key) => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  await page.route("**/rest/v1/**", route => route.fulfill({ json: [] }));
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")];
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 2 }, acquisitionTiming: "unknown", acquisitionCost: null, periods: [] });
  workspace.context = { ...workspace.context, provider: "yahoo", teamId: "team", leagueId: "league", startDate: "2026-10-05", endDate: "2026-10-11" };
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: true, capabilities: ["rso_sync"], grantingSources: ["test"] } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => route.fulfill({ status: 502, json: { success: false, error: "Yahoo roster/settings reads timed out after retrying." } }));
  await routeCurrentPlanning(page, route => {
    const start = route.request().method() === "POST" ? route.request().postDataJSON().startDate : new URL(route.request().url()).searchParams.get("startDate")!;
    const games = players.map(player => ({ ...fixtureGame(player.id, 5, player.teamAbbreviation!), date: start, startsAt: `${start}T23:00:00Z` }));
    return route.fulfill({ json: { success: true, data: { players: players.map(player => ({ ...player, availability: "unknown" })), games, forecasts: [], evidence: {}, matchupWeeks: [{ gameKey: "477", week: 2, startDate: "2026-10-05", endDate: "2026-10-11" }, { gameKey: "477", week: 3, startDate: "2026-10-12", endDate: "2026-10-18" }] } } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  await openPlanDetails(page);
  await expect(page.getByText("Yahoo roster/settings reads timed out after retrying.")).toBeVisible();
  await expect(page.getByText("Retained roster · roster, locks & availability unverified.", { exact: true })).toBeVisible();
  await showScheduleView(page, "itinerary");
  await expect(page.getByRole("region", { name: "Week", exact: true }).getByRole("table")).toContainText("A. Center");
  await openSetupTab(page, "Filters");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  const candidateBrowser = page.getByRole("region", { name: "Candidate browser" });
  await expect(candidateBrowser.getByRole("button", { name: /^Choose this move/ })).toHaveCount(0);
  await expect(candidateBrowser.getByText("Net AGP", { exact: true })).toHaveCount(0);
  await openDisclosure(page, /^More tools$/);
  await openDisclosure(page, /^Why add\/drop plans may be unavailable$/);
  await expect(page.locator("details").filter({ has: page.locator(":scope > summary").getByText("Why add/drop plans may be unavailable", { exact: true }) })).toContainText("Add/drop plans need acquisition-effective timing");
  await openPlanningSetup(page);
  // The clock sits in matchup week 2 (TJ #171 opens there), so navigation goes to the following week and back.
  await page.getByRole("button", { name: "Next matchup week" }).click();
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("2026-10-12");
  await expect(page.getByLabel("Through", { exact: true })).toHaveValue("2026-10-18");
  await expect(page.getByRole("region", { name: "Week", exact: true }).getByRole("table")).toContainText("A. Center");
  await page.getByRole("button", { name: "Previous matchup week" }).click();
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("2026-10-05");
  await expect(page.getByRole("region", { name: "Week", exact: true }).getByRole("table")).toContainText("A. Center");
  await openSetupTab(page, "Filters");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  await expect(candidateBrowser.getByRole("button", { name: /^Choose this move/ })).toHaveCount(0);
  await expect(candidateBrowser.getByText("Net AGP", { exact: true })).toHaveCount(0);
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath("rso-timeout-schedule.png"), fullPage: true });
});


test("mixed Kaprizov coverage stays unresolved until complete evidence supports the bench decision", async ({ page }) => {
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort());
  const players = [
    { ...fixturePlayer(1, "Kirill Kaprizov", "MIN"), eligiblePositions: ["LW"] },
    { ...fixturePlayer(2, "Matthew Knies", "TOR"), eligiblePositions: ["LW"] },
    { ...fixturePlayer(3, "Drake Batherson", "OTT"), eligiblePositions: ["RW"] },
  ];
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { LW: 1, RW: 1, BN: 1 } });
  workspace.roster = players.map(player => ({ playerId: player.id, position: "bench" }));
  const games = players.map((player, index) => fixtureGame(`game-${index}`, 5, player.teamAbbreviation!));
  let fullCoverage = false;
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts: fullCoverage ? players.map((player, index) => fixtureForecast(player, games[index], [9, 4, 5][index]))
      : [fixtureForecast(players[1], games[1], 2), fixtureForecast(players[2], games[2], 3)], evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  await openPlanDetails(page);
  await expectQualityReadiness(page, false);
  await showScheduleView(page, "player");
  await openPlanDetails(page);
  await expectQualityReadiness(page, false);
  await expectQualityReadiness(page, false);
  fullCoverage = true;
  for (const [width, height] of [[1180, 757], [1024, 768], [768, 1024], [390, 844], [320, 844]]) {
    await page.setViewportSize({ width, height });
    await page.reload();
    await openPlanDetails(page);
    await showScheduleView(page, "player");
    await openPlanDetails(page);
    await expectQualityReadiness(page, true);
    await expect(page.getByText("Inputs reviewed for this session. Unknown values still need verification.", { exact: false })).toHaveCount(0);
    await expect(page.getByText(/Suggested assignment uses reviewed inputs/)).toHaveCount(0);
    await openDisclosure(page, /^More tools$/);
    const readiness = page.locator("details").filter({ has: page.locator(":scope > summary").getByText("Setup checklist", { exact: true }) });
    if (await readiness.evaluate(node => (node as HTMLDetailsElement).open)) await readiness.locator(":scope > summary").click();
    await readiness.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Review rules", exact: true }).click();
    await openSetupTab(page, "League & Scoring");
    const confirm = page.locator("#rso-rule-settings").getByRole("button", { name: "Confirm manual lineup settings", exact: true });
    if (await confirm.count()) {
      await confirm.focus();
      await page.keyboard.press("Space");
    }
    await expect(confirm).toHaveCount(0);
    await openSetupTab(page, "League & Scoring");
    await page.getByRole("button", { name: "View plan", exact: true }).click();
    await openPlanDetails(page);
    await page.getByText("Why some players sit", { exact: true }).click();
    const bench = page.getByRole("article", { name: "Matthew Knies bench decision" });
    await expect(bench).toContainText("Complete-plan start/sit score: selected 14; with Matthew Knies 9");
    await expect(bench).toContainText("LW#1: Kirill Kaprizov → Matthew Knies");
    await expect(bench).toContainText("detailed game estimate");
    await expect(bench).toContainText("not an approved projected total or acquisition comparison");
    await expect(page.getByRole("article", { name: "Kirill Kaprizov bench decision" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  }
});

test("weekly LW/RW and UTIL bench explanations preserve midpoint locks through worker reload", async ({ page }) => {
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort());
  const players = [
    { ...fixturePlayer(1, "Kirill Kaprizov", "MIN"), eligiblePositions: ["LW"] },
    { ...fixturePlayer(2, "Matthew Knies", "TOR"), eligiblePositions: ["LW", "RW"] },
    { ...fixturePlayer(3, "Drake Batherson", "OTT"), eligiblePositions: ["RW"] },
    fixturePlayer(4, "Locked Center", "CAR"),
  ];
  const workspace = fixtureWorkspace(players, { ...fixtureRules, lineupMode: "weekly",
    rosterSlots: { LW: 1, RW: 1, UTIL: 1, BN: 1 }, lineupPeriods: [{ id: "week",
      start: "2026-10-05T00:00:00Z", end: "2026-10-07T00:00:00Z", lockAt: "2026-10-05T00:00:00Z" }] });
  workspace.context.endDate = "2026-10-06";
  workspace.roster = players.map(player => ({ playerId: player.id, position: "bench" }));
  workspace.lockedAssignments = [{ date: "2026-10-06", playerId: players[3].id, slotId: "UTIL#1" }];
  const games = [5, 6].flatMap(day => players.map((player, index) => fixtureGame(`game-${day}-${index}`, day, player.teamAbbreviation!)));
  const forecasts = games.map(game => {
    const index = players.findIndex(player => player.teamAbbreviation === game.teamAbbreviation);
    return fixtureForecast(players[index], game, [9, 10, 7, 8][index]);
  });
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts, evidence: {} } } }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/roster-schedule-optimizer");
  await openPlanDetails(page);
  for (let pass = 0; pass < 2; pass++) {
    await showScheduleView(page, "player");
    await openPlanDetails(page);
    await page.getByText("Why some players sit", { exact: true }).click();
    const bench = page.getByRole("article", { name: "Drake Batherson bench decision" });
    await expect(bench).toContainText("Weekly placement window: Oct 5–Oct 6");
    await expect(bench).toContainText("Complete-plan start/sit score: selected 54; with Drake Batherson 50");
    await expect(bench).toContainText("LW#1: Kirill Kaprizov → Matthew Knies");
    await expect(bench).toContainText("RW#1: Matthew Knies → Drake Batherson");
    await expect(bench.getByRole("list", { name: "Changed assignments" })).not.toContainText("UTIL#1");
    await showScheduleView(page, "player");
    const center = page.getByRole("region", { name: "Week" }).getByRole("row").filter({ hasText: "Locked Center" });
    await expect(center.getByRole("button", { name: "Schedule details for Locked Center, UTIL#1, league positions C, Fantasy assigned", exact: true })).toBeVisible();
    if (pass === 0) await page.reload();
    await openPlanDetails(page);
  }
  expect(errors).toEqual([]);
});
test("manual league eligibility must be confirmed and survives a reload", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")]
    .map(player => ({ ...player, eligibilityVerified: undefined }));
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 1, BN: 1 } });
  workspace.roster.push({ playerId: players[1].id, position: "bench" });
  const games = [fixtureGame("alpha", 5, "CAR"), fixtureGame("bravo", 5, "NJD")];
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts: games.map((game, index) => fixtureForecast(players[index], game, index ? 1 : 9)), evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  await expectQualityReadiness(page, false);
  await expect(page.locator("[data-nextjs-dialog], .vite-error-overlay")).toHaveCount(0);
  const reviews = page.getByText("Edit player details", { exact: true });
  for (let index = 0; index < 2; index++) {
    await page.getByLabel(`Manage ${players[index].name}`, { exact: true }).click();
    await reviews.nth(index).click();
    await page.getByRole("checkbox", { name: "Positions match my league" }).nth(index).check();
    if (!index) await expectQualityReadiness(page, false);
  }
  await expectQualityReadiness(page, true);
  await showScheduleView(page, "itinerary");
  await expect(page.getByRole("region", { name: "Week" }).getByRole("table").first()).toContainText("A. Center");
  await page.reload();
  await expectQualityReadiness(page, true);
  const retained = await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!).manualPlayers);
  expect(retained.every((player: PlanningPlayer) => player.eligibilityVerified === true)).toBe(true);
  expect(errors).toEqual([]);
});

test("goalie competition stays unresolved across the worker and evidence view", async ({ page }, testInfo) => {
  const players: PlanningPlayer[] = [7, 8].map(id => ({ ...fixturePlayer(id, `Goalie ${id}`, "CAR"),
    playerClass: "goalie", eligiblePositions: ["G"], availability: id === 7 ? "manager_available" : "unknown" }));
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { G: 1 },
    scoring: { mode: "points", weights: { SAVES_GOALIE: 1 }, categories: [] },
    goalieMinimum: { required: 1, credited: 0, counts: "starts", penalty: "none" } });
  workspace.context.endDate = date(9);
  const games = [fixtureGame("goalie-first", 8, "CAR"), fixtureGame("goalie-second", 9, "CAR")];
  let probability = 0.8;
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts: players.map(member => ({ ...fixtureForecast(member, games[0], 0),
      stats: { SAVES_GOALIE: 20 }, startProbability: probability })), evidence: {} } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  await expectQualityReadiness(page, false);
  const outcome = page.getByRole("region", { name: "Plan summary" }).locator("article").filter({ hasText: "Projected points" }).locator("strong");
  await expect(outcome).toHaveText("—");
  await page.getByRole("button", { name: "Matchup", exact: true }).click();
  const pairs = page.getByRole("group", { name: "Back-to-back goalie games" });
  const early = page.getByRole("group", { name: "Early goalie window" });
  const late = page.getByRole("group", { name: "Late goalie window" });
  await expect(pairs.getByText(/Starter reports conflict/)).toContainText("projected starts not known");
  await expect(pairs.getByText(/Starter reports conflict/)).toContainText("0 confirmed starts");
  await page.reload();
  await expectMatchupKeptAcrossReload(page);
  await expect(pairs.getByText(/Starter reports conflict/)).toBeVisible();
  probability = 0.4;
  await page.reload();
  await expectMatchupKeptAcrossReload(page);
  await expect(pairs.getByText(/0.4 projected in 1 of 2 games/)).toBeVisible();
  await expect(page.getByText(/Starter reports conflict/)).toHaveCount(0);
  await expect(early).toContainText("Early · Mon–Thu");
  await expect(early).toContainText("0.4 projected in 1 of 1 game");
  await expect(late).toContainText("projected starts not known");
  await openPlanningSetup(page);
  await openSetupTab(page, "League & Scoring");
  await page.getByRole("combobox", { name: "Early week", exact: true }).selectOption("mon_wed");
  await expect(early).toContainText("No remaining scheduled games in this window.");
  await expect(late).toContainText("Late · Thu–Sun");
  await expect(late).toContainText("0.4 projected in 1 of 2 games");
  await expect(late).toContainText("1 goalie with availability not known");
  await openSetupTab(page, "Workspace");
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath("goalie-windows-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Matchup", exact: true }).click();
  await late.scrollIntoViewIfNeeded();
  await expect(late).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("goalie-windows-mobile.png"), fullPage: true });
});

for (const mode of ["assignment-only", "totals-only", "legacy", "unproven-lineage"] as const) {
  test(`${mode} forecasts ${mode === "unproven-lineage" ? "cannot certify readiness" : "preserve their allowed uses"} in the browser`, async ({ page }) => {
    const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")];
    const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 1, BN: 1 } });
    workspace.roster.push({ playerId: players[1].id, position: "bench" });
    const games = [fixtureGame("alpha", 5, "CAR"), fixtureGame("bravo", 5, "NJD")];
    const forecasts = games.map((game, index) => ({ ...fixtureForecast(players[index], game, index ? 9 : 1),
      allowedUses: mode === "legacy" ? undefined : mode === "unproven-lineage"
        ? { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }
        : { assignment: mode === "assignment-only", totals: mode === "totals-only", comparison: false, conditionalTieBreak: false },
      ...(mode === "unproven-lineage" ? { sourceKind: undefined, issuedContext: undefined,
        sourceWatermark: undefined, cutoffAt: undefined, expiresAt: undefined } : {}) }));
    await seedWorkspace(page, workspace);
    await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
      data: { players, games, forecasts, evidence: {} } } }));
    await page.goto("/roster-schedule-optimizer");
    await expectQualityReadiness(page, mode === "assignment-only");
    const outcome = page.getByRole("region", { name: "Plan summary" }).locator("article").filter({ hasText: "Projected points" }).locator("strong");
    await expect(outcome).toHaveText("—");
    if (mode === "assignment-only") await expect(page.getByRole("table", { name: "Lineup by position" }).getByRole("button", { name: "Bravo Center, C, 2026-10-05", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Matchup", exact: true }).click();
    await expect(page.getByText(/Can't test this yet/)).toBeVisible();
    await page.getByText(/Forecast coverage ·/).click();
    await expect(page.getByText(/0\/2 comparison targets/)).toBeVisible();
    if (mode === "totals-only") await expect(page.getByText(/2\/2 totals targets/)).toBeVisible();
    const reason = mode === "unproven-lineage" ? "identity conflict" : "use not approved";
    await expect(page.getByText(new RegExp(`Alpha Center · game alpha · GOALS: ${reason}`))).toBeVisible();
    if (mode === "unproven-lineage") {
      await page.reload();
      await expectQualityReadiness(page, false);
      await expect(outcome).toHaveText("—");
    }
  });
}

test("connected refresh and account save preserve forecast permissions and exclusions", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1180, height: 757 });
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript((key) => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  await page.route("**/rest/v1/**", route => route.fulfill({ json: [] }));
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")];
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 1, BN: 1 } });
  // Pinned inside the seeded week (TJ #171 opens on the current week): the provider evidence is observed at the planning time.
  workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", asOf: "2026-10-05T12:00:00Z" };
  workspace.roster.push({ playerId: players[1].id, position: "bench" });
  const games = [fixtureGame("alpha", 5, "CAR"), fixtureGame("bravo", 5, "NJD")];
  let refreshed = false;
  let switching = false;
  let releaseProvider!: () => void;
  let releaseSave!: () => void;
  let releaseAccess!: () => void;
  const heldProvider = new Promise<void>(resolve => { releaseProvider = resolve; });
  const heldSave = new Promise<void>(resolve => { releaseSave = resolve; });
  const heldAccess = new Promise<void>(resolve => { releaseAccess = resolve; });
  const secondUser = "00000000-0000-4000-8000-000000000002";
  const accountReads: string[] = [];
  const requestUser = (authorization: string | undefined) => authorization
    ? JSON.parse(Buffer.from(authorization.split(".")[1], "base64url").toString()).sub as string : null;
  let saved: import("../lib/rosterScheduleOptimizer/planningTypes").PlanningSnapshot | null = null;
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await page.route("**/api/v1/roster-schedule-optimizer/access", async route => {
    const nextAccount = requestUser(route.request().headers().authorization) === secondUser;
    if (nextAccount) await heldAccess;
    return route.fulfill({ json: { data: { eligible: !nextAccount, capabilities: nextAccount ? [] : ["rso_sync", "rso_account_save"], grantingSources: ["test"], expiresAt: null, reason: null } } });
  });
  await page.route("**/api/v1/roster-schedule-optimizer/workspace**", async route => {
    if (route.request().method() !== "PUT") {
      accountReads.push(requestUser(route.request().headers().authorization) ?? "signed-out");
      return route.fulfill({ json: { data: null } });
    }
    const request = route.request().postDataJSON();
    saved = request.snapshot;
    if (switching) await heldSave;
    return route.fulfill({ json: { data: { ...request, version: 1, updatedAt: new Date().toISOString() } } });
  });
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts: games.map((game, index) => ({ ...fixtureForecast(players[index], game, index ? 9 : 1),
      allowedUses: { assignment: !refreshed, totals: refreshed, comparison: false, conditionalTieBreak: false } })), evidence: {},
      forecastManifest: { version: "planning-forecasts-v1", id: refreshed ? "new" : "old", seasonId: 20262027,
        asOf: workspace.context.asOf, scheduleRevision: "schedule", rosterRevision: "roster", issuedRevisionIds: [RSO_FIXTURE_BRIDGE],
        baselineChecksum: null, requiredOpportunities: 2, forecastedOpportunities: 2, exclusionCounts: { use_not_approved: 2 },
        exclusions: games.map((game, index) => ({ gameId: game.id, playerId: players[index].id, targetKey: "GOALS", reasons: ["use_not_approved"] })) } } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/provider", async route => {
    const late = switching;
    if (late) await heldProvider;
    const allowedUses = { assignment: !refreshed, totals: refreshed, comparison: false, conditionalTieBreak: false };
    return route.fulfill({ json: { success: true, snapshot: { id: refreshed ? "provider-new" : "provider-old",
      context: workspace.context, players: late ? players.map(player => ({ ...player, name: `Late First Account ${player.name}` })) : players, roster: workspace.roster, games,
      forecasts: games.map((game, index) => ({ ...fixtureForecast(players[index], game, index ? 9 : 1), allowedUses })),
      rules: workspace.rules, lockedAssignments: [], realized: {}, opponent: null, evidence: { schedule: { source: "Complete synthetic provider schedule", asOf: workspace.context.asOf, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: refreshed ? "new" : "old", seasonId: 20262027,
        asOf: workspace.context.asOf, scheduleRevision: "schedule", rosterRevision: "roster", issuedRevisionIds: ["fixture"],
        baselineChecksum: null, requiredOpportunities: 2, forecastedOpportunities: 2, exclusionCounts: { use_not_approved: 2 },
        exclusions: games.map((game, index) => ({ gameId: game.id, playerId: players[index].id, targetKey: "GOALS", reasons: ["use_not_approved"] })) } },
      capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: true, limitations: [] } } });
  });
  await page.goto("/roster-schedule-optimizer");
  await openPlanDetails(page);
  await expectQualityReadiness(page, true);
  refreshed = true;
  await openPlanningSetup(page);
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click();
  await expectQualityReadiness(page, false);
  await page.getByRole("button", { name: "Save to account" }).click();
  await expect(page.getByText("Saved to account.")).toBeVisible();
  expect(saved).toMatchObject({ forecastManifest: { id: "new", exclusions: [
    { gameId: "alpha", reasons: ["use_not_approved"] }, { gameId: "bravo", reasons: ["use_not_approved"] }] },
    forecasts: [{ allowedUses: { assignment: false, totals: true, comparison: false } },
      { allowedUses: { assignment: false, totals: true, comparison: false } }] });
  const beforeSwitch = await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!));
  switching = true;
  const providerRequest = page.waitForRequest("**/api/v1/roster-schedule-optimizer/provider");
  await openPlanningSetup(page);
  await openSetupTab(page, "Workspace"); await page.getByRole("button", { name: "Refresh provider" }).click();
  const pendingProviderRequest = await providerRequest;
  const saveRequest = page.waitForRequest(request => request.url().endsWith("/workspace") && request.method() === "PUT");
  await page.getByRole("button", { name: "Save to account" }).click();
  const pendingSaveRequest = await saveRequest;
  const canceledProvider = page.waitForEvent("requestfailed", { predicate: request => request === pendingProviderRequest });
  await page.evaluate(({ key, userId }) => {
    const session = JSON.parse(localStorage.getItem(key)!);
    const payload = JSON.parse(atob(session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    payload.sub = userId;
    session.access_token = `${session.access_token.split(".")[0]}.${btoa(JSON.stringify(payload)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_")}.fixture`;
    session.user = { ...session.user, id: userId, email: "second-rso-fixture@example.test" };
    localStorage.setItem(key, JSON.stringify(session));
    const channel = new BroadcastChannel(key);
    channel.postMessage({ event: "SIGNED_IN", session });
    channel.close();
  }, { key: storageKey, userId: secondUser });
  await expect.poll(() => accountReads.includes(secondUser)).toBe(true);
  // The second account opens its own local slot (empty here), never the first account's retained inputs.
  await openSetupTab(page, "Workspace"); await expect(page.getByRole("button", { name: "Refresh provider" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save to account" })).toHaveCount(0);
  expect((await canceledProvider).failure()?.errorText).toContain("ERR_ABORTED");
  const completedSave = page.waitForResponse(response => response.request() === pendingSaveRequest);
  releaseProvider(); releaseSave();
  await (await completedSave).finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByText("Saved to account.")).toHaveCount(0);
  await expect(page.getByText(/Late First Account/)).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => {
    const value = JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:00000000-0000-4000-8000-000000000001")!);
    return { intent: value.intent, roster: value.roster, lockedAssignments: value.lockedAssignments };
  })).toEqual({ intent: beforeSwitch.intent, roster: beforeSwitch.roster, lockedAssignments: beforeSwitch.lockedAssignments });
  releaseAccess();
  await expect(page.getByText("0 players", { exact: true })).toBeVisible();
  await expect(page.locator("#rso-roster-edit").getByRole("checkbox", { name: `Drop ${players[0].name}`, exact: true })).toHaveCount(0);
  const second = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "null") as PlanningWorkspace | null, workspaceStorageKey(secondUser));
  expect(second?.context.provider ?? "manual").toBe("manual");
  expect({ steps: second?.intent.steps ?? [], roster: second?.roster ?? [], manualPlayers: second?.manualPlayers ?? [] }).toEqual({ steps: [], roster: [], manualPlayers: [] });
  expect(pageErrors).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("rso-switched-account.png") });
  await writeFile(testInfo.outputPath("rso-account-switch-browser.json"), JSON.stringify({ viewport: { width: 1180, height: 757 },
    accountReads, providerCanceled: true, staleSaveHidden: true, staleProviderHidden: true, firstAccountSlotPreserved: true,
    secondAccountStartsEmpty: true, pageErrors, inputs: "Fictional sessions and intercepted provider/workspace/access responses; SDK BroadcastChannel session switch", liveAccountParity: "not verified" }, null, 2));
});
test("conflicting forecasts keep capacity planning and show the affected target", async ({ page }, testInfo) => {
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "NJD")];
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 1, BN: 1 } });
  workspace.roster.push({ playerId: players[1].id, position: "bench" });
  const games = [fixtureGame("alpha", 5, "CAR"), fixtureGame("bravo", 5, "NJD")];
  const forecasts = games.map((game, index) => fixtureForecast(players[index], game, index ? 1 : 9));
  forecasts.push({ ...forecasts[0], revisionId: "conflict", stats: { GOALS: 3 } });
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts, evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  await expectQualityReadiness(page, false);
  await showScheduleView(page, "itinerary");
  await expect(page.getByRole("region", { name: "Week" }).getByRole("table").first()).toContainText(/A\. Center|B\. Center/);
  await page.getByRole("button", { name: "Matchup", exact: true }).click();
  await page.getByText(/Forecast coverage ·/).click();
  await expect(page.getByText(/Alpha Center · game alpha · GOALS: conflicting forecast/)).toBeVisible();
  await expect(page.getByText(/Can't test this yet/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("forecast-conflict.png"), fullPage: true });
});

test("points goalie coverage survives worker reload and benches harmful starts once credited", async ({ page }) => {
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort());
  await setPlanningTime(page, "2026-10-05T12:00:00Z");
  const players = [fixturePlayer(1, "Coverage Goalie", "CAR"), fixturePlayer(2, "Lower Penalty Goalie", "NJD")]
    .map(row => ({ ...row, playerClass: "goalie" as const, eligiblePositions: ["G"] }));
  const games = players.map((row, index) => fixtureGame(String(30 + index), 5, row.teamAbbreviation!));
  const forecasts: GameForecast[] = players.map((row, index) => ({ ...fixtureForecast(row, games[index], 0),
    stats: { GOALS_AGAINST_GOALIE: index ? 0.5 : 1 }, startProbability: index ? 0.25 : 1, confirmedStart: index === 0 }));
  const rules: LeagueRules = { ...fixtureRules, rosterSlots: { G: 1, BN: 1 },
    scoring: { mode: "points", weights: { GOALS_AGAINST_GOALIE: -1 }, categories: [] },
    goalieMinimum: { required: 1, credited: 0, counts: "starts", penalty: "none", periodStart: "2026-10-05", periodEnd: "2026-10-12" } };
  const workspace = fixtureWorkspace(players, rules);
  // Opening moves the plan to the current Mon-Sun week (TJ #171), so the minimum period is that week (end exclusive).
  workspace.context = { ...workspace.context, endDate: "2026-10-05", asOf: "2026-10-05T12:00:00Z" };
  workspace.roster.push({ playerId: players[1].id, position: "bench" });
  workspace.intent.goalieCoverage = "cover";
  workspace.realized = { GOALS_AGAINST_GOALIE: 0 };
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts, evidence: {} } } }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/roster-schedule-optimizer");
  await openPlanDetails(page);
  const itinerary = page.getByRole("region", { name: "Week" });
  const minimum = page.getByRole("button", { name: /^Goalie starts / });
  const expectCoverage = async () => {
    await showScheduleView(page, "position");
    await expect(page.getByRole("table", { name: "Lineup by position" }).getByRole("button", { name: /^Coverage Goalie, G,/ })).toBeVisible();
    await openPlanDetails(page);
    const explanation = page.getByText("Why some players sit", { exact: true }).locator("..");
    if (!await explanation.evaluate(node => (node as HTMLDetailsElement).open)) await explanation.locator("summary").click();
    const bench = explanation.getByRole("article", { name: "Lower Penalty Goalie bench decision" });
    await expect(bench).toContainText("favors reaching your goalie minimum");
    await expect(bench).toContainText("selected -1; with Lower Penalty Goalie -0.5");
    await expect(bench).toContainText("selected 1; with Lower Penalty Goalie 0.25");
    await expect(bench).toContainText("Expected starts or appearances do not establish a satisfied minimum");
    await expect(minimum).toHaveText("Goalie starts 0/1");
  };
  await expectCoverage();
  await page.reload();
  await openPlanDetails(page);
  await expectCoverage();
  await openSetupTab(page, "League & Scoring");
  await page.getByLabel("Played so far", { exact: true }).fill("1");
  await expect(minimum).toHaveText("Goalie starts 1/1");
  await expect(itinerary).toContainText("Starting him would lower your score.");
  await showScheduleView(page, "position");
  await expect(page.getByRole("table", { name: "Lineup by position" }).getByRole("button", { name: /^Coverage Goalie, G,/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

// Since the 2026-12-19 Superstyle pass the workspace view lives in the URL (?view=…), so a reload keeps Matchup open and the
// shared view toggle offers the way back to Candidates. Fails if Matchup is not open, not visible, or cannot be reopened.
async function expectMatchupKeptAcrossReload(page: import("@playwright/test").Page) {
  const matchup = page.getByRole("region", { name: "Matchup" });
  const toggle = page.getByRole("group", { name: "Workspace actions" }).getByRole("button", { name: /^(Matchup|Candidates)$/ });
  await expect(page).toHaveURL(/[?&]view=matchup(&|$)/);
  await expect(matchup).toBeVisible();
  await expect(toggle).toHaveText("Candidates");
  await toggle.click();
  await expect(toggle).toHaveText("Matchup");
  await expect(matchup).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveText("Candidates");
  await expect(matchup).toBeVisible();
}

for (const mode of ["manual", "connected"] as const) {
test(`unapproved retained inputs stay denied across worker reload, account save and borrowed-participation expiry (${mode})`, async ({ page }, testInfo) => {
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort());
  const now = "2026-09-29T00:00:00Z";
  await setPlanningTime(page, now);
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), fixturePlayer(2, "Bravo Center", "CAR")]
    .map((row, index) => ({ ...row, id: String(index + 1), nhlTeamId: 12, rosterRevision: "roster" }));
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 1, BN: 1 } });
  workspace.context = { ...workspace.context, provider: mode === "connected" ? "yahoo" : "manual",
    leagueId: mode === "connected" ? "league" : "manual", teamId: mode === "connected" ? "team" : "manual",
    startDate: mode === "connected" ? "2026-09-28" : "2026-10-08", endDate: "2026-10-08", asOf: now };
  workspace.roster.push({ playerId: players[1].id, position: "bench" });
  const games: PlanningSnapshot["games"] = [{ ...fixtureGame("30", 8, "CAR"), status: "scheduled", scheduleRevision: "schedule" }];
  const allowedUses = { assignment: true, totals: true, comparison: true, conditionalTieBreak: true };
  const forecasts: GameForecast[] = players.map((row, index) => ({ ...fixtureForecast(row, games[0], index ? 1 : 4),
    conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "captured-reads", allowedUses, conditionalStats: { GOALS: index ? 2 : 8 },
    appearanceProbability: 0.5, revisionId: `detail-${row.id}`, cutoffAt: "2026-09-28T00:00:00Z",
    issuedAt: "2026-09-28T01:00:00Z", expiresAt: index ? "2026-10-09T00:00:00Z" : "2026-09-30T00:00:00Z",
    issuedContext: { version: "forge-issued-context-v1", playerId: row.id, gameId: "30", nhlPlayerId: row.nhlId!,
      seasonId: 20262027, teamId: 12, scheduledAt: games[0].startsAt!, scheduleRevision: "schedule",
      rosterRevision: "roster", observedAt: "2026-09-28T00:00:00Z", scheduleSourceUpdatedAt: null,
      scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] } }));
  const retained = JSON.parse(JSON.stringify(resolvePlanningContributions({ id: "retained", context: workspace.context,
    players, games, forecasts, roster: workspace.roster, rules: workspace.rules, lockedAssignments: [],
    realized: {}, opponent: null, evidence: {}, baselineSources: [{ kind: "baseline", sourceId: "alpha-rate",
      policyVersion: "rates-v1", released: true, allowedUses, playerId: 1, nhlPlayerId: 1, seasonId: 20262027,
      teamId: 12, targetKey: "GOALS", unit: "count", basis: "per_appearance", mean: 2, participationIntegrated: false,
      cutoffAt: "2026-09-26T00:00:00Z", issuedAt: "2026-09-27T01:00:00Z", expiresAt: "2026-10-09T00:00:00Z",
      sourceWatermark: "input", scheduleRevision: "schedule", rosterRevision: "roster" }] }))) as PlanningSnapshot;
  expect(retained.forecasts[0].contributions?.GOALS.sourceKind).toBe("blended");
  let responseAsOf = now;
  // Current rates arrive from the server read; embedded saved inputs alone are not a rate catalogue.
  let refreshedRates: PlanningSnapshot["baselineSources"] = [retained.forecasts[0].contributions!.GOALS.inputs!.baseline!];
  let forecastManifest: NonNullable<PlanningSnapshot["forecastManifest"]> = {
    version: "planning-forecasts-v1", id: "policy-14", calendarPolicy: forecastCalendarPolicy(14),
    seasonId: 20262027, asOf: now, scheduleRevision: "schedule", rosterRevision: "roster",
    issuedRevisionIds: forecasts.map(row => row.revisionId), baselineChecksum: "rates",
    requiredOpportunities: 2, forecastedOpportunities: 2, exclusionCounts: {} };
  let saved: { snapshot: PlanningSnapshot; workspace: PlanningWorkspace; version: number; updatedAt: string } | null = null;
  if (mode === "connected") {
    await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
    const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
    await page.addInitScript(key => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
    await page.route("**/rest/v1/**", route => route.fulfill({ json: [] }));
    await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: {
      eligible: true, capabilities: ["rso_sync", "rso_account_save"], grantingSources: ["test"], expiresAt: null, reason: null } } }));
    await page.route("**/api/v1/roster-schedule-optimizer/provider", route => route.fulfill({ json: { success: true,
      snapshot: { ...retained, baselineSources: refreshedRates, forecastManifest,
        id: `retained-${responseAsOf}`, context: { ...retained.context, asOf: responseAsOf } },
      capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: true, limitations: [] } } }));
    await page.route("**/api/v1/roster-schedule-optimizer/workspace**", async route => {
      if (route.request().method() === "PUT") {
        // The route restores packed forecasts before it validates (b7b76eb45); so does this fixture.
        const request = unpackPlanningSnapshots(route.request().postDataJSON());
        expect(snapshotSchema.safeParse(request.snapshot).error?.issues ?? []).toEqual([]);
        saved = { workspace: request.workspace, snapshot: request.snapshot, version: 1, updatedAt: responseAsOf };
        await writeFile(testInfo.outputPath("saved-native-inputs.json"), JSON.stringify(saved, null, 2));
      }
      return route.fulfill({ json: { data: saved } });
    });
  }

  await seedWorkspace(page, workspace, mode === "connected" ? RSO_FIXTURE_PRINCIPAL : null);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games, forecasts: retained.forecasts, baselineSources: refreshedRates, forecastManifest, evidence: {} } } }));
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  // TJ #171: every open moves the plan to the current Mon-Sun week (Sep 28 - Oct 4 here). A manual plan for the seeded
  // future week (Oct 8: far enough ahead for a blended forecast) is picked by hand after each open; that stays available.
  const pickSeededWeek = async () => {
    if (mode === "manual") await pickDatesByHand(page, "2026-10-08", "2026-10-08");
  };
  await page.goto("/roster-schedule-optimizer");
  await pickSeededWeek();
  await openPlanDetails(page);
  const projected = page.getByRole("region", { name: "Plan summary" }).getByRole("article").filter({
    has: page.getByText("Projected points", { exact: true }) });
  await expectQualityReadiness(page, false);
  await expect(projected).toContainText("—");
  // These native revisions have no target approval. Serialized permissions and
  // retained participation cannot authorize numerical use on reload or refresh.
  await expect(page.getByRole("button", { name: "Best projected points", exact: true })).toBeDisabled();
  const expectUnapprovedCapacity = async () => {
    await showScheduleView(page, "position");
    await expect(page.getByRole("table", { name: "Lineup by position" }).getByRole("button", { name: /^Alpha Center, C,/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Best projected points", exact: true })).toBeDisabled();
    await expect(projected).toContainText("—");
  };
  await expectUnapprovedCapacity();
  if (mode === "connected") {
    await page.getByRole("button", { name: "Save to account" }).click();
    await expect(page.getByText("Saved to account.")).toBeVisible();
    expect(saved).toMatchObject({ snapshot: { forecasts: [{ sourceWatermark: "captured-reads",
      contributions: { GOALS: { allowedUses: { assignment: false, totals: false, comparison: false }, inputs: {
        detailed: { sourceWatermark: "captured-reads", issuedAt: "2026-09-28T01:00:00Z" },
        baseline: { sourceId: "alpha-rate", issuedAt: "2026-09-27T01:00:00Z", expiresAt: "2026-10-09T00:00:00Z" },
        participation: { issuedAt: "2026-09-28T01:00:00Z", expiresAt: "2026-09-30T00:00:00Z" } } } } }, {}] } });
    await page.getByRole("button", { name: "View account save" }).click();
    await expect(projected).toContainText("—");
    await expectUnapprovedCapacity();
  }

  await showScheduleView(page, "itinerary");
  await expect(page.getByRole("region", { name: "Week" }).getByRole("table").first()).toContainText("A. Center");
  await page.reload();
  await pickSeededWeek();
  await openPlanDetails(page);
  await expectQualityReadiness(page, false);
  await expect(projected).toContainText("—");
  await expectUnapprovedCapacity();
  await page.getByRole("button", { name: "Matchup", exact: true }).click();
  const sources = page.getByRole("region", { name: "Matchup" }).locator("details").filter({
    has: page.getByText("Selected lineup · estimate sources", { exact: true }) });
  const expectSourceTimes = async (withAssists = false) => {
    if (!await sources.evaluate(node => (node as HTMLDetailsElement).open)) await sources.locator("summary").click();
    const goals = sources.getByRole("article", { name: "Alpha Center game 30 GOALS evidence" });
    await expect(goals.getByText(/^Detailed production input/)).toContainText("issued Sep 28, 1:00 AM UTC");
    await expect(goals.getByText(/^Participation input/)).toContainText("issued Sep 28, 1:00 AM UTC");
    await expect(goals).not.toContainText("Sep 29");
    // The selected evidence kind can change when an input is denied. Any displayed
    // baseline still has its original clock; account transport checks every input.
    if (await goals.getByText(/^Baseline rate input/).count()) {
      await expect(goals.getByText(/^Baseline rate input/)).toContainText("issued Sep 27, 1:00 AM UTC");
      await expect(goals.getByText(/^Baseline rate input/)).toContainText("expires Oct 9");
    }
    if (withAssists) {
      const assists = sources.getByRole("article", { name: "Alpha Center game 30 ASSISTS evidence" });
      await expect(assists.getByText(/^Baseline rate input/)).toContainText("issued Sep 29, 12:00 AM UTC");
      await expect(assists.getByText(/^Baseline rate input/)).toContainText("expires Oct 10");
      await expect(assists.getByText(/^Participation input/)).toContainText("issued Sep 28, 1:00 AM UTC");
      await expect(assists.getByText(/^Detailed production input/)).toHaveCount(0);
    }
  };
  await sources.locator("summary").click();
  await expect(sources).toContainText("Unavailable");
  await expect(sources).toContainText("Alpha Center · game 30 · GOALS");
  await expectSourceTimes();
  const originalRate = retained.forecasts[0].contributions!.GOALS.inputs!.baseline!;
  refreshedRates = [originalRate, ...players.map(row => ({ ...originalRate,
    playerId: Number(row.id), nhlPlayerId: row.nhlId!, sourceId: `assists-${row.id}`, targetKey: "ASSISTS",
    cutoffAt: "2026-09-28T23:00:00Z", issuedAt: "2026-09-29T00:00:00Z", expiresAt: "2026-10-10T00:00:00Z" }))];
  await openSetupTab(page, "League & Scoring");
  await page.getByRole("button", { name: "Add point weight", exact: true }).click();
  await page.getByLabel("Statistic", { exact: true }).nth(1).fill("ASSISTS");
  await page.getByLabel("Statistic", { exact: true }).nth(1).press("Tab");
  await page.reload();
  await pickSeededWeek();
  await openPlanDetails(page);
  await expectQualityReadiness(page, false);
  await expect(projected).toContainText("—");
  await expectMatchupKeptAcrossReload(page);
  await sources.locator("summary").click();
  await expect(sources).toContainText("Alpha Center · game 30 · ASSISTS");
  await expect(sources).toContainText("Unavailable");
  await expectSourceTimes(true);
  if (mode === "connected") {
    await page.getByRole("button", { name: "Save to account" }).click();
    await expect(page.getByText("Saved to account.")).toBeVisible();
    await page.getByRole("button", { name: "View account save" }).click();
    await expect(projected).toContainText("—");
    if (await sources.evaluate(node => (node as HTMLDetailsElement).open)) await sources.locator("summary").click();
    await sources.locator("summary").focus();
    await expect(sources.locator("summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await expectSourceTimes(true);
    await expect(page.getByRole("region", { name: "Matchup" }).getByRole("button", { name: "Add opponent totals" })).toHaveCount(0);
  }
  forecastManifest = { ...forecastManifest, id: "policy-21", calendarPolicy: forecastCalendarPolicy(21) };
  await page.reload();
  await pickSeededWeek();
  await openPlanDetails(page);
  await expect(projected.locator("strong")).toHaveText("—");
  await expectMatchupKeptAcrossReload(page);
  await sources.locator("summary").click();
  await expect(sources).toContainText("Unavailable");
  await expectSourceTimes(true);
  forecastManifest = { ...forecastManifest, id: "news-refresh", acceptedNewsRevision: "opaque-news-receipts",
    issuedRevisionIds: ["detail-2"] };
  await page.reload();
  await pickSeededWeek();
  await openPlanDetails(page);
  await expectQualityReadiness(page, false);
  await expect(projected).toContainText("—");
  if (mode === "connected") {
    await page.getByRole("button", { name: "Save to account" }).click();
    await expect(page.getByText("Saved to account.")).toBeVisible();
    expect(saved).toMatchObject({ snapshot: { forecastManifest: { acceptedNewsRevision: "opaque-news-receipts",
      issuedRevisionIds: ["detail-2"] } } });
  }
  forecastManifest = { ...forecastManifest, id: "post-news", issuedRevisionIds: forecasts.map(row => row.revisionId) };
  responseAsOf = "2026-10-01T00:00:00Z";
  await setPlanningTime(page, responseAsOf);
  await page.reload();
  await pickSeededWeek();
  await openPlanDetails(page);
  await expectQualityReadiness(page, false);
  await expect(projected).toContainText("—");
  await expectMatchupKeptAcrossReload(page);
  await expect(page.getByText(/Can't test this yet/)).toBeVisible();
  await expect(page.locator("[data-nextjs-dialog]")).toHaveCount(0);
  expect(errors).toEqual([]);
});
}
for (const width of [1440, 390]) test(`the roster names the chosen plan's drop, also after a reload, at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const day = (offset: number) => `2026-10-${String(5 + offset).padStart(2, "0")}`, base = continuity.compactWorkspace(2).workspace;
  const rows = [["Weak Holder", "BUF", [3, 4], 2], ["Early Star", "NJD", [0], 6], ["Useful Pickup", "TOR", [1, 2, 5], 3]] as const;
  const players = rows.map(([name, team], index) => ({ ...continuity.fixturePlayer(index + 1, name, team), eligiblePositions: ["C"], availability: index < 2 ? "rostered" as const : "free_agent" as const, canDrop: true, ownership: 5 }));
  const games = rows.flatMap(([, team, on]) => on.map(offset => continuity.fixtureGame(`${team}-${offset}`, day(offset), team)));
  const forecasts = rows.flatMap(([, team, on, value], index) => on.map(offset => continuity.fixtureForecast(players[index], games.find(game => game.id === `${team}-${offset}`)!, value)));
  const workspace: PlanningWorkspace = { ...base, manualPlayers: players, roster: players.slice(0, 2).map(player => ({ playerId: player.id, position: "active" as const })), context: { ...base.context, startDate: day(0), endDate: day(6) },
    intent: { ...base.intent, steps: [], objective: "outcome", protectedPlayerIds: [] },
    rules: { ...base.rules, rosterSlots: { C: 1, BN: 1 }, scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      periods: base.rules.periods.map(period => ({ ...period, start: "2026-10-05T07:00:00Z", end: "2026-10-12T07:00:00Z", remaining: 1, source: "manager" as const })) } };
  workspace.managerRuleOverrides = { ...(workspace.managerRuleOverrides ?? {}), confirmedRuleNotes: [manualLineupConfirmation(workspace)] };
  await setPlanningTime(page, "2026-10-05T12:00:00Z");
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games, forecasts, evidence: {} } } }));
  await continuity.seedWorkspace(page, workspace); await page.goto("/roster-schedule-optimizer");
  const roster = page.getByRole("region", { name: "Roster and setup" }), line = roster.getByText(/^(Selected|Suggested) drop/).locator("xpath=ancestor-or-self::p");
  const openRoster = async () => { if (width < 1101) await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Roster", exact: true }).click(); };
  await page.getByRole("button", { name: "Plan", exact: true }).first().click();
  const plan = page.getByRole("region", { name: "Suggested plan" });
  const picker = plan.getByRole("combobox", { name: "Plan" });
  // Wait for the option itself: the list empties for a moment while the first plan is computed.
  const alternative = picker.locator("option").filter({ hasText: "drop Weak Holder" });
  await expect(alternative).toHaveCount(1);
  await picker.selectOption(await alternative.getAttribute("value"));
  await plan.getByRole("button", { name: "Use this streaming plan" }).click();
  await openRoster();
  await expect(line).toHaveText("Selected drop Weak Holder");
  await page.reload();
  if (await line.isHidden()) await openRoster();
  await expect(line).toHaveText("Selected drop Weak Holder");
  await expect(roster.getByText("DROP", { exact: true })).toHaveCount(1);
});
test("390 px: Matchup stays open across a reload, its tab stays current and on screen, and Roster → Matchup works", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/roster-schedule-optimizer");
  await expect(page.getByRole("region", { name: "Week" })).toBeVisible();
  const views = page.getByRole("navigation", { name: "Workspace views" });
  const matchupTab = views.getByRole("button", { name: "Matchup", exact: true });
  const matchup = page.getByRole("region", { name: "Matchup" });
  await matchupTab.click();
  await expect(matchup).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/[?&]view=matchup(&|$)/);
  await expect(matchup).toBeVisible();
  await expect(matchupTab).toHaveAttribute("aria-current", "page");
  await expect(matchupTab).toBeInViewport({ ratio: 1 });
  await views.getByRole("button", { name: "Roster", exact: true }).click();
  await expect(matchup).toBeHidden();
  await matchupTab.click();
  await expect(matchup).toBeVisible();
  await expect(matchupTab).toHaveAttribute("aria-current", "page");
});
test("candidate feedback views preserve eligibility, availability and planned-add semantics", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort());
  await installPlanningClock(page, { time: new Date("2026-10-05T12:00:00Z") });
  const owned = fixturePlayer(1, "Owned Center", "NJD");
  const low = { ...fixturePlayer(2, "Alpha Unknown", "CAR"), availability: "unknown" as const, eligibilityVerified: false };
  const high = { ...fixturePlayer(3, "Zeta Free Agent", "CAR"), eligiblePositions: ["C", "Util"], availability: "free_agent" as const };
  const missing = { ...fixturePlayer(4, "Delta Defender", "SEA"), eligiblePositions: ["D"], availability: "unknown" as const };
  const members = [owned, low, high, missing];
  const games = [fixtureGame("NJD5", 5, "NJD"), fixtureGame("CAR5", 5, "CAR"), fixtureGame("CAR6", 6, "CAR"), fixtureGame("SEA6", 6, "SEA")];
  const forecasts = games.flatMap(game => members.filter(member => member.id !== missing.id && member.teamAbbreviation === game.teamAbbreviation)
    .map(member => fixtureForecast(member, game, member.id === high.id ? 10 : 2)));
  const rules = { ...fixtureRules, rosterSlots: { C: 1, UTIL: 1, D: 1 }, periods: [] };
  await seedWorkspace(page, fixtureWorkspace(members, rules));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: members, games, forecasts, evidence: {} } } }));
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    (window as any).__feedbackPlanEvidence = [];
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", event => {
          if (event.data.result) (window as any).__feedbackPlanEvidence.push({ activeGames: event.data.result.selected.activeGames,
            limitations: event.data.result.selected.limitations, intentRevision: event.data.result.intentRevision });
        });
      }
    };
  });
  await page.goto("/roster-schedule-optimizer");
  const browser = page.getByRole("region", { name: "Candidate browser" });
  const filters = page.getByRole("tabpanel", { name: "Filters" });
  await openSetupTab(page, "Filters");
  await filters.getByRole("button", { name: "By Team", exact: true }).click();
  await expect(browser.getByText("CAR · 2 players", { exact: true })).toBeVisible();
  await expect(page.getByText("Selected moves are a plan. Confirm roster changes with your provider.")).toHaveCount(0);
  await openPlanDetails(page);
  const adds = page.getByLabel("Planned adds", { exact: true });
  await expect(adds).toContainText("Planned adds: 0");
  await expect(adds).toContainText("Adds left unknown");
  await browser.getByText("CAR · 2 players", { exact: true }).click();
  await expect(browser.getByText("CAR · C/Util", { exact: true })).toBeVisible();
  await expect(browser.locator("button").filter({ hasText: /^(Zeta Free Agent|Alpha Unknown)/ }).first()).toContainText("Zeta Free Agent");
  // An unknown allowance still ranks (fdd393195), but the swap can't be used until the league's adds are set.
  expect(forecasts.filter(row => row.playerId === high.id).reduce((sum, row) => sum + row.stats.GOALS!, 0)).toBe(20);
  await expect(browser.getByRole("button", { name: /^Choose this move: Zeta Free Agent/ })).toBeDisabled();
  await openDisclosure(page, /^Why some players aren't ranked$/);
  await expect(browser.getByRole("list", { name: "Why some players aren't ranked" })).toContainText("Your league's add rules (timing or moves left) aren't set yet.");
  await browser.getByRole("button", { name: /^Zeta Free Agent/ }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("rso-feedback-by-team.png"), fullPage: true });
  await openSetupTab(page, "Filters");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  await expect(browser.getByRole("button", { name: /^Zeta Free Agent/ })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("rso-feedback-all-players.png"), fullPage: true });
  await filters.getByRole("combobox", { name: "Position", exact: true }).selectOption("UTIL");
  await expect(browser.getByRole("button", { name: /^Alpha Unknown/ })).toHaveCount(0);
  await filters.getByRole("combobox", { name: "Position", exact: true }).selectOption("");
  await filters.getByRole("combobox", { name: "Team", exact: true }).selectOption("SEA");
  await expect(browser.getByText("Net Pts", { exact: true })).toHaveCount(0);
  await expect(browser.getByRole("list", { name: "Why some players aren't ranked" })).toContainText("Your league's add rules (timing or moves left) aren't set yet.");
  await expect(browser.getByRole("button", { name: "Select add", exact: true })).toHaveCount(0);
  await filters.getByRole("combobox", { name: "Team", exact: true }).selectOption("CAR");
  await page.getByRole("searchbox", { name: "Find candidate" }).fill("Alpha");
  await expect(browser.getByRole("button", { name: "Select add", exact: true })).toHaveCount(0);
  await browser.getByRole("button", { name: /^Alpha Unknown/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Candidates and detail" }).getByText("Alpha Unknown", { exact: true }).first()).toBeVisible();
  // Mark available lives in the card's ⋯ menu (TJ 2026-12-06).
  await browser.getByLabel("More actions for Alpha Unknown").click();
  await browser.getByRole("button", { name: "Mark available", exact: true }).click();
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!) as PlanningWorkspace);
  // Local persistence is asynchronous; wait for the marked availability before reading the rest.
  await expect.poll(async () => (await stored()).manualPlayers.find(member => member.id === low.id)?.availability).toBe("manager_available");
  expect((await stored()).manualPlayers.find(member => member.id === low.id)).toMatchObject({ availability: "manager_available", eligibilityVerified: false });
  await browser.getByRole("button", { name: "Select add", exact: true }).click();
  await expect.poll(async () => (await stored()).intent.steps.length).toBe(1);
  const selectedIntent = (await stored()).intent;
  const detail = page.getByRole("region", { name: "Candidates and detail" });
  await detail.getByText("Edit player details", { exact: true }).click();
  await expect(detail.getByRole("checkbox", { name: "Positions match my league" })).not.toBeChecked();
  await detail.getByLabel("Eligible positions", { exact: true }).fill("C, LW");
  await detail.getByLabel("Eligible positions", { exact: true }).blur();
  await expect.poll(async () => (await stored()).manualPlayers.find(member => member.id === low.id)).toMatchObject({ eligiblePositions: ["C", "LW"], eligibilityVerified: true });
  expect((await stored()).intent).toEqual(selectedIntent);
  await expect(adds).toContainText("Planned adds: 1");
  await expect(adds).toContainText("Adds left unknown");
  const activeGames = page.getByRole("region", { name: "Plan summary" }).locator("article").filter({ has: page.getByText("Active games", { exact: true }) }).locator("strong");
  // A saved proposed add does not join the evaluated roster without a covering acquisition period.
  await expect.poll(async () => (await activeGames.innerText()).split(" / ")[0]).toBe("1");
  await expect.poll(() => page.evaluate(() => (window as any).__feedbackPlanEvidence.some((row: any) =>
    row.activeGames === 1 && row.limitations.some((text: string) => text.includes("No acquisition period covers"))))).toBe(true);
  await writeFile(testInfo.outputPath("candidate-feedback-evidence.json"), JSON.stringify({
    sourceGrossPoints: 20, selectedIntent, worker: await page.evaluate(() => (window as any).__feedbackPlanEvidence),
  }, null, 2));
  await page.screenshot({ path: testInfo.outputPath("rso-feedback-desktop.png"), fullPage: true });
  await page.reload();
  await openSetupTab(page, "Filters");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  await page.getByRole("searchbox", { name: "Find candidate" }).fill("Alpha");
  await browser.getByRole("button", { name: /^Alpha Unknown/ }).click();
  await detail.getByText("Edit player details", { exact: true }).click();
  await expect(detail.getByLabel("Eligible positions", { exact: true })).toHaveValue("C, LW");
  await expect(detail.getByRole("checkbox", { name: "Positions match my league" })).toBeChecked();
  expect((await stored()).intent).toEqual(selectedIntent);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Candidates", exact: true }).click();
  // Since the restyle (12bf4fde2) phone search sits in the Filters dropdown of the panel head, outside the list region.
  await openSetupTab(page, "Filters");
  await expect(page.getByRole("searchbox", { name: "Find candidate" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("rso-feedback-mobile.png"), fullPage: true });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!));
  expect(saved.manualPlayers.find((member: PlanningPlayer) => member.id === high.id).eligiblePositions).toEqual(["C", "Util"]);
  expect(saved.manualPlayers.find((member: PlanningPlayer) => member.id === missing.id).availability).toBe("unknown");
});

test("keeps the full forecast pool through searching and replanning until reload", async ({ page }) => {
  await page.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.fallback() : route.abort());
  await page.route("**/api/**", route => route.fulfill({ status: 503, json: { error: "Offline fixture" } }));
  await setPlanningTime(page, "2026-10-05T12:00:00Z");
  const owned = fixturePlayer(1, "Roster center", "MIN");
  const pool = Array.from({ length: 60 }, (_, index) => ({ ...fixturePlayer(index + 2, `Free agent ${index}`, "MIN"), eligibilityVerified: false }));
  const game = fixtureGame("oct5", 5, "MIN");
  const members = [owned, ...pool];
  await seedWorkspace(page, fixtureWorkspace([owned]));
  let reads = 0;
  await routeCurrentPlanning(page, route => {
    reads++;
    const forecasts = members.map((player, index) => fixtureForecast(player, game, index === 0 ? 1 : index - 1));
    return route.fulfill({ json: { success: true, data: { players: members, games: [game], forecasts, evidence: {} } } });
  });
  await page.goto("/roster-schedule-optimizer");
  const browser = page.getByRole("region", { name: "Candidate browser" });
  await openSetupTab(page, "Filters");
  const search = page.getByRole("searchbox", { name: "Find candidate" });
  await search.fill("Free agent 59");
  const score = browser.getByLabel("Projected fantasy points for the range");
  await expect(score).toContainText("59.0");
  await openPlanningSetup(page);
  await openSetupTab(page, "League & Scoring"); await page.getByRole("combobox", { name: "Plan for the minimum", exact: true }).selectOption("cover");
  await expect(browser).toHaveAttribute("aria-busy", "false");
  await expect(score).toContainText("59.0");
  await openSetupTab(page, "Filters");
  await search.fill("Free agent 0");
  await expect(score).toContainText("0.0");
  expect(reads).toBe(1);
  await page.reload();
  await openSetupTab(page, "Filters");
  await search.fill("Free agent 59");
  await expect(score).toContainText("59.0");
  expect(reads).toBe(2);
});

test("projected candidate fit values usable points above schedule quantity", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort());
  await installPlanningClock(page, { time: new Date("2026-10-05T12:00:00Z") });
  // Automatic drops need a known, fresh ownership below the 50% cutoff (c868bdee3; retention.ts dropEligible).
  const owned = { ...fixturePlayer(1, "Owned Center", "NJD"), ownership: 5 };
  const low = fixturePlayer(2, "Four Low Value Games", "CAR");
  const high = fixturePlayer(3, "Three High Value Games", "SEA");
  const members = [owned, low, high];
  const games = [fixtureGame("NJD5", 5, "NJD"), fixtureGame("NJD6", 6, "NJD"),
    ...[5, 6, 7, 8].map(day => fixtureGame(`CAR${day}`, day, "CAR")), ...[5, 6, 7].map(day => fixtureGame(`SEA${day}`, day, "SEA"))];
  const forecasts = games.flatMap(game => members.filter(member => member.teamAbbreviation === game.teamAbbreviation)
    .map(member => fixtureForecast(member, game, member.id === high.id ? 10 : member.id === low.id ? 1 : 2)));
  const workspace = fixtureWorkspace(members);
  workspace.context.endDate = date(8);
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: members, games, forecasts, evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  const browser = page.getByRole("region", { name: "Candidate browser" });
  await openSetupTab(page, "Filters");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  const order = browser.locator("button").filter({ hasText: /^(Four Low Value Games|Three High Value Games)/ });
  await expect(order.first()).toContainText("Three High Value Games");
  await expect(browser.locator('[data-rso-candidate-id="fhfh:3"]').getByText("Net Pts", { exact: true }).locator("..").locator("strong")).toHaveText("+26");
  await expect(browser.locator('[data-rso-candidate-id="fhfh:2"]').getByText("Net AGP", { exact: true }).locator("..").locator("strong")).toHaveText("+2");
  await order.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("rso-projected-fit.png"), fullPage: true });
  await browser.getByRole("button", { name: "By more starts", exact: true }).click();
  await expect(order.first()).toContainText("Four Low Value Games");
  await expect(browser.getByRole("button", { name: "By more starts", exact: true })).toHaveAttribute("aria-pressed", "true");
  await order.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("rso-schedule-first.png"), fullPage: true });
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: members, games, forecasts: forecasts.filter(row => row.playerId !== owned.id), evidence: {} } } }));
  await page.reload();
  await openSetupTab(page, "Filters");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  // The only possible drop now has no projection: an unknown value is never an automatic drop (2ed7f404a, decisions 3
  // and 47), so no swap ranks and the roster says why.
  await expect(page.getByRole("status").filter({ hasText: "No drop suggested" })).toContainText("No projection yet: Owned Center.");
  await expect(browser.getByText("Net Pts", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
  await expect(page.locator("[data-nextjs-dialog]")).toHaveCount(0);
});

test("planning worker measures the full typical workload and cancels superseded edits", async ({ page }, testInfo) => {
  await setPlanningTime(page, new Date("2026-10-05T12:00:00Z"));
  await page.addInitScript(() => {
    const receipt = (window as any).__planningPerformance = { workers: [] as any[], edits: [] as any[], holdRevision: null as number | null, held: false, ticks: 0, maxGapMs: 0 };
    let previous = performance.now();
    setInterval(() => { const now = performance.now(); receipt.ticks++; receipt.maxGapMs = Math.max(receipt.maxGapMs, now - previous); previous = now; }, 10);
    const NativeWorker = window.Worker, heldEvents: MessageEvent[] = [];
    window.Worker = class extends NativeWorker {
      record: any;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.record = { index: receipt.workers.length, url: String(url), jobs: [] as any[] };
        receipt.workers.push(this.record);
        this.addEventListener("message", event => {
          if (!event.data.result) return;
          const job = this.record.jobs.find((row: any) => row.requestId === event.data.requestId);
          if (!job) return;
          job.finishedAt = performance.now();
          job.activeGames = event.data.result.selected.activeGames;
          job.dates = [...new Set(event.data.result.selected.assignments.map((row: any) => row.date))];
          job.search = event.data.result.search;
        });
      }
      set onmessage(handler: Worker["onmessage"]) {
        super.onmessage = event => {
          const job = this.record.jobs.find((row: any) => row.requestId === event.data.requestId);
          if (receipt.holdRevision !== null && job?.revision === receipt.holdRevision) {
            // Everything the held job says waits: each answer, and that it was cancelled between two of them.
            receipt.held = true; heldEvents.push(event);
            (window as any).__releasePlanning = () => { receipt.holdRevision = null; for (const waiting of heldEvents.splice(0)) handler?.call(this, waiting); };
          } else handler?.call(this, event);
        };
      }
      postMessage(message: any, options?: Transferable[] | StructuredSerializeOptions) {
        if (message.cancelId !== undefined) {
          const job = this.record.jobs.find((row: any) => row.requestId === message.cancelId);
          if (job) job.cancelledAt = performance.now();
        } else this.record.jobs.push({ requestId: message.requestId, revision: message.intent?.revision,
          postedAt: performance.now(), roster: message.snapshot?.roster?.length, context: message.snapshot?.context });
        if (Array.isArray(options)) super.postMessage(message, options); else super.postMessage(message, options);
      }
      terminate() { this.record.terminatedAt = performance.now(); super.terminate(); }
    };
  });
  const teams = Array.from({ length: 10 }, (_, index) => `T${index}`);
  const members = Array.from({ length: 325 }, (_, index) => ({ ...fixturePlayer(index + 1, `Workload Player ${index}`, teams[index % 10]),
    availability: index < 25 ? "rostered" as const : "manager_available" as const }));
  const workspace = fixtureWorkspace(members, { ...fixtureRules, rosterSlots: { C: 10, BN: 15 } });
  workspace.context = { ...workspace.context, endDate: "2026-10-11", asOf: "2026-10-04T00:00:00Z" };
  workspace.roster = members.slice(0, 25).map(member => ({ playerId: member.id, position: "bench" }));
  const dates = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2026, 9, 5 + index)).toISOString().slice(0, 10));
  const games = dates.flatMap(date => teams.map(team => ({ ...fixtureGame(`${team}:${date}`, 5, team), date, startsAt: `${date}T20:00:00Z` })));
  const forecasts = members.flatMap(member => games.filter(game => game.teamAbbreviation === member.teamAbbreviation).map(game => {
    const forecast = fixtureForecast(member, game, member.availability === "rostered" ? 1 : 5);
    return { ...forecast, cutoffAt: workspace.context.asOf, issuedAt: workspace.context.asOf, issuedContext: { ...forecast.issuedContext!, observedAt: workspace.context.asOf } };
  }));
  await seedWorkspace(page, workspace);
  let reads = 0;
  await routeCurrentPlanning(page, route => {
    reads++;
    return route.fulfill({ json: { success: true, data: { players: members, games, forecasts, evidence: {} } } });
  });
  await page.goto("/roster-schedule-optimizer");
  await openPlanningSetup(page);
  await openSetupTab(page, "League & Scoring"); const goalieChoice = page.getByRole("combobox", { name: "Plan for the minimum", exact: true });
  await goalieChoice.evaluate(element => element.addEventListener("change", () => (window as any).__planningPerformance.edits.push({ at: performance.now(), value: (element as HTMLSelectElement).value })));
  const planner = (revision: number) => page.evaluate(revision => (window as any).__planningPerformance.workers
    .flatMap((worker: any) => worker.jobs).find((row: any) => row.roster === 25 && row.context.endDate === "2026-10-11" && row.revision === revision), revision);
  await expect.poll(() => planner(1)).toMatchObject({ activeGames: 70, dates });
  await page.evaluate(() => { (window as any).__planningPerformance.holdRevision = 2; });
  await goalieChoice.selectOption("cover");
  await expect.poll(() => planner(2)).toMatchObject({ roster: 25 });
  await goalieChoice.selectOption("accept_risk");
  await goalieChoice.selectOption("cover");
  await expect.poll(() => page.evaluate(() => (window as any).__planningPerformance.held)).toBe(true);
  expect(await planner(3)).toBeUndefined();
  expect(await planner(4)).toBeUndefined();
  await page.evaluate(() => (window as any).__releasePlanning());
  await expect.poll(() => planner(4)).toMatchObject({ activeGames: 70, dates });
  const receipt = await page.evaluate(() => (window as any).__planningPerformance);
  const [busyWorker] = receipt.workers.filter((worker: any) => worker.jobs.some((job: any) => job.roster === 25));
  const initial = await planner(1), superseded = await planner(2), finished = await planner(4);
  expect(superseded.cancelledAt).toBeGreaterThanOrEqual(receipt.edits[1].at);
  expect(busyWorker.jobs.map((job: any) => job.revision)).toEqual([1, 2, 4]);
  expect(busyWorker.terminatedAt).toBeUndefined();
  expect(reads).toBe(1);
  await writeFile(testInfo.outputPath("planning-performance.json"), JSON.stringify({ profile: { roster: 25, candidates: 300, days: 7, games: 70, forecasts: forecasts.length, positions: "C only", input: "fictional complete forecasts, default worker search quotas" },
    fullPlanMs: initial.finishedAt - initial.postedAt, latestPlanMs: finished.finishedAt - finished.postedAt,
    supersededJobCancelledMs: superseded.cancelledAt - receipt.edits[1].at, supersededQueuedRevision: 3,
    sourceReads: reads, dates: finished.dates, activeGames: finished.activeGames, search: finished.search,
    mainThread: { ticks: receipt.ticks, maxGapMs: receipt.maxGapMs }, scope: "Native headless planning worker and scoped read reuse, development observation without a latency guarantee" }, null, 2));
});

test("candidate worker ranks the complete population without blocking filters and retains zero AGP", async ({ page }, testInfo) => {
  await setPlanningTime(page, "2026-10-05T12:00:00Z");
  await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
    ? route.fallback() : route.abort());
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    (window as any).__candidatePerformance = [];
    window.Worker = class extends NativeWorker {
      postMessage(message: any, options?: any) {
        if (message.cancelId !== undefined) { super.postMessage(message, options); return; }
        const started = performance.now();
        let ticks = 0, previous = started, maxGapMs = 0;
        const timer = window.setInterval(() => { const now = performance.now(); maxGapMs = Math.max(maxGapMs, now - previous); previous = now; ticks++; }, 20);
        const finish = (event: MessageEvent) => {
          // Best Fit comes with the job's last answer; earlier ones are partial.
          if (event.data.requestId !== message.requestId || event.data.partial) return;
          window.clearInterval(timer);
          this.removeEventListener("message", finish);
          if (event.data.metrics) (window as any).__candidatePerformance.push({ elapsedMs: performance.now() - started, ticks, maxGapMs, search: event.data.metrics.search,
            evaluated: event.data.metrics.activePoints.filter((row: any[]) => row[1] !== null).length });
        };
        this.addEventListener("message", finish);
        super.postMessage(message, options);
      }
    };
  });
  const owned = { ...fixturePlayer(1, "Owned Center", "NJD"), ownership: 5 };
  const candidates = Array.from({ length: 999 }, (_, index) => fixturePlayer(index + 2, index === 998 ? "Last Candidate Best Quality" : `Candidate ${index}`, "CAR"));
  const members = [owned, ...candidates];
  const games = [5, 6].flatMap(day => [fixtureGame(`NJD${day}`, day, "NJD"), fixtureGame(`CAR${day}`, day, "CAR")]);
  const forecasts = games.flatMap(game => members.filter(member => member.teamAbbreviation === game.teamAbbreviation)
    .map(member => fixtureForecast(member, game, member.id === candidates[998].id ? 10 : 2)));
  const workspace = fixtureWorkspace(members);
  workspace.context.endDate = date(6);
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: members, games, forecasts, evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  const browser = page.getByRole("region", { name: "Candidate browser" });
  await openSetupTab(page, "Filters");
  await page.getByRole("button", { name: "All players", exact: true }).click();
  const best = browser.getByRole("button", { name: /^Last Candidate Best Quality,/ });
  await expect(best).toBeVisible();
  await expect(browser.locator('[data-rso-candidate-id="fhfh:1000"]').getByText("Net AGP", { exact: true }).locator("..").locator("strong")).toHaveText("0");
  await expect(browser.locator('[data-rso-candidate-id="fhfh:1000"]').getByText("Net Pts", { exact: true }).locator("..").locator("strong")).toHaveText("+16");
  await expect(browser.locator("[data-rso-candidate-id]").first()).toHaveAttribute("data-rso-candidate-id", "fhfh:1000");
  await page.getByRole("searchbox", { name: "Find candidate" }).fill("Candidate 42");
  await expect(best).toHaveCount(0);
  await expect(browser.getByRole("button", { name: /Candidate 42/ }).first()).toBeVisible();
  const metrics = await page.evaluate(() => (window as any).__candidatePerformance);
  await writeFile(testInfo.outputPath("candidate-performance.json"), JSON.stringify(metrics, null, 2));
  // Released bounded search admits the full population, then scores a capped shortlist.
  const completePopulation = metrics.find((row: any) => row.search?.eligibleCandidates === 999);
  expect(completePopulation).toBeDefined();
  expect(completePopulation.search.candidates).toBeLessThanOrEqual(40);
  expect(completePopulation.search.evaluated).toBeLessThanOrEqual(160);
  expect(completePopulation.search.complete).toBe(false);
  expect(completePopulation.ticks).toBeGreaterThan(0);
  expect(completePopulation.maxGapMs).toBeLessThan(500);
  await page.getByRole("searchbox", { name: "Find candidate" }).fill("");
  await page.screenshot({ path: testInfo.outputPath("rso-worker-zero-agp.png"), fullPage: true });
});

test("Audit1 native candidate Worker finds complete swaps before any plan is selected", async ({ page }, testInfo) => {
  await page.route("**/api/**", route => route.request().url().includes("/roster-schedule-optimizer/")
    ? route.fallback() : route.fulfill({ json: {} }));
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    (window as any).__auditCandidateResults = [];
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", event => {
          if (event.data.metrics) (window as any).__auditCandidateResults.push(event.data.metrics);
        });
      }
    };
  });
  // Known, fresh, low ownership for every owned player, so contribution alone picks the drop (c868bdee3; retention.ts dropEligible).
  const owned = [fixturePlayer(1, "Owned Strong", "NJD"), fixturePlayer(2, "Owned Second", "NJD"), fixturePlayer(3, "Owned Weak", "NJD")]
    .map(row => ({ ...row, ownership: 5 }));
  const candidates = Array.from({ length: 41 }, (_, index) => fixturePlayer(100 + index,
    index === 40 ? "Strongest Last Candidate" : `Audit Candidate ${index}`, "NJD"));
  const players = [...owned, ...candidates], game = fixtureGame("audit-native-game", 5, "NJD");
  const forecasts = players.map((member, index) => fixtureForecast(member, game,
    [100, 90, 1][index] ?? (index === 43 ? 1000 : 10)));
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 3, BN: 0 } });
  workspace.roster = owned.map(member => ({ playerId: member.id, position: "active" }));
  workspace.context.endDate = date(5);
  // Pinned inside the seeded week (TJ #171 opens on the current week): the schedule evidence is observed at the planning time.
  workspace.context.asOf = "2026-10-05T12:00:00Z";
  workspace.intent.steps = [];
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players, games: [game], forecasts, evidence: { schedule: { source: "complete synthetic Audit1 universe",
      asOf: workspace.context.asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } } } }));
  await page.goto("/roster-schedule-optimizer");
  await expect.poll(() => page.evaluate(() => (window as any).__auditCandidateResults.length)).toBeGreaterThan(0);
  const metrics = await page.evaluate(() => (window as any).__auditCandidateResults.at(-1));
  expect(metrics.baseline.projectedPoints).toBe(191);
  expect(metrics.search).toMatchObject({ candidates: 40, eligibleCandidates: 41, complete: false });
  expect(metrics.search.evaluated).toBeLessThanOrEqual(160);
  const strongest = metrics.candidates.find((candidate: any) => candidate.playerId === "fhfh:140");
  expect(strongest.plans.some((plan: any) => plan.netPoints === 999 && plan.steps[0].dropPlayerId === "fhfh:3")).toBe(true);
  const card = page.locator('[data-rso-candidate-id="fhfh:140"]');
  await expect(card.getByText("Net Pts", { exact: true }).locator("..").locator("strong")).toHaveText("+999");
  await expect(card).toContainText("Owned Weak");
  await expect(card.getByRole("button", { name: /^Choose this move: Strongest Last Candidate in, Owned Weak out$/ })).toBeDisabled();
  await openSetupTab(page, "League & Scoring");
  await page.locator("#rso-rule-settings").getByRole("button", { name: "Confirm manual lineup settings", exact: true }).click();
  await openSetupTab(page, "League & Scoring");
  await expect(card.getByRole("button", { name: /^Choose this move: Strongest Last Candidate in, Owned Weak out$/ })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!).intent.steps)).toEqual([]);
  await page.reload();
  const useSwap = card.getByRole("button", { name: /^Choose this move: Strongest Last Candidate in, Owned Weak out$/ });
  await expect(useSwap).toBeEnabled();
  await expect(page.getByRole("button", { name: "Confirm manual lineup settings", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!).intent.steps)).toEqual([]);
  await useSwap.click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!).intent.steps)).toMatchObject([{ type: "add", playerId: "fhfh:140", dropPlayerId: "fhfh:3" }]);
  await writeFile(testInfo.outputPath("audit1-native-worker.json"), JSON.stringify({
    scope: "Native browser Worker and served local UI; intercepted synthetic inputs, not genuine feed acceptance", metrics,
  }, null, 2));
});

function compactWorkspace(count: number) {
  const positions = ["C", "C", "LW", "LW", "RW", "RW", "D", "D", "D", "D", "C", "LW", "G", "G"];
  const players = Array.from({ length: count === 19 ? 20 : count }, (_, index) => ({ ...fixturePlayer(index + 1, `Compact Surname${index + 1}`, "CAR"),
    eligiblePositions: index === 0 ? ["C", "LW"] : [positions[index] ?? "C"], playerClass: positions[index] === "G" ? "goalie" as const : "skater" as const,
    reserveEligibility: ["IR", "IR+"] as Array<"IR" | "IR+"> }));
  const workspace = fixtureWorkspace(players, { ...fixtureRules, rosterSlots: { C: 2, LW: 2, RW: 2, D: count === 19 ? 3 : 4, UTIL: 2, G: 2, BN: count >= 25 ? count - 16 : 6, IR: 1, "IR+": 1 } });
  workspace.context.endDate = "2026-10-11";
  workspace.roster = players.filter((_, index) => count !== 19 || index !== 9).map(player => { const index = players.indexOf(player); return { playerId: player.id,
    position: count >= 25 && index >= count - 2 ? index === count - 2 ? "IR" : "IR+" : index < 14 ? "active" : "bench" }; });
  workspace.intent.protectedPlayerIds = [players[0].id];
  workspace.lockedAssignments = [{ date: "2026-10-07", playerId: players[0].id, slotId: "C#1" }, ...workspace.roster.filter(row => row.position === "bench").map(row => ({ date: "2026-10-07", playerId: row.playerId, slotId: null }))];
  const games = Array.from({ length: 7 }, (_, index) => ({ ...fixtureGame(`compact-${index}`, 5, "CAR"), date: `2026-10-${String(index + 5).padStart(2, "0")}`, startsAt: `2026-10-${String(index + 5).padStart(2, "0")}T23:00:00Z` }));
  return { workspace, players, games };
}
async function openCompactControls(page: import("@playwright/test").Page) {
  await showScheduleView(page, "player");
  await openDisclosure(page, /^Date controls$/);
  await openDisclosure(page, /^Day capacity/);
}
/** TJ #171 opens on the current week; any other range stays available by hand (Workspace › Custom dates). */
async function pickDatesByHand(page: import("@playwright/test").Page, from: string, through: string) {
  await openSetupTab(page, "Workspace");
  const custom = page.getByRole("button", { name: "Custom dates", exact: true });
  if (await custom.getAttribute("aria-expanded") !== "true") await custom.click();
  await page.getByLabel("Through", { exact: true }).fill(through);
  await page.getByLabel("From", { exact: true }).fill(from);
  await expect(page.getByLabel("From", { exact: true })).toHaveValue(from);
  await expect(page.getByLabel("Through", { exact: true })).toHaveValue(through);
}
/** Where a signed-out workspace is stored under its own dates (the current-workspace pointer is separate). */
const savedDraftKey = (context: PlanningWorkspace["context"]) => `${workspaceStorageKey()}:context:${encodeURIComponent(workspaceContextKey(context))}`;
const anonymousWorkspace = (page: import("@playwright/test").Page) => page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"));
const storedDraft = (page: import("@playwright/test").Page, key: string) => page.evaluate(key => localStorage.getItem(key), key);
async function seedSavedDraft(page: import("@playwright/test").Page, workspace: PlanningWorkspace) {
  await page.addInitScript(({ key, value }) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, { key: savedDraftKey(workspace.context), value: JSON.stringify(workspace) });
}
async function installCompactFixture(page: import("@playwright/test").Page, count: number, customize?: (fixture: ReturnType<typeof compactWorkspace>) => void) {
  const fixture = compactWorkspace(count);
  customize?.(fixture);
  await setPlanningTime(page, new Date("2026-10-07T12:00:00Z"));
  await seedWorkspace(page, fixture.workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: fixture.players, games: fixture.games, forecasts: [], evidence: {
    schedule: { source: "fictional compact fixture", asOf: "2026-10-07T12:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] },
  } } } }));
  await page.goto("/roster-schedule-optimizer");
  await openCompactControls(page);

  await expect(page.getByRole("slider", { name: "Selected planning day" })).toHaveAttribute("aria-valuetext", "Wed, Oct 7");
  await expect(page.getByText("Range totals", { exact: true })).toBeVisible();
  return fixture;
}
const alignmentObservations = new WeakMap<import("@playwright/test").Page, unknown[]>();
async function expectDaySliderAligned(page: import("@playwright/test").Page) {
  // The thumb re-syncs on the scroll event after a programmatic scroll; retry until layout settles.
  let delta = Infinity;
  await expect.poll(async () => (delta = await measureDaySliderAlignment(page))).toBeLessThanOrEqual(1);
  expect(delta).toBeLessThanOrEqual(1);
}
async function measureDaySliderAlignment(page: import("@playwright/test").Page) {
  const slider = page.getByRole("slider", { name: "Selected planning day" });
  const thumbCenter = await slider.evaluate(node => {
    const input = node as HTMLInputElement, box = input.getBoundingClientRect();
    const min = Number(input.min), max = Number(input.max);
    return box.left + 8 + (box.width - 16) * (max === min ? 0 : (Number(input.value) - min) / (max - min));
  });
  const date = await slider.getAttribute("aria-valuetext");
  const headerCenter = await page.getByRole("button", { name: `Select ${date}`, exact: true }).evaluate(node => {
    const box = node.closest("th")!.getBoundingClientRect(); return box.left + box.width / 2;
  });
  {
    const geometry = await page.evaluate(() => Object.fromEntries(["scheduleLegend", "dayControls", "compactScroll", "compactTable"].map(name => {
      const node = document.querySelector(`[class*="${name}"]`) as HTMLElement | null;
      return [name, node ? { rect: node.getBoundingClientRect().toJSON(), padding: getComputedStyle(node).padding, width: getComputedStyle(node).width } : null];
    })));
    const selectedHeader = await page.getByRole("button", { name: `Select ${date}`, exact: true }).evaluate(node => node.closest("th")!.getBoundingClientRect().toJSON());
    const observation = { date, viewport: page.viewportSize(), thumbCenter, headerCenter, delta: Math.abs(thumbCenter - headerCenter), geometry, selectedHeader };
    const observations = [...(alignmentObservations.get(page) ?? []), observation];
    alignmentObservations.set(page, observations);
    await writeFile(test.info().outputPath("slider-alignment-observations.json"), JSON.stringify(observations, null, 2));
    if (observation.delta > 1) await writeFile(test.info().outputPath("slider-alignment-failure.json"), JSON.stringify(observation, null, 2));
  }
  return Math.abs(thumbCenter - headerCenter);
}

async function summaryCellBorders(page: import("@playwright/test").Page) {
  return page.getByRole("region", { name: "Plan summary" }).locator("article").evaluateAll(nodes => nodes.map(node => ({
    width: getComputedStyle(node).borderLeftWidth, style: getComputedStyle(node).borderLeftStyle,
    topLeftRadius: getComputedStyle(node).borderTopLeftRadius, bottomLeftRadius: getComputedStyle(node).borderBottomLeftRadius,
    band: getComputedStyle(node).borderLeftColor, outlineColors: [getComputedStyle(node).borderTopColor, getComputedStyle(node).borderRightColor, getComputedStyle(node).borderBottomColor],
    outlineWidths: [getComputedStyle(node).borderTopWidth, getComputedStyle(node).borderRightWidth, getComputedStyle(node).borderBottomWidth],
    accentWidth: getComputedStyle(node, "::before").width, accentColor: getComputedStyle(node, "::before").backgroundColor,
    accentDisplay: getComputedStyle(node, "::before").display,
    before: getComputedStyle(node, "::before").content, after: getComputedStyle(node, "::after").content,
  })));
}

for (const count of [19, 20, 29]) test(`compact layout accounts for ${count} slots with a maximum of 20 slot rows and internal labels`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCompactFixture(page, count);
  // Planner Setup and the Top 5 rest as title-bar buttons on desktop (TJ #522).
  const setupToggle = page.locator('button[aria-controls="rso-setup-body"]:visible');
  await expect(setupToggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#rso-setup-body")).toBeHidden();
  await expectDaySliderAligned(page);
  const table = page.getByRole("table", { name: "Individual player weekly schedule" });
  await expect(table.locator('tr[data-player-id]')).toHaveCount(count);
  await expect(table.locator('tr[data-compact-row]')).toHaveCount(count);
  await expect(page.getByRole("heading", { name: "My Roster" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Best Fit Available" })).toBeVisible();
  const metrics = await table.evaluate(node => {
    const viewport = node.parentElement!.getBoundingClientRect();
    const bodyTop = Math.max(viewport.top, node.querySelector("thead")!.getBoundingClientRect().bottom);
    const rows = [...node.querySelectorAll('tr[data-compact-row]:not([hidden])')];
    return { visibleRows: rows.filter(row => { const box = row.getBoundingClientRect(); return box.top >= bodyTop && box.bottom <= viewport.bottom; }).length,
      visiblePlayers: rows.filter(row => { const box = row.getBoundingClientRect(); return row.hasAttribute("data-player-id") && box.top >= bodyTop && box.bottom <= viewport.bottom && box.left >= viewport.left && box.right <= viewport.right; }).length,
      rowHeights: rows.map(row => row.getBoundingClientRect().height),
      scrollHeight: node.parentElement!.scrollHeight, clientHeight: node.parentElement!.clientHeight,
      firstRowTop: rows[0]?.getBoundingClientRect().top, lastRowBottom: rows.at(-1)?.getBoundingClientRect().bottom, viewportTop: viewport.top, viewportBottom: viewport.bottom,
      playerIds: rows.map(row => row.getAttribute("data-player-id")).filter(Boolean),
      groups: [...node.querySelectorAll("tbody")].map(group => ({ position: group.getAttribute("data-position"), band: getComputedStyle(group).borderLeftColor,
        width: getComputedStyle(group).borderLeftWidth, style: getComputedStyle(group).borderLeftStyle,
        topLeftRadius: getComputedStyle(group).borderTopLeftRadius, bottomLeftRadius: getComputedStyle(group).borderBottomLeftRadius, rightRadius: getComputedStyle(group).borderTopRightRadius,
        outlineColors: [getComputedStyle(group).borderTopColor, getComputedStyle(group).borderRightColor, getComputedStyle(group).borderBottomColor],
        outlineWidths: [getComputedStyle(group).borderTopWidth, getComputedStyle(group).borderRightWidth, getComputedStyle(group).borderBottomWidth],
        label: group.getAttribute("data-label"), renderedLabel: (() => {
          const label = group.querySelector('[data-position-label] > span');
          const cell = group.querySelector('tr[data-compact-row] th[scope="row"]');
          if (!label || !cell) return null;
          const box = label.getBoundingClientRect(), container = cell.getBoundingClientRect();
          const band = group.getBoundingClientRect();
          const control = group.querySelector('tr[data-bench-heading] button')?.getBoundingClientRect();
          const player = cell.querySelector('button')?.getBoundingClientRect();
          return { text: label.textContent?.trim(), width: box.width, height: box.height, fontSize: getComputedStyle(label).fontSize,
            left: box.left, right: box.right, top: box.top, bottom: box.bottom,
            bandLeft: band.left, bandRight: band.left + parseFloat(getComputedStyle(group).borderLeftWidth), bandTop: band.top, bandBottom: band.bottom,
            color: getComputedStyle(label).color, panelColor: getComputedStyle(node.closest("section")!).backgroundColor,
            cellLeft: container.left, cellRight: container.right, transform: getComputedStyle(label).transform,
            controlRight: control?.right, playerLeft: player?.left };
        })(),
        before: getComputedStyle(group, "::before").content, after: getComputedStyle(group, "::after").content,
        contentInset: Math.min(...[...group.querySelectorAll('th[scope="row"]')].map(cell => cell.getBoundingClientRect().left - group.getBoundingClientRect().left)) })) };
  });
  expect(new Set(metrics.playerIds).size).toBe(count);
  expect(metrics.groups.map(group => group.position)).toEqual(count >= 25 ? ["C", "LW", "RW", "D", "UTIL", "G", "BENCH", "IR", "IR+"] : ["C", "LW", "RW", "D", "UTIL", "G", "BENCH"]);
  expect(metrics.groups.find(group => group.position === "RW")?.band).toBe("rgb(167, 139, 250)");
  for (const group of metrics.groups) {
    expect(group.width).toBe("28px"); expect(group.style).toBe("solid");
    expect(group.topLeftRadius).toBe("10px"); expect(group.bottomLeftRadius).toBe("10px"); expect(group.rightRadius).toBe("10px");
    expect(group.outlineColors).toEqual([group.band, group.band, group.band]); expect(group.outlineWidths).toEqual(["1px", "1px", "1px"]);
    expect(group.label).toBe(group.position);
    expect(group.before).toBe("none"); expect(group.after).toBe("none");
    expect(group.renderedLabel?.text).toContain(group.label);
    expect(group.renderedLabel?.width).toBeGreaterThan(0); expect(group.renderedLabel?.height).toBeGreaterThanOrEqual(11);
    expect(group.renderedLabel?.fontSize).toBe("13px");
    expect(group.renderedLabel?.transform).toBe(["UTIL", "BENCH"].includes(group.position!) ? "matrix(0, -1, 1, 0, 0, 0)" : "none");
    // Band labels use $on-accent (neutral-950) since the 10-29 UI pass, not the panel surface.
    expect(group.renderedLabel!.color).toBe("rgb(16, 18, 20)");
    expect(group.renderedLabel!.left).toBeGreaterThanOrEqual(group.renderedLabel!.bandLeft);
    expect(group.renderedLabel!.right).toBeLessThanOrEqual(group.renderedLabel!.bandRight);
    expect(group.renderedLabel!.top).toBeGreaterThanOrEqual(group.renderedLabel!.bandTop);
    expect(group.renderedLabel!.bottom).toBeLessThanOrEqual(group.renderedLabel!.bandBottom);
    if (group.position === "BENCH") expect(group.renderedLabel!.controlRight).toBeLessThanOrEqual(group.renderedLabel!.playerLeft!);
    expect(group.contentInset).toBeGreaterThanOrEqual(28);
  }
  // Released Release C contract, independently pinned in RSO-SUMMARY-ORACLE-RECONCILIATION.json.
  for (const label of ["Active games", "Bench games", "Projected points"]) {
    await expect(page.getByRole("region", { name: "Plan summary" }).getByText(label, { exact: true })).toBeVisible();
  }
  // Above 1100 px the plan summary sits in the title bar as flat cells divided by hairlines (Superstyle 2026-12-19);
  // at 1100 px and below it keeps the summary row's outlined tiles. Both contracts are asserted.
  const titleBarCells = await summaryCellBorders(page);
  // Active, Bench and Projected (the pinned contract), plus Drop candidate and Opponent since the full-width summary bar (TJ 2026-12-06).
  expect(titleBarCells).toHaveLength(5);
  titleBarCells.forEach((cell, index) => {
    expect(cell.width).toBe(index === 0 ? "0px" : "1px"); expect(cell.style).toBe(index === 0 ? "none" : "solid");
    expect(cell.topLeftRadius).toBe("0px"); expect(cell.bottomLeftRadius).toBe("0px");
    expect(cell.outlineWidths).toEqual(["0px", "0px", "0px"]);
    expect(cell.accentDisplay).toBe("none"); expect(cell.after).toBe("none");
  });
  await writeFile(testInfo.outputPath(`compact-${count}-metrics.json`), JSON.stringify(metrics, null, 2));
  for (const height of metrics.rowHeights) { expect(height).toBeGreaterThanOrEqual(28); expect(height).toBeLessThanOrEqual(48); }
  expect(metrics.visibleRows).toBeLessThanOrEqual(20);
  expect(metrics.visibleRows).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1442);
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath(`compact-${count}-1440x900.png`) });
  await table.locator('tbody[data-position="RW"]').screenshot({ path: testInfo.outputPath("compact-rw-border.png") });
  await page.getByRole("region", { name: "Plan summary" }).locator("article").first().screenshot({ path: testInfo.outputPath("compact-article-border.png") });
  if (count >= 25) {
    const scroll = page.getByRole("region", { name: "Player weekly schedule scroll area" });
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
    await scroll.focus(); await page.keyboard.press("End");
    await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    const lastPlayer = table.getByRole("button", { name: new RegExp(`Schedule details for Compact Surname${count},`) });
    await lastPlayer.focus(); await expect(lastPlayer).toBeFocused();
    const end = await table.evaluate(node => {
      const viewport = node.parentElement!.getBoundingClientRect();
      const header = node.querySelector("thead")!.getBoundingClientRect();
      const last = [...node.querySelectorAll('tr[data-player-id]')].at(-1)!.getBoundingClientRect();
      const visibleRows = [...node.querySelectorAll('tr[data-compact-row]:not([hidden])')].filter(row => {
        const box = row.getBoundingClientRect(); return box.top >= header.bottom && box.bottom <= viewport.bottom;
      }).length;
      return { top: viewport.top, bottom: viewport.bottom, headerTop: header.top, headerBottom: header.bottom, lastTop: last.top, lastBottom: last.bottom, visibleRows };
    });
    expect(end.headerTop).toBeGreaterThanOrEqual(end.top - 1);
    expect(end.headerBottom).toBeLessThan(end.bottom);
    expect(end.lastTop).toBeGreaterThanOrEqual(end.headerBottom);
    expect(end.lastBottom).toBeLessThanOrEqual(end.bottom);
    expect(end.visibleRows).toBeLessThanOrEqual(20);
    await expectDesktopFrameVisible(page);
    await page.screenshot({ path: testInfo.outputPath(`compact-${count}-scrolled-1440x900.png`) });
    for (const [width, height] of [[1920, 1080], [1440, 720], [390, 844], [1000, 1600]]) {
      await page.setViewportSize({ width, height });
      await scroll.evaluate(node => { node.scrollTop = 0; });
      const density = await table.evaluate(node => {
        const viewport = node.parentElement!.getBoundingClientRect();
        const header = node.querySelector("thead")!.getBoundingClientRect();
        const rows = [...node.querySelectorAll('tr[data-compact-row]:not([hidden])')];
        return { total: rows.length, visible: rows.filter(row => {
          const box = row.getBoundingClientRect(); return box.top >= header.bottom && box.bottom <= viewport.bottom;
        }).length, heights: rows.map(row => row.getBoundingClientRect().height) };
      });
      expect(density.total).toBe(count); expect(density.visible).toBeLessThanOrEqual(20);
      expect(density.visible).toBeGreaterThan(0);
      expect(density.heights.every(height => height >= 28 && height <= 48)).toBe(true);
      if (width > 1100) await expectDesktopFrameVisible(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await writeFile(testInfo.outputPath(`compact-${count}-${width}x${height}-density.json`), JSON.stringify(density, null, 2));
      await page.screenshot({ path: testInfo.outputPath(`compact-${count}-${width}x${height}.png`) });
      await scroll.focus();
      await lastPlayer.focus(); await expect(lastPlayer).toBeFocused();
      await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    }
  }
  if (count === 20) {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await expectDesktopFrameVisible(page);
    // The open team schedules strip takes its height from the panels (TJ 2026-12-08); collapsed, all 20 rows fit.
    const strip = page.getByRole("button", { name: /^Top 5 team schedules/ });
    if (await strip.count() && await strip.getAttribute("aria-expanded") === "true") await strip.click();
    if (await setupToggle.getAttribute("aria-expanded") === "true") await setupToggle.click();
    await expect(setupToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#rso-setup-body")).toBeHidden();
    expect(await table.locator('[data-player-id]').evaluateAll(rows => rows.every(row => {
      const box = row.getBoundingClientRect(), parent = row.closest("table")!.parentElement!.getBoundingClientRect();
      return box.top >= parent.top && box.bottom <= parent.bottom;
    }))).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("compact-20-1920x1080.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(table).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("compact-20-390x844.png") });
  }
  const scroll = page.getByRole("region", { name: "Player weekly schedule scroll area" });
  await scroll.focus();
  const focusedStates = [];
  for (const button of await table.getByRole("button", { name: /Schedule details for Compact/ }).all()) {
    await button.focus(); await expect(button).toBeFocused();
    const state = await button.evaluate(node => {
      const box = node.getBoundingClientRect(), table = node.closest("table")!;
      const area = table.parentElement!.getBoundingClientRect(), header = table.querySelector("thead")!.getBoundingClientRect();
      const visible = [...table.querySelectorAll('tr[data-compact-row]:not([hidden])')].filter(row => {
        const bounds = row.getBoundingClientRect(); return bounds.top >= header.bottom && bounds.bottom <= area.bottom;
      }).length;
      return { playerId: node.closest("tr")!.getAttribute("data-player-id"), scrollTop: table.parentElement!.scrollTop,
        visible, top: box.top, bottom: box.bottom, headerBottom: header.bottom, areaBottom: area.bottom };
    });
    expect(state.top).toBeGreaterThanOrEqual(state.headerBottom); expect(state.bottom).toBeLessThanOrEqual(state.areaBottom);
    expect(state.visible).toBeLessThanOrEqual(20);
    focusedStates.push(state);
  }
  await writeFile(testInfo.outputPath(`compact-${count}-focused-states.json`), JSON.stringify(focusedStates, null, 2));
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(page.getByRole("region", { name: "Plan summary" }).locator("article").first()).toBeVisible();
  const summaryTiles = await summaryCellBorders(page);
  expect(summaryTiles).toHaveLength(5);
  for (const tile of summaryTiles) {
    expect(tile.width).toBe("1px"); expect(tile.style).toBe("solid"); expect(tile.topLeftRadius).toBe("10px"); expect(tile.bottomLeftRadius).toBe("10px");
    expect(tile.outlineColors).toEqual([tile.band, tile.band, tile.band]); expect(tile.outlineWidths).toEqual(["1px", "1px", "1px"]);
    expect(tile.before).toBe('""'); expect(tile.accentWidth).toBe("4px");
    expect(tile.accentColor).not.toBe("rgba(0, 0, 0, 0)"); expect(tile.after).toBe("none");
  }
  await page.getByRole("region", { name: "Plan summary" }).locator("article").first().screenshot({ path: testInfo.outputPath("compact-article-border-1100.png") });
});

test("compact day and bench controls preserve saved intent and keyboard selection", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCompactFixture(page, 20, ({ workspace }) => {
    workspace.rules.rosterSlots.BN = 0;
    workspace.roster = workspace.roster.map(member => ({ ...member, position: "active" }));
    workspace.lockedAssignments = (workspace.lockedAssignments ?? []).filter(lock => lock.slotId !== null);
  });
  const table = page.getByRole("table", { name: "Individual player weekly schedule" });
  const stored = await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"));
  const calls: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/") && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method())) calls.push(request.method() + " " + request.url()); });
  const slider = page.getByRole("slider", { name: "Selected planning day" });
  const dates = ["Mon, Oct 5", "Tue, Oct 6", "Wed, Oct 7", "Thu, Oct 8", "Fri, Oct 9", "Sat, Oct 10", "Sun, Oct 11"];
  const viewportMetrics: Array<{ date: string; totalRows: number; visibleRows: number; clientHeight: number; scrollHeight: number }> = [];
  for (const label of dates) {
    const header = page.getByRole("button", { name: `Select ${label}` });
    await header.focus(); await page.keyboard.press("Enter");
    await expect(slider).toHaveAttribute("aria-valuetext", label);
    await expect(header).toHaveAttribute("aria-pressed", "true");
    await expect(header).toBeFocused();
    await expectDaySliderAligned(page);
    const summary = page.getByRole("region", { name: "Selected-day lineup summary" });
    await expect(summary.getByText("Roster games").locator("..")).toHaveText("Roster games20");
    await expect(summary.getByText("NHL games").locator("..")).toHaveText("NHL games1");
    const ids = await page.getByRole("table", { name: "Individual player weekly schedule" }).locator('[data-player-id]').evaluateAll(rows => rows.map(row => row.getAttribute("data-player-id")));
    expect(ids).toHaveLength(20); expect(new Set(ids).size).toBe(20);
    await expect(table.locator('tbody[data-position="Review"]')).toHaveCount(0);
    const metrics = await table.evaluate(node => {
      const scroll = node.parentElement!;
      const viewport = scroll.getBoundingClientRect();
      const header = node.querySelector("thead")!.getBoundingClientRect();
      const rows = [...node.querySelectorAll('tr[data-compact-row]:not([hidden])')];
      return { totalRows: rows.length, visibleRows: rows.filter(row => {
        const box = row.getBoundingClientRect();
        return box.top >= Math.max(viewport.top, header.bottom) - 0.5 && box.bottom <= viewport.bottom + 0.5;
      }).length, clientHeight: scroll.clientHeight, scrollHeight: scroll.scrollHeight };
    });
    expect(metrics.visibleRows).toBeGreaterThan(0);
    expect(metrics.visibleRows).toBeLessThanOrEqual(20);
    viewportMetrics.push({ date: label, ...metrics });
  }
  await slider.focus(); await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", dates[0]);
  await page.keyboard.press("ArrowLeft"); await expect(slider).toHaveAttribute("aria-valuetext", dates[0]);
  await page.keyboard.press("ArrowRight"); await expect(slider).toHaveAttribute("aria-valuetext", dates[1]);
  await page.keyboard.press("ArrowLeft"); await expect(slider).toHaveAttribute("aria-valuetext", dates[0]);
  await slider.focus(); await page.keyboard.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "Sun, Oct 11");
  await page.keyboard.press("ArrowRight"); await expect(slider).toHaveAttribute("aria-valuetext", dates[6]);
  const monday = page.getByRole("button", { name: "Select Mon, Oct 5" });
  await monday.focus(); await page.keyboard.press("Enter");
  await expect(slider).toHaveAttribute("aria-valuetext", "Mon, Oct 5");
  await expect(page.getByText("Past lineup unverified", { exact: true })).toBeVisible();
  await expect(page.getByRole("table", { name: "Individual player weekly schedule" }).getByRole("rowheader", { name: /Pending C/ }).first()).toBeVisible();
  await page.keyboard.press("ArrowRight"); await expect(slider).toHaveAttribute("aria-valuetext", dates[0]);
  await page.screenshot({ path: testInfo.outputPath("compact-date-focus.png") });
  await page.getByRole("button", { name: `Select ${dates[2]}` }).click();
  await expect(table.locator('tbody[data-position="BENCH"] tr[data-player-id]')).toHaveCount(6);
  await expect(table.locator('tbody[data-position="Review"]')).toHaveCount(0);
  const bench = page.getByRole("button", { name: /Bench \d+/ });
  const capacityDisclosure = page.locator('[id$="-bench-capacity"]');
  await expect(capacityDisclosure).toContainText("6 / 0 local Bench places · over capacity; all retained");
  await expect(capacityDisclosure).toContainText("Local simulated Bench, not Yahoo placement. 6 players / 0 configured places · 6 over capacity; all retained.");
  const expectCapacityAboveSchedule = async () => {
    const note = (await capacityDisclosure.boundingBox())!;
    const scroll = (await page.getByRole("region", { name: "Player weekly schedule scroll area" }).boundingBox())!;
    expect(note.y + note.height).toBeLessThanOrEqual(scroll.y + 0.5);
    expect(note.x + note.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  };
  await expect(capacityDisclosure).toBeVisible();
  await expect(bench).toHaveAccessibleDescription(await capacityDisclosure.innerText());
  await expectCapacityAboveSchedule();
  await bench.focus(); await page.keyboard.press("Space");
  await expect(bench).toHaveAttribute("aria-expanded", "false");
  await expect(bench).toBeFocused();
  await expect(table.locator('tbody[data-position="BENCH"] tr[data-player-id]:visible')).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Selected-day lineup summary" }).getByText("Active slots").locator("..")).toHaveText("Active slots14/14");
  await expect(page.getByRole("region", { name: "Selected-day lineup summary" }).getByText("Open slots").locator("..")).toHaveText("Open slots0");
  await page.screenshot({ path: testInfo.outputPath("compact-bench-collapsed-1440x900.png") });
  await showScheduleView(page, "itinerary");
  await openCompactControls(page);
  await expect(bench).toHaveAttribute("aria-expanded", "false");
  await expect(slider).toHaveAttribute("aria-valuetext", dates[2]);
  await bench.focus();
  await page.keyboard.press("Enter"); await expect(bench).toHaveAttribute("aria-expanded", "true");
  await expect(table.locator('tbody[data-position="BENCH"] tr[data-player-id]:visible')).toHaveCount(6);
  expect(await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"))).toBe(stored);
  expect(calls).toEqual([]);
  await writeFile(testInfo.outputPath("compact-bench-viewport-metrics.json"), JSON.stringify(viewportMetrics, null, 2));
  await page.screenshot({ path: testInfo.outputPath("compact-keyboard-focus.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Week", exact: true }).click();
  await page.getByRole("region", { name: "Player weekly schedule scroll area" }).evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(table.locator('tbody[data-position="BENCH"] tr[data-player-id]').last()).toBeVisible();
  await expect(capacityDisclosure).toBeVisible();
  await expectCapacityAboveSchedule();
  await bench.focus(); await page.keyboard.press("Enter");
  await expect(bench).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"))).toBe(stored);
  await page.screenshot({ path: testInfo.outputPath("compact-bench-zero-capacity-mobile.png") });
});

test.extend({ hasTouch: true })("compact short desktop and mobile retain rows, day state, reserves and unknown goalie status", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 720 });
  await installCompactFixture(page, 25);
  const table = page.getByRole("table", { name: "Individual player weekly schedule" });
  await expect(table.getByRole("cell", { name: /Starter unknown/ }).first()).toBeVisible();
  const scroll = page.getByRole("region", { name: "Player weekly schedule scroll area" });
  await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(table.locator('[data-player-id="fhfh:25"]')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("compact-short-desktop.png") });
  for (const [width, height] of [[375, 812], [390, 844], [1024, 768], [320, 844], [720, 450]]) {
    await page.setViewportSize({ width, height });
    const tabs = page.getByRole("navigation", { name: "Workspace views" });
    for (const [name, region] of [["Roster", "Roster and setup"], ["Candidates", "Candidates and detail"], ["Matchup", "Matchup"], ["Week", "Week"]]) {
      await tabs.getByRole("button", { name, exact: true }).click();
      for (const label of ["Roster and setup", "Candidates and detail", "Matchup", "Week"]) {
        expect(await page.getByRole("region", { name: label, exact: true }).isVisible()).toBe(label === region);
      }
    }
    await expect(page.getByRole("slider", { name: "Selected planning day" })).toHaveAttribute("aria-valuetext", "Wed, Oct 7");
    await expectDaySliderAligned(page);
    await scroll.evaluate(node => { node.scrollLeft = 120; });
    await expectDaySliderAligned(page);
    if (width === 375) {
      const disclosure = page.locator("summary").filter({ hasText: /^Date controls$/ }).locator("..");
      await disclosure.evaluate(node => { node.scrollLeft = 60; });
      await expect.poll(() => scroll.evaluate(node => node.scrollLeft)).toBe(60);
      await expectDaySliderAligned(page);
      await disclosure.locator("summary").click();
      await expect(disclosure).not.toHaveAttribute("open", "");
      await scroll.evaluate(node => { node.scrollLeft = 120; });
      await disclosure.locator("summary").click();
      await expect(disclosure).toHaveAttribute("open", "");
      await expect.poll(() => disclosure.evaluate(node => node.scrollLeft)).toBe(120);
      await expectDaySliderAligned(page);
    }
    const bench = page.getByRole("button", { name: /^Bench \d+,/ });
    await bench.tap();
    await expect(bench).toHaveAttribute("aria-expanded", "false");
    await expect(table.locator('tbody[data-position="BENCH"] tr[data-player-id]:visible')).toHaveCount(0);
    if ([390, 320].includes(width)) await page.screenshot({ path: testInfo.outputPath(`compact-bench-collapsed-${width}.png`) });
    await bench.tap();
    await expect(bench).toHaveAttribute("aria-expanded", "true");
    await bench.focus();
    await page.keyboard.press("Enter");
    await expect(bench).toHaveAttribute("aria-expanded", "false");
    await expect(bench).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(bench).toHaveAttribute("aria-expanded", "true");
    if ([390, 320].includes(width)) await page.screenshot({ path: testInfo.outputPath(`compact-bench-expanded-${width}.png`) });
    await scroll.evaluate(node => { node.scrollLeft = 0; });
    const borders = await table.locator("tbody").evaluateAll(nodes => nodes.map(node => ({
      position: node.getAttribute("data-position"), label: node.getAttribute("data-label"),
      width: getComputedStyle(node).borderLeftWidth, style: getComputedStyle(node).borderLeftStyle,
      topLeftRadius: getComputedStyle(node).borderTopLeftRadius, bottomLeftRadius: getComputedStyle(node).borderBottomLeftRadius,
      band: getComputedStyle(node).borderLeftColor, outlineColors: [getComputedStyle(node).borderTopColor, getComputedStyle(node).borderRightColor, getComputedStyle(node).borderBottomColor],
      before: getComputedStyle(node, "::before").content, after: getComputedStyle(node, "::after").content,
    })));
    for (const border of borders) {
      expect(border.width).toBe("28px"); expect(border.style).toBe("solid"); expect(border.topLeftRadius).toBe("10px"); expect(border.bottomLeftRadius).toBe("10px");
      expect(border.outlineColors).toEqual([border.band, border.band, border.band]);
      expect(border.before).toBe("none"); expect(border.after).toBe("none");
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    const rw = table.locator('tbody[data-position="RW"]');
    await rw.scrollIntoViewIfNeeded();
    await rw.getByRole("button").first().focus();
    await page.screenshot({ path: testInfo.outputPath(`compact-mobile-${width}.png`) });
  }
});

test.extend({ timezoneId: "Pacific/Kiritimati" })("compact future and partial weeks use league dates and retain the full horizon without saving", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    (window as any).__currentReadContexts = [];
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener("message", event => {
          if (event.data.displaySnapshot) (window as any).__currentReadContexts.push({
            asOf: event.data.displaySnapshot.context.asOf, manifestAsOf: event.data.data?.forecastManifest?.asOf,
          });
        });
      }
    };
  });
  const fixture = compactWorkspace(20);
  fixture.workspace.context.endDate = "2026-10-18";
  fixture.workspace.context.timeZone = "America/Los_Angeles";
  // Tuesday's game is still ahead at the 9:00 p.m. New York reopening below; once it starts, planning moves to Wednesday (TJ #312).
  fixture.games[1].startsAt = "2026-10-07T02:30:00Z";
  await setPlanningTime(page, new Date("2026-10-05T12:00:00Z"));
  await seedWorkspace(page, fixture.workspace);
  // The saved Oct 5-18 draft is also stored under its own dates; opening on the current week must not overwrite it.
  // It protects one player so that picking its dates again visibly restores it.
  const twoWeekDraft: PlanningWorkspace = { ...fixture.workspace, intent: { ...fixture.workspace.intent, protectedPlayerIds: [fixture.players[0].id] } };
  await seedSavedDraft(page, twoWeekDraft);
  const draftKey = savedDraftKey(twoWeekDraft.context), draft = JSON.stringify(twoWeekDraft);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: {
    players: fixture.players, games: fixture.games, forecasts: [], evidence: {},
  } } }));
  await page.goto("/roster-schedule-optimizer");
  await openCompactControls(page);
  const slider = page.getByRole("slider", { name: "Selected planning day" });
  await expect(slider).toHaveAttribute("aria-valuetext", "Mon, Oct 5");
  // TJ #171: this open advances the saved Oct 5-18 range to the current planning week (Oct 5-11), so it re-saves once.
  const savedBeforeRead = await anonymousWorkspace(page);
  const opened = JSON.parse(savedBeforeRead!) as PlanningWorkspace;
  expect(opened.context).toMatchObject({ startDate: "2026-10-05", endDate: "2026-10-11", timeZone: "America/Los_Angeles" });
  expect(await storedDraft(page, draftKey)).toBe(draft);
  // The re-save may move the dates, but context.asOf is evidence time (TJ #273): the retained roster evidence and the
  // retained planning snapshot read it, so opening must not refresh it.
  expect(opened.context.asOf, "opening on the current week must not refresh context.asOf").toBe(fixture.workspace.context.asOf);
  await setPlanningTime(page, new Date("2026-10-07T01:00:00Z"));
  await page.reload();
  await openCompactControls(page);
  await expect(slider).toHaveAttribute("aria-valuetext", "Tue, Oct 6");
  // Stale data is not shown as current: the elapsed Monday is marked, and the read is as of the planning time.
  await expect(page.getByRole("button", { name: "Select Mon, Oct 5" }).locator("..")).toHaveClass(/elapsedDay/);
  await expect(page.getByRole("button", { name: "Select Tue, Oct 6" }).locator("..")).not.toHaveClass(/elapsedDay/);
  await expect(page.getByRole("button", { name: "Select Wed, Oct 7" }).locator("..")).not.toHaveClass(/elapsedDay/);
  await expect.poll(() => page.evaluate(() => (window as any).__currentReadContexts)).toContainEqual({
    asOf: "2026-10-07T01:00:00.000Z", manifestAsOf: "2026-10-07T01:00:00.000Z",
  });
  // Reopening the same week unchanged saves nothing, and the historical draft is still untouched.
  expect(await anonymousWorkspace(page)).toBe(savedBeforeRead);
  expect(await storedDraft(page, draftKey)).toBe(draft);
  await writeFile(test.info().outputPath("current-read-preservation.json"), JSON.stringify({
    contexts: await page.evaluate(() => (window as any).__currentReadContexts), savedAsOf: opened.context.asOf, seededAsOf: fixture.workspace.context.asOf,
  }, null, 2));
  // The full two-week horizon stays available by hand; day and week navigation inside it saves nothing.
  await pickDatesByHand(page, "2026-10-05", "2026-10-18");
  await openCompactControls(page);
  await expect.poll(async () => JSON.parse((await anonymousWorkspace(page))!).intent.protectedPlayerIds).toEqual(twoWeekDraft.intent.protectedPlayerIds);
  await page.getByRole("button", { name: "Select Thu, Oct 8" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Thu, Oct 8");
  const stored = await anonymousWorkspace(page);
  expect(JSON.parse(stored!).context).toMatchObject({ startDate: "2026-10-05", endDate: "2026-10-18" });
  await page.getByRole("button", { name: "Next schedule week" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Thu, Oct 15");
  await expectDaySliderAligned(page);
  await page.getByRole("button", { name: "Previous schedule week" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Thu, Oct 8");
  expect(await anonymousWorkspace(page)).toBe(stored);
  // A partial week picked by hand uses league dates: the days before it are outside the range.
  await pickDatesByHand(page, "2026-10-07", "2026-10-11");
  await openCompactControls(page);
  await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 7");
  await expectDaySliderAligned(page);
  await expect(page.getByRole("button", { name: "Select Mon, Oct 5" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Select Tue, Oct 6" })).toBeDisabled();
});

test("compact opens on the current week and keeps future weeks and clipped horizons by hand", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = compactWorkspace(20);
  fixture.workspace.context.startDate = "2026-10-12";
  fixture.workspace.context.endDate = "2026-10-18";
  await setPlanningTime(page, new Date("2026-10-07T12:00:00Z"));
  await seedWorkspace(page, fixture.workspace);
  // The saved future-week draft, stored under its own dates. It protects another player than the last opened copy does.
  const futureDraft: PlanningWorkspace = { ...fixture.workspace, intent: { ...fixture.workspace.intent, protectedPlayerIds: [fixture.players[1].id] } };
  await seedSavedDraft(page, futureDraft);
  const draftKey = savedDraftKey(futureDraft.context), draft = JSON.stringify(futureDraft);
  await page.goto("/roster-schedule-optimizer");
  await openCompactControls(page);
  const slider = page.getByRole("slider", { name: "Selected planning day" });
  // TJ #171: opens on the current planning week (Oct 5-11), with the plan starting today.
  await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 7");
  await expect(page.getByRole("button", { name: "Select Mon, Oct 5" }).locator("..")).toHaveClass(/elapsedDay/);
  expect(JSON.parse((await anonymousWorkspace(page))!).context).toMatchObject({ startDate: "2026-10-05", endDate: "2026-10-11" });
  expect(await storedDraft(page, draftKey)).toBe(draft);
  // Future-week selection stays available by hand and brings back that week's saved draft.
  await pickDatesByHand(page, "2026-10-12", "2026-10-18");
  // The copy this page first opened differs from the one under these dates, so it asks before the first save (TJ #556).
  await expect(page.getByRole("region", { name: "Newer plan" })).toContainText("protected players");
  expect(await storedDraft(page, draftKey)).toBe(draft);
  await page.getByRole("button", { name: "Keep this one" }).click();
  await openCompactControls(page);
  await expect.poll(async () => JSON.parse((await anonymousWorkspace(page))!).intent.protectedPlayerIds).toEqual(futureDraft.intent.protectedPlayerIds);
  await expect(slider).toHaveAttribute("aria-valuetext", "Mon, Oct 12");
  await expect(slider).toHaveAttribute("min", "0");
  await expect(slider).toHaveAttribute("max", "6");
  await expect(page.getByRole("button", { name: /^Select (Mon|Tue|Wed|Thu|Fri|Sat|Sun), Oct/ })).toHaveCount(7);
  await expect(page.getByRole("button", { name: "Previous schedule week" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Previous schedule week" })).toHaveAccessibleDescription(/No earlier week in selected range/);
  await expect(page.getByRole("button", { name: "Next schedule week" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Next schedule week" })).toHaveAccessibleDescription(/No later week in selected range/);
  await expect(page.getByText(/No earlier week in selected range\./)).toBeVisible();
  await expect(page.getByText(/No later week in selected range\./)).toBeVisible();
  await expectDesktopFrameVisible(page);
  await expectDaySliderAligned(page);
  await page.screenshot({ path: testInfo.outputPath("future-initial-monday.png") });
  // Reopening moves back to the current week; a clipped future range picked by hand starts on its first day.
  await page.reload();
  await openCompactControls(page);
  await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 7");
  await pickDatesByHand(page, "2026-10-14", "2026-10-20");
  await openCompactControls(page);
  await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 14");
  await expect(page.getByRole("button", { name: "Select Mon, Oct 12" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Select Tue, Oct 13" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Select Mon, Oct 12" })).toHaveAccessibleDescription(/Disabled dates are outside selected range/);
  await expect(page.getByRole("button", { name: "Select Tue, Oct 13" })).toHaveAccessibleDescription(/Disabled dates are outside selected range/);
  await expect(page.getByText(/Disabled dates are outside selected range\./)).toBeVisible();
  await expectDesktopFrameVisible(page);
  const stored = await anonymousWorkspace(page);
  expect(JSON.parse(stored!).context).toMatchObject({ startDate: "2026-10-14", endDate: "2026-10-20" });
  await page.getByRole("button", { name: "Next schedule week" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Mon, Oct 19");
  await expect(page.getByRole("button", { name: "Next schedule week" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Next schedule week" })).toHaveAccessibleDescription(/No later week in selected range/);
  await expect(page.getByText(/Disabled dates are outside selected range\./)).toBeVisible();
  await page.getByRole("button", { name: "Previous schedule week" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 14");
  expect(await anonymousWorkspace(page)).toBe(stored);
  await page.getByRole("button", { name: "Select Sun, Oct 18" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Sun, Oct 18");
  // A selected day is a view preference, not a workspace change.
  expect(await anonymousWorkspace(page)).toBe(stored);
  // context.asOf is evidence time (TJ #273): reopening and picking a saved range again must bring that draft back exactly.
  const reopenClippedRange = async () => {
    await openCompactControls(page);
    await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 7");
    await pickDatesByHand(page, "2026-10-14", "2026-10-20");
    await openCompactControls(page);
  };
  await page.reload();
  await reopenClippedRange();
  // The clipped range's selected day comes back with the range.
  await expect(slider).toHaveAttribute("aria-valuetext", "Sun, Oct 18");
  expect(await anonymousWorkspace(page)).toBe(stored);
  await page.screenshot({ path: testInfo.outputPath("partial-future-resumed-sunday.png") });
  const preferenceKey = await page.evaluate(() => Object.keys(localStorage).find(key => key.startsWith("fhfh:rso:view-date:v1:") && localStorage.getItem(key) === "2026-10-18")!);
  expect(preferenceKey).toBeTruthy();
  const switchFixtureWorkspace = async (value: string, marker: string) => {
    await page.addInitScript(({ value, marker }) => {
      if (sessionStorage.getItem(marker)) return;
      localStorage.setItem("fhfh:rso:workspace:v1:anonymous", value);
      sessionStorage.setItem(marker, "applied");
    }, { value, marker });
    await page.reload();
    await reopenClippedRange();
  };
  const other = JSON.parse(stored!);
  other.context.teamId = "other-manual-team";
  await switchFixtureWorkspace(JSON.stringify(other), "fixture-date-context-b");
  await expect.poll(async () => JSON.parse((await anonymousWorkspace(page))!).context.teamId).toBe("other-manual-team");
  await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 14");
  await switchFixtureWorkspace(stored!, "fixture-date-context-a");
  await expect.poll(async () => JSON.parse((await anonymousWorkspace(page))!).context).toEqual(JSON.parse(stored!).context);
  await expect(slider).toHaveAttribute("aria-valuetext", "Sun, Oct 18");
  for (const value of ["not-a-date", "2026-10-21"]) {
    await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: preferenceKey, value });
    await page.reload();
    await reopenClippedRange();
    await expect(slider).toHaveAttribute("aria-valuetext", "Wed, Oct 14");
    expect(await anonymousWorkspace(page)).toBe(stored);
  }
  // The saved Oct 12-18 draft is still stored under its own dates.
  expect(JSON.parse((await storedDraft(page, draftKey))!).intent.protectedPlayerIds).toEqual(futureDraft.intent.protectedPlayerIds);
});

test("compact vacancies and non-playing holds survive day changes and Bench collapse", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCompactFixture(page, 20, fixture => {
    const absent = new Set([fixture.players[8].id, fixture.players[9].id]);
    fixture.workspace.roster = fixture.workspace.roster.filter(row => !absent.has(row.playerId));
    fixture.players[13].teamAbbreviation = "BOS";
    fixture.workspace.lockedAssignments!.push(...["2026-10-07", "2026-10-08"].map(date => ({ date, playerId: fixture.players[13].id, slotId: "G#2" })),
      { date: "2026-10-08", playerId: fixture.players[0].id, slotId: "C#1" },
      ...fixture.workspace.roster.filter(row => row.position === "bench").map(row => ({ date: "2026-10-08", playerId: row.playerId, slotId: null })));
  });
  const table = page.getByRole("table", { name: "Individual player weekly schedule" });
  const stored = await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"));
  for (const date of ["Wed, Oct 7", "Thu, Oct 8", "Wed, Oct 7"]) {
    await page.getByRole("button", { name: `Select ${date}` }).click();
    await expect(table.locator('[data-player-id]')).toHaveCount(18);
    expect(await table.locator('[data-player-id]').evaluateAll(rows => new Set(rows.map(row => row.getAttribute("data-player-id"))).size)).toBe(18);
    await expect(table.getByRole("rowheader", { name: /Open D/ })).toHaveCount(2);
    await expect(table.locator('tr[data-compact-row]:not([hidden])')).toHaveCount(20);
    await expect(table.locator('[data-player-id="fhfh:1"]')).not.toContainText("C#1");
    await expect(table.locator('[data-player-id="fhfh:1"]').getByRole("button")).toHaveAttribute("aria-label", /C#1/);
    await expect(table.locator('[data-player-id="fhfh:14"]')).not.toContainText("G#2");
    await expect(table.locator('[data-player-id="fhfh:14"]').getByRole("button")).toHaveAttribute("aria-label", /G#2/);
    await expect(table.locator('[data-player-id="fhfh:14"]').getByRole("button", { name: /Held · no active game/ })).toBeVisible();
    const summary = page.getByRole("region", { name: "Selected-day lineup summary" });
    await expect(summary.getByText("Active slots").locator("..")).toHaveText("Active slots12/14");
    await expect(summary.getByText("Open slots").locator("..")).toHaveText("Open slots2");
    await page.getByRole("button", { name: /Bench 6/ }).click();
    await expect(table.getByRole("rowheader", { name: /Open D/ })).toHaveCount(2);
    await page.getByRole("button", { name: /Bench 6/ }).click();
  }
  expect(await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"))).toBe(stored);
  await page.screenshot({ path: testInfo.outputPath("compact-two-vacancies-held-player.png") });
});

test.extend({ hasTouch: true })("compact partial and unavailable evidence retain players and explicit unresolved states on desktop and mobile", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = compactWorkspace(20);
  fixture.players[0].teamAbbreviation = null;
  fixture.players[0].eligibilityVerified = false;
  await setPlanningTime(page, new Date("2026-10-07T12:00:00Z"));
  await seedWorkspace(page, fixture.workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: {
    players: fixture.players, games: fixture.games, forecasts: [], evidence: {
      schedule: { source: "fictional partial fixture", asOf: "2026-10-07T12:00:00Z", seasonId: 20262027, completeness: "partial", limitations: ["Schedule coverage is incomplete; retry the missing team dates."] },
      forecasts: { source: "fictional unavailable fixture", asOf: null, seasonId: 20262027, completeness: "unknown", limitations: ["Forecasts unavailable. Schedule planning remains usable; player-quality decisions need verification."] },
    },
  } } }));
  await page.goto("/roster-schedule-optimizer");
  await openCompactControls(page);
  const table = page.getByRole("table", { name: "Individual player weekly schedule" });
  const summary = page.getByRole("region", { name: "Selected-day lineup summary" });
  const verifyMobileWorkspaces = async (state: "partial" | "unavailable") => {
    const stored = await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"));
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const tabs = page.getByRole("navigation", { name: "Workspace views" });
      await expect(page.getByRole("region", { name: "Week", exact: true })).toBeVisible();
      for (const [name, region] of [["Roster", "Roster and setup"], ["Candidates", "Candidates and detail"], ["Matchup", "Matchup"], ["Week", "Week"]]) {
        await tabs.getByRole("button", { name, exact: true }).tap();
        for (const label of ["Roster and setup", "Candidates and detail", "Matchup", "Week"]) {
          expect(await page.getByRole("region", { name: label, exact: true }).isVisible()).toBe(label === region);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      }
      await expect(table).toBeVisible();
      await expect(table.locator('[data-player-id]')).toHaveCount(20);
      await expect(summary.getByText("Open slots").locator("..")).toContainText("unresolved");
      if (state === "partial") {
        await expect(page.getByText("Shared schedule: partial", { exact: true })).toBeVisible();
        await expect(summary.getByText("Roster games").locator("..")).toHaveText("Roster games19 known");
      } else {
        await expect(page.getByRole("group", { name: "Planning command bar" }).getByRole("status").filter({ hasText: /Planning data is temporarily unavailable. Your saved manual workspace is preserved/ })).toBeVisible();
        await expect(summary.getByText("Roster games").locator("..")).toHaveText("Roster gamesUnknown");
      }
      await page.screenshot({ path: testInfo.outputPath(`compact-${state}-${width}.png`) });
    }
    expect(await page.evaluate(() => localStorage.getItem("fhfh:rso:workspace:v1:anonymous"))).toBe(stored);
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  await expect(table.locator('[data-player-id]')).toHaveCount(20);
  await openDisclosure(page, /^More tools$/);
  await openDisclosure(page, /^Shared schedule: partial/);
  await expect(page.getByText("Shared schedule: partial", { exact: true })).toBeVisible();
  const scheduleEvidence = page.locator("details").filter({ has: page.locator(":scope > summary").getByText("Shared schedule: partial", { exact: true }) }).getByRole("list");
  await expect(scheduleEvidence).toBeVisible();
  await expect(scheduleEvidence).toContainText("Forecasts unavailable. Schedule planning remains usable");
  await expect(summary.getByText("Roster games").locator("..")).toHaveText("Roster games19 known");
  await expect(summary.getByText("NHL games").locator("..")).toHaveText("NHL games1 known");
  await expect(summary.getByText("Open slots").locator("..")).toContainText("unresolved");
  await expect(table.getByRole("rowheader", { name: /Open (C|LW|RW|D|UTIL|G)/ })).toHaveCount(0);
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath("compact-partial-1440x900.png") });
  await verifyMobileWorkspaces("partial");
  await routeCurrentPlanning(page, route => route.fulfill({ status: 503, json: { error: {
    code: "planning_unavailable", message: "Planning data is temporarily unavailable. Your saved manual workspace is preserved. Retry the schedule read.",
  } } }));
  await page.reload();
  await openCompactControls(page);
  await expect(page.getByRole("group", { name: "Planning command bar" }).getByRole("status").filter({ hasText: /Planning data is temporarily unavailable. Your saved manual workspace is preserved/ })).toBeVisible();
  await expect(table.locator('[data-player-id]')).toHaveCount(20);
  await expect(summary.getByText("Roster games").locator("..")).toHaveText("Roster gamesUnknown");
  await expect(summary.getByText("NHL games").locator("..")).toHaveText("NHL gamesUnknown");
  await expect(summary.getByText("Open slots").locator("..")).toContainText("unresolved");
  await expectDesktopFrameVisible(page);
  await page.screenshot({ path: testInfo.outputPath("compact-unavailable-1440x900.png") });
  await verifyMobileWorkspaces("unavailable");
});

// TJ 2026-10-22: a player got healthy but stayed in his IR spot, and the RSO never flagged it.
test("alerts on a healthy player left in IR and shows what activating him gains", async ({ page }, testInfo) => {
  // Offline fixture: abort non-local requests and answer any unmocked API with 503 (routes registered later win).
  await page.route(url => !["127.0.0.1", "localhost"].includes(url.hostname), route => route.abort());
  await page.route("**/api/**", route => route.fulfill({ status: 503, json: { error: "fixture: not mocked" } }));
  await installPlanningClock(page, { time: new Date("2026-09-26T12:00:00Z") });
  const members = [fixturePlayer(1, "Alpha Center", "CAR"), { ...fixturePlayer(3, "Healthy Defender", "BOS"), eligiblePositions: ["D"], injury: null }];
  const workspace = fixtureWorkspace(members, { ...fixtureRules, rosterSlots: { C: 1, D: 1, BN: 1, IR: 1 } });
  workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", startDate: "2026-09-26", endDate: date(6) };
  workspace.roster = [{ playerId: members[0].id, position: "active" }, { playerId: members[1].id, position: "IR" }];
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(key => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: true, capabilities: ["rso_sync"], grantingSources: ["test"], expiresAt: null, reason: null } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace**", route => route.fulfill({ json: { data: null } }));
  const games = [5, 6].flatMap(day => members.map(member => fixtureGame(`${member.id}:${day}`, day, member.teamAbbreviation!)));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: members, games, forecasts: [], evidence: {} } } }));
  // A live Yahoo read: no injury designation for the defender, and so no IR eligibility.
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => route.fulfill({ json: { success: true,
    snapshot: { id: "provider-healthy-ir", context: workspace.context, players: members, roster: workspace.roster, games, forecasts: [], rules: workspace.rules,
      lockedAssignments: [], realized: {}, opponent: null,
      evidence: { roster: { source: "Yahoo authorized current roster", asOf: workspace.context.asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } },
    capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: true, limitations: [] } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  const alert = page.getByRole("alert", { name: "Healthy players in IR" });
  await expect(alert).toContainText("Healthy Defender is in your IR spot, but Yahoo lists no injury.");
  await expect(alert).toContainText("Yahoo no longer lists him for IR, so additions are blocked until that reserve position is resolved. Your existing active lineup can still score.");
  await expect(alert).toContainText("Move him to an open bench or active spot.");
  // This fixture has no current forecast read, so the planner prices games, not points (the unit test covers points).
  await expect(alert.getByText("+2 active games this week")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("healthy-ir-alert-1440x900.png") });
});

// TJ 2026-10-22: Yahoo marks each rostered goalie Starting or Not Starting for the day; the RSO should plan with it.
test("plans tonight's goalie from Yahoo's Starting and Not Starting marks and shows them in the grid", async ({ page }, testInfo) => {
  await page.route(url => !["127.0.0.1", "localhost"].includes(url.hostname), route => route.abort());
  await page.route("**/api/**", route => route.fulfill({ status: 503, json: { error: "fixture: not mocked" } }));
  const evaluatedAt = "2026-10-05T18:00:00.000Z";
  await installPlanningClock(page, { time: new Date(evaluatedAt) });
  const goalie = (id: number, name: string, team: string): PlanningPlayer => ({ ...fixturePlayer(id, name, team), eligiblePositions: ["G"], playerClass: "goalie" });
  const members = [goalie(11, "Starting Goalie", "DAL"), goalie(12, "Sitting Goalie", "VGK")];
  const mark = (isStarting: boolean) => ({ source: "yahoo" as const, date: date(5), isStarting, observedAt: "2026-10-05T17:30:00.000Z" });
  const marked = [{ ...members[0], startingStatus: mark(true) }, { ...members[1], startingStatus: mark(false) }];
  const workspace = fixtureWorkspace(marked, { ...fixtureRules, rosterSlots: { G: 1, BN: 1 }, periods: [],
    scoring: { mode: "points", weights: { SAVES_GOALIE: 0.2 }, categories: [] } });
  workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "league", teamId: "team", endDate: date(6), asOf: evaluatedAt };
  // FORGE's prior makes the sitting goalie (0.7) look likelier than the starter (0.6); Yahoo's marks reverse that tonight.
  workspace.roster = [{ playerId: members[1].id, position: "active" }, { playerId: members[0].id, position: "bench" }];
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await installDraftProAuthenticatedFixtures(page, () => ({ access: { eligible: false, grantingSources: [], expiresAt: null, verifiedAt: null, nextVerificationAt: null, reason: "no_active_grant", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }));
  const storageKey = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fyhftlxokyjtpndbkfse.supabase.co").hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(key => { const session = localStorage.getItem("sb-127-auth-token"); if (session) localStorage.setItem(key, session); }, storageKey);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: true, capabilities: ["rso_sync"], grantingSources: ["test"], expiresAt: null, reason: null } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace**", route => route.fulfill({ json: { data: null } }));
  const games = members.map(member => fixtureGame(`${member.id}:5`, 5, member.teamAbbreviation!));
  const revision = "forge-daily-bridge-v1:fixture-run";
  const bridgeRow = (member: PlanningPlayer, probability: number): GameForecast => ({ ...fixtureForecast(member, games.find(game => game.teamAbbreviation === member.teamAbbreviation)!, 0),
    revisionId: revision, sourceWatermark: revision, modelVersion: "forge-daily-bridge-v1:fixture", limitations: ["Interim FORGE projection."],
    stats: { SAVES_GOALIE: 25 * probability }, conditionalStats: { SAVES_GOALIE: 25 }, startProbability: probability });
  const { wire } = compactBridgeForecasts([bridgeRow(members[0], 0.6), bridgeRow(members[1], 0.7)], { players: members, games }, 20262027);
  expect(wire?.rows).toHaveLength(2);
  // The current read: FORGE's bridge rows under a manifest naming their revision (the data route has no Yahoo marks).
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true,
    data: { players: members, games, forecasts: [], baselineSources: [], participationSources: [],
      evidence: { schedule: { source: "fixture", asOf: evaluatedAt, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "current-read", seasonId: 20262027, asOf: evaluatedAt,
        scheduleRevision: "schedule", rosterRevision: "roster", issuedRevisionIds: [revision], baselineChecksum: null,
        requiredOpportunities: 2, forecastedOpportunities: 2, exclusionCounts: {},
        rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } },
    bridgeForecasts: wire, read: { nonce: route.request().headers()["x-rso-read-nonce"], evaluatedAt } } }));
  // Authenticated current server read, separate from the saved/provider labels.
  const confirmed = applyProviderGoalieStarts([bridgeRow(members[0], 0.6), bridgeRow(members[1], 0.7)], {
    marked, catalog: members, games, bridgeRevisionIds: new Set([revision]), now: Date.parse(evaluatedAt),
  });
  let privateReads = 0;
  await page.route("**/api/v1/roster-schedule-optimizer/yahoo-current-data", route => {
    const request = route.request(), body = request.postDataJSON(); privateReads++;
    expect(request.method()).toBe("POST");
    expect(JSON.parse(Buffer.from(request.headers().authorization.split(".")[1], "base64url").toString()).sub).toBe(RSO_FIXTURE_PRINCIPAL);
    expect(body).toMatchObject({ teamId: "team", leagueId: "league", seasonId: 20262027, startDate: date(5), endDate: date(6), timeZone: "UTC" });
    return route.fulfill({ json: { success: true, data: { players: members, games, forecasts: confirmed, evidence: {},
      forecastManifest: { version: "planning-forecasts-v1", id: "server-confirmed", seasonId: 20262027, asOf: evaluatedAt,
        scheduleRevision: "schedule", rosterRevision: "roster", issuedRevisionIds: [revision], baselineChecksum: null,
        requiredOpportunities: 2, forecastedOpportunities: 2, exclusionCounts: {},
        rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } },
      read: { ...body, principalId: RSO_FIXTURE_PRINCIPAL, evaluatedAt, expiresAt: "2026-10-05T18:02:00.000Z" } } });
  });
  // A live Yahoo roster read carrying tonight's marks.
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => route.fulfill({ json: { success: true,
    snapshot: { id: "provider-goalie-marks", context: workspace.context, players: marked, roster: workspace.roster, games, forecasts: [], rules: workspace.rules,
      lockedAssignments: [], realized: {}, opponent: null,
      evidence: { roster: { source: "Yahoo authorized current roster", asOf: evaluatedAt, seasonId: 20262027, completeness: "complete", limitations: [] } } },
    capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: false, limitations: [] } } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  await showScheduleView(page, "position");
  const grid = page.getByRole("table", { name: "Lineup by position" });
  const starter = grid.getByRole("button", { name: `Starting Goalie, G, ${date(5)}` });
  await expect(starter.getByLabel(/^Starting \(Yahoo, read .+\); start chance 100% for this game$/)).toHaveText("✓");
  await grid.getByRole("button", { name: "Show bench and reserves" }).first().click();
  const bench = grid.getByRole("button", { name: `Sitting Goalie, bench, has a game, ${date(5)}` });
  await expect(bench.getByLabel(/^Not starting \(Yahoo, read .+\); start chance 0% for this game$/)).toHaveText("✗");
  await expect(bench.getByLabel(/Expected fantasy points:/)).toContainText("0.0");
  await expect(bench.getByLabel(/Fantasy points if starts:/)).toContainText("5.0");
  await expect(starter.getByLabel(/Expected fantasy points:/)).toContainText("5.0");
  expect(privateReads).toBe(1);
  await page.screenshot({ path: testInfo.outputPath("yahoo-goalie-marks-1440x900.png") });
  // The real planning Worker publishes its deadline against the host clock.
  // That jump also crosses a day turn, which a page in view recomputes for by itself (TJ #343); this is about the lapse.
  await page.evaluate(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }));
  await page.clock.setSystemTime(new Date());
  await page.clock.fastForward(125_000);
  await expect(page.getByText(/Out of date\. Reload projections/).first()).toBeVisible();
  await expect(starter.getByLabel(/Expected fantasy points:/)).toContainText("5.0");
  expect(privateReads).toBe(1);
});

// TJ 2026-12-19: Best Fit's player details are a neutral panel with a close button. Closing hides it only: the plan and
// any exclusion stay, focus goes back to the player link, and the same click opens it again.
for (const [width, height] of [[1440, 900], [375, 812]] as const) {
  test(`Best Fit player details close, reopen and keep the plan at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname)
      ? route.fallback() : route.abort());
    await installPlanningClock(page, { time: new Date("2026-10-04T00:00:00Z") });
    const owned = { ...fixturePlayer(1, "Owned Center", "NJD"), ownership: 5 };
    const low = fixturePlayer(2, "Four Low Value Games", "CAR");
    const high = fixturePlayer(3, "Three High Value Games", "SEA");
    const members = [owned, low, high];
    const games = [fixtureGame("NJD5", 5, "NJD"), fixtureGame("NJD6", 6, "NJD"),
      ...[5, 6, 7, 8].map(day => fixtureGame(`CAR${day}`, day, "CAR")), ...[5, 6, 7].map(day => fixtureGame(`SEA${day}`, day, "SEA"))];
    const forecasts = games.flatMap(game => members.filter(member => member.teamAbbreviation === game.teamAbbreviation)
      .map(member => fixtureForecast(member, game, member.id === high.id ? 10 : member.id === low.id ? 1 : 2)));
    const workspace = fixtureWorkspace(members);
    workspace.context.endDate = date(8);
    await seedWorkspace(page, workspace);
    await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: members, games, forecasts, evidence: {} } } }));
    await page.goto("/roster-schedule-optimizer");
    if (width < 641) await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Candidates" }).click();
    const browser = page.getByRole("region", { name: "Candidate browser" });
    await page.getByRole("button", { name: "Find & filter", exact: true }).click();
    // Phones portal the filters into the panel head, outside the browser region.
    const allPlayers = page.getByRole("button", { name: "All players", exact: true });
    if (await allPlayers.getAttribute("aria-pressed") !== "true") await allPlayers.click();
    await openSetupTab(page, "Workspace");
    const link = browser.locator('[data-rso-candidate-id="fhfh:3"]').getByRole("button", { name: /^Three High Value Games, SEA/ });
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:anonymous")!));
    await link.click();
    const detail = page.getByRole("region", { name: "Player details for Three High Value Games", exact: true });
    await expect(detail).toBeVisible();
    await detail.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`player-details-open-${width}.png`) });
    await detail.getByRole("checkbox", { name: "Exclude from suggestions" }).check();
    await expect.poll(async () => (await saved()).intent.excludedPlayerIds).toContain("fhfh:3");
    const before = await saved();
    await detail.getByRole("button", { name: "Close player details" }).click();
    await expect(detail).toHaveCount(0);
    await expect(link).toBeFocused();
    expect((await saved()).intent).toEqual(before.intent);
    await page.screenshot({ path: testInfo.outputPath(`player-details-closed-${width}.png`) });
    await link.click();
    await expect(detail).toBeVisible();
    await expect(detail.getByRole("checkbox", { name: "Exclude from suggestions" })).toBeChecked();
    await detail.getByRole("checkbox", { name: "Exclude from suggestions" }).focus();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);
    await expect(link).toBeFocused();
    expect((await saved()).intent).toEqual(before.intent);
  });
}

test("My Roster shows a 16-letter name whole from 1280px, and Best Fit's goal toggle stays inside its panel", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCompactFixture(page, 20);
  const name = page.getByRole("button", { name: /^Compact Surname1\b/ }).first().getByText("Compact Surname1", { exact: true });
  await expect(name).toBeVisible();
  for (const width of [1280, 1366, 1414, 1440, 1680, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => name.evaluate(el => el.scrollWidth <= el.clientWidth), `name at ${width}px`).toBe(true);
    const toggle = page.getByRole("button", { name: "By more starts" }).locator("xpath=..");
    expect(await toggle.evaluate(el => el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right), `toggle at ${width}px`).toBe(true);
  }
});

test("the week grid's names keep the room they had on the full-width page, and its header stays one row", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installCompactFixture(page, 20);
  await showScheduleView(page, "position");
  const week = page.getByRole("region", { name: "Week", exact: true }), cell = week.getByRole("table", { name: "Lineup by position" }).locator("tbody button").first();
  await expect(cell).toBeVisible();
  // Room for a skater's name before the page was centred (TJ #313), in px.
  for (const [width, before] of [[1280, 51.8], [1370, 58.3], [1440, 63.3], [1920, 97.6]]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => cell.evaluate(button => {
      const line = button.firstElementChild!, name = line.children[1];
      return line.getBoundingClientRect().right - name.getBoundingClientRect().left;
    }), `name room at ${width}px`).toBeGreaterThanOrEqual(before - 0.1);
    expect(await cell.evaluate(button => {
      const [opponent, points] = [...button.children].slice(1).map(el => el.getBoundingClientRect());
      return points.left - opponent.right;
    }), `opponent clear of the points at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(await week.evaluate(el => el.firstElementChild!.getBoundingClientRect().height), `week header at ${width}px`).toBeLessThanOrEqual(46);
  }
});

/** No two parts of the title bar share a pixel, on one line or two. */
async function expectBarApart(page: import("@playwright/test").Page, at: string) {
  await expect.poll(() => page.getByRole("group", { name: "Planning command bar" }).evaluate(bar => {
    const parts = [...bar.children].flatMap(part => part.matches("[data-bar=figures]") ? [...part.querySelectorAll("article, button:has(> strong)")] : [part]).filter(part => part.getClientRects().length && getComputedStyle(part).position !== "absolute" && !(part.matches("[data-bar=status]") && !part.querySelector("[role=group] > :not([hidden], [class*=toastSlot])")));
    return parts.flatMap((a, index) => parts.slice(index + 1).filter(b => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1; }).map(b => `${a.textContent!.slice(0, 20)} / ${b.textContent!.slice(0, 20)}`));
  }), { message: `title bar at ${at}` }).toEqual([]);
}
test("the title bar's figures never overlap or cut a count, with unknown values and a goalie minimum", async ({ page }) => {
  await installCompactFixture(page, 20, ({ workspace }) => { workspace.rules.goalieMinimum = { ...workspace.rules.goalieMinimum, required: 4, credited: 2 }; });
  const summary = page.getByLabel("Week summary");
  await expect(summary.getByText("Goalie starts", { exact: true })).toBeVisible();
  for (const width of [1120, 1280, 1370, 1440, 1680]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise(drawn => requestAnimationFrame(() => requestAnimationFrame(drawn)))); // the bar rearranges itself as this width is drawn
    const cells = await summary.locator("article, button:has(> strong)").evaluateAll(all => all.map(cell => { const label = cell.querySelector("span span") ?? cell.querySelector("span")!, value = cell.querySelector("strong")!, range = document.createRange(); range.selectNodeContents(label);
      const box = range.getBoundingClientRect(); return { left: box.left, right: box.right, name: label.textContent!, cut: value.scrollWidth > value.clientWidth + 1 }; }));
    expect(cells).toHaveLength(6);
    for (const [index, cell] of cells.entries()) { if (index) expect(cell.left, `${cells[index - 1].name} and ${cell.name} at ${width}px`).toBeGreaterThan(cells[index - 1].right);
      if (!["LVRP", "Opponent"].includes(cell.name)) expect(cell.cut, `${cell.name} at ${width}px`).toBe(false); }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await expectBarApart(page, `${width}px`);
  }
});

test("a two-week view never widens a phone page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { workspace, players, games } = compactWorkspace(6);
  workspace.context = { ...workspace.context, startDate: "2026-10-05", endDate: "2026-10-18" }; workspace.realized = { GOALS: 9 };
  await setPlanningTime(page, "2026-10-05T14:00:00Z");
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games, forecasts: [], evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  const views = page.getByRole("group", { name: "Schedule view" }).getByRole("button");
  await expect(views).toHaveCount(4);
  for (let index = 0; index < 4; index++) {
    await views.nth(index).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `view ${index + 1}`).toBeLessThanOrEqual(0);
  }
  await views.nth(2).click();
  await expect(page.getByRole("group", { name: "Choose a date" }).getByRole("button")).toHaveCount(14);
});

type PlanRow = [name: string, team: string, position: string, rostered: boolean, days: number[], points: number | null, droppable?: boolean];
async function openPlanGrid(page: import("@playwright/test").Page, rows: PlanRow[], slots: Record<string, number>, adds: number, chances: Record<string, (day: number) => number | null> = {}) {
  const { workspace: base } = compactWorkspace(2), day = (index: number) => `2026-10-${String(5 + index).padStart(2, "0")}`;
  const players = rows.map(([name, team, position, rostered, , , droppable], index) => ({ ...continuity.fixturePlayer(index + 1, name, team), eligiblePositions: [position], playerClass: position === "G" ? "goalie" as const : "skater" as const,
    availability: rostered ? "rostered" as const : "free_agent" as const, canDrop: true, ownership: rostered && !droppable ? 60 : 5 }));
  const games = rows.flatMap(([, team, , , days]) => days.map(index => continuity.fixtureGame(`${team}-${day(index)}`, day(index), team))).filter((game, index, all) => all.findIndex(other => other.id === game.id) === index);
  const forecasts = rows.flatMap(([name, team, , , days, points], index) => points === null ? [] : days.map(at => ({ ...continuity.fixtureForecast(players[index], games.find(game => game.id === `${team}-${day(at)}`)!, points), ...(chances[name] ? { startProbability: chances[name](at) } : {}) })));
  const roster = players.filter(player => player.availability === "rostered");
  const workspace = { ...base, manualPlayers: players, lockedAssignments: [], realized: {}, roster: roster.map(player => ({ playerId: player.id, position: "active" as const })), context: { ...base.context, startDate: day(0), endDate: day(6) },
    intent: { ...base.intent, steps: [], objective: "agp" as const, protectedPlayerIds: roster.filter((_, index) => !rows[index][6]).map(player => player.id) },
    rules: { ...base.rules, rosterSlots: slots, scoring: { mode: "points" as const, weights: { GOALS: 1 }, categories: [] }, periods: base.rules.periods.map(period => ({ ...period, start: "2026-10-05T07:00:00Z", end: "2026-10-12T07:00:00Z", remaining: adds })) } } as typeof base;
  workspace.context.timeZone = "America/New_York"; workspace.managerRuleOverrides = { ...workspace.managerRuleOverrides, timeZone: "America/New_York", confirmedRuleNotes: [manualLineupConfirmation(workspace)] };
  await setPlanningTime(page, new Date("2026-10-05T12:00:00Z"));
  await seedWorkspace(page, workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games, forecasts, evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  await page.getByRole("button", { name: "Plan", exact: true }).first().click();
  const plan = page.getByRole("region", { name: "Suggested plan" });
  await expect(plan).toContainText("ADD 1");
  return plan;
}

test("the Plan grid names whose starts a partial net leaves out, on desktop and phone", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const plan = await openPlanGrid(page, [["Riley Rock", "NJD", "C", true, [1, 3, 5], 4], ["Kai Storm", "UTA", "C", true, [2, 4], null], ["Hollis Hold", "BUF", "C", true, [], 0, true], ["Finley First", "TOR", "C", false, [0, 2, 6], 2]], { C: 1, BN: 2 }, 1);
  await expect(plan.getByText("Partial: leaves out starts with no projected points: Kai Storm.")).toBeVisible();
  await expect(plan.getByRole("group", { name: "Plan against Hold" }).locator("[data-net]")).toContainText("partial");
  const nets = plan.getByRole("row", { name: /^Net against Hold/ }).getByRole("cell");
  await expect(nets.nth(1)).not.toContainText("*"); await expect(nets.nth(2)).toContainText("*"); await expect(nets.nth(2)).toHaveAttribute("title", /Kai Storm/);
  const move = plan.locator("[data-move]");
  await expect(move).toHaveAttribute("aria-label", /Streaming spot: add 1 of 1, add Finley First, drop Hollis Hold.*Finley First's projected points: 2\.0/);
  await expect(move.locator("[data-diff-points]")).toHaveAttribute("title", "Finley First's projected points: 2.0");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(plan.getByRole("list", { name: "Plan by day" })).toContainText("partial");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("the Plan grid shows a full 14-slot lineup without scrolling", async ({ page }) => {
  const teams = ["EDM", "WPG", "TBL", "NYR", "TOR", "BOS", "MIN", "COL", "NJD", "DAL", "NSH", "VGK", "FLA", "CAR", "OTT", "PIT", "LAK", "SEA"], positions = ["C", "C", "LW", "LW", "RW", "RW", "D", "D", "D", "D", "C", "G", "G", "RW", "C", "LW", "D", "RW"];
  const rostered = teams.map((team, index): PlanRow => [`Alex Player${index}`, team, positions[index], true, index % 2 ? [1, 3, 5, 6] : [0, 2, 4, 5], 5 - index * .1]);
  await page.setViewportSize({ width: 1440, height: 900 });
  const plan = await openPlanGrid(page, [...rostered, ["Hollis Hold", "ANA", "C", true, [], 0, true], ["Devin Dunn", "CGY", "LW", true, [], 0, true], ["Finley First", "PHI", "C", false, [0, 1], 2], ["Taylor Third", "STL", "C", false, [2, 4, 6], 2], ["Wes Winger", "CHI", "LW", false, [1, 3, 6], 2]], { C: 2, LW: 2, RW: 2, D: 4, UTIL: 2, G: 2, BN: 6 }, 4);
  for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => plan.locator("table").evaluate(table => { let box = table.parentElement!; while (!(["auto", "scroll"].includes(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1) && box.parentElement) box = box.parentElement;
      const bottom = Math.min(innerHeight, box.getBoundingClientRect().bottom); return [...table.querySelectorAll("tr")].filter(row => row.getBoundingClientRect().bottom > bottom + 1).length; }), `rows cut off at ${width}x${height}`).toBe(0);
  }
});
test("the Plan grid shows a full 14-slot lineup without scrolling, with goalie starts and a higher-points plan to point out", async ({ page }) => {
  const teams = ["EDM", "WPG", "TBL", "NYR", "TOR", "BOS", "MIN", "COL", "NJD", "DAL", "NSH", "VGK", "FLA", "CAR", "OTT", "PIT", "LAK", "SEA"], positions = ["C", "C", "LW", "LW", "RW", "RW", "D", "D", "D", "D", "C", "G", "G", "RW", "C", "LW", "D", "RW"];
  const rostered = teams.map((team, index): PlanRow => [`Alex Player${index}`, team, positions[index], true, index % 2 ? [1, 3, 5, 6] : [0, 2, 4, 5], 5 - index * .1]);
  const chance = (day: number) => [.95, .8, .6, .35][(5 + day) % 4];
  await page.setViewportSize({ width: 1440, height: 900 });
  const plan = await openPlanGrid(page, [...rostered, ["Hollis Hold", "ANA", "C", true, [], 0, true], ["Devin Dunn", "CGY", "LW", true, [], 0, true], ["Finley First", "PHI", "C", false, [0, 1], 2.2], ["Taylor Third", "STL", "C", false, [2, 4, 6], 2.4], ["Gale Guard", "CHI", "G", false, [1, 3, 4], 4.4], ["Luca Late", "SJS", "LW", false, [4, 6], 2.7]], { C: 2, LW: 2, RW: 2, D: 4, UTIL: 2, G: 2, BN: 6 }, 4, { "Gale Guard": chance, "Alex Player11": chance, "Alex Player12": chance });
  await expect(plan.getByRole("button", { name: /^See the plan with more points/ })).toBeVisible();
  for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => plan.locator("table").evaluate(table => { let box = table.parentElement!; while (!(["auto", "scroll"].includes(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1) && box.parentElement) box = box.parentElement;
      const bottom = Math.min(innerHeight, box.getBoundingClientRect().bottom); return [...table.querySelectorAll("tr")].filter(row => row.getBoundingClientRect().bottom > bottom + 1).length; }), `rows cut off at ${width}x${height}`).toBe(0);
  }
});

test("the page is centred at 97% of the window on desktop, with no sideways scroll, and fills phones and tablets as before (TJ #501)", async ({ page }) => {
  await installCompactFixture(page, 20);
  const box = () => page.locator("main[class*=workspace], [class*=RosterScheduleOptimizer_workspace]").first().evaluate(el => { const rect = el.getBoundingClientRect(), room = el.parentElement!.getBoundingClientRect(); return { share: rect.width / room.width, left: rect.left - room.left, right: room.right - rect.right, scroll: document.documentElement.scrollWidth - innerWidth }; });
  for (const width of [390, 1024, 1101, 1280, 1366, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => Number((await box()).share.toFixed(3)), `share at ${width}px`).toBe(width > 1100 ? .97 : 1);
    const { left, right, scroll } = await box(); expect(Math.abs(left - right), `centred at ${width}px`).toBeLessThanOrEqual(1); expect(scroll, `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
  }
});

test("choosing a plan says so on phones and tablets, even with no other notice showing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const plan = await openPlanGrid(page, [["Riley Rock", "NJD", "C", true, [1, 3, 5], 4], ["Hollis Hold", "BUF", "C", true, [], 0, true], ["Finley First", "TOR", "C", false, [0, 2, 6], 2]], { C: 1, BN: 1 }, 1);
  const message = page.getByText("Streaming plan selected. Confirm roster changes with your provider.");
  await plan.getByRole("button", { name: "Use this streaming plan" }).click();
  for (const width of [390, 768, 1100]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(message).toBeVisible();
    const box = (await message.boundingBox())!;
    expect(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 844, `on screen at ${width}px`).toBe(true);
  }
});

test("the Plan grid keeps projected goalie starts apart from active games and names a goalie with no known chance", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const plan = await openPlanGrid(page, [["Riley Rock", "NJD", "C", true, [1, 3, 5], 4], ["Pax Glover", "NYI", "G", true, [1], 5], ["Hollis Hold", "BUF", "C", true, [], 0, true], ["Devin Dunn", "ANA", "C", true, [], 0, true], ["Finley First", "TOR", "C", false, [0, 2, 6], 2], ["Gale Guard", "MTL", "G", false, [0, 2, 3, 6], 4]], { C: 1, G: 1, BN: 2 }, 2,
    { "Pax Glover": () => .8, "Gale Guard": day => day === 3 ? null : .35 });
  await expect(plan.getByRole("group", { name: "Plan against Hold" }).locator("[data-net]")).toContainText("+3 AGP, +1.05 proj. G starts");
  await expect(plan.getByText("Partial: start chance not known for Gale Guard.")).toBeVisible();
  const nets = plan.getByRole("row", { name: /^Net against Hold/ }).getByRole("cell");
  await expect(nets.nth(0)).toContainText("+.35G"); await expect(nets.nth(3)).toContainText("G?");
  // The partial mark at the end of the longest line is on screen, not cut.
  expect(await nets.nth(6).evaluate(cell => [...cell.querySelectorAll("b > span[aria-hidden]")].filter(mark => mark.textContent === "*").every(mark => mark.getBoundingClientRect().right <= cell.getBoundingClientRect().right))).toBe(true);
});

/** A two-week matchup stored whole by this version, and later under its first week by an old tab, which wrote last. */
async function openWithNewerCopy(page: import("@playwright/test").Page, width: number, scoring?: LeagueRules["scoring"]) {
  await page.setViewportSize({ width, height: 844 });
  const { workspace, players, games } = compactWorkspace(6);
  const plan = (startDate: string, endDate: string, asOf: string, ticked: boolean) => ({ ...workspace, context: { ...workspace.context, startDate, endDate, asOf }, realized: { GOALS: 9 },
    intent: { ...workspace.intent, protectedPlayerIds: ticked ? ["rso:drop-marks"] : [players[0].id] }, rules: { ...workspace.rules, ...(scoring ? { scoring } : {}), periods: [{ id: "Two weeks", start: "2026-10-05T07:00:00Z", end: "2026-10-19T07:00:00Z", remaining: 2, source: "manager" as const }] } });
  const whole = plan("2026-10-05", "2026-10-18", "2026-10-05T12:00:00Z", false), week = plan("2026-10-05", "2026-10-11", "2026-10-05T13:00:00Z", true);
  await setPlanningTime(page, "2026-10-05T14:00:00Z");
  // The old tab wrote last, so this browser remembers its one-week copy; the two-week copy is this version's own.
  await page.addInitScript(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if ((window as any).fullStorage && key.includes(":context:")) throw new DOMException("full", "QuotaExceededError"); return set.call(this, key, value); }; });
  await page.addInitScript(({ items }) => { if (!localStorage.length) for (const [key, value] of items) localStorage.setItem(key, value); }, { items: [whole, week].map(item => [savedDraftKey(item.context), JSON.stringify(item)]).concat([[workspaceStorageKey(null), JSON.stringify(week)]]) });
  await routeCurrentPlanning(page, route => { const query = new URL(route.request().url()).searchParams; return route.fulfill({ json: { success: true, data: { players, games: games.filter(game => game.date <= query.get("endDate")!), forecasts: [], evidence: {} } } }); });
  await page.goto("/roster-schedule-optimizer");
  const notice = page.getByRole("region", { name: "Newer changes" }), button = (name: RegExp) => notice.getByRole("button", { name });
  await expect(notice).toContainText("You have newer changes to this matchup from another tab or an older version.");
  const ticks = (item: typeof whole) => page.evaluate(key => (JSON.parse(localStorage.getItem(key)!) as PlanningWorkspace).intent.protectedPlayerIds, savedDraftKey(item.context));
  /** Both clicks in one go, before any queued save can run. */
  const tickThen = (name: string, then: string) => page.evaluate(([label, text]) => { document.querySelector<HTMLInputElement>(`input[aria-label="Drop ${label}"]`)!.click();
    [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Newer changes"] button')].find(item => item.textContent!.startsWith(text))!.click(); }, [name, then]);
  return { notice, button, ticks, tickThen, players, whole, week };
}
for (const width of [1440, 390]) test(`offers newer changes to a two-week matchup stored under one week, by keyboard at ${width}px`, async ({ page }) => {
  const { notice } = await openWithNewerCopy(page, width), dates = () => page.evaluate(key => { const { context, intent } = JSON.parse(localStorage.getItem(key)!); return `${context.endDate} ${intent.protectedPlayerIds.length}`; }, workspaceStorageKey(null));
  const copies = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.includes(":context:") && !key.endsWith(":undo")).sort().map(key => localStorage.getItem(key)));
  await expect.poll(dates).toBe("2026-10-18 1"); const before = (await copies()).map(value => JSON.parse(value!).intent.protectedPlayerIds);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  if (width === 390) for (const button of await notice.getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/newer-${width}.png` });
  await notice.getByRole("button", { name: "Open newer changes (Oct 5–Oct 11)" }).focus(); await page.keyboard.press("Enter");
  await expect(notice).toContainText("You're looking at your newer changes (Oct 5–Oct 11). Your other plan is still saved."); await expect.poll(dates).toBe("2026-10-11 1");
  await expect(notice.getByRole("button", { name: "Back to Oct 5–Oct 18" })).toBeFocused(); if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/newer-open-${width}.png` });
  await page.keyboard.press("Enter"); await expect(notice).toHaveCount(0); await expect.poll(dates).toBe("2026-10-18 1");
  expect((await copies()).map(value => JSON.parse(value!).intent.protectedPlayerIds)).toEqual(before);
  // Offered again on the next visit until it is turned down, and then not again.
  await page.reload(); await notice.getByRole("button", { name: "Keep this plan" }).click(); await expect(notice).toHaveCount(0);
  await page.reload(); await expect(page.getByRole("region", { name: "Week", exact: true })).toBeVisible(); await page.waitForTimeout(1000); await expect(notice).toHaveCount(0);
});

for (const width of [1440, 390]) test(`the newer-changes notice and the category menu fit together at ${width}px (TJ #344, #439)`, async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const { notice } = await openWithNewerCopy(page, width, { mode: "categories", weights: {}, categories: [{ key: "SHOTS_ON_GOAL", direction: "higher" }, { key: "HITS", direction: "higher" }] });
  if (width === 390) await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Candidates", exact: true }).click();
  const menu = page.getByRole("combobox", { name: "Rank for" }), filter = page.getByRole("button", { name: /Find & filter/ }).or(page.locator("summary", { hasText: "Find & filter" })).filter({ visible: true }).first();
  const box = async (item: import("@playwright/test").Locator) => (await item.boundingBox())!;
  const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a) => a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1;
  for (const stage of ["offered", "open"]) {
    await expect(notice).toBeVisible(); await expect(menu).toBeVisible(); await menu.selectOption("SHOTS_ON_GOAL"); await expect(menu).toHaveValue("SHOTS_ON_GOAL");
    const parts = [await box(notice), await box(menu), await box(filter)];
    for (const part of parts) { expect(part.x).toBeGreaterThanOrEqual(0); expect(part.x + part.width).toBeLessThanOrEqual(width + 1); }
    expect([apart(parts[0], parts[1]), apart(parts[0], parts[2]), apart(parts[1], parts[2])]).toEqual([true, true, true]);
    if (width === 390) { expect(parts[1].height).toBeGreaterThanOrEqual(44);
      // The menu and Filters share a row, clear of the header's edge.
      const middle = (part: typeof parts[number]) => part.y + part.height / 2, head = await box(page.locator("[class*=panelHead]").filter({ has: menu }));
      expect(Math.abs(middle(parts[1]) - middle(parts[2]))).toBeLessThanOrEqual(2); expect(head.y + head.height - (parts[2].y + parts[2].height)).toBeGreaterThanOrEqual(4); }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/notice-category-${stage}-${width}.png` });
    if (stage === "offered") { await notice.getByRole("button", { name: /^Open newer changes/ }).click(); await expect(notice).toContainText("You're looking at your newer changes"); }
  }
  // Swapping plans keeps the category the manager is working on, and putting the notice away leaves the menu alone.
  await notice.getByRole("button", { name: "Stay here" }).click(); await expect(notice).toHaveCount(0); await expect(menu).toHaveValue("SHOTS_ON_GOAL");
  expect(errors).toEqual([]);
});

test("an edit made just before opening the newer changes, or going back, is kept", async ({ page }) => {
  const { button, ticks, tickThen, players, whole, week } = await openWithNewerCopy(page, 1440);
  expect(await ticks(whole)).toContain(players[0].id); await tickThen(players[0].name, "Open");
  await expect(button(/^Back/)).toBeVisible(); expect(await ticks(whole)).not.toContain(players[0].id);
  expect(await ticks(week)).not.toContain(players[1].id); await tickThen(players[1].name, "Back");
  await expect(button(/^Back/)).toHaveCount(0); expect(await ticks(week)).toContain(players[1].id);
  await expect(page.getByRole("checkbox", { name: `Drop ${players[0].name}`, exact: true })).toBeChecked();
});

test("full storage keeps the plan on screen, and the way back belongs to the opened copy alone", async ({ page }) => {
  const { notice, button } = await openWithNewerCopy(page, 1440), full = (on: boolean) => page.evaluate(value => { (window as any).fullStorage = value; }, on), refused = page.getByText(/^RSO couldn't store the plan you have open on this device, so it stayed open\./).first();
  await full(true); await button(/^Open/).click(); await expect(refused).toBeVisible(); await expect(notice).toContainText("You have newer changes");
  await full(false); await button(/^Open/).click(); await expect(button(/^Back/)).toBeVisible(); await expect(refused).toHaveCount(0);
  await full(true); await button(/^Back/).click(); await expect(refused).toBeVisible(); await expect(notice).toContainText("You're looking at your newer changes (Oct 5–Oct 11).");
  await full(false); await openSetupTab(page, "Workspace"); const through = page.locator("#rso-custom-dates").getByLabel("Through"); if (!await through.isVisible()) await page.getByRole("button", { name: "Custom dates" }).click();
  await through.fill("2026-10-10"); await expect(button(/^Back/)).toHaveCount(0); await through.fill("2026-10-11"); await expect(button(/^Back/)).toBeVisible();
  await button(/^Back/).click(); await expect(button(/^Back/)).toHaveCount(0); await expect(through).toHaveValue("2026-10-18");
});
