import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { createAccountabilityHandler } from "../lib/forge-accountability/accountabilityApi.server";
import { loadAccountabilityDrift, loadAccountabilityWindow } from "../lib/forge-accountability/accountabilityData.server";
import { FIXTURE_NOW, fixtureTables } from "../__tests__/fixtures/forgeAccountabilityFixture";
import { seasonFixture } from "../__tests__/fixtures/forgeSeasonFixture";
import { postgrestFixture } from "../__tests__/fixtures/postgrestFixture";
import { loadAccountabilitySeason, seasonReadiness } from "../lib/forge-accountability/accountabilitySeason.server";

/** MADE-UP DATA. The browser's API calls are answered by the real handler over fixture rows, and every request that
 * leaves this computer is blocked. Set FORGE_ACCOUNTABILITY_SHOTS to a folder to save labelled screenshots. */
const TABLES = fixtureTables(), SHOTS = process.env.FORGE_ACCOUNTABILITY_SHOTS;
const SEASON = { seasonId: 20262027, regularSeasonStartDate: "2026-10-07", regularSeasonEndDate: "2027-04-15", seasonEndDate: "2027-06-20", numberOfGames: 82, lastSeasonId: 20252026, lastRegularSeasonStartDate: "2025-10-07", lastRegularSeasonEndDate: "2026-04-16", lastSeasonEndDate: "2026-06-20", lastNumberOfGames: 82 };
type Options = { fail?: (view: string) => boolean; tables?: Partial<typeof TABLES>; /** The database has the season functions. */ season?: boolean; /** The page's own scripts arrive only once this settles. */ scripts?: Promise<void> };

async function open(page: Page, { fail = () => false, tables = TABLES, season = false, scripts }: Options = {}) {
  const db = postgrestFixture(tables), whole = seasonFixture(tables, { installed: season }), errors: string[] = [], requests: URLSearchParams[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(FIXTURE_NOW));
  await page.route(url => !["127.0.0.1", "localhost"].includes(url.hostname), route => route.abort());
  const handler = createAccountabilityHandler({ loadWindow: request => loadAccountabilityWindow(db, request, () => new Date(FIXTURE_NOW)), loadDrift: request => loadAccountabilityDrift(db, request),
    loadSeason: range => loadAccountabilitySeason(whole.client, range, () => new Date(FIXTURE_NOW)), seasonReady: seasonReadiness(whole.client), now: () => new Date(FIXTURE_NOW) });
  await page.route(/\/api\/v1\/forge\/accountability\?/, async route => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params);
    if (fail(params.get("view")!)) return route.fulfill({ status: 503, json: { success: false, code: "read_failed", error: "fixture" } });
    let status = 200, body: unknown;
    const res: any = { setHeader: () => undefined, status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } };
    await handler({ method: "GET", query: Object.fromEntries(params) } as any, res);
    await route.fulfill({ status, json: body });
  });
  await page.route(url => url.pathname === "/api/v1/season", route => route.fulfill({ json: SEASON }));
  if (scripts) await page.route(/\/_next\/static\/.*\.js/, async route => { await scripts; await route.continue(); });
  await page.goto("/forge/accountability", { waitUntil: scripts ? "commit" : "load" });
  return { errors, requests };
}
async function shot(page: Page, name: string, fullPage = true) {
  if (!SHOTS) return;
  await expect(page.getByText("Loading charts…")).toHaveCount(0);
  // The site header sticks to the top, so a full-page picture starts from there.
  if (fullPage) await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => {
    if (document.getElementById("fixture-banner")) return;
    const banner = document.createElement("div");
    banner.id = "fixture-banner";
    banner.textContent = "MADE-UP DATA: test players and invented numbers, not FORGE's real accuracy";
    banner.style.cssText = "background:#ffcc33;color:#101214;font:700 14px sans-serif;padding:8px 12px;text-align:center";
    document.body.prepend(banner);
  });
  await expect(page.locator("nextjs-portal").getByRole("dialog"), "no error box over the picture").toHaveCount(0);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
}
const tile = (page: Page, label: string) => page.locator("dt", { hasText: label }).locator("xpath=..");

