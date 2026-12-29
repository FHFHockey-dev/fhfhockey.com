import { expect, test, type Page } from "@playwright/test";
import { routeCurrentPlanning, showScheduleView, openSetting, closeSettings, inSetting, openFilters, setPlanningTime, installPlanningClock, RSO_FIXTURE_PRINCIPAL } from "./roster-schedule-optimizer-fixtures";
import { routeTeamSchedule } from "./fixtures/rso-acceptance";
import { compactWorkspace, connectedWorkspace, expectNoPageOverflow, fixturePlayer, fixtureGame, fixtureForecast, grantedAccess, isolateNetwork, providerSnapshot, savedWorkspace, seedWorkspace, signIn } from "./fixtures/rso-continuity";
import { INFERRED_ACQUISITION_TIMING_KEY, INFERRED_ACQUISITION_TIMING_SOURCE } from "../lib/rosterScheduleOptimizer/providerRules";

// FR18 re-verification (Astra audit): one workspace, desktop roster/players/available, mobile
// itinerary/roster/candidates/matchup, at most 20 visible slot rows with internal labels, and
// continuity through refresh, Undo and reopen. Fictional fixtures; loopback-only network.
test.beforeEach(async ({ page }) => {
  await isolateNetwork(page);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: false, capabilities: [], grantingSources: [], expiresAt: null, reason: "manual" } } }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
  await page.route("**/api/v1/roster-schedule-optimizer/league-settings**", route => route.fulfill({ status: 503, json: { error: { code: "league_settings_unavailable" } } }));
});

test("RSO loading acknowledges navigation before the route arrives and shows a skeleton before the workspace bundle", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await setPlanningTime(page, new Date("2026-10-11T12:00:00Z"));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: [], games: [], forecasts: [], evidence: {} } } }));
  let releaseRoute!: () => void, releaseWorkspace!: () => void;
  const routeGate = new Promise<void>(resolve => { releaseRoute = resolve; });
  const workspaceGate = new Promise<void>(resolve => { releaseWorkspace = resolve; });
  await page.route("**/_next/static/chunks/pages/roster-schedule-optimizer.js*", async route => { await routeGate; await route.continue(); });
  await page.route(/\/_next\/static\/chunks\/[^/]*RosterScheduleOptimizer[^/]*\.js/, async route => { await workspaceGate; await route.continue(); });
  try {
    await page.goto("/privacy");
    await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("button", { name: "Tools", exact: true }).click();
    const started = performance.now();
    await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: /^Roster Schedule Optimizer/ }).click();
    await expect(page.getByRole("status").filter({ hasText: "Opening Roster Schedule Optimizer…" })).toBeVisible();
    const feedbackMs = performance.now() - started;
    expect(feedbackMs).toBeLessThan(1_000);
    await expect(page.getByRole("heading", { name: "Privacy policy", exact: true })).toBeVisible();
    releaseRoute();
    const skeleton = page.getByRole("region", { name: "Roster Schedule Optimizer loading" });
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveAttribute("aria-busy", "true");
    await page.screenshot({ path: testInfo.outputPath("rso-loading-skeleton.png") });
    releaseWorkspace();
    await expect(page.getByRole("heading", { name: "My Roster", exact: true })).toBeVisible();
    await expect(skeleton).toHaveCount(0);
    await expect(page).toHaveTitle("NHL Roster Schedule Optimizer | FHFH");
    await testInfo.attach("navigation-feedback-timing", { body: JSON.stringify({ feedbackMs, conditions: "Route and workspace chunks held independently; synthetic responses; no real login" }), contentType: "application/json" });
  } finally { releaseRoute(); releaseWorkspace(); }
});

