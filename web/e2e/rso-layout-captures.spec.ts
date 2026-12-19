import { expect, test, type Page } from "@playwright/test";
import { routeCurrentPlanning, RSO_FIXTURE_PRINCIPAL, setPlanningTime, showScheduleView } from "./roster-schedule-optimizer-fixtures";
import { routeTeamSchedule } from "./fixtures/rso-acceptance";
import { writeFileSync } from "node:fs";
import { workspaceStorageKey } from "../lib/rosterScheduleOptimizer/workspace";
import { compactWorkspace, fixtureForecast, fixtureGame, fixturePlayer, grantedAccess, isolateNetwork, seedWorkspace, signIn } from "./fixtures/rso-continuity";

// RSO layout review captures (2026-12-19): matched before/after shots from one fictional fixture.
// Loopback-only network; every API is mocked. Run against an isolated dev server:
//   PLAYWRIGHT_BASE_URL=http://127.0.0.1:<port> PLAYWRIGHT_SKIP_WEB_SERVER=1 RSO_CAPTURE_DIR=<dir> RSO_CAPTURE_TAG=before \
//   npx playwright test e2e/rso-layout-captures.spec.ts
const OUT = process.env.RSO_CAPTURE_DIR;
const TAG = process.env.RSO_CAPTURE_TAG ?? "shot";
test.skip(!OUT, "RSO_CAPTURE_DIR is not set; this spec only writes review captures.");

type State = "populated" | "clean" | "blocked" | "empty" | "yahoo" | "noTopFive" | "goalie";
const STATES: State[] = ["populated", "clean", "blocked", "empty", "yahoo", "noTopFive"];
const TEAMS = ["NJD", "NYI", "TOR", "BOS", "MTL", "TBL"];

function fixture(state: State) {
  const base = compactWorkspace(20);
  const players = base.players.map((player, index) => ({ ...player, teamAbbreviation: TEAMS[index % TEAMS.length] }));
  const freeAgents = Array.from({ length: 6 }, (_, index) => ({ ...fixturePlayer(100 + index, `Free Agent${index + 1}`, TEAMS[(index + 2) % TEAMS.length]),
    availability: "free_agent" as const, eligiblePositions: [["C", "LW"], ["RW"], ["D"], ["LW", "RW"], ["C"], ["D"]][index], ownership: 10 + index * 4 }));
  const all = [...players, ...freeAgents];
  const days = Array.from({ length: 7 }, (_, index) => `2026-10-${String(index + 5).padStart(2, "0")}`);
  const games = TEAMS.flatMap((team, teamIndex) => days.filter((_, dayIndex) => (dayIndex + teamIndex) % 2 === 0).map(day => fixtureGame(`${team}-${day}`, day, team)));
  // Forecasts expire at puck drop; only games after the fixture clock carry one.
  const forecasts = all.flatMap((player, index) => games.filter(game => game.teamAbbreviation === player.teamAbbreviation && (process.env.RSO_ALL_FORECASTS ? true : game.date >= "2026-10-07")).map(game => fixtureForecast(player, game, 0.2 + (index % 5) * 0.1)));
  const workspace = { ...base.workspace, manualPlayers: all, context: { ...base.workspace.context, leagueId: "Fixture League" } };
  workspace.roster = state === "empty" ? [] : base.workspace.roster;
  if (state === "blocked") workspace.rules = { ...workspace.rules, acquisitionCost: null, periods: workspace.rules.periods.map(period => ({ ...period, remaining: null, source: "unknown" as const })) };
  // goalie: a league goalie minimum, so the Goalie starts summary card renders.
  if (state === "goalie") workspace.rules = { ...workspace.rules, goalieMinimum: { ...workspace.rules.goalieMinimum, required: 3, credited: null } };
  if (state === "yahoo") {
    workspace.context = { ...workspace.context, provider: "yahoo", leagueId: "fixture-league", teamId: "fixture-team" };
    workspace.manualPlayers = [];
  }
  return { workspace, players: all, games, forecasts };
}

