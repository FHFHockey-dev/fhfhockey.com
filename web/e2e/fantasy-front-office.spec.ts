import { expect, test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { emptyWorkspace, storageKey } from "../lib/rosterAutopsy/manual";
import { importStatLines } from "../lib/frontOffice/manualInput";
import { buildOfficeContext, emptyOfficeData } from "../lib/frontOffice/workspace";
import type { OfficePlayer } from "../lib/frontOffice/types";

test.use({
  serviceWorkers: "block",
  launchOptions: { args: [
    "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=127.0.0.1;localhost",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  ] },
});

async function fitsScreen(page: Page) {
  const sizes = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(sizes.content).toBeLessThanOrEqual(sizes.viewport + 1);
}

async function allowLocalPages(context: BrowserContext, baseURL: string, pages: string[]) {
  const origin = new URL(baseURL).origin;
  if (!["127.0.0.1", "localhost"].includes(new URL(origin).hostname)) throw new Error("This fixture runs on loopback only.");
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    const asset = url.pathname.startsWith("/_next/static/") || /\.(svg|png|ico|woff2?|webmanifest)$/i.test(url.pathname);
    return url.origin === origin && (pages.includes(url.pathname) || asset) && route.request().method() === "GET"
      ? route.continue() : route.abort("blockedbyclient");
  });
  await context.routeWebSocket("**/*", socket => socket.close());
}

// Saved manual data, independent of the built-in offline example and Yahoo fixture.
function savedTradeWorkspace() {
  const saved = emptyWorkspace(), office = emptyOfficeData();
  const today = "2026-12-12", start = "2026-12-14", end = "2026-12-15";
  const player = (name: string, team: string, eligibility: string, status: OfficePlayer["status"] = "active"): OfficePlayer =>
    ({ id: name.split(" ")[0], name, team, eligibility, status });
  saved.players = [player("Nico Frost", "BOS", "LW/D"), player("Milo Reed", "NYR", "LW"),
    player("Sam Shore", "DAL", "D", "bench"), player("Cal Gray", "NYR", "LW", "IR")].map(p => ({ ...p, recent: null }));
  saved.slots.LW = saved.slots.D = "1";
  saved.rosterReviewed = saved.slotsReviewed = true;
  saved.frontOffice = {
    ...office, rosterAsOf: today, wireAsOf: today, wireComplete: true,
    league: { name: "Harbor League", teamName: "North Stars", teamCount: 3, capacity: 4,
      timeZone: "America/New_York", lineupMode: "daily", scoring: "points", metrics: [
        { key: "G", weight: 3, direction: "higher" }, { key: "BLK", weight: 1, direction: "higher" },
      ] },
    peers: [
      { id: "bay", name: "Bay Wolves", reviewed: true, asOf: today,
        players: [player("Ty Vale", "BOS", "LW/D"), player("Owen Pike", "BOS", "D")] },
      { id: "lake", name: "Lake Owls", reviewed: true, asOf: today,
        players: [player("Max Brook", "BOS", "D"), player("Drew Stone", "BOS", "D", "bench")] },
    ],
    wire: [player("Theo West", "NYR", "LW"), player("Finn East", "BOS", "D")],
    outlook: { id: "matchup", name: "Next matchup", start, end },
    schedule: { from: start, through: end, asOf: today, teams: ["NYR", "BOS", "DAL"], games: [
      { date: start, team: "NYR" }, { date: start, team: "BOS" }, { date: end, team: "BOS" }, { date: end, team: "DAL" },
    ] },
  };
  saved.frontOffice.evidence = importStatLines(buildOfficeContext(saved, null), [
    "Player | GP | G | BLK", "Milo Reed | 1 | 1 | 0", "Nico Frost | 2 | 2 | 2", "Sam Shore | 1 | 0 | 6",
    "Ty Vale | 2 | 2 | 2", "Owen Pike | 2 | 0 | 8", "Max Brook | 2 | 0 | 12", "Drew Stone | 2 | 2 | 4",
    "Theo West | 1 | 0 | 1", "Finn East | 2 | 0 | 8",
  ].join("\n"), "forecast", { from: start, through: end, source: "Harbor projections · Dec 12" });
  return saved;
}

function fullDiscoveryWorkspace() {
  const saved = savedTradeWorkspace(), office = saved.frontOffice!;
  const teams = "ANA BOS BUF CAR CBJ CGY CHI COL DAL DET EDM FLA LAK MIN MTL NJD NSH NYI NYR OTT PHI PIT SEA SJS STL TBL TOR UTA VAN VGK WPG WSH".split(" ");
  const dates = Array.from({ length: 7 }, (_, i) => "2026-12-" + (14 + i));
  const games = dates.flatMap((date, i) => teams.filter((_, j) => (i + j) % 2 === 0).map(team => ({ date, team })));
  const positions = ["LW", "RW", "C", "D", "D", "LW/D", "LW", "RW", "C", "D", "C/RW", "G", "G", "LW", "RW", "C", "D", "D", "G", "LW/RW"];
  saved.slots = { ...saved.slots, C: "2", LW: "2", RW: "2", D: "4", G: "2" };
  office.league = { ...office.league, teamCount: 12, capacity: 20, metrics: [
    ...office.league.metrics, { key: "SV", weight: 0.2, direction: "higher" }] };
  office.outlook = { id: "week", name: "Full week", start: dates[0], end: dates[6] };
  office.schedule = { from: dates[0], through: dates[6], asOf: office.rosterAsOf, teams, games };
  office.evidence = {};
  function roster(teamIndex: number, size = 20): OfficePlayer[] {
    return Array.from({ length: size }, (_, i) => {
      const id = `club-${teamIndex}-p${i}`, team = teams[(teamIndex * 7 + i) % teams.length], eligibility = positions[i % positions.length];
      const gp = games.filter(game => game.team === team).length;
      const rate = teamIndex === 0 && i < 3 ? 0.1 : 0.4 + ((teamIndex + i) % 8) / 10;
      office.evidence[id] = { forecast: { from: dates[0], through: dates[6], source: "Weekly test edition", games: gp,
        stats: eligibility === "G" ? { SV: gp * 26 } : { G: gp * rate / 2, BLK: gp * rate } } };
      return { id, name: `Club ${teamIndex} Player ${i}`, team, eligibility, status: i < 12 ? "active" : "bench" };
    });
  }
  saved.players = roster(0).map(p => ({ ...p, recent: null }));
  office.peers = Array.from({ length: 11 }, (_, i) => ({
    id: "club-" + (i + 1), name: "Club " + (i + 1), asOf: office.rosterAsOf, reviewed: true, players: roster(i + 1),
  }));
  office.wire = roster(12, 240);
  return saved;
}

async function captureDesk(page: Page, testInfo: TestInfo, view: { name: string; mobile: boolean }, step: string, region = "Manual Trade Desk") {
  const desk = page.getByRole("region", { name: region, exact: true });
  await fitsScreen(page);
  const rehearsal = step.startsWith("yahoo-");
  await expect(desk).not.toContainText(rehearsal ? /Offline example|acceptance odds|trade grade/i :
    /Yahoo fixture|Offline example|acceptance odds|trade grade/i);
  const path = (tag: string) => testInfo.outputPath(view.name + "-" + tag + ".png");
  if (view.mobile) {
    if (region === "Trade discovery" || rehearsal) {
      const section = step === "discovery-replacement" ? desk.locator("details[open]") : desk;
      await section.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - 66, behavior: "instant" }));
    }
    await page.screenshot({ path: path(step), animations: "disabled" });
    if (await desk.evaluate(el => el.getBoundingClientRect().bottom > window.innerHeight - 70)) {
      await desk.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().bottom - window.innerHeight + 75, behavior: "instant" }));
      await page.screenshot({ path: path(step + "-detail"), animations: "disabled" });
    }
    return;
  }
  const clip = await desk.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
  });
  await page.screenshot({ path: path(step), fullPage: true, clip, animations: "disabled" });
}