for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
  test.describe(size, () => {
    test.use({ viewport });

    test("shows the headline, charts, tables and missing evidence without overflowing", async ({ page }) => {
      const { errors, requests } = await open(page);
      await expect(page.getByRole("heading", { level: 1, name: "FORGE Accountability" })).toBeVisible();
      await expect(page.locator("main")).toHaveCount(1);
      await expect(page.getByText("Goalie forecast accuracy metrics are temporarily unavailable during an evaluation period. Skater metrics remain available.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Goalies" })).toHaveCount(0);
      await expect(tile(page, "Average miss (MAE)")).toContainText(/\d\.\d\d/);
      await expect(tile(page, "FORGE vs. last-5 average")).toContainText(/on the same [\d,]+ player-games.*We don.t name a winner/);
      await expect(tile(page, "Lean (bias)")).toContainText(/Too high|Too low|About even/);
      await expect(tile(page, "Projected, didn't dress")).toContainText("never in the averages");
      await expect(page.getByText("There were games on Dec 9")).toBeVisible();
      await expect(tile(page, "Graded player-games")).toContainText(/\d+ more dressed without a FORGE number/);
      await expect(page.getByText("Numbers as of Dec 22, 12:00 PM ET.")).toHaveCount(2);
      await expect(page.locator("main")).not.toContainText(/allows for the chance|too low here|mean different things/);
      await expect(page.locator(".recharts-surface")).toHaveCount(4);
      await expect(page.getByText(/Sample Goalie/)).toHaveCount(0);
      expect(requests.every(params => params.get("class") === "skater")).toBe(true);
      const layout = await page.evaluate(() => { const box = document.querySelector("h1")!.parentElement!.parentElement!.getBoundingClientRect();
        return { overflow: document.documentElement.scrollWidth - innerWidth, width: box.width / document.documentElement.clientWidth, gap: Math.abs(box.left - (document.documentElement.clientWidth - box.right)) }; });
      expect(layout.overflow).toBeLessThanOrEqual(0);
      expect(layout.width).toBeLessThanOrEqual(0.901);
      expect(layout.gap).toBeLessThanOrEqual(1);
      await shot(page, `${size}-overview`);
      expect(errors).toEqual([]);
    });

    test("opens a game's stats and names uncaptured checkpoints", async ({ page }) => {
      await open(page);
      const row = page.getByRole("button", { name: /Sample Skater/ }).first();
      await row.click();
      await expect(row).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator("dd", { hasText: "Not captured" })).toHaveCount(3);
      await expect(page.getByText("Stat by stat")).toBeVisible();
      // Headings: "Status" is level with its neighbour, and each stat's heading ends where its number ends.
      const text = (cell: Locator) => cell.evaluate(element => { const range = document.createRange(); range.selectNodeContents(element.querySelector("button")?.firstChild ?? element); const { top, bottom, right } = range.getBoundingClientRect(); return { middle: (top + bottom) / 2, right }; });
      const games = page.getByRole("region", { name: "Projected and actual points per game" }), stats = page.getByRole("region", { name: /stat by stat$/ });
      expect(Math.abs((await text(games.getByRole("columnheader", { name: "Status" }))).middle - (await text(games.getByRole("columnheader", { name: "Last 5" }))).middle)).toBeLessThanOrEqual(1);
      for (let index = 1; index <= 6; index++) expect(Math.abs((await text(stats.locator("thead th").nth(index))).right - (await text(stats.locator("tbody tr").first().locator("th, td").nth(index))).right)).toBeLessThanOrEqual(1);
      await row.evaluate(element => element.scrollIntoView({ block: "center" }));
      await shot(page, `${size}-game-detail`, false);
      await row.press("Enter");
      await expect(row).toHaveAttribute("aria-expanded", "false");
    });

    test("switches to totals and filters by team, position and name", async ({ page }) => {
      const { requests } = await open(page);
      await page.getByRole("button", { name: "Totals", exact: true }).click();
      const table = page.getByRole("region", { name: "Totals by player" });
      await expect(table).toBeVisible();
      await page.getByRole("combobox", { name: "Team", exact: true }).selectOption("TOR");
      await page.getByRole("combobox", { name: "Position", exact: true }).selectOption("D");
      await expect.poll(async () => table.locator("tbody tr").count()).toBe(6);
      await shot(page, `${size}-totals`);
      await page.getByRole("searchbox", { name: "Player", exact: true }).fill("zzzz");
      await expect(page.getByText("No players match these filters.")).toBeVisible();
      await page.getByRole("button", { name: "Clear filters", exact: true }).click();
      await expect(table.locator("tbody tr").first()).toBeVisible();
      expect(requests.some(params => params.get("team") === "TOR" && params.get("position") === "D")).toBe(true);
    });
  });
}