async function open(page: Page, state: State, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await isolateNetwork(page);
  const data = fixture(state);
  const principal = state === "yahoo" ? RSO_FIXTURE_PRINCIPAL : null;
  if (state === "yahoo") {
    await signIn(page);
    await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: grantedAccess() }));
    await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ json: { data: null } }));
    await page.route("**/rest/v1/external_teams**", route => route.fulfill({ json: [{ id: "fixture-team", external_league_id: "fixture-league", team_name: "Fixture Team",
      provider: "yahoo", team_metadata: { is_owned: true }, external_leagues: { league_name: "Fixture League" } }] }));
    await page.route("**/api/v1/roster-schedule-optimizer/provider", route => route.fulfill({ json: { success: true,
      snapshot: { id: "fixture-yahoo", context: data.workspace.context, players: data.players, roster: data.workspace.roster, rules: data.workspace.rules, lockedAssignments: [],
        games: data.games, forecasts: [], realized: {}, opponent: null,
        evidence: { roster: { source: "Fixture Yahoo roster", asOf: "2026-10-07T12:00:00Z", seasonId: 20262027, completeness: "complete", limitations: [] } } },
      capabilities: { roster: true, availability: true, rules: true, matchup: false, acquisitions: false, limitations: [] } } }));
  } else {
    await page.route("**/api/v1/roster-schedule-optimizer/access", route => route.fulfill({ json: { data: { eligible: false, capabilities: [], grantingSources: [], expiresAt: null, reason: "manual" } } }));
    await page.route("**/api/v1/roster-schedule-optimizer/workspace?**", route => route.fulfill({ status: 401, json: { error: "unauthorized" } }));
  }
  await setPlanningTime(page, new Date("2026-10-07T12:00:00Z"));
  await seedWorkspace(page, data.workspace, principal);
  // noTopFive: the schedule cache read fails, so the Top 5 strip returns null and the band must cope.
  if (state === "noTopFive") await page.route("**/api/v1/roster-schedule-optimizer/schedule?**", route => route.fulfill({ status: 503, json: { success: false } }));
  else await routeTeamSchedule(page, "2026-10-05", "2026-10-12", "2026-10-07T06:00:00Z", ["2026-10-08"]);
  await routeCurrentPlanning(page, route => route.fulfill({ json: { success: true, data: { players: data.players, games: data.games, forecasts: data.forecasts, evidence: {},
    matchupWeeks: [{ gameKey: "fixture-2026", week: 1, startDate: "2026-10-05", endDate: "2026-10-11" }] } } }));
  if (process.env.RSO_CAPTURE_DEBUG) page.on("console", message => { if (message.text().includes("TOP5")) console.log(message.text()); });
  if (process.env.RSO_CAPTURE_DEBUG) page.on("request", request => { if (request.url().includes("roster-schedule-optimizer")) console.log("REQ", request.method(), request.url().slice(0, 180)); });
  await page.goto("/roster-schedule-optimizer");
  await expect(page.getByRole("heading", { name: "Roster Schedule Optimizer", level: 1 })).toBeVisible();
  await expect(page.locator("[aria-label=\"Roster and setup\"]")).toBeAttached();
  if (!["empty", "noTopFive"].includes(state)) await page.locator("#rso-team-schedules-title").waitFor({ state: "attached", timeout: 15_000 }).catch(() => console.log(`no top-5 strip for ${state} ${width}`));
  await page.waitForTimeout(1500);
  // clean: answer the manual-league confirmations through the page itself (local workspace only), so no gate remains.
  if (state === "clean") for (let round = 0; round < 4; round++) {
    // The Confirm buttons sit in a Planner Setup panel that may be hidden; click them through the DOM.
    const confirm = page.locator("button").filter({ hasText: /^Confirm / }).first();
    if (!await confirm.count()) break;
    await confirm.evaluate(node => (node as HTMLButtonElement).click());
    await page.waitForTimeout(800);
  }
  // next/image decodes asynchronously; wait for team logos before the shot.
  await page.locator("img").evaluateAll(images => Promise.race([Promise.all(images.map(image => { (image as HTMLImageElement).loading = "eager"; return (image as HTMLImageElement).decode().catch(() => undefined); })), new Promise(resolve => setTimeout(resolve, 5000))]));
  return { principal };
}

/** Text evidence for identical outputs: summary, slot grid, candidate cards, roster rows, saved workspace, focus order. */
async function dump(page: Page, state: State, name: string, principal: string | null) {
  const text = (selector: string) => page.locator(selector).evaluateAll(nodes => nodes.map(node => (node as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
  const evidence = {
    summary: await text('[aria-label="Plan summary"] article, [aria-label="Lineup comparison"], [class*="goalieChip"]'),
    grid: await text('table[aria-label="Lineup by position"] tbody tr'),
    cards: await text('[aria-label="Candidate browser"] article'),
    rosterRows: await page.locator('[aria-label="Roster and setup"] [class*="rosterRow"]').count(),
    workspace: await page.evaluate(key => localStorage.getItem(key), workspaceStorageKey(principal)),
    focus: [] as string[],
  };
  const order: string[] = [];
  await page.locator("body").focus();
  for (let index = 0; index < 60; index++) {
    await page.keyboard.press("Tab");
    order.push(await page.evaluate(() => { const node = document.activeElement as HTMLElement | null; if (!node || node === document.body) return "body";
      const label = node.getAttribute("aria-label") ?? node.innerText?.replace(/\s+/g, " ").trim().slice(0, 40) ?? ""; return `${node.tagName.toLowerCase()}:${label}`; }));
  }
  evidence.focus = order;
  writeFileSync(`${OUT}/${TAG}-${state}-${name}.json`, JSON.stringify(evidence, null, 2));
}

const VIEWPORTS: Array<[string, number, number]> = [["1440", 1440, 900], ["1920", 1920, 1080], ["390", 390, 844], ["768", 768, 1024], ["1024", 1024, 768], ["1180", 1180, 820], ["1600", 1600, 900]];
for (const state of [...STATES, "goalie"] as State[]) {
  for (const [name, width, height] of VIEWPORTS) {
    test(`capture ${state} ${name}`, async ({ page }) => {
      const { principal } = await open(page, state, width, height);
      await page.screenshot({ path: `${OUT}/${TAG}-${state}-${name}.png`, fullPage: true });
      const frame = await page.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
        topFive: document.querySelector("#rso-team-schedules-title")?.getBoundingClientRect().top ?? null }));
      console.log(`frame ${state} ${name} ${JSON.stringify(frame)}`);
      if (name !== "1920") await dump(page, state, name, principal);
    });
  }
}