async function openDiscovery(page: Page, context: BrowserContext, baseURL: string, saved: ReturnType<typeof savedTradeWorkspace>) {
  await allowLocalPages(context, baseURL, ["/roster-autopsy"]);
  const key = storageKey(null);
  await context.addInitScript(({ key, raw }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
  }, { key, raw: JSON.stringify(saved) });
  await page.clock.setFixedTime(new Date("2026-12-12T17:00:00Z"));
  await page.goto("/roster-autopsy?tradeDesk=discover", { waitUntil: "domcontentloaded" });
  const panel = page.getByRole("region", { name: "Trade discovery" });
  await expect(panel.getByRole("heading", { name: "Trade discovery" })).toBeVisible();
  const pick = (name: string, id: string) => panel.getByRole("combobox", { name, exact: true }).selectOption(id);
  const workspace = () => page.evaluate(key => localStorage.getItem(key), key);
  const original = await workspace();
  expect(original).toContain(saved.frontOffice!.league.name);
  async function choosePlayers() {
    await pick("Add from North Stars", "Milo");
    await pick("Opponent", "bay");
    await pick("Add a target", "Owen");
    await pick("Opponent", "lake");
    await pick("Add a target", "Drew");
  }
  return { panel, pick, choosePlayers, workspace, original, run: () => panel.getByRole("button", { name: /^Find trades/ }).click() };
}