test("RSO loading recovers a stalled access check with one retry and preserves the connected plan", async ({ page }) => {
  await installPlanningClock(page, { time: new Date("2026-10-12T11:50:00Z") });
  await signIn(page);
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), { ...fixturePlayer(2, "Bravo Center", "NJD"), availability: "free_agent" as const }];
  const workspace = connectedWorkspace(players);
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ json: { data: null } }));
  await page.route("**/api/v1/roster-schedule-optimizer/league-settings**", route => route.fulfill({ status: 503, json: { error: { code: "league_settings_unavailable" } } }));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games: [], forecasts: [], evidence: {} } } }));
  let accessReads = 0, providerReads = 0;
  await page.route("**/api/v1/roster-schedule-optimizer/access", async route => {
    if (++accessReads === 1) return; // Deliberately unresolved; the client deadline must settle it.
    await route.fulfill({ json: grantedAccess(["rso_sync"]) });
  });
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => {
    providerReads += 1;
    return route.fulfill({ json: { success: true, snapshot: providerSnapshot(workspace, players, "recovered"), capabilities: { roster: true, availability: true, limitations: [] } } });
  });
  await page.goto("/roster-schedule-optimizer");
  await expect.poll(() => accessReads).toBe(1);
  await page.clock.runFor(15_001);
  await expect(page.getByRole("button", { name: "Retry access check" })).toBeVisible();
  expect(providerReads).toBe(0);
  await page.clock.runFor(3_000);
  await expect.poll(() => accessReads).toBe(2);
  await inSetting(page, "team", async () => { await expect(page.getByRole("button", { name: "Refresh provider" })).toBeEnabled(); });
  await expect.poll(() => providerReads).toBe(1);
  await expect(page.getByRole("button", { name: "Retry access check" })).toHaveCount(0);
  expect((await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent).toEqual(workspace.intent);
});

test("RSO inputs reuse connected answers on reload without selecting a plan or certifying a missing allowance", async ({ page }) => {
  await installPlanningClock(page, { time: new Date("2026-10-12T11:50:00Z") });
  await signIn(page);
  // The drop needs a known, fresh ownership below the 50% cutoff (c868bdee3; retention.ts dropEligible).
  const players = [{ ...fixturePlayer(1, "Owned Center", "CAR"), ownership: 5 }, fixturePlayer(2, "Available Center", "CAR"), fixturePlayer(3, "Other Center", "CAR")];
  const workspace = connectedWorkspace(players);
  workspace.intent = { ...workspace.intent, steps: [], protectedPlayerIds: [], excludedPlayerIds: [] };
  workspace.lockedAssignments = [];
  workspace.rules = { ...workspace.rules, rosterSlots: { C: 1, BN: 0 },
    periods: workspace.rules.periods.map(period => ({ ...period, id: "yahoo-week-1", source: "provider" })) };
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  const game = fixtureGame("input-confirmation", "2026-10-12", "CAR");
  const forecasts = players.map((player, index) => fixtureForecast(player, game, [1, 8, 4][index]));
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: grantedAccess() }));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games: [game], forecasts, evidence: {} } } }));
  let reads = 0, missingAllowance = false;
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => {
    const snapshot = providerSnapshot(workspace, players, `input-confirmation-${++reads}`);
    snapshot.games = [game];
    snapshot.forecasts = forecasts;
    snapshot.rules = { ...snapshot.rules, periods: snapshot.rules.periods.map(period => ({ ...period, remaining: missingAllowance ? null : 2 })) };
    snapshot.evidence = {
      schedule: { source: "Complete synthetic provider schedule", asOf: workspace.context.asOf, seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] },
      [INFERRED_ACQUISITION_TIMING_KEY]: { source: INFERRED_ACQUISITION_TIMING_SOURCE, asOf: null, seasonId: workspace.context.seasonId, completeness: "partial", limitations: ["Same-day add timing is inferred."] },
    };
    return route.fulfill({ json: { success: true, snapshot, capabilities: { roster: true, availability: true, rules: false, matchup: false, acquisitions: true, limitations: [] } } });
  });
  await page.goto("/roster-schedule-optimizer");
  const candidates = page.getByRole("region", { name: "Candidates and detail" });
  const card = candidates.locator('[data-rso-candidate-id="fhfh:2"]');
  const useSwap = card.getByRole("button", { name: /^Choose this move:/ });
  await expect(useSwap).toBeDisabled();
  await expect(page.getByRole("button", { name: "Confirm planning inputs", exact: true })).toHaveCount(0);
  await expect(card.getByText("Net Pts", { exact: true }).locator("..").locator("strong")).toHaveText("+7");
  for (const name of ["Confirm same-day adds", "Confirm weekly acquisition reset"]) {
    await page.getByRole("group", { name: "Next step" }).getByRole("button", { name, exact: true }).click();
  }
  await expect(useSwap).toBeEnabled();
  expect((await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent.steps).toEqual([]);
  await page.reload();
  await expect(useSwap).toBeEnabled();
  await expect(candidates.getByRole("button", { name: /^Confirm / })).toHaveCount(0);
  expect((await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent.steps).toEqual([]);
  missingAllowance = true;
  await inSetting(page, "team", async () => { await page.getByRole("button", { name: "Refresh provider", exact: true }).click(); });
  // Adds used per pickup is still set, so the banner names only the missing Adds left.
  await expect(candidates).toContainText("Enter how many adds you have left this week.");
  await expect(candidates.getByRole("button", { name: /^Confirm / })).toHaveCount(0);
  await expect(useSwap).toHaveCount(0);
  expect((await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent.steps).toEqual([]);
});

async function openCompact(page: Page, count: number) {
  const fixture = compactWorkspace(count);
  await setPlanningTime(page, new Date("2026-10-07T12:00:00Z"));
  await seedWorkspace(page, fixture.workspace);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: fixture.players, games: fixture.games, forecasts: [], evidence: {} } } }));
  await page.goto("/roster-schedule-optimizer");
  return fixture;
}