// Superstyle pass 0: the rendered toenail detector (accent edge thinner than the radius it meets), copied from the
// superstyle skill's toenails.cjs so it runs on this fixture. Disclosures are opened so their rails are measured too.
function toenails() {
  const px = (value: string) => parseFloat(value) || 0;
  const out: string[] = [];
  const sides = [["left", "borderTopLeftRadius", "borderBottomLeftRadius"], ["right", "borderTopRightRadius", "borderBottomRightRadius"],
    ["top", "borderTopLeftRadius", "borderTopRightRadius"], ["bottom", "borderBottomLeftRadius", "borderBottomRightRadius"]] as const;
  for (const el of document.querySelectorAll<HTMLElement>("body *")) {
    const box = el.getBoundingClientRect();
    if (box.width < 8 || box.height < 8) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none") continue;
    const w: Record<string, number> = { left: px(s.borderLeftWidth), right: px(s.borderRightWidth), top: px(s.borderTopWidth), bottom: px(s.borderBottomWidth) };
    const c: Record<string, string> = { left: s.borderLeftColor, right: s.borderRightColor, top: s.borderTopColor, bottom: s.borderBottomColor };
    const st: Record<string, string> = { left: s.borderLeftStyle, right: s.borderRightStyle, top: s.borderTopStyle, bottom: s.borderBottomStyle };
    const cls = (typeof el.className === "string" ? el.className : "").split(" ").filter(Boolean).slice(0, 2).join(".");
    for (const [side, ra, rb] of sides) {
      if (!w[side] || st[side] === "none" || /rgba\(0, 0, 0, 0\)/.test(c[side])) continue;
      const others = Object.keys(w).filter(key => key !== side);
      const drawn = others.filter(key => w[key] > 0 && st[key] !== "none");
      const thicker = others.every(key => w[side] > w[key]);
      const uniqueColour = drawn.length >= 2 && drawn.every(key => c[key] === c[drawn[0]]) && c[drawn[0]] !== c[side];
      if (!thicker && drawn.length !== 0 && !uniqueColour) continue;
      const radius = Math.max(px(s[ra]), px(s[rb]));
      if (radius > w[side] + 0.5) out.push(`${el.tagName.toLowerCase()}.${cls} ${side} ${w[side]}px vs ${radius}px "${(el.textContent ?? "").trim().slice(0, 40)}"`);
    }
    if (s.boxShadow.includes("inset")) for (const part of s.boxShadow.split(/,(?![^(]*\))/)) {
      if (!part.includes("inset")) continue;
      const nums = (part.replace(/rgba?\([^)]*\)|color\([^)]*\)/g, "").match(/-?\d+(\.\d+)?px/g) ?? []).map(px);
      const [x = 0, y = 0, blur = 0, spread = 0] = nums, rail = Math.max(Math.abs(x), Math.abs(y)), radius = Math.max(px(s.borderTopLeftRadius), px(s.borderTopRightRadius));
      if (rail > 0 && blur === 0 && spread === 0 && radius > rail + 0.5) out.push(`${el.tagName.toLowerCase()}.${cls} inset ${rail}px vs ${radius}px`);
    }
  }
  return out;
}
for (const state of STATES) for (const [name, width, height] of [["1440", 1440, 900], ["390", 390, 844]] as const) {
  test(`toenails ${state} ${name}`, async ({ page }) => {
    await open(page, state, width, height);
    const closed = await page.evaluate(toenails);
    await page.evaluate(() => document.querySelectorAll("details").forEach(node => { (node as HTMLDetailsElement).open = true; }));
    await page.waitForTimeout(300);
    const opened = await page.evaluate(toenails);
    console.log(`toenails ${state} ${name}: ${JSON.stringify([...new Set([...closed, ...opened])])}`);
  });
}