for (const view of [
  { name: "desktop", width: 1440, height: 960, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
]) {
  test.describe(view.name, () => {
    test.use({ viewport: { width: view.width, height: view.height }, isMobile: view.mobile, hasTouch: view.mobile });
    test("Yahoo rehearsal syncs, compares, edits and invalidates offers without touching the saved manual league", async ({ page, context, baseURL }, testInfo) => {
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const key = storageKey(null), original = JSON.stringify(savedTradeWorkspace());
      await context.addInitScript(({ key, original }) => {
        if (location.search === "?tradeDesk=yahoo" && !localStorage.getItem(key)) localStorage.setItem(key, original);
      }, { key, original });
      await page.clock.setFixedTime(new Date("2026-12-12T17:00:00Z"));
      await page.goto("/roster-autopsy?tradeDesk=yahoo", { waitUntil: "domcontentloaded" });
      const sync = page.getByRole("region", { name: "Yahoo rehearsal" });
      const discovery = sync.getByRole("region", { name: "Trade discovery" });
      const desk = sync.getByRole("region", { name: "Yahoo fixture Trade Desk" });
      const button = (name: string) => sync.getByRole("button", { name, exact: true });
      const impact = (section: typeof sync) => section.getByRole("table", { name: "Hold versus trade" });
      const cells = (section: typeof sync) => impact(section).locator("td").allTextContents();
      const shot = (step: string, region = "Yahoo rehearsal") => captureDesk(page, testInfo, view, "yahoo-" + step, region);
      async function discover(home = "North Stars") {
        await button("Find a trade").click();
        await discovery.getByLabel("Add from " + home).selectOption("11");
        await discovery.getByLabel("Add a target").selectOption("21");
        await discovery.getByRole("button", { name: /^Find trades/ }).click();
        await expect(discovery.getByRole("article")).toHaveCount(1);
        await expect(discovery).toContainText("Both teams improve");
        await expect(discovery).not.toContainText(/Milo Reed|Harbor projections/);
      }
      await sync.getByLabel("Fixture league").selectOption("league-a");
      await button("Sync fixture").click();
      await expect(sync).toContainText("Fixture synced · 12:00 UTC");
      await expect(sync.locator("dt time")).toHaveText(["11:30 UTC", "12:00 UTC", "11:59 UTC", "11:58 UTC", "11:27 UTC", "11:28 UTC", "11:50 UTC", "11:57 UTC"]);
      await expect(sync).toContainText("Flex (LW/D, active)");
      await expect(sync).toContainText("Defender (D, bench)");
      await sync.locator("summary").click();
      await expect(sync).toContainText("FHFH 12 · NHL 9000012 · Yahoo 453.p.112");
      await expect(sync.getByRole("listitem").filter({ hasText: "Unseen" })).toContainText("Unknown");
      await sync.locator("summary").click();
      await shot("sync");
      await discover();
      await expect(impact(discovery).locator("td")).toHaveText([/17 → 19/, /14 → 16/, "4 → 5", "6 → 5", "4 → 4", "4 → 4"]);
      await expect(discovery).toContainText("Dec 15 · Trade · Defender (5) sits behind Anchor (6) at D.");
      await expect(discovery).toContainText("The trade projects 3 more points than this pickup");
      const before = await cells(discovery);
      await shot("offer", "Trade discovery");
      await button("Open in Trade Desk").click();
      expect(await cells(desk)).toEqual(before);
      await shot("compare", "Yahoo fixture Trade Desk");
      await button("Edit offer").click();
      await expect(desk.getByLabel("You offer")).toHaveValue("11");
      await expect(desk.getByLabel("You receive")).toHaveValue("21");
      await expect(desk.getByRole("checkbox")).toHaveCount(0);
      await desk.getByLabel("You receive").selectOption("23");
      await button("Compare hold vs trade").click();
      await expect(impact(desk).locator("td strong")).toHaveText(["+3", "0"]);
      await shot("edit", "Yahoo fixture Trade Desk");
      await desk.getByRole("link", { name: /Review sync/ }).click();
      await button("Refresh fixture").click();
      await expect(sync).toContainText("Quay changed from pending to free agent in the 12:03 UTC scan");
      await expect(sync).toContainText("Refresh 1 of 2 · 12:05 UTC");
      await expect(sync.locator("dt time")).toHaveText(["11:30 UTC", "12:05 UTC", "12:04 UTC", "12:03 UTC", "11:27 UTC", "11:28 UTC", "12:03 UTC", "11:57 UTC"]);
      await expect(sync.locator("table")).toHaveCount(0);
      await discover();
      expect(await cells(discovery)).toEqual(before);
      await expect(discovery).toContainText("drop Wing for Quay before the first game, they project 19 points");
      await expect(discovery).toContainText("weakens the points case");
      await button("Open in Trade Desk").click();
      expect(await cells(desk)).toEqual(before);
      await expect(desk.getByRole("table", { name: "Positional replacement" })).toContainText("vs Quay");
      await shot("alternative", "Yahoo fixture Trade Desk");
      await button("Refresh fixture").click();
      await expect(sync).toContainText("Refresh 2 of 2 · 12:10 UTC");
      await expect(sync).toContainText("Wing left North Stars. Wire LW joined North Stars.");
      await expect(sync).toContainText("Previous offers cleared");
      await expect(sync.locator("table, article")).toHaveCount(0);
      await shot("changed");
      await button("Find a trade").click();
      await expect(discovery.getByLabel("Add from North Stars").locator('option[value="11"]')).toHaveCount(0);
      await expect(discovery.getByLabel("Add from North Stars").locator('option[value="32"]')).toHaveCount(1);
      await sync.getByLabel("Replay case").selectOption("partial");
      await button("Sync fixture").click();
      await discover();
      expect(await cells(discovery)).toEqual(before);
      await expect(discovery).toContainText("Replacement and scarcity unknown");
      await expect(discovery).not.toContainText("Waiver alternative");
      await expect(discovery.locator("table")).toHaveCount(1);
      await button("Open in Trade Desk").click();
      await expect(desk).toContainText("The waiver scan is incomplete");
      await expect(desk.locator("table")).toHaveCount(1);
      await shot("partial", "Yahoo fixture Trade Desk");
      await button("Simulate failed refresh").click();
      await expect(sync.getByRole("alert")).toContainText("timed out at 12:03 UTC");
      await expect(sync).toContainText("Last successful snapshot · 12:00 UTC");
      await expect(sync).toContainText("yahoo:team-a:2026-12-12T12:00:00.000Z");
      await expect(sync.locator("table, article")).toHaveCount(0);
      await expect(button("Find a trade")).toHaveCount(0);
      await shot("failure");
      await button("Retry refresh").click();
      await expect(sync.getByRole("alert")).toHaveCount(0);
      await discover();
      await sync.getByLabel("Fixture league").selectOption("league-b");
      await expect(sync.locator("table, article")).toHaveCount(0);
      await expect(sync).not.toContainText("yahoo:team-a");
      await button("Sync fixture").click();
      await expect(sync).toContainText("yahoo:team-b");
      await expect(sync).not.toContainText("Lake Owls");
      await discover("Summit Ice");
      await expect(impact(discovery).locator("td strong")).toHaveText(["+2", "+1"]);
      expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(original);
      await sync.getByRole("link", { name: "Manual Trade Desk" }).click();
      await expect(page.getByRole("region", { name: "Manual Trade Desk" })).toContainText("Milo Reed");
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key)).toStrictEqual(JSON.parse(original));
      expect(errors).toEqual([]);
    });

    test("Yahoo rehearsal withholds unsupported or unverified snapshots", async ({ page, context, baseURL }, testInfo) => {
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      await page.goto("/roster-autopsy?tradeDesk=yahoo", { waitUntil: "domcontentloaded" });
      const sync = page.getByRole("region", { name: "Yahoo rehearsal" });
      await sync.getByLabel("Fixture league").selectOption("league-a");
      for (const [variant, reason] of [
        ["raw", "Opponent identity, roster date, statuses and eligibility are unverified"],
        ["stale", "North Stars roster is incomplete, stale or undated"], ["unmatched", "player ID and eligibility for Flex"],
        ["weekly", "Weekly locks are unsupported"], ["locked", "Locked lineups are unsupported"],
        ["ratio", "Ratio scoring is unsupported"], ["missing", "Missing projection for Defender"],
      ]) {
        await sync.getByLabel("Replay case").selectOption(variant);
        await sync.getByRole("button", { name: "Sync fixture" }).click();
        await expect(sync).toContainText(reason);
        await expect(sync.getByRole("button", { name: "Find a trade" })).toHaveCount(0);
        await expect(sync.locator("table, article")).toHaveCount(0);
        await captureDesk(page, testInfo, view, "yahoo-" + variant, "Yahoo rehearsal");
      }
    });

    test("Trade discovery hands off two exact manual offers and preserves the period through edits", async ({ page, context, baseURL }, testInfo) => {
      const saved = savedTradeWorkspace(), office = saved.frontOffice!;
      office.periods = [{ ...office.outlook!, id: "round-two", name: "Second round" }];
      office.outlook = { id: "matchup", name: "Early matchup", start: "2026-12-13", end: "2026-12-13" };
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const { panel, pick, choosePlayers, workspace, original, run } = await openDiscovery(page, context, baseURL!, saved);
      await pick("Planning period", "round-two");
      await panel.getByRole("button", { name: "Back to Trade Planning" }).click();
      const planning = page.getByRole("region", { name: "Trade Planning" });
      await expect(planning.getByLabel("Planning period")).toHaveValue("round-two");
      await planning.getByRole("button", { name: "Find trades" }).click();
      await expect(panel.getByLabel("Planning period")).toHaveValue("round-two");
      await choosePlayers();
      await panel.getByRole("checkbox").check();
      await captureDesk(page, testInfo, view, "discovery-selection", "Trade discovery");
      await run();
      const cards = panel.getByRole("article");
      await expect(cards).toHaveCount(2);
      const both = cards.nth(0), one = cards.nth(1);
      await expect(both).toContainText("Both teams improve");
      await expect(both).toContainText("Milo Reed for Drew Stone");
      await expect(both).toContainText("Lake Owls · +3 points with 1 more start");
      await expect(both.getByRole("table", { name: "Hold versus trade" }).locator("td strong")).toHaveText(["+2", "+3"]);
      await expect(both).toContainText("Dec 14, Dec 15 · Hold · Drew Stone (5) sits behind Max Brook (6) at D.");
      await expect(one).toContainText("One-sided lead");
      await expect(one).toContainText("Bay Wolves · -5 points with 1 fewer start");
      await expect(one.getByRole("table", { name: "Hold versus trade" }).locator("td strong")).toHaveText(["+1", "-5"]);
      await expect(one).toContainText("Dec 15 · Trade · Owen Pike (4) sits behind Sam Shore (6) at D.");
      await captureDesk(page, testInfo, view, "discovery-offers", "Trade discovery");
      await both.getByText("Position depth and replacement").click();
      const values = (section: typeof panel) => section.getByRole("table", { name: "Hold versus trade" }).locator("td").allTextContents();
      const replacements = (section: typeof panel) => section.getByRole("table", { name: "Positional replacement" }).locator("td").allTextContents();
      const before = await values(both), wire = await replacements(both);
      expect(wire).toHaveLength(4);
      await captureDesk(page, testInfo, view, "discovery-replacement", "Trade discovery");
      await both.getByRole("button", { name: "Open in Trade Desk" }).click();
      const desk = page.getByRole("region", { name: "Manual Trade Desk" });
      const edit = desk.getByRole("button", { name: "Edit offer" });
      await expect(edit).toBeVisible();
      expect(await values(desk)).toEqual(before);
      expect(await replacements(desk)).toEqual(wire);
      await captureDesk(page, testInfo, view, "discovery-handoff");
      await edit.click();
      await expect(desk.getByLabel("Planning period")).toHaveValue("round-two");
      await expect(desk.getByLabel("You offer")).toHaveValue("Milo");
      await expect(desk.getByLabel("You receive")).toHaveValue("Drew");
      await expect(desk.getByRole("checkbox")).toBeChecked();
      await desk.getByRole("button", { name: "Compare hold vs trade" }).click();
      expect(await values(desk)).toEqual(before);
      expect(await replacements(desk)).toEqual(wire);
      await edit.click();
      await desk.getByLabel("You receive").selectOption("Max");
      await desk.getByRole("button", { name: "Compare hold vs trade" }).click();
      await expect(desk.getByRole("table", { name: "Hold versus trade" }).locator("td strong")).toHaveText(["+3", "+1"]);
      await captureDesk(page, testInfo, view, "discovery-edited");
      await desk.getByRole("button", { name: "Back to discovery" }).click();
      await expect(both).toContainText("Milo Reed for Drew Stone");
      await expect(panel).toContainText("Second round");
      const oneSide = await values(one);
      await one.getByRole("button").click();
      await expect(edit).toBeVisible();
      expect(await values(desk)).toEqual(oneSide);
      await edit.click();
      await desk.getByRole("button", { name: "Back to discovery" }).click();
      await panel.getByRole("button", { name: "Edit search" }).click();
      await expect(panel.getByLabel("Planning period")).toHaveValue("round-two");
      await pick("I need help with", "starts");
      await run();
      await expect(panel).toContainText("No supported offer");
      await expect(panel).toContainText("No modeled exchange added usable starts without losing points");
      await expect(cards).toHaveCount(0);
      await captureDesk(page, testInfo, view, "discovery-no-starts", "Trade discovery");
      expect(await workspace()).toBe(original);
      expect(errors).toEqual([]);
    });

    test("Trade discovery separates category tradeoffs, possible fits, stale rosters and partial waivers", async ({ page, context, baseURL }, testInfo) => {
      const saved = savedTradeWorkspace(), office = saved.frontOffice!;
      office.league.scoring = "categories";
      office.wireComplete = false;
      delete office.evidence.Drew.forecast;
      const { panel, pick, choosePlayers, workspace, original, run } = await openDiscovery(page, context, baseURL!, saved);
      async function search() {
        await pick("I need help with", "BLK");
        await pick("Opponent priority (assumed for this search)", "G");
        await choosePlayers();
        await expect(panel.getByRole("checkbox")).toHaveCount(0);
        await run();
      }
      await search();
      const cards = panel.getByRole("article");
      await expect(cards).toHaveCount(1);
      await expect(cards).toContainText("Category tradeoff");
      await expect(cards.getByRole("table", { name: "Hold versus trade" }).locator("td strong")).toHaveText(["+4", "-8", "-1", "+1"]);
      await expect(panel).toContainText("Lake Owls · Possible position fit");
      await expect(panel).toContainText("Milo Reed could fill an open slot for Lake Owls");
      await expect(panel).toContainText("Add a dated projection for Drew Stone");
      await expect(panel).not.toContainText("Both teams improve");
      await expect(cards.locator("summary")).toHaveText("Replacement and scarcity unknown");
      await expect(cards.locator("table")).toHaveCount(1);
      await cards.locator("summary").click();
      await expect(cards.getByText("The waiver list is partial.")).toBeVisible();
      await captureDesk(page, testInfo, view, "discovery-categories", "Trade discovery");
      await cards.getByRole("button").click();
      const desk = page.getByRole("region", { name: "Manual Trade Desk" });
      await expect(desk.locator("td strong")).toHaveText(["+4", "-8", "-1", "+1"]);
      await desk.getByRole("button", { name: "Edit offer" }).click();
      await expect(desk.getByLabel("Your lineup priority")).toHaveValue("BLK");
      await expect(desk.getByLabel("Opponent priority")).toHaveValue("G");
      await desk.getByRole("button", { name: "Back to discovery" }).click();
      await page.clock.setFixedTime(new Date("2026-12-13T17:00:00Z"));
      await page.reload({ waitUntil: "domcontentloaded" });
      await search();
      await expect(panel).toContainText("No supported offer");
      await expect(panel).toContainText("Review it for 2026-12-13");
      await expect(panel).not.toContainText("0 met your goal");
      await expect(panel.getByText(/North Stars roster is dated/)).toHaveCount(1);
      await expect(panel).not.toContainText("Possible position fit");
      await expect(cards).toHaveCount(0);
      await expect(panel.locator("table")).toHaveCount(0);
      await captureDesk(page, testInfo, view, "discovery-stale", "Trade discovery");
      expect(await workspace()).toBe(original);
    });

    test("Trade discovery keeps the page responsive for 36 selected pairs in a full manual league", async ({ page, context, baseURL }, testInfo) => {
      const { panel, pick, workspace, original, run } = await openDiscovery(page, context, baseURL!, fullDiscoveryWorkspace());
      for (let i = 0; i < 3; i++) await pick("Add from North Stars", "club-0-p" + i);
      for (let team = 1; team <= 11; team++) {
        await pick("Opponent", "club-" + team);
        await pick("Add a target", `club-${team}-p4`);
      }
      await pick("Add a target", "club-11-p5");
      await expect(panel.getByLabel("Add a target")).toBeDisabled();
      await expect(panel.getByLabel("Add from North Stars")).toBeDisabled();
      await panel.getByRole("checkbox").check();
      const sample = await panel.evaluateHandle(el => {
        const stats = { frames: 0, longestGapMs: 0, elapsedMs: 0 };
        el.addEventListener("submit", () => {
          const start = performance.now();
          let previous = start, rendered = false;
          function frame() {
            const now = performance.now();
            stats.frames++;
            stats.longestGapMs = Math.max(stats.longestGapMs, Math.round(now - previous));
            previous = now;
            if (rendered) stats.elapsedMs = Math.round(now - start);
            else if (now - start < 20000) {
              rendered = !!el.querySelector("article");
              requestAnimationFrame(frame);
            }
          }
          requestAnimationFrame(frame);
        }, { once: true });
        return stats;
      });
      await run();
      await expect(panel).toContainText("36 of 36 selected pairs modeled");
      await expect(panel.getByRole("article")).toHaveCount(2);
      await expect(panel.locator("summary")).toHaveText(["Position depth and replacement", "Position depth and replacement"]);
      await expect.poll(() => sample.evaluate(s => s.elapsedMs)).toBeGreaterThan(0);
      const stats = await sample.jsonValue();
      console.log(view.name, "12 teams × 20 players, 240 free agents, 7 days, 36 offers", stats);
      expect(stats.frames).toBeGreaterThan(1);
      expect(stats.longestGapMs).toBeLessThan(250);
      await captureDesk(page, testInfo, view, "discovery-league", "Trade discovery");
      await panel.locator("summary").first().click();
      await expect(panel.getByRole("table", { name: "Positional replacement" }).locator("td strong").first()).toBeVisible();
      expect(await workspace()).toBe(original);
    });

    test("manual Trade Desk edits both sides, compares real workspace projections and expires safely", async ({ page, context, baseURL }, testInfo) => {
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const key = storageKey(null);
      await context.addInitScript(({ key, raw }) => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
      }, { key, raw: JSON.stringify(savedTradeWorkspace()) });
      await page.clock.setFixedTime(new Date("2026-12-12T17:00:00Z"));
      await page.goto("/roster-autopsy?tradeDesk=manual", { waitUntil: "domcontentloaded" });
      const desk = page.getByRole("region", { name: "Manual Trade Desk" });
      const button = (name: string) => desk.getByRole("button", { name, exact: true });
      const compare = button("Compare hold vs trade");
      const opponent = desk.getByRole("combobox", { name: "Opponent", exact: true });
      const send = desk.getByLabel("You offer"), receive = desk.getByLabel("You receive");
      const impact = desk.getByRole("table", { name: "Hold versus trade" });
      const replacement = desk.getByRole("table", { name: "Positional replacement" });
      const saved = () => page.evaluate(key => localStorage.getItem(key), key);
      await expect(desk).toContainText("Harbor League");
      const original = await saved();
      expect(original).toContain("North Stars");
      await expect(send.locator("option")).toHaveCount(3);
      await expect(send).not.toContainText("Cal Gray");
      await opponent.selectOption("bay");
      await send.selectOption("Milo");
      await receive.selectOption("Owen");
      await desk.getByRole("checkbox").check();
      await captureDesk(page, testInfo, view, "offer");
      await compare.click();
      await expect(impact.locator("thead th")).toHaveText(["Lineup impact", "North Stars", "Bay Wolves"]);
      await expect(impact.locator("td strong")).toHaveText(["+1", "-5"]);
      await expect(impact.locator("td")).toHaveText([/17 → 18/, /16 → 11/, "4 → 5", "4 → 3", "4 → 4", "4 → 3"]);
      await expect(desk).toContainText("Dec 15 · Trade · Owen Pike (4) sits behind Sam Shore (6) at D.");
      await expect(replacement.locator("td strong")).toHaveText(["+2", "+2", "0", "0"]);
      await expect(replacement).toContainText("Finn East");
      await captureDesk(page, testInfo, view, "opponent-loss");
      await button("Edit offer").click();
      await expect(send).toHaveValue("Milo");
      await expect(receive).toHaveValue("Owen");
      await opponent.selectOption("lake");
      await expect(receive).not.toContainText("Owen Pike");
      await expect(desk.getByRole("checkbox")).not.toBeChecked();
      await receive.selectOption("Drew");
      await desk.getByRole("checkbox").check();
      await compare.click();
      await expect(impact.locator("td strong")).toHaveText(["+2", "+3"]);
      await expect(replacement.locator("td strong")).toHaveText(["+2", "+2", "+1", "0"]);
      await expect(impact.locator("td")).toHaveText([/17 → 19/, /12 → 15/, "4 → 5", "4 → 3", "4 → 4", "2 → 3"]);
      await expect(desk).toContainText("Dec 14, Dec 15 · Hold · Drew Stone (5) sits behind Max Brook (6) at D.");
      await expect(desk).toContainText("Dec 15 · Trade · Drew Stone (5) sits behind Sam Shore (6) at D.");
      await captureDesk(page, testInfo, view, "both-improve");
      await button("Edit offer").click();
      await expect(opponent).toHaveValue("lake");
      await expect(receive).toHaveValue("Drew");
      await desk.getByRole("checkbox").uncheck();
      await compare.click();
      await expect(impact.locator("td strong")).toHaveText(["+2", "+3"]);
      await expect(replacement).toHaveCount(0);
      await expect(desk).toContainText("Immediate free-agent availability is unconfirmed");
      await captureDesk(page, testInfo, view, "availability-unknown");
      await button("Edit offer").click();
      await button("Back to Trade Planning").click();
      await expect(page.getByLabel("Trading partner")).toHaveValue("lake");
      await expect(page.getByLabel("You receive")).toHaveValue("Drew");
      await page.getByRole("button", { name: "Open Trade Desk", exact: true }).click();
      await expect(send).toHaveValue("Milo");
      await expect(receive).toHaveValue("Drew");
      expect(await saved()).toBe(original);
      await page.clock.setFixedTime(new Date("2026-12-13T17:00:00Z"));
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(desk).toContainText("North Stars roster is dated 2026-12-12. Review it for 2026-12-13.");
      await expect(impact).toHaveCount(0);
      await expect(compare).toHaveCount(0);
      await captureDesk(page, testInfo, view, "stale");
      expect(await saved()).toBe(original);
      expect(errors).toEqual([]);
    });

    test("manual Trade Desk recovers missing category projections through saved inputs without assuming a complete wire", async ({ page, context, baseURL }, testInfo) => {
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      const saved = savedTradeWorkspace(), office = saved.frontOffice!, key = storageKey(null);
      office.league.scoring = "categories";
      office.wireComplete = false;
      office.evidence.Owen = { recent: { from: "2026-12-05", through: "2026-12-10", games: 2,
        stats: { G: 99, BLK: 99 }, source: "Observed games only" } };
      await context.addInitScript(({ key, raw }) => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
      }, { key, raw: JSON.stringify(saved) });
      await page.clock.setFixedTime(new Date("2026-12-12T17:00:00Z"));
      await page.goto("/roster-autopsy", { waitUntil: "domcontentloaded" });
      await page.getByRole("navigation", { name: "Front Office departments" }).getByRole("button", { name: "Trade Planning" }).click();
      await page.getByLabel("Trading partner").selectOption("bay");
      await page.getByLabel("You offer").selectOption("Milo");
      await page.getByLabel("You receive").selectOption("Owen");
      await page.getByRole("button", { name: "Open Trade Desk", exact: true }).click();
      const desk = page.getByRole("region", { name: "Manual Trade Desk" });
      const compare = desk.getByRole("button", { name: "Compare hold vs trade" });
      await expect(desk.getByLabel("You offer")).toHaveValue("Milo");
      await expect(desk.getByLabel("You receive")).toHaveValue("Owen");
      await expect(desk).toContainText("Add a dated projection for Owen Pike covering 2026-12-14 to 2026-12-15");
      await expect(compare).toHaveCount(0);
      await expect(desk.getByRole("table")).toHaveCount(0);
      await captureDesk(page, testInfo, view, "missing-projection");
      await page.getByRole("button", { name: "Edit league inputs" }).click();
      const inputs = page.getByRole("region", { name: "Front Office inputs" });
      await inputs.getByRole("button", { name: "Evidence" }).click();
      await inputs.getByLabel("Evidence basis").selectOption("forecast");
      await inputs.getByLabel("Sample start").fill("2026-12-14");
      await inputs.getByLabel("Sample end").fill("2026-12-15");
      await inputs.getByLabel("Source or edition").fill("Harbor projections · Dec 12");
      await inputs.getByLabel("Player stat totals").fill("Player | GP | G | BLK\nOwen Pike | 2 | 0 | 8");
      await inputs.getByRole("checkbox", { name: /independently issued/ }).check();
      await inputs.getByRole("button", { name: "Save player evidence" }).click();
      await expect(inputs).toContainText("Saved to this workspace.");
      await page.getByRole("button", { name: "Close league inputs" }).click();
      await expect(desk).toContainText("The waiver list is partial");
      await desk.getByLabel("Your lineup priority").selectOption("BLK");
      await desk.getByLabel("Opponent priority").selectOption("G");
      await compare.click();
      const impact = desk.getByRole("table", { name: "Hold versus trade" });
      await expect(impact.locator("td strong")).toHaveText(["+4", "-8", "-1", "+1"]);
      await expect(impact).not.toContainText("Projected points");
      await expect(desk).toContainText("Replacement and scarcity unknown");
      await expect(desk.getByRole("table", { name: "Positional replacement" })).toHaveCount(0);
      await captureDesk(page, testInfo, view, "categories-partial");
      await desk.getByRole("button", { name: "Edit offer" }).click();
      await expect(desk.getByLabel("Your lineup priority")).toHaveValue("BLK");
      await expect(desk.getByLabel("Opponent priority")).toHaveValue("G");
      const after = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), key);
      expect(after.players).toEqual(saved.players);
      expect(after.frontOffice.peers).toEqual(office.peers);
      expect(after.frontOffice.evidence.Owen.recent).toEqual(office.evidence.Owen.recent);
    });

    test("Trade Desk compares both offline inputs without changing a manual workspace", async ({ page, context, baseURL }, testInfo) => {
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const saved = emptyWorkspace(), office = emptyOfficeData();
      saved.players = ["First", "Spare"].map(name => ({
        id: name, name, team: "CAR", eligibility: "C", status: "active", recent: null,
      }));
      saved.slots.C = "1";
      saved.rosterReviewed = saved.slotsReviewed = true;
      saved.frontOffice = { ...office, league: { ...office.league, name: "Harbor League", teamName: "Harbor Lights" },
        peers: [{ id: "other", name: "Rivals", reviewed: true, asOf: "2026-12-12",
          players: [{ id: "target", name: "My target", team: "DAL", eligibility: "C", status: "active" }] }] };
      const key = storageKey(null);
      await context.addInitScript(({ key, value }) => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }, { key, value: JSON.stringify(saved) });
      await page.goto("/roster-autopsy", { waitUntil: "domcontentloaded" });
      const nav = page.getByRole("navigation", { name: "Front Office departments" });
      await nav.getByRole("button", { name: "Trade Planning" }).click();
      const offer = page.getByLabel("You offer");
      await offer.selectOption("Spare");
      const workspace = () => page.evaluate(key => localStorage.getItem(key), key);
      const before = await workspace();
      expect(before).toContain("Harbor League");
      const open = page.getByRole("button", { name: "Open Trade Desk example" });
      await open.click();
      const desk = page.getByRole("region", { name: "Trade Desk", exact: true });
      const impact = desk.getByRole("table", { name: /Lineup impact/ });
      const replacement = desk.getByRole("table", { name: /Value above replacement/ });
      const press = async (name: string) => {
        const button = desk.getByRole("button", { name, exact: true });
        await button.click();
        await expect(button).toHaveAttribute("aria-pressed", "true");
      };
      for (const source of ["Manual", "Yahoo fixture"]) {
        await press(source);
        for (const state of ["Complete", "Partial wire", "Stale roster"]) {
          await press(state);
          await expect(desk).toContainText("Offline example");
          await expect(desk).toContainText(/You send\s*Wing\s*NYR · LW/);
          await expect(desk).toContainText(/You receive\s*Defender\s*BOS · D/);
          if (state === "Stale roster") {
            await expect(desk).toContainText("Your roster is out of date");
            await expect(desk).toContainText(/Dec 11.*Dec 12/);
            await expect(impact).toHaveCount(0);
            await expect(desk).not.toContainText(/extra game|17 → 18|16 → 11/);
          } else {
            for (const [label, home, away] of [
              ["Projected points", "17 → 18", "16 → 11"], ["Net points", "+1", "-5"],
              ["Scheduled games", "4 → 5", "4 → 3"], ["Usable starts", "4 → 4", "4 → 3"],
            ]) {
              await expect(impact.getByRole("row", { name: new RegExp(label) }).getByRole("cell")).toHaveText([home, away]);
            }
            await expect(desk).toContainText("Dec 15, Anchor (6 projected points) takes the only D slot ahead of Defender (4).");
          }
          if (state === "Complete") {
            await expect(replacement.locator("tbody th")).toHaveText([/Wing\s*vs Wire LW/, /Defender\s*vs Wire D/]);
            await expect(replacement.locator("td strong")).toHaveText(["+3", "+3", "0", "0"]);
            await expect(replacement.locator("td small")).toHaveText(["3 vs 0", "3 vs 0", "4 vs 4", "8 vs 8"]);
          } else {
            await expect(replacement).toHaveCount(0);
            await expect(desk).not.toContainText(/Wire LW|Wire D|\+3|4 vs 4|8 vs 8/);
            if (state === "Partial wire") await expect(desk).toContainText("Scarcity and value above replacement need a complete");
          }
          await fitsScreen(page);
          await expect(desk).toBeInViewport({ ratio: 0.99 });
          for (const group of ["Example source", "Evidence"]) {
            await desk.getByRole("group", { name: group }).getByRole("button", { pressed: true }).click({ trial: true });
          }
          const name = [view.name, source, state].join("-").toLowerCase().replaceAll(" ", "-");
          await (view.mobile ? page : desk).screenshot({ path: testInfo.outputPath(name + ".png"), animations: "disabled" });
        }
      }
      await desk.getByRole("button", { name: "Back to Trade Planning" }).click();
      await expect(open).toBeFocused();
      await expect(offer).toHaveValue("Spare");
      await expect(page.getByLabel("You receive")).toHaveValue("target");
      expect(await workspace()).toBe(before);
      expect(errors).toEqual([]);
    });

    test("Gaining the Crease compares a manual waiver goalie and keeps the actual roster", async ({ page, context, baseURL }, testInfo) => {
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const saved = emptyWorkspace(), office = emptyOfficeData();
      const goalie = (name: string, team: string): OfficePlayer =>
        ({ id: name.split(" ")[0], name, team, eligibility: "G", status: "active" });
      const today = "2026-12-12", start = "2026-12-14", end = "2026-12-20";
      saved.players = [goalie("Cam Dale", "BOS"), goalie("Jonas Price", "NYR")].map(p => ({ ...p, recent: null }));
      saved.slots.G = "1";
      saved.slotsReviewed = saved.rosterReviewed = true;
      saved.frontOffice = {
        ...office, league: { ...office.league, name: "Harbor League", teamName: "North Stars", capacity: 2,
          lineupMode: "daily", timeZone: "America/New_York" }, rosterAsOf: today, wireAsOf: today,
        wire: [goalie("Bren Holt", "NJD"), goalie("Abe Shore", "DAL"), goalie("Adrian Vale", "NJD")],
        outlook: { id: "next", name: "Next matchup", start, end },
        schedule: { from: start, through: end, asOf: today, teams: ["BOS", "NYR", "NJD", "DAL"],
          games: [[14, "NYR"], [14, "BOS"], [14, "NJD"], [15, "NJD"], [16, "NYR"], [17, "NJD"], [19, "DAL"]]
            .map(([day, team]) => ({ date: "2026-12-" + day, team: String(team) })) },
      };
      const key = storageKey(null);
      await context.addInitScript(({ key, raw }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, raw);
      }, { key, raw: JSON.stringify(saved) });
      await page.clock.setFixedTime(new Date("2026-12-12T17:00:00Z"));
      const panel = page.getByRole("region", { name: "Gaining the Crease" });
      const open = async () => {
        await page.goto("/roster-autopsy", { waitUntil: "domcontentloaded" });
        await page.getByRole("navigation", { name: "Front Office departments" }).getByRole("button", { name: "Waiver Scouting" }).click();
        await page.getByRole("button", { name: "Goalies", exact: true }).click();
        await expect(panel).toBeVisible();
      };
      await open();
      await panel.getByRole("button", { name: "Enter goalie log" }).click();
      const rows = (team: string, starts: string, names: Record<string, string>) => [...starts].map((letter, i) => {
        const date = new Date(Date.UTC(2026, 10, 13 + 2 * i)).toISOString().slice(0, 10);
        return [date, team, names[letter] ?? "Other"].join(" | ");
      });
      const history = [
        ...rows("NJD", "ABBCBABABBAABAA", { A: "Adrian Vale", B: "Bren Holt" }),
        ...rows("NYR", "JJJJOOJOJOOJOOO", { J: "Jonas Price" }),
        ...rows("DAL", "EEOEEEOOE?OOEEO", { E: "Abe Shore", "?": "?" }),
      ];
      if (!view.mobile) {
        const scheduled = history.slice(0, 15).map((line, i) => ({
          id: 100 + i, date: line.slice(0, 10), homeTeamId: 1, awayTeamId: 4, final: true,
        }));
        const reported = scheduled.map(game => ({ gameId: game.id, team: "NJD", date: game.date }));
        const appearances = reported.map((game, i) => {
          const name = history[i].split(" | ")[2];
          return { ...game, name, goalieId: ["Adrian Vale", "Bren Holt", "Other"].indexOf(name) + 1, started: true };
        });
        await panel.getByText("Use a saved Crease Shift ledger").click();
        await panel.getByLabel("Preview local ledger").setInputFiles({
          name: "saved.json", mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify({ through: today, scheduled, reported, appearances })),
        });
        await expect(panel.getByLabel("Completed team games")).toHaveValue(history.slice(0, 15).join("\n"));
        expect(await page.evaluate(k => JSON.parse(localStorage.getItem(k)!).frontOffice.goalieLog, key)).toBeUndefined();
      }
      await fitsScreen(page);
      await panel.getByLabel("Completed team games").fill(history.join("\n"));
      await panel.getByLabel("Confirmed upcoming starts").fill(start + " | NJD | Adrian Vale");
      await panel.getByRole("checkbox").check();
      await panel.getByRole("button", { name: "Save goalie log" }).click();
      const pool = panel.getByRole("region", { name: "Waiver goalies" });
      const list = pool.getByRole("button");
      await expect(list.first()).toContainText("Adrian Vale");
      await expect(list.last()).toContainText("Gap in log");
      await list.last().click();
      const gap = panel.getByRole("region", { name: "Pickup Abe Shore" });
      await expect(gap).toContainText("Unresolved starter");
      await expect(gap.locator("circle")).toHaveCount(0);
      await panel.getByLabel("Sort waiver goalies").selectOption("name");
      await expect(list.first()).toContainText("Abe Shore");
      await panel.getByLabel("Sort waiver goalies").selectOption("gain");
      await expect(list.first()).toContainText("Adrian Vale");
      await pool.getByRole("button", { name: /Bren Holt/ }).click();
      await expect(panel.getByRole("region", { name: "Pickup Bren Holt" })).toContainText("-20 pp");
      await pool.getByRole("button", { name: /Adrian Vale/ }).click();
      await panel.getByLabel("Rostered goalie").selectOption("Jonas");
      const pickup = panel.getByRole("region", { name: "Pickup Adrian Vale" });
      await expect(pickup).toContainText("60%");
      await expect(pickup).toContainText("+30 pp");
      const chart = pickup.getByRole("slider");
      await expect(chart.locator("circle")).toHaveCount(6);
      const holdChart = panel.getByRole("slider", { name: /Jonas Price/ });
      await expect(holdChart.locator("circle").last()).toHaveAttribute("cy", "67.2%");
      await expect(chart.locator("circle").first()).toHaveAttribute("cy", "67.2%");
      await chart.press("Home");
      await expect(chart).toHaveAttribute("aria-valuetext", /3 of 10 · 30%/);
      await chart.press("End");
      await expect(chart).toHaveAttribute("aria-valuetext", /6 of 10 · 60%/);
      const games = panel.getByRole("region", { name: "Upcoming goalie games" });
      await expect(games).toContainText("The pickup fits 1 more team game.");
      await expect(games).toContainText("Confirmed but blocked · Dec 14. All open pickup dates are unconfirmed.");
      const row = (label: string) => games.getByRole("row").filter({ hasText: label }).getByRole("cell");
      await expect(row("Fit open G slots")).toHaveText(["1", "2"]);
      await expect(row("Team games")).toHaveText(["2", "3"]);
      await expect(row("Confirmed starts")).toHaveText(["Unknown", "1"]);
      await expect(row("Dec 14").last()).toContainText(/Blocked.*BOS.*Confirmed start/);
      await expect(row("Dec 15").last()).toContainText(/Open slot.*Unconfirmed/);
      await fitsScreen(page);
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
      const path = (name: string) => testInfo.outputPath(view.name + "-" + name + ".png");
      const department = page.getByRole("region", { name: "Waiver Scouting", exact: true });
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      const clip = await department.evaluate(el => {
        const r = el.getBoundingClientRect();
        return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
      });
      // Fit the whole department above fixed mobile navigation for the overview only.
      if (view.mobile) await page.setViewportSize({ width: view.width, height: Math.ceil(clip.y + clip.height) + 100 });
      await page.screenshot({ path: path("comparison"), clip, fullPage: true, animations: "disabled" });
      if (view.mobile) {
        await page.setViewportSize({ width: view.width, height: view.height });
        for (const [target, name] of [[panel, "wire"], [pickup, "goalies"], [games, "schedule"]] as const) {
          await target.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - 70, behavior: "instant" }));
          await page.screenshot({ path: path(name), animations: "disabled" });
        }
      }
      const read = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)!), key);
      await expect.poll(async () => (await read()).frontOffice.goalieLog?.completed.length).toBe(45);
      const after = await read();
      expect(after.players).toEqual(saved.players);
      expect(after.frontOffice.wire).toEqual(saved.frontOffice.wire);
      await open();
      await expect(panel.getByRole("button", { name: "Edit goalie log" })).toBeVisible();
      await expect(pickup).toContainText("+30 pp");
      await page.clock.setFixedTime(new Date("2026-12-13T17:00:00Z"));
      await open();
      await expect(pool).toContainText("Availability unknown");
      await expect(list).toHaveCount(0);
      await expect(games).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test("enters a manual roster and compares a named waiver pickup offline", async ({ page, context, baseURL }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      await page.goto("/roster-autopsy", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "Fantasy Front Office" })).toBeVisible();
      await expect(page).toHaveTitle(/Fantasy Front Office/);
      await expect(page.locator('meta[name="description"]').last()).toHaveAttribute("content", /scout the waiver wire/i);
      const nav = page.getByRole("navigation", { name: "Front Office departments" });
      const compass = page.getByRole("region", { name: "Compass", exact: true });
      expect(await nav.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      for (const dept of ["Depth Chart", "Trade Planning", "Playoff Planning", "Waiver Scouting", "Compass"]) {
        const button = nav.getByRole("button", { name: dept, exact: true });
        await button.click();
        await expect(button).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("heading", { name: dept, exact: true }).first()).toBeVisible();
        await fitsScreen(page);
      }

      await compass.getByRole("button", { name: "Enter my roster" }).click();
      await expect(page.getByRole("heading", { name: "Roster", exact: true })).toBeFocused();
      await page.getByLabel("Player name", { exact: true }).fill("Local Center");
      await page.getByLabel("League positions", { exact: true }).fill("C");
      await page.getByRole("button", { name: "Add player", exact: true }).click();
      await page.getByLabel("I reviewed this roster and its league positions.").check();
      await compass.getByRole("button", { name: "Set starting slots" }).click();
      await expect(page.getByRole("heading", { name: "Starting slots" })).toBeFocused();
      await page.getByLabel("C starting slots", { exact: true }).fill("1");
      await page.getByLabel("LW starting slots", { exact: true }).fill("1");
      await page.getByLabel("I reviewed these starting slots.").check();

      await page.getByRole("button", { name: "Edit league inputs" }).click();
      await page.getByLabel("Total players allowed per team").fill("2");
      await page.getByLabel("My roster as of").fill("2026-12-01");
      await page.getByLabel("Scoring format").selectOption("points");
      await page.getByLabel(/League point weights/).fill("G=3");
      await page.getByRole("button", { name: "Save league rules" }).click();
      await page.getByRole("button", { name: "Rosters" }).click();
      await page.getByLabel(/Waiver players/).fill("Local Wing | LW | DET | bench");
      await page.getByLabel("List as of").fill("2026-12-01");
      await page.getByRole("button", { name: "Save waiver list" }).click();
      await page.getByRole("button", { name: "Evidence", exact: true }).click();
      await page.getByLabel("Sample start").fill("2026-10-01");
      await page.getByLabel("Sample end").fill("2026-12-01");
      await page.getByLabel("Source or edition").fill("Synthetic local totals");
      await page.getByLabel(/Player stat totals/).fill("Player | GP | G\nLocal Wing | 10 | 8\nLocal Center | 10 | 2");
      await page.getByRole("button", { name: "Save player evidence" }).click();
      await page.getByRole("button", { name: "Close league inputs" }).click();
      await page.getByRole("button", { name: "Hide roster & slots" }).click();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await expect(page.getByRole("button", { name: "D No dedicated slot", exact: true })).toBeVisible();
      const lead = compass.getByRole("listitem").filter({ hasText: "Scout Local Wing at LW" });
      const action = lead.getByRole("button", { name: "Open Waiver Scouting" });
      await expect(action).toBeInViewport({ ratio: 1 });
      await expect(action).toBeVisible();
      expect(await action.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 2));
      })).toBe(true);
      const roster = page.getByText("Roster, eligibility and season totals", { exact: true });
      const player = page.getByText("Local Center", { exact: true });
      if (view.mobile) {
        await expect(player).toBeHidden();
        await roster.click();
      }
      await expect(player).toBeVisible();
      await expect(page.getByRole("list", { name: "Season production" })).toBeVisible();
      if (view.mobile) await roster.click();
      await action.click();
      await expect(page.getByLabel("Waiver target").locator("option:checked")).toHaveText("Local Wing · LW");
      const comparison = page.getByRole("region", { name: "Waiver comparison" });
      await expect(comparison).toContainText("Local Wing into a vacant spot");
      await expect(comparison).toContainText("+1 filled starting slot");
      await page.getByLabel("Outgoing player").selectOption({ label: "Local Center · C" });
      await expect(comparison).toContainText("Local Wing for Local Center");
      await expect(comparison.getByRole("table")).toContainText("2.4 / 0.6");
      await expect(comparison.getByRole("table")).toContainText("Synthetic local totals");
      await page.getByLabel("Explore a recent-rate scenario").check();
      await expect(comparison.getByRole("heading", { name: "If recent rates continue" })).toBeVisible();
      await fitsScreen(page);
      expect(pageErrors).toEqual([]);
    });

    test("opens Hold first in full RSO without losing the proposed pickup", async ({ page, context, baseURL }) => {
      await allowLocalPages(context, baseURL!, ["/roster-autopsy", "/roster-schedule-optimizer"]);
      const workspace = emptyWorkspace();
      workspace.players = [
        { id: "keep", name: "Ari North", team: "EDM", eligibility: "C/LW", status: "active", recent: null },
        { id: "drop", name: "Beau Reed", team: "TBL", eligibility: "C", status: "bench", recent: null },
      ];
      workspace.slots.C = "1";
      workspace.rosterReviewed = workspace.slotsReviewed = true;
      const office = emptyOfficeData(), asOf = "2027-02-21";
      const first = { id: "one", name: "Quarterfinal", start: "2027-03-01", end: "2027-03-04" };
      const last = { id: "two", name: "Final", start: "2027-03-08", end: "2027-03-10" };
      workspace.frontOffice = {
        ...office, rosterAsOf: asOf, wireAsOf: asOf, periods: [first, last],
        league: { ...office.league, capacity: 2, timeZone: "America/New_York", lineupMode: "daily",
          scoring: "points", metrics: [{ key: "G", weight: 3, direction: "higher" }] },
        wire: [{ id: "add", name: "Eli West", team: "BOS", eligibility: "C", status: "bench" }],
        schedule: { from: first.start, through: last.end, asOf, teams: ["EDM", "TBL", "BOS"], games: [
          ...["01", "02", "03"].map(day => ({ team: "EDM", date: "2027-03-" + day })),
          ...["01", "02", "03", "04"].map(day => ({ team: "BOS", date: "2027-03-" + day })),
          { team: "TBL", date: last.start },
        ] },
      };
      await context.addInitScript(({ key, value }) => {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }, { key: storageKey(null), value: JSON.stringify(workspace) });
      await page.goto("/roster-autopsy");
      const nav = page.getByRole("navigation", { name: "Front Office departments" });
      await nav.getByRole("button", { name: "Waiver Scouting" }).click();
      await page.getByLabel("Waiver target").selectOption("add");
      await page.getByLabel("Outgoing player").selectOption("drop");
      await page.getByRole("button", { name: "Compare this pickup in the playoffs" }).click();
      await expect(nav.getByRole("button", { name: "Playoff Planning" })).toBeFocused();
      await expect(page.getByRole("heading", { name: "Playoff Planning", exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByLabel("Incoming player")).toHaveValue("add");
      await expect(page.getByLabel("Outgoing player")).toHaveValue("drop");
      const summary = page.getByRole("region", { name: "Playoff planning", exact: true }).getByRole("status");
      await expect(summary).toContainText("Holding and making this move each give you 4 usable starts across all rounds.");
      await expect(summary).toContainText("Quarterfinal +1 · Final -1");
      const table = page.getByRole("region", { name: "Roster opportunities by entered round" });
      const bounds = await summary.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(view.width);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual((await table.boundingBox())!.y);

      await page.getByRole("button", { name: "Open daily plan in RSO" }).click();
      const side = page.getByRole("combobox", { name: "Roster plan" });
      await expect(side).toHaveValue("proposed");
      for (const plan of ["baseline", "proposed"]) {
        const hold = plan === "baseline";
        await side.selectOption(plan);
        await expect(page.locator("main")).toContainText(hold ? "3 scheduled · 3 active opportunities" : "7 scheduled · 4 active opportunities");
        await page.getByRole("button", { name: "Open in full RSO" }).click();
        await expect(page.getByLabel("Planned adds", { exact: true })).toContainText(hold ? "Planned adds: 0" : "Planned adds: 1");
        await expect(page.getByLabel("Plan summary", { exact: true })).toContainText(hold ? "3 / 4" : "4 / 4");
        await expect(page.getByLabel("Drop Beau Reed", { exact: true })).toBeChecked({ checked: !hold });
        await page.getByRole("button", { name: "Back to round comparison" }).click();
      }
    });
  });
}

