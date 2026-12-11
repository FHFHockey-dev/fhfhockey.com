import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { emptyWorkspace, storageKey } from "../lib/rosterAutopsy/manual";
import { emptyOfficeData } from "../lib/frontOffice/workspace";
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

for (const view of [
  { name: "desktop", width: 1440, height: 960, mobile: false },
  { name: "mobile", width: 390, height: 844, mobile: true },
]) {
  test.describe(view.name, () => {
    test.use({ viewport: { width: view.width, height: view.height }, isMobile: view.mobile, hasTouch: view.mobile });
    test("enters a manual roster and compares a named waiver pickup offline", async ({ page, context, baseURL }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await allowLocalPages(context, baseURL!, ["/roster-autopsy"]);
      await page.goto("/roster-autopsy", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "Fantasy Front Office" })).toBeVisible();
      await expect(page).toHaveTitle(/Fantasy Front Office/);
      await expect(page.locator('meta[name="description"]').last()).toHaveAttribute("content", /scout the waiver wire/i);
      const nav = page.getByRole("navigation", { name: "Front Office departments" });
      for (const dept of ["Depth Chart", "Trade Planning", "Playoff Planning", "Waiver Scouting", "Compass"]) {
        const button = nav.getByRole("button", { name: dept, exact: true });
        await button.click();
        await expect(button).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("heading", { name: dept, exact: true }).first()).toBeVisible();
        await fitsScreen(page);
      }

      await page.getByLabel("Player name", { exact: true }).fill("Local Center");
      await page.getByLabel("League positions", { exact: true }).fill("C");
      await page.getByRole("button", { name: "Add player", exact: true }).click();
      await page.getByLabel("C starting slots", { exact: true }).fill("1");
      await page.getByLabel("LW starting slots", { exact: true }).fill("1");
      await page.getByLabel("I reviewed this roster and its league positions.").check();
      await page.getByLabel("I reviewed these starting slots.").check();

      await page.getByRole("button", { name: "Edit league inputs" }).click();
      await page.getByLabel("Total players allowed per team").fill("2");
      await page.getByLabel("My roster as of").fill("2026-12-01");
      await page.getByLabel("Scoring format").selectOption("points");
      await page.getByLabel(/League point weights/).fill("G=3");
      await page.getByRole("button", { name: "Save league rules" }).click();
      await page.getByRole("button", { name: "Rosters & wire" }).click();
      await page.getByLabel(/Waiver players/).fill("Local Wing | LW | DET | bench");
      await page.getByLabel("List as of").fill("2026-12-01");
      await page.getByRole("button", { name: "Save waiver list" }).click();
      await page.getByRole("button", { name: "Player evidence", exact: true }).click();
      await page.getByLabel("Sample start").fill("2026-10-01");
      await page.getByLabel("Sample end").fill("2026-12-01");
      await page.getByLabel("Source or edition").fill("Synthetic local totals");
      await page.getByLabel(/Player stat totals/).fill("Player | GP | G\nLocal Wing | 10 | 8\nLocal Center | 10 | 2");
      await page.getByRole("button", { name: "Save player evidence" }).click();
      await nav.getByRole("button", { name: "Waiver Scouting" }).click();
      await page.getByLabel("Waiver target").selectOption({ label: "Local Wing · LW" });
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