// Control inventory: every rendered control with its accessible name, state and the region it sits in (all disclosures open).
for (const state of STATES) test(`inventory ${state}`, async ({ page }) => {
  await open(page, state, 1440, 900);
  await page.evaluate(() => document.querySelectorAll("details").forEach(node => { (node as HTMLDetailsElement).open = true; }));
  await page.waitForTimeout(400);
  const controls = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main button, main select, main input, main textarea, main summary, main a[href]")].map(node => {
    const region = node.closest("[aria-label], details")!;
    const where = [...(function* () { let at: Element | null = node.parentElement; while (at && at.tagName !== "MAIN") { if (at.tagName === "DETAILS") yield `details:${at.querySelector(":scope > summary")?.textContent?.trim().slice(0, 40)}`;
      else if (at.getAttribute("aria-label")) yield at.getAttribute("aria-label"); at = at.parentElement; } })()].reverse().join(" > ");
    const label = node.getAttribute("aria-label") ?? (node.closest("label")?.innerText ?? node.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    return { tag: node.tagName.toLowerCase(), type: (node as HTMLInputElement).type ?? "", label, id: node.id || undefined, disabled: (node as HTMLButtonElement).disabled || node.closest("fieldset:disabled") !== null || undefined,
      visible: node.getClientRects().length > 0, where: where || (region ? "" : "") };
  }));
  writeFileSync(`${OUT}/inventory-${state}.json`, JSON.stringify(controls, null, 1));
});

// Planner Setup tabs, one shot per tab (desktop), with the attention badges as rendered.
for (const state of ["yahoo", "blocked", "clean"] as State[]) test(`tabs ${state}`, async ({ page }) => {
  await open(page, state, 1440, 900);
  const tablist = page.getByRole("tablist", { name: "Planner setup" });
  if (!await tablist.count()) { console.log(`no planner tabs for ${state}`); return; }
  for (const name of ["workspace", "league", "acquisitions", "locks", "filters"]) {
    const tab = page.locator(`#rso-setup-tab-${name}`);
    await tab.click();
    await page.locator('section[aria-labelledby="rso-planner-setup-title"]').screenshot({ path: `${OUT}/${TAG}-tab-${state}-${name}.png` });
    console.log(`tab ${state} ${name}: ${await tab.evaluate(node => node.textContent)} | ${await tab.getAttribute("aria-selected")}`);
  }
});

// Blocking cue → setting: Best Fit's one-line cue opens the badged tab and focuses the field; badge names read in full.
test("deep link blocked", async ({ page }) => {
  await open(page, "blocked", 1440, 900);
  const names = await page.getByRole("tab").evaluateAll(tabs => tabs.map(tab => `${tab.textContent} [${tab.getAttribute("aria-selected")}]`));
  const accessible = [] as string[];
  for (const tab of await page.getByRole("tab").all()) accessible.push((await tab.evaluate(node => node.id)) + " → " + await page.evaluate(id => { const el = document.getElementById(id)!; return el.innerText.replace(/\s+/g, " "); }, await tab.evaluate(node => node.id)));
  const cue = page.locator("#rso-swap-reason");
  console.log("cue:", await cue.textContent(), "| use-swap describedby →", await page.locator('[aria-describedby="rso-swap-reason"]').count());
  const link = page.locator('[aria-label="Candidates and detail"] p[role="note"] button');
  console.log("cue link:", await link.textContent());
  await link.click();
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ selected: document.querySelector('[role="tab"][aria-selected="true"]')?.id, focus: document.activeElement?.closest("label")?.textContent?.slice(0, 40) ?? document.activeElement?.tagName }));
  console.log("tabs:", JSON.stringify(names), "| after click:", JSON.stringify(after));
  console.log(await page.getByRole("tablist", { name: "Planner setup" }).ariaSnapshot());
  // Confirm the open rule, then the cue moves to the next issue (acquisitions) and its link opens that tab.
  await page.getByRole("button", { name: "Confirm manual lineup settings" }).first().click();
  await page.waitForTimeout(800);
  console.log("cue now:", await page.locator("#rso-swap-reason").textContent(), "| link:", await link.textContent());
  await link.click();
  await page.waitForTimeout(300);
  console.log("after 2nd:", JSON.stringify(await page.evaluate(() => ({ selected: document.querySelector('[role="tab"][aria-selected="true"]')?.id, focus: document.activeElement?.closest("label")?.textContent?.slice(0, 40) ?? document.activeElement?.tagName }))));
  console.log(await page.getByRole("tablist", { name: "Planner setup" }).ariaSnapshot());
});

// Phones: from the Candidates view, the cue link and Find & filter open the collapsed Planner Setup header, switch
// its tab and focus the target, without switching the phone view.
test("deep link phone blocked", async ({ page }) => {
  await open(page, "blocked", 390, 844);
  const header = page.getByRole("button", { name: /^Planner setup/ });
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Candidates", exact: true }).click();
  const link = page.locator('[aria-label="Candidates and detail"] p[role="note"] button');
  await link.click();
  await page.waitForTimeout(400);
  await expect(header).toHaveAttribute("aria-expanded", "true");
  const state = () => page.evaluate(() => ({ tab: document.querySelector('[role="tab"][aria-selected="true"]')?.id, focus: document.activeElement?.id || document.activeElement?.closest("label")?.textContent?.slice(0, 40),
    focusInView: (() => { const r = document.activeElement!.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })(), phoneView: document.querySelector(".mobileActive, [class*='mobileActive']")?.getAttribute("aria-label") }));
  const first = await state();
  console.log("phone cue link:", await link.textContent(), JSON.stringify(first));
  expect(first.tab).toBe("rso-setup-tab-league");
  expect(first.focusInView).toBe(true);
  await page.screenshot({ path: `${OUT}/${TAG}-deeplink-phone-cue.png` });
  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: /Find & filter/ }).first().click();
  await page.waitForTimeout(400);
  const second = await state();
  console.log("phone find & filter:", JSON.stringify(second));
  expect(second.tab).toBe("rso-setup-tab-filters");
  expect(second.focus).toBe("rso-candidate-search");
  expect(second.focusInView).toBe(true);
  await page.screenshot({ path: `${OUT}/${TAG}-deeplink-phone-filters.png` });
});