test("changes the period, explains a bad range and never requests it", async ({ page }) => {
  const { requests } = await open(page);
  await expect(page.getByRole("button", { name: "30 days", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "7 days", exact: true }).click();
  await expect(page.getByLabel("From", { exact: true })).toHaveValue("2026-12-15");
  await expect(page.getByText("Small sample.")).toBeVisible();
  const before = requests.length;
  await page.getByLabel("From", { exact: true }).fill("2026-11-01");
  await expect(page.getByRole("alert").filter({ hasText: "Choose 31 days or fewer." })).toBeVisible();
  expect(requests.length).toBe(before);
  await page.getByLabel("From", { exact: true }).fill("2026-12-01");
  await expect.poll(() => requests.some(params => params.get("start") === "2026-12-01")).toBe(true);
});

test("changing the dates from a later page shows page 1, with players and the filters kept", async ({ page }) => {
  await open(page);
  await page.getByRole("combobox", { name: "Position", exact: true }).selectOption("C");
  const next = page.getByRole("button", { name: "Next", exact: true });
  await next.click();
  await expect(page.getByText(/rows, page 2 of/)).toBeVisible();
  await next.click();
  await expect(page.getByText(/rows, page 3 of/)).toBeVisible();
  await page.getByRole("button", { name: "Yesterday", exact: true }).click();
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Sample Skater/ }).first()).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Position", exact: true })).toHaveValue("C");
});

test("keeps focus on Next at the last page", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "7 days", exact: true }).click();
  await page.getByRole("combobox", { name: "Position", exact: true }).selectOption("D");
  const next = page.getByRole("button", { name: "Next", exact: true });
  // Next is unavailable while a page loads too, so go by the page number. The week's defensemen fill three pages.
  await expect(page.getByText(/page 1 of 3$/)).toBeVisible();
  for (const to of [2, 3]) {
    await expect(next).toHaveAttribute("aria-disabled", "false");
    await next.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(new RegExp(`page ${to} of 3$`))).toBeVisible();
  }
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await expect(next).toBeFocused();
});

for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) test(`names blank numbers and a moved game: ${size}`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await open(page);
  await page.getByLabel("To", { exact: true }).fill("2026-12-05");
  await page.getByLabel("From", { exact: true }).fill("2026-12-03");
  await page.getByRole("combobox", { name: "Team", exact: true }).selectOption("NYR");
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  const table = page.getByRole("region", { name: "Projected and actual points per game" });
  await expect(table.getByText("Moved or called off").first()).toBeAttached();
  await expect(page.getByText(/for a game that was then moved or called off/)).toBeVisible();
  await shot(page, `${size}-moved-and-blank`);
});

test("the dates can be chosen once the page has started, and the numbers follow them", async ({ page }) => {
  let start!: () => void;
  const { errors } = await open(page, { scripts: new Promise(done => { start = done; }) }), box = (name: string) => page.getByRole("textbox", { name, exact: true, includeHidden: true });
  for (const name of ["From", "To"]) await expect(box(name)).toBeDisabled();
  await expect(page.locator("main select, main input[type=search]")).toHaveCount(0);
  start();
  await box("To").fill("2026-12-05");
  await box("From").fill("2026-12-03");
  await expect(page.getByText("Accuracy numbers loaded for Dec 3 to Dec 5.")).toBeAttached();
  await expect(box("From")).toHaveValue("2026-12-03");
  await expect(box("To")).toHaveValue("2026-12-05");
  expect(errors).toEqual([]);
});