for (const count of [19, 20, 29]) {
  test(`FR18 desktop 1440×900 keeps ${count} roster slots in one workspace with at most 20 visible slot rows`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openCompact(page, count);
    await showScheduleView(page, "player");
    const table = page.getByRole("table", { name: "Individual player weekly schedule" });
    await expect(table.locator("tr[data-player-id]")).toHaveCount(count);
    // Roster, players and available panels share the one workspace.
    await expect(page.getByRole("heading", { name: "My Roster" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Optimized Week" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Best Fit Available" })).toBeVisible();
    const layout = await table.evaluate(node => {
      const viewport = node.parentElement!.getBoundingClientRect();
      const bodyTop = Math.max(viewport.top, node.querySelector("thead")!.getBoundingClientRect().bottom);
      const rows = [...node.querySelectorAll("tr[data-compact-row]:not([hidden])")];
      const visible = rows.filter(row => { const box = row.getBoundingClientRect(); return box.top >= bodyTop && box.bottom <= viewport.bottom; }).length;
      const labels = [...node.querySelectorAll("tbody")].map(group => group.querySelector("[data-position-label] > span")?.textContent?.trim() ?? null);
      return { visible, labels, scrolls: node.parentElement!.scrollHeight > node.parentElement!.clientHeight + 1 };
    });
    expect(layout.visible).toBeGreaterThan(0);
    expect(layout.visible).toBeLessThanOrEqual(20);
    // Every position group carries its internal label.
    expect(layout.labels.length).toBeGreaterThanOrEqual(6);
    expect(layout.labels.every(label => typeof label === "string" && label.length > 0)).toBe(true);
    if (count > 20) expect(layout.scrolls).toBe(true);
    // Unknown-projection reasons for many players stay one click away instead of pushing the roster down.
    const why = page.locator("details").filter({ has: page.locator("summary", { hasText: /^Projected points are unknown for \d+ players$/ }) });
    await expect(why).toHaveCount(1);
    await expect(why).not.toHaveAttribute("open", "");
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`fr18-desktop-${count}-slots.png`) });
  });
}