// ☰ shortcuts (TJ 2026-12-19, #218 item 3): each opens and focuses its matching Planner Setup tab, at desktop and phone.
for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`menu shortcuts ${width}`, async ({ page }) => {
  await open(page, "blocked", width, height);
  const results: Record<string, unknown> = {};
  for (const [item, tab, focus] of [["League settings", "rso-setup-tab-league", "rso-rule-settings"], ["Planning preferences", "rso-setup-tab-league", "rso-goalie-coverage"], ["Filters & options", "rso-setup-tab-filters", "rso-candidate-search"]] as const) {
    const menu = page.getByRole("group", { name: "Planning command bar" }).locator("details:has(> summary[aria-label='Settings and tools'])");
    if (!await menu.evaluate(node => (node as HTMLDetailsElement).open)) await menu.locator("> summary").click();
    await page.getByRole("button", { name: new RegExp(`^${item}`) }).click();
    await page.waitForTimeout(400);
    const state = await page.evaluate(() => ({ tab: document.querySelector('[role="tab"][aria-selected="true"]')?.id, focus: document.activeElement?.id,
      inView: (() => { const r = document.activeElement!.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })(),
      menuOpen: (document.querySelector("summary[aria-label='Settings and tools']")?.parentElement as HTMLDetailsElement | null)?.open }));
    results[item] = state;
    expect(state.tab, item).toBe(tab);
    expect(state.focus, item).toBe(focus);
    expect(state.inView, item).toBe(true);
  }
  console.log(`menu ${width}`, JSON.stringify(results));
});

// Accessibility sweep (axe-core WCAG 2.1 A/AA + best-practice, as superstyle's axe.cjs) and a keyboard sweep (each Tab stop
// must show a focus ring). Fixture states only; runs unchanged against base for before/after counts.
const axeSummary = async (page: Page) => {
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  return page.evaluate(async () => {
    const result = await (window as unknown as { axe: { run: (context: Document, options: unknown) => Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: string[]; any: Array<{ data?: { fgColor?: string; bgColor?: string; contrastRatio?: number } }> }> }> }> } })
      .axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
    return result.violations.map(v => ({ id: v.id, impact: v.impact, count: v.nodes.length, targets: v.nodes.slice(0, 4).map(n => n.target.join(" ") + (n.any[0]?.data?.contrastRatio ? ` [${n.any[0].data.fgColor} on ${n.any[0].data.bgColor} = ${n.any[0].data.contrastRatio}]` : "")) }));
  });
};
for (const state of ["populated", "blocked", "yahoo", "empty"] as State[]) for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`a11y ${state} ${width}`, async ({ page }) => {
  await open(page, state, width, height);
  const report: Record<string, unknown> = { axe: await axeSummary(page) };
  // Planner Setup tabs (layout build only): each panel's contents get the same scan.
  const header = page.getByRole("button", { name: /^Planner setup/ });
  if (await header.count() && await header.getAttribute("aria-expanded") === "false") await header.click();
  const tabs = page.getByRole("tab");
  if (await tabs.count()) {
    const perTab: Record<string, unknown> = {};
    for (const tab of await tabs.all()) { await tab.click(); await page.waitForTimeout(150); perTab[(await tab.getAttribute("id"))!] = await axeSummary(page); }
    report.tabs = perTab;
    if (await header.count()) await header.click();
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.click(1, 1);
  const stops: Array<{ key: string; name: string; ring: boolean }> = [];
  for (let index = 0; index < 150; index++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const node = document.activeElement as HTMLElement | null;
      if (!node || node === document.body) return null;
      if (node.dataset.sweepSeen) return { done: true };
      node.dataset.sweepSeen = "1";
      const pick = (style: CSSStyleDeclaration) => `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}|${style.boxShadow}`;
      const focused = pick(getComputedStyle(node)); node.blur(); const rest = pick(getComputedStyle(node)); node.focus({ preventScroll: true });
      const [outline] = focused.split("|");
      const ring = (outline.split(" ")[0] !== "none" && parseFloat(outline.split(" ")[1]) > 0) || focused !== rest;
      const region = node.closest("[aria-label]")?.getAttribute("aria-label") ?? "";
      return { key: `${node.tagName.toLowerCase()}${node.getAttribute("role") ? `[${node.getAttribute("role")}]` : ""} in ${region}`.slice(0, 80), name: (node.getAttribute("aria-label") || node.innerText || "").replace(/\s+/g, " ").trim().slice(0, 40), ring };
    });
    if (!stop) continue;
    if ("done" in stop) break;
    stops.push(stop as { key: string; name: string; ring: boolean });
  }
  report.focus = { stops: stops.length, noRing: stops.filter(stop => !stop.ring), order: stops.map(stop => stop.name) };
  writeFileSync(`${OUT}/a11y-${TAG}-${state}-${width}.json`, JSON.stringify(report, null, 1));
  console.log(`a11y ${TAG} ${state} ${width}`, JSON.stringify((report.axe as Array<{ id: string; count: number }>).map(v => `${v.id}×${v.count}`)), "tabs:",
    report.tabs ? JSON.stringify(Object.fromEntries(Object.entries(report.tabs as Record<string, Array<{ id: string; count: number }>>).map(([k, v]) => [k.replace("rso-setup-tab-", ""), v.map(x => `${x.id}×${x.count}`)]))) : "-",
    "focus:", stops.length, "noRing:", JSON.stringify(stops.filter(stop => !stop.ring).map(stop => stop.name)));
});