test("opens the selected exchange and playoff lineup in the native tools offline", async ({ page, context, baseURL }) => {
  await allowLocalPages(context, baseURL!, ["/roster-autopsy", "/trade-analyzer", "/roster-schedule-optimizer"]);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const player = (name: string, team: string, eligibility: string): OfficePlayer => ({ id: name, name, team, eligibility, status: "active" });
  const center = player("Local Center", "CAR", "C"), spare = player("Spare Center", "NJD", "C");
  const defender = player("Their Defender", "SJS", "D"), depth = player("Depth Defender", "NYR", "D"), pickup = player("Wire Defender", "BOS", "D");
  const workspace = emptyWorkspace();
  workspace.players = [center, spare].map(p => ({ ...p, recent: null }));
  workspace.slots.C = workspace.slots.D = "1";
  workspace.rosterReviewed = workspace.slotsReviewed = true;
  const office = emptyOfficeData(), date = "2027-02-28";
  const round = { id: "quarter", name: "Quarterfinal", start: "2027-03-01", end: "2027-03-04" };
  workspace.frontOffice = { ...office, rosterAsOf: date, wire: [pickup], wireAsOf: date, periods: [round],
    league: { ...office.league, name: "Fixture league", teamName: "Home club", teamCount: 2, capacity: 2, timeZone: "UTC",
      scoring: "points", metrics: [{ key: "G", weight: 3, direction: "higher" }], lineupMode: "daily" },
    peers: [{ id: "peer", name: "Peer club", asOf: date, reviewed: true, players: [defender, depth] }],
    schedule: { from: round.start, through: round.end, asOf: date, teams: ["CAR", "NJD", "NYR", "SJS", "BOS"],
      games: [center, spare, defender, depth, pickup].map(p => ({ team: p.team, date: round.start })) } };
  await context.addInitScript(({ key, value }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }, { key: storageKey(null), value: JSON.stringify(workspace) });
  await page.goto("/roster-autopsy");
  const nav = page.getByRole("navigation", { name: "Front Office departments" });
  await nav.getByRole("button", { name: "Trade Planning" }).click();
  await page.getByLabel("You offer").selectOption(spare.id);
  await page.getByLabel("You receive").selectOption(defender.id);
  await page.getByLabel("Planning period").selectOption(round.id);
  await page.getByRole("button", { name: "Open in Trade Analyzer" }).click();
  await expect(page).toHaveURL(/\/trade-analyzer\?from=front-office/);
  const scenario = page.getByRole("region", { name: "Front Office scenario" });
  await expect(scenario).toContainText("G × 3");
  await expect(scenario).toContainText(round.name);
  await expect(page.getByLabel("Team A full before-roster")).toHaveValue(/Local Center/);
  await expect(page.getByLabel("Team B full before-roster")).toHaveValue(/Depth Defender/);
  await expect(page.getByLabel("Offer Spare Center (C)", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Offer Their Defender (D)", { exact: true })).toBeChecked();
  await page.getByLabel("Offer Local Center (C)", { exact: true }).check();
  await expect(scenario).toContainText("offer has been edited");

  await page.goBack();
  await nav.getByRole("button", { name: "Playoff Planning" }).click();
  await page.getByLabel("Incoming player").selectOption(pickup.id);
  await page.getByLabel("Outgoing player").selectOption(spare.id);
  await page.getByRole("button", { name: "Open daily plan in RSO" }).click();
  await expect(page).toHaveURL(/\/roster-schedule-optimizer\?from=front-office/);
  await expect(page.getByRole("heading", { name: "RSO daily planner" })).toBeVisible();
  await expect(page.getByLabel("Lineup for Wire Defender")).toBeVisible();
  await page.getByLabel("Roster plan").selectOption("baseline");
  await expect(page.getByLabel("Lineup for Spare Center")).toBeVisible();
  await page.getByLabel("Roster plan").selectOption("proposed");
  await page.getByRole("button", { name: "Open in full RSO" }).click();
  await expect(page.getByRole("button", { name: "Most starts" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Streaming itinerary" }).click();
  await expect(page.getByRole("group", { name: "Choose a date" })).toBeVisible();
  await expect(page.getByText("Current read suspended.", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