test("FR18 mobile tabs reach itinerary, roster, candidates and matchup without overflow", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompact(page, 20);
  const tabs = page.getByRole("navigation", { name: "Workspace views" });
  await expect(tabs).toBeVisible();
  const regions = [["Week", "Week"], ["Roster", "Roster and setup"], ["Candidates", "Candidates and detail"], ["Matchup", "Matchup"]] as const;
  for (const [tab, region] of regions) {
    await tabs.getByRole("button", { name: tab, exact: true }).click();
    for (const [, other] of regions) expect(await page.getByRole("region", { name: other, exact: true }).isVisible(), `${other} visible on ${tab}`).toBe(other === region);
    if (tab === "Roster") {
      // The first roster player is on the first screen, above the bottom navigation.
      const first = await page.getByRole("region", { name: "Roster and setup" }).getByRole("button", { name: /^Compact Surname1(?!\d)/ }).first().boundingBox();
      expect(first).not.toBeNull();
      expect(first!.y + first!.height).toBeLessThanOrEqual(844 - 70);
    }
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`fr18-mobile-${tab.toLowerCase()}.png`) });
  }
});

test("FR18 continuity: refresh, Undo and reopen keep the selected move, locks and Undo visible", async ({ page }, testInfo) => {
  await installPlanningClock(page, { time: new Date("2026-10-12T11:50:00Z") });
  await signIn(page);
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), { ...fixturePlayer(2, "Bravo Center", "NJD"), availability: "free_agent" as const }, fixturePlayer(3, "Charlie Wing", "BOS")];
  const workspace = connectedWorkspace(players);
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: grantedAccess() }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ json: { data: null } }));
  await page.route("**/api/v1/roster-schedule-optimizer/league-settings**", route => route.fulfill({ status: 503, json: { error: { code: "league_settings_unavailable" } } }));
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players, games: [], forecasts: [], evidence: {} } } }));
  let reads = 0;
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => {
    reads += 1;
    return route.fulfill({ json: { success: true, snapshot: providerSnapshot(workspace, players, `fr18-${reads}`), capabilities: { roster: true, availability: true, limitations: [] } } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  await expect.poll(() => reads).toBe(1);
  await expect(page.getByText("Updated from Yahoo. Your selected moves are kept.")).toBeVisible();
  // Selected steps are listed in the Plan details view.
  await showScheduleView(page, "details");
  await expect(page.getByText("ADD Bravo Center", { exact: true })).toBeVisible();
  await inSetting(page, "goalie-plan", async () => { await page.getByRole("combobox", { name: "Plan for the minimum" }).selectOption("cover"); });
  await expect.poll(async () => (await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent.goalieCoverage).toBe("cover");
  await inSetting(page, "team", async () => { await page.getByRole("button", { name: "Refresh provider" }).click(); });
  await expect.poll(() => reads).toBe(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent.goalieCoverage).toBe("accept_risk");
  // Goalie timing only shows while covering the minimum.
  await inSetting(page, "goalie-plan", async () => { await page.getByRole("combobox", { name: "Plan for the minimum" }).selectOption("cover");
    await page.getByRole("combobox", { name: "Goalie starts" }).selectOption({ index: 1 }); });
  await expect.poll(async () => (await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent.goalieWindow).not.toBe("any");
  await page.reload();
  await expect.poll(() => reads).toBe(3);
  await expect(page.getByRole("group", { name: "My Roster views" }).getByText("1 player", { exact: true })).toBeAttached();
  // After reopen the selected move, its lock and the Undo history are all still on screen.
  await showScheduleView(page, "details");
  await expect(page.getByText("ADD Bravo Center", { exact: true })).toBeVisible();
  expect((await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).lockedAssignments).toEqual(workspace.lockedAssignments);
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("fr18-continuity-reopen.png") });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await savedWorkspace(page, RSO_FIXTURE_PRINCIPAL)).intent.goalieWindow).toBe("any");
  await expect(page.getByText("ADD Bravo Center", { exact: true })).toBeVisible();
});