// Confirm parity: the same manual-lineup Confirm (the one in #rso-rule-settings) pressed on base and on the layout build,
// at 390 and 1440, then the saved workspace. Also lists every "Confirm …" button in DOM order, to show which one the
// clean-state script (first /^Confirm / button) pressed.
for (const [width, height] of [[390, 844], [1440, 900]] as const) test(`confirm parity ${width}`, async ({ page }) => {
  const { principal } = await open(page, "populated", width, height);
  const buttons = await page.locator("button").filter({ hasText: /^Confirm / }).evaluateAll(nodes => nodes.map(node => ({ text: (node as HTMLElement).innerText.trim(),
    disabled: (node as HTMLButtonElement).disabled, inRules: Boolean(node.closest("#rso-rule-settings")), region: node.closest("[aria-label]")?.getAttribute("aria-label") })));
  const target = page.locator("#rso-rule-settings button").filter({ hasText: /^Confirm manual lineup settings$/ }).first();
  await target.evaluate(node => (node as HTMLButtonElement).click());
  await page.waitForTimeout(1200);
  const workspace = JSON.parse(await page.evaluate(key => localStorage.getItem(key) ?? "null", workspaceStorageKey(principal)));
  writeFileSync(`${OUT}/parity-${TAG}-${width}.json`, JSON.stringify({ buttons, workspace }, null, 1));
  console.log(`parity ${TAG} ${width}`, JSON.stringify(buttons), "notes:", JSON.stringify(workspace?.managerRuleOverrides?.confirmedRuleNotes ?? null));
});