test("sorts by the biggest miss from the keyboard", async ({ page }) => {
  await open(page);
  const header = page.getByRole("columnheader", { name: /^Miss/ });
  await header.getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(header).toHaveAttribute("aria-sort", "descending");
  const misses = await page.getByRole("region", { name: "Projected and actual points per game" }).locator("tbody tr td:nth-child(7)").allTextContents();
  await expect.poll(async () => { const now = (await page.getByRole("region", { name: "Projected and actual points per game" }).locator("tbody tr td:nth-child(7)").allTextContents()).map(Number);
    return now.every((value, index) => !index || now[index - 1] >= value); }).toBe(true);
  expect(misses.length).toBe(100);
});

test("offers a retry when a read fails", async ({ page }) => {
  let down = true;
  await open(page, { fail: view => down && view === "overview" });
  await expect(page.getByText("The accuracy numbers didn't load.")).toBeVisible();
  await shot(page, "desktop-error", false);
  down = false;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(tile(page, "Average miss (MAE)")).toBeVisible();
});

test("says so when nothing was saved", async ({ page }) => {
  await open(page, { tables: {} });
  await expect(page.getByText("No FORGE projections were saved for these dates.")).toBeVisible();
  await expect(tile(page, "Forecast coverage")).toContainText("Unavailable");
  await expect(tile(page, "Forecast coverage")).toContainText("no game dates in this range");
  await shot(page, "desktop-empty");
});

test("keeps everything inside a phone's width with text at 200%", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.locator(".recharts-surface").first()).toBeVisible();
  await page.addStyleTag({ content: "html{font-size:200% !important}" });
  const cut = await page.evaluate(() => [...document.querySelectorAll("main :is(h1, h2, h3, p, dt, dd, li, label, button, summary)")].filter(element => !element.closest('[role="region"]') && element.getBoundingClientRect().width > 1)
    .filter(element => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect().right > innerWidth + 1; }).map(element => element.textContent!.slice(0, 40)));
  // The coverage tile is measured apart.
  expect(cut.filter(text => !text.startsWith("Unavailable"))).toEqual([]);
  await shot(page, "390-text-200", false);
});

for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) test(`tabbing to the sort headings keeps them clear of the site header: ${size}`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await open(page);
  const table = page.getByRole("region", { name: "Projected and actual points per game" });
  await expect(table).toBeVisible();
  await page.getByRole("combobox", { name: "Position", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(table).toBeFocused();
  for (let index = 0; index < 8; index++) {
    await page.keyboard.press("Tab");
    const covered = await page.evaluate(() => { const element = document.activeElement!, box = element.getBoundingClientRect(), top = document.elementFromPoint(box.left + Math.min(box.width / 2, 20), box.top + box.height / 2); return { tag: element.tagName, inHead: !!element.closest("thead"), hidden: !(top === element || element.contains(top)) }; });
    expect(covered).toEqual({ tag: "BUTTON", inHead: true, hidden: false });
  }
});

for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) test(`shows the season so far and goes back to single games: ${size}`, async ({ page }) => {
  await page.setViewportSize(viewport);
  const { errors, requests } = await open(page, { season: true });
  const button = page.getByRole("button", { name: "Season so far", exact: true });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Season so far: Oct 22, 2026 to Dec 21, 2026. Tracking started Oct 22, and nothing before it is filled in.")).toBeVisible();
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(tile(page, "FORGE vs. last-5 average")).toContainText("We don't name a winner.");
  await expect(page.getByRole("region", { name: "Totals by player" }).getByRole("rowheader").first()).toBeVisible();
  await expect(page.locator(".recharts-surface").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Accuracy by stat" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, `${size}-season`);
  await page.getByRole("button", { name: "7 days", exact: true }).click();
  await expect(page.getByRole("button", { name: "Per game", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Sample Skater/ }).first()).toBeVisible();
  expect(requests.filter(params => params.get("view")!.startsWith("season")).every(params => !params.has("class") && !params.has("start"))).toBe(true);
  expect(errors).toEqual([]);
});

test("offers no season view while the database doesn't have it", async ({ page }) => {
  const { requests } = await open(page);
  await expect(tile(page, "Average miss (MAE)")).toBeVisible();
  await expect(page.getByText(/season so far/i)).toHaveCount(0);
  expect(requests.some(params => params.get("view")!.startsWith("season"))).toBe(false);
});

test("nothing in the site shell links to the page", async ({ page }) => {
  await open(page);
  await expect(page.locator('a[href*="/forge/accountability"]')).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
});