test("returning to the tab keeps the page mounted, its view and selection (hide, wait, show, focus)", async ({ page }, testInfo) => {
  await installPlanningClock(page, { time: new Date("2026-10-12T11:50:00Z") });
  await signIn(page);
  const players = [fixturePlayer(1, "Alpha Center", "CAR"), { ...fixturePlayer(2, "Bravo Center", "NJD"), availability: "free_agent" as const }, fixturePlayer(3, "Charlie Wing", "BOS")];
  const workspace = connectedWorkspace(players);
  await seedWorkspace(page, workspace, RSO_FIXTURE_PRINCIPAL);
  await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: grantedAccess() }));
  await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ json: { data: null } }));
  await page.route("**/api/v1/roster-schedule-optimizer/league-settings**", route => route.fulfill({ status: 503, json: { error: { code: "league_settings_unavailable" } } }));
  let dataReads = 0;
  await routeCurrentPlanning(page, route => { dataReads += 1; return route.fulfill({ json: { success: true, data: { players, games: [], forecasts: [], evidence: {} } } }); });
  let reads = 0;
  await page.route("**/api/v1/roster-schedule-optimizer/provider", route => {
    reads += 1;
    return route.fulfill({ json: { success: true, snapshot: providerSnapshot(workspace, players, `return-${reads}`, new Date(Date.now()).toISOString()), capabilities: { roster: true, availability: true, limitations: [] } } });
  });
  const events: string[] = [];
  page.on("console", message => { if (message.text().startsWith("PROBE")) events.push(message.text()); });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/roster-schedule-optimizer");
  await expect.poll(() => reads).toBe(1);
  await showScheduleView(page, "details");
  await expect(page.getByText("ADD Bravo Center", { exact: true })).toBeVisible();
  await page.evaluate(() => { (document.querySelector('[aria-label="Planning command bar"]') as HTMLElement).dataset.mountProbe = "kept"; });
  const visibility = (value: "visible" | "hidden") => page.evaluate(value => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value }); document.dispatchEvent(new Event("visibilitychange")); }, value);
  await visibility("hidden"); await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.clock.fastForward(2 * 60 * 60_000);
  await visibility("visible"); await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  // One Yahoo read per accepted load (b7b76eb45): returning to the tab doesn't read Yahoo again.
  await page.waitForTimeout(1500);
  expect(reads).toBe(1);
  const kept = await page.evaluate(() => (document.querySelector('[aria-label="Planning command bar"]') as HTMLElement | null)?.dataset.mountProbe ?? null);
  await page.screenshot({ path: testInfo.outputPath("tab-return.png") });
  console.log("PROBE result", JSON.stringify({ kept, reads, dataReads, events }));
  expect(kept, "the RSO tree was remounted on tab return").toBe("kept");
  await expect(page.getByRole("group", { name: "Schedule view", exact: true }).getByRole("button", { name: "Plan", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("ADD Bravo Center", { exact: true })).toBeVisible();
});