// Reload equality: summary, slot grid, candidate cards, roster rows and the saved workspace are the same after a reload.
for (const state of ["populated", "clean", "blocked", "yahoo"] as State[]) for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`reload ${state} ${width}`, async ({ page }) => {
  const { principal } = await open(page, state, width, height);
  const read = async () => {
    const text = (selector: string) => page.locator(selector).evaluateAll(nodes => nodes.map(node => (node as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
    return { summary: await text('[aria-label="Plan summary"] article, [aria-label="Lineup comparison"], [class*="goalieChip"]'), grid: await text('table[aria-label="Lineup by position"] tbody tr'),
      cards: await text('[aria-label="Candidate browser"] article'), rosterRows: await page.locator('[aria-label="Roster and setup"] [class*="rosterRow"]').count(),
      workspace: await page.evaluate(key => localStorage.getItem(key), workspaceStorageKey(principal)) };
  };
  const before = await read();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Roster Schedule Optimizer", level: 1 })).toBeVisible();
  await page.waitForTimeout(2500);
  const after = await read();
  writeFileSync(`${OUT}/reload-${TAG}-${state}-${width}.json`, JSON.stringify({ before, after }, null, 1));
  const same = Object.fromEntries(Object.keys(before).map(key => [key, JSON.stringify(before[key as keyof typeof before]) === JSON.stringify(after[key as keyof typeof after])]));
  console.log(`reload ${TAG} ${state} ${width}`, JSON.stringify(same));
  expect(same).toEqual({ summary: true, grid: true, cards: true, rosterRows: true, workspace: true });
});

// Steps inside the Workspace tab (below 1600px) and in the title bar (1600px+): the current step's popover opens fully in
// view (not clipped by the tab panel) and its action works.
for (const [width, height] of [[1920, 1080], [1440, 900], [1180, 820], [768, 1024], [390, 844]] as const) test(`steps popover ${width}`, async ({ page }) => {
  await open(page, "blocked", width, height);
  const header = page.getByRole("button", { name: /^Planner setup/ });
  if (await header.count() && await header.getAttribute("aria-expanded") === "false") await header.click();
  await page.locator('nav[aria-label="Setup steps"] button[aria-current="step"]').click();
  await page.waitForTimeout(300);
  const panel = page.locator('nav[aria-label="Setup steps"] [role="group"]');
  const check = await panel.evaluate(node => { const r = node.getBoundingClientRect(); const points = [[r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4]];
    return { rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], visible: points.every(([x, y]) => { const hit = document.elementFromPoint(x, y); return Boolean(hit && node.contains(hit)); }), text: (node as HTMLElement).innerText.replace(/\s+/g, " ").slice(0, 120) }; });
  await page.screenshot({ path: `${OUT}/${TAG}-steps-popover-${width}.png` });
  const action = panel.locator("button, a").first();
  const label = await action.count() ? (await action.innerText()).trim() : null;
  if (label) { await action.click(); await page.waitForTimeout(500); }
  const after = await page.evaluate(() => ({ tab: document.querySelector('[role="tab"][aria-selected="true"]')?.id, focus: document.activeElement?.id || document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName }));
  console.log(`steps ${width}`, JSON.stringify({ ...check, action: label, after }));
  expect(check.visible).toBe(true);
});

// Plan view: Confirm buttons outside the rules section (the unit test that counted two prompts on base).
test("plan view confirms blocked", async ({ page }) => {
  await open(page, "blocked", 1440, 900);
  const list = async () => page.locator("button").filter({ hasText: /^Confirm / }).evaluateAll(nodes => nodes.map(node => ({ text: (node as HTMLElement).textContent?.trim(), visible: node.getClientRects().length > 0,
    inRules: Boolean(node.closest("#rso-rule-settings")), region: node.closest("[aria-label]")?.getAttribute("aria-label") })));
  const week = await list();
  await page.getByRole("button", { name: "Plan", exact: true }).first().click();
  await page.waitForTimeout(600);
  console.log("confirms week view", JSON.stringify(week), "| plan view", JSON.stringify(await list()));
});

// ☰ at 390: after a shortcut, the focused control is the topmost element at its centre (not covered by the open menu).
test("menu cover 390", async ({ page }) => {
  await open(page, "blocked", 390, 844);
  const out: Record<string, unknown> = {};
  for (const item of ["League settings", "Planning preferences", "Filters & options"]) {
    const menu = page.getByRole("group", { name: "Planning command bar" }).locator("details:has(> summary[aria-label='Settings and tools'])");
    if (!await menu.evaluate(node => (node as HTMLDetailsElement).open)) await menu.locator("> summary").click();
    await page.getByRole("button", { name: new RegExp(`^${item}`) }).click();
    await page.waitForTimeout(400);
    out[item] = await page.evaluate(() => { const node = document.activeElement as HTMLElement; const r = node.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, innerHeight - 2));
      return { focus: node.id, topmost: Boolean(hit && (node.contains(hit) || hit.contains(node))), coveredBy: hit && !(node.contains(hit) || hit.contains(node)) ? String(hit.closest("[class]")?.className ?? "").slice(0, 40) : null }; });
    await page.screenshot({ path: `${OUT}/${TAG}-menu-390-${item.split(" ")[0]}.png` });
  }
  console.log("menu cover 390", JSON.stringify(out));
});

// Does the ☰ menu stay open after a shortcut? (Same check on base and on the layout build.)
for (const width of [1440, 390]) test(`menu stays open ${width}`, async ({ page }) => {
  await open(page, "blocked", width, width === 390 ? 844 : 900);
  const menu = page.getByRole("group", { name: "Planning command bar" }).locator("details:has(> summary[aria-label='Settings and tools'])");
  await menu.locator("> summary").click();
  await page.getByRole("button", { name: /^League settings/ }).click();
  await page.waitForTimeout(400);
  console.log(`menu ${TAG} ${width} open after shortcut:`, await menu.evaluate(node => (node as HTMLDetailsElement).open));
});

// Vertical budget: how much height the roster table keeps at short desktop viewports (compact e2e regression check).
for (const [width, height] of [[1920, 1080], [1440, 900], [1440, 720]] as const) test(`height budget ${width}x${height}`, async ({ page }) => {
  await open(page, "populated", width, height);
  const strip = page.getByRole("button", { name: /^Top 5 team schedules/ });
  if (await strip.count() && await strip.getAttribute("aria-expanded") === "true") await strip.click();
  await page.waitForTimeout(300);
  const out = await page.evaluate(() => {
    const h = (sel: string) => { const n = document.querySelector(sel); return n ? Math.round(n.getBoundingClientRect().height) : null; };
    const table = document.querySelector('table[aria-label="Individual player weekly schedule"]') as HTMLElement | null;
    const view = table?.parentElement?.getBoundingClientRect();
    const head = table?.querySelector("thead")?.getBoundingClientRect();
    const rows = [...(table?.querySelectorAll("tr[data-player-id]") ?? [])].filter(r => { const b = r.getBoundingClientRect(); return view && head && b.top >= Math.max(view.top, head.bottom) && b.bottom <= view.bottom; }).length;
    const named = [...document.querySelectorAll("[class]")].find(n => /upperBand/.test(String(n.className)));
    const tables = [...document.querySelectorAll("table")].map(t => (t.getAttribute("aria-label") || t.querySelector("caption")?.textContent || "?").slice(0, 40));
    const region = (name: string) => { const n = document.querySelector(`[aria-label="${name}"]`); return n ? Math.round(n.getBoundingClientRect().height) : null; };
    return { tables, roster: region("Roster and setup"), week: region("Optimized week"), nav: h('[aria-label="Planning command bar"]'), upper: named ? Math.round(named.getBoundingClientRect().height) : null,
      summary: h('[class*="summaryBar"]'), tableView: view ? Math.round(view.height) : null, rowsFullyVisible: rows, scrollH: document.documentElement.scrollHeight };
  });
  console.log(`budget ${TAG} ${width}x${height}`, JSON.stringify(out));
});

// Where each control moved (for the e2e lookup update): the setup tab panel that holds it.
test("control homes", async ({ page }) => {
  await open(page, "populated", 1440, 900);
  const out = await page.evaluate(() => {
    const home = (node: Element | null) => node ? (node.closest('[role="tabpanel"]')?.id ?? node.closest("[aria-label]")?.getAttribute("aria-label") ?? "?") : "missing";
    const byLabel = (text: string) => { const label = [...document.querySelectorAll("label, legend, summary, button, h3")].find(n => n.textContent?.trim() === text); return home(label ?? null); };
    return { Weight: home(document.querySelector('input[aria-label="Weight"]') ?? [...document.querySelectorAll("label")].find(l => l.textContent?.trim().startsWith("Weight")) ?? null),
      addPointWeight: byLabel("Add point weight"), lineupMode: home(document.querySelector('#rso-lineup-mode')), ruleSettings: home(document.querySelector("#rso-rule-settings")),
      leagueChecks: home(document.querySelector("#rso-league-checks")), goalieCredited: home([...document.querySelectorAll("label")].find(l => l.textContent?.includes("Goalie credited")) ?? null),
      slotC: home([...document.querySelectorAll("label")].find(l => l.textContent?.trim() === "C") ?? null), findCandidate: home(document.querySelector('input[type="search"]')),
      allPlayers: byLabel("All players"), timing: byLabel("When adds take effect") };
  });
  console.log("HOMES", JSON.stringify(out));
});

// Chef #226 questions: with the Top 5 present (populated fixture), how the band row behaves and whether the player grid fits,
// in the compact tests' view (By player, Date controls and Day capacity open). Variants: as loaded, Top 5 collapsed, setup open.
for (const [width, height] of [[1920, 1080], [1440, 720]] as const) for (const variant of ["default", "top5Collapsed", "setupOpen"] as const) test(`top5 band ${width}x${height} ${variant}`, async ({ page }) => {
  await open(page, "populated", width, height);
  await showScheduleView(page, "player");
  for (const name of [/^Date controls$/, /^Day capacity/]) { const summary = page.locator("summary").filter({ hasText: name }); if (await summary.count() && !await summary.locator("..").evaluate(node => (node as HTMLDetailsElement).open)) await summary.click(); }
  if (variant === "top5Collapsed") await page.locator('button[aria-controls="rso-team-schedules"]').click();
  if (variant === "setupOpen") { const toggle = page.locator('button[aria-controls="rso-setup-body"]:visible'); if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click(); }
  await page.waitForTimeout(500);
  const out = await page.evaluate(() => {
    const box = (node: Element | null | undefined) => { if (!node || !node.getClientRects().length) return null; const r = node.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
    const band = [...document.querySelectorAll("[class]")].find(n => /upperBand/.test(String(n.className)));
    const setup = document.querySelector('section[aria-labelledby="rso-planner-setup-title"]');
    const top5 = document.querySelector('section[aria-labelledby="rso-team-schedules-title"]');
    const table = document.querySelector('table[aria-label="Individual player weekly schedule"]') as HTMLElement | null;
    const view = table?.parentElement; const head = table?.querySelector("thead")?.getBoundingClientRect();
    const rows = [...(table?.querySelectorAll("tr[data-player-id]") ?? [])];
    const fully = rows.filter(r => { const b = r.getBoundingClientRect(), v = view!.getBoundingClientRect(); return b.top >= Math.max(v.top, head?.bottom ?? 0) - 0.5 && b.bottom <= v.bottom + 0.5; }).length;
    return { band: box(band), setup: box(setup), top5: box(top5), top5Cards: top5?.querySelectorAll('#rso-team-schedules > *').length ?? 0, top5Open: top5?.getAttribute("data-open"),
      barToggle: Boolean([...document.querySelectorAll('[aria-label="Planning command bar"] button[aria-controls="rso-setup-body"]')].find(n => n.getClientRects().length)),
      summary: box(document.querySelector('[aria-label="Week summary"]'))?.[3], players: rows.length, fullyVisible: fully, scroll: view?.scrollHeight, client: view?.clientHeight, shortfall: view ? view.scrollHeight - view.clientHeight : null };
  });
  await page.screenshot({ path: `${OUT}/${TAG}-top5-${width}x${height}-${variant}.png` });
  console.log(`TOP5 ${width}x${height} ${variant}`, JSON.stringify(out));
});