// UI batch 1: Bench days tab, goalie cell height, Top five team schedules (TJ live test, 2026-10-26).
async function openUiBatch(page: Page) {
  const fixture = compactWorkspace(20);
  await setPlanningTime(page, new Date("2026-10-07T12:00:00Z"));
  await seedWorkspace(page, fixture.workspace);
  await routeTeamSchedule(page, "2026-10-05", "2026-10-12", "2026-10-07T06:00:00Z", ["2026-10-08"]);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: fixture.players, games: fixture.games, forecasts: [], evidence: {},
    matchupWeeks: [{ gameKey: "fixture-2026", week: 1, startDate: "2026-10-05", endDate: "2026-10-11" }] } } }));
  await page.goto("/roster-schedule-optimizer");
}
// next/image decodes asynchronously; a page screenshot can catch a loaded logo before it is painted.
const logosLoaded = (page: Page) => expect.poll(() => page.getByRole("group", { name: "Top team schedule cards" }).locator("img")
  .evaluateAll(async images => images.length > 0 && (await Promise.all(images.map(image => (image as HTMLImageElement).decode().then(() => true, () => false)))).every(Boolean)
    && images.every(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
// Desktop shows one row per team below the panels; phones scroll five cards sideways.
async function expectTeamCards(page: Page, layout: "rows" | "cards") {
  const cards = page.getByRole("group", { name: "Top team schedule cards" });
  await expect(cards.locator("article")).toHaveCount(5);
  // The strip sits below the panels, so its lazy logos load only once it is on screen.
  await cards.scrollIntoViewIfNeeded();
  await logosLoaded(page);
  const first = await cards.locator("article").first().evaluate(card => {
    const band = card.querySelector("[data-team-band]") as HTMLElement;
    const score = [...card.querySelectorAll("small")].find(node => node.textContent === "Score")!.getBoundingClientRect();
    const gp = [...card.querySelectorAll("small")].find(node => node.textContent === "GP")!.getBoundingClientRect();
    const days = card.querySelectorAll("b[data-game] img").length;
    const dayBox = card.querySelector("b")!.getBoundingClientRect();
    const offNight = card.querySelector('b[data-off-night="true"]') as HTMLElement | null;
    return { team: band.textContent, background: getComputedStyle(band).backgroundColor, color: getComputedStyle(band).color,
      writing: getComputedStyle(band.querySelector("strong")!).writingMode, scoreAboveGp: score.bottom <= gp.top + 1, logos: days,
      bandMatchesDay: Math.abs(band.getBoundingClientRect().height - dayBox.height) <= 2,
      offNightBackground: offNight ? getComputedStyle(offNight).backgroundColor : null, letters: [...card.querySelectorAll("b[data-game]")].some(node => /^[HA]$/.test(node.textContent ?? "")) };
  });
  expect(first.team).toMatch(/^[A-Z]{3}$/);
  expect(first.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(first.writing).toBe(layout === "rows" ? "horizontal-tb" : "vertical-rl");
  // Phone cards stack Score above GP. Desktop rows label Score / GP / OFF once in the header (TJ 2026-12-19), so the
  // per-row labels are visually hidden and have no position to compare.
  if (layout === "cards") expect(first.scoreAboveGp).toBe(true);
  // A row's team label is as tall as its day boxes: the shared weekday header sits above the rows, not inside the first one.
  if (layout === "rows") expect(first.bandMatchesDay).toBe(true);
  expect(first.logos).toBeGreaterThan(0);
  expect(first.letters).toBe(false);
  if (first.offNightBackground !== null) expect(first.offNightBackground).not.toBe("rgba(0, 0, 0, 0)");
  // The busy day (9 games) is not an off-night for anyone.
  await expect(cards.locator('[aria-label^="Oct 8:"] b[data-off-night="true"]')).toHaveCount(0);
  await expect(cards.locator('b[data-off-night="true"]').first()).toBeVisible();
}

test("UI batch 1 desktop: team schedule cards, Bench days tab and goalie cell height", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openUiBatch(page);
  // Both rest as title-bar buttons (TJ #522); one click opens each, and neither folds the other.
  await expect(page.getByRole("group", { name: "Top team schedule cards" })).toBeHidden();
  // Opened and folded from the keyboard, the focus stays on the button that takes over.
  for (const panel of ["rso-team-schedules"]) {
    const toggle = page.locator(`button[aria-controls="${panel}"]:visible`); await toggle.focus();
    for (const open of ["true", "false"]) { await page.keyboard.press("Enter"); await expect(toggle).toHaveAttribute("aria-expanded", open); await expect(toggle).toBeFocused(); }
  }
  await page.locator('button[aria-controls="rso-team-schedules"]:visible').click();
  await expectTeamCards(page, "rows");
  await openSetting(page, "team"); await closeSettings(page);
  await expectTeamCards(page, "rows");
  // The message area shows its outline under the mouse only while it holds a message.
  const rail = page.getByRole("group", { name: "Status messages" }); await rail.locator("..").hover();
  expect(await rail.evaluate(node => { const says = [...node.children].some(child => !child.matches('[hidden], [class*="toastSlot"]'));
    return { says, outlined: getComputedStyle(node).borderTopColor !== "rgba(0, 0, 0, 0)" }; })).toEqual({ says: false, outlined: false });
  // Side by side, every logo and opponent stays inside its own day.
  expect(await page.getByRole("group", { name: "Top team schedule cards" }).locator("b[data-game]").evaluateAll(cells => cells.filter(cell => {
    const box = cell.getBoundingClientRect(), parts = [...cell.children].map(part => part.getBoundingClientRect());
    return parts.some(part => part.left < box.left - 0.5 || part.right > box.right + 0.5) || (parts.length > 1 && parts[0].right > parts[1].left + 0.5);
  }).map(cell => cell.parentElement!.getAttribute("aria-label")))).toEqual([]);
  await page.getByRole("group", { name: "Top team schedule cards" }).screenshot({ path: testInfo.outputPath("ui1-team-schedules-1440.png") });
  // Active/Bench (the bench-days view) is its own tab, closed by default.
  const benchTab = page.getByRole("group", { name: "My Roster views" }).getByRole("button", { name: "Active/Bench" });
  await expect(benchTab).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("region", { name: "Bench days" })).toHaveCount(0);
  await logosLoaded(page);
  await page.screenshot({ path: testInfo.outputPath("ui1-desktop-1440.png") });
  await benchTab.click();
  await expect(page.getByRole("region", { name: "Bench days" })).toBeVisible();
  await logosLoaded(page);
  await page.screenshot({ path: testInfo.outputPath("ui1-desktop-bench-days-1440.png") });
  await expect(page.locator("#rso-bench-days")).toBeVisible();
  await expect(page.locator('[aria-label="Roster and setup"] [class*="rosterRow"]')).toHaveCount(0);
  await page.getByRole("group", { name: "My Roster views" }).getByRole("button", { name: "Roster list" }).click();
  await expect(page.locator('[aria-label="Roster and setup"] [class*="rosterRow"]')).toHaveCount(20);
  // Every cell shares one height, 40 px or as little as 36 px where the lineup needs the room (TJ #522); at 1440 the "if starts" points
  // move to the expected points' tooltip so the name keeps the top line.
  await showScheduleView(page, "position");
  const heights = await page.evaluate(() => {
    const height = (position: string) => [...document.querySelectorAll(`[data-position="${position}"] [class*="cellButton"], [data-position="${position}"] [class*="cellBody"]`)]
      .map(node => Math.round(node.getBoundingClientRect().height)).filter(Boolean);
    return { goalie: height("G"), center: height("C") };
  });
  expect(heights.goalie.length).toBeGreaterThan(0);
  expect(heights.center.length).toBeGreaterThan(0);
  expect(new Set([...heights.goalie, ...heights.center]).size).toBe(1);
  expect(heights.center[0]).toBeGreaterThanOrEqual(36); expect(heights.center[0]).toBeLessThanOrEqual(40);
  // The goalie name keeps room beside the stacked expected / if-starts points.
  const goalieName = await page.locator('[data-position="G"] [class*="cellButton"] [class*="_name__"]').first().evaluate(node => node.getBoundingClientRect().width);
  expect(goalieName).toBeGreaterThan(20);
  await page.locator('[data-position="G"]').first().screenshot({ path: testInfo.outputPath("ui1-goalie-cells-1440.png") });
  await expectNoPageOverflow(page);
});

test("UI batch 1 mobile: team schedule cards and Bench days tab at 390 px", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openUiBatch(page);
  const context = page.locator("section").filter({ has: page.getByRole("heading", { name: /^Top 5 team schedules/ }) });
  await page.getByRole("button", { name: /^Top 5 team schedules/ }).click();
  await expectTeamCards(page, "cards");
  await context.screenshot({ path: testInfo.outputPath("ui1-team-schedules-390.png") });
  await page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name: "Roster", exact: true }).click();
  const benchTab = page.getByRole("group", { name: "My Roster views" }).getByRole("button", { name: "Active/Bench" });
  await expect(benchTab).toHaveAttribute("aria-pressed", "false");
  await benchTab.click();
  await expect(page.getByRole("region", { name: "Bench days" })).toBeVisible();
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("ui1-mobile-bench-days-390.png"), fullPage: false });
});
