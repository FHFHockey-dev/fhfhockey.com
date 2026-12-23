import { expect, test, type Page } from "@playwright/test";
import { fixtureGame, fixtureNext, fixtureResponse, fixturePP, fixtureNow } from "../lib/lines/testFixtures";
import { reconcilePP } from "../lib/lines/reconcile";

async function fixtureRoutes(page: Page, options: { empty?: boolean; both?: boolean; mixed?: boolean } = {}) {
  await page.route("**/api/cors?**", (route) => route.fulfill({ status: 503, json: { message: "Historical statistics are outside this fixture" } }));
  await page.route("**/api/v1/lines/projected?**", (route) => {
    const url = new URL(route.request().url());
    const selected = Number(url.searchParams.get("gameId"));
    const data = fixtureResponse(options.empty ? 0 : 10);
    if (options.mixed) {
      const iga = data.teams[0]!.observations[0]!;
      const pp = fixturePP(2, { captureId: iga.captureId, text: iga.text, phase: "unknown", accepted: false,
        reviewReasons: ["claim_phase_unresolved", "binding_decision_unverified"], gameId: null,
        binding: { status: "unresolved", evidence: ["Independent PP applicability needs review"], resolverVersion: "fixture:1", scheduleIdentity: null } });
      data.teams[0]!.observations = [iga, pp];
      data.teams[0]!.history = [iga, pp];
    }
    if (selected === fixtureNext.id) {
      data.game = fixtureNext; data.teams[0]!.entry = null; data.teams[0]!.entryRevisions = [];
      data.teams[0]!.observations = []; data.teams[0]!.history = [];
      data.teams[0]!.ppDefaults = reconcilePP({ game: fixtureNext, games: data.games, teamId: 14, claims: [fixturePP(1), fixturePP(2)], now: fixtureNow, carryForward: true });
    }
    if (options.both) data.teams.push({ ...data.teams[0]!, teamId: 3, abbreviation: "NYR", entry: null, entryRevisions: [], fallback: null, observations: [], history: [], ppDefaults: [] });
    return route.fulfill({ json: data });
  });
}

const entryOf = (page: Page, team: string, title = "Lineup entering the game") => page.getByRole("region", { name: `${team} · ${title}`, exact: true });
const railOf = (page: Page, team: string) => page.getByRole("region", { name: `${team} updates and sources`, exact: true });

test("game entry stays distinct from updates; both teams and older evidence are accessible", async ({ page }, testInfo) => {
  await fixtureRoutes(page, { both: true });
  await page.goto(`/lines/line-combo/${fixtureGame.id}`);
  const entry = entryOf(page, "TBL");
  await expect(entry.getByText("Mikheyev — Point — Kucherov", { exact: true })).toBeVisible();
  await expect(entry.getByText("Kucherov with Hagel/Cirelli")).toHaveCount(0);
  await expect(entry.getByText(/In-game change/)).toHaveCount(0);
  const rail = railOf(page, "TBL");
  await expect(rail.getByRole("tab", { name: "In-game updates (10)", exact: true })).toHaveAttribute("aria-selected", "true");
  const updates = rail.getByRole("list", { name: "TBL in-game updates", exact: true });
  await expect(updates.getByText("Kucherov with Hagel/Cirelli", { exact: true })).toHaveCount(10);
  await expect(updates.getByText("Mikheyev — Point — Kucherov")).toHaveCount(0);
  const post = updates.getByText(/Holmberg\/Point\/Guentzel together/);
  await expect(post.first()).toBeHidden();
  await updates.getByText("Source text", { exact: true }).first().click();
  await expect(post.first()).toBeVisible();
  await rail.getByRole("button", { name: "Show all reports (11)", exact: true }).click();
  const reports = rail.getByRole("list", { name: "TBL all reports", exact: true });
  await expect(reports.getByText("Kucherov with Hagel/Cirelli", { exact: true })).toHaveCount(10);
  await expect(reports.getByRole("group", { name: "Lineup report · Line 1", exact: true }).getByText("Mikheyev — Point — Kucherov", { exact: true })).toBeVisible();
  const other = entryOf(page, "NYR", "Pregame reports");
  await expect(other.getByText("The original game-entry lineup was not recorded.", { exact: true })).toBeVisible();
  await expect(other.getByText("Mikheyev — Point — Kucherov")).toHaveCount(0);
  await expect(railOf(page, "NYR").getByRole("tab", { name: "In-game updates (0)", exact: true })).toBeVisible();
  await expect(entry.getByRole("link", { name: "@fixtureauthor" }).first()).toHaveAttribute("href", "https://x.com/fixtureauthor/status/123");
  await expect(page.locator("[data-nextjs-dialog]")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("desktop.png"), fullPage: true });
});

test("mobile entry precedes the accessible rail, supports game history and PP origins", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureRoutes(page);
  await page.goto(`/lines/line-combo/${fixtureGame.id}`);
  const entry = entryOf(page, "TBL");
  const rail = railOf(page, "TBL");
  await expect(entry).toBeVisible();
  const toggle = rail.getByRole("button", { name: /^In-game updates \(10\)/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const mainBox = await entry.boundingBox(), railBox = await rail.boundingBox();
  expect(mainBox!.y + mainBox!.height).toBeLessThanOrEqual(railBox!.y);
  // The page crops what is too wide, so its own width can't show it.
  for (const box of [mainBox!, railBox!]) { expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); }
  const updates = rail.getByRole("list", { name: "TBL in-game updates", exact: true });
  await expect(updates).toHaveCount(0); // closed: not offered to a screen reader either
  await toggle.click(); await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(updates.getByText("Kucherov with Hagel/Cirelli", { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("mobile.png"), fullPage: true });
  await toggle.click(); await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(updates).toHaveCount(0);
  await page.getByLabel("Game", { exact: true }).selectOption(String(fixtureNext.id));
  await expect(page.getByText("Carried forward from Oct 1 · TBL at NYR", { exact: true })).toHaveCount(2);
  await rail.getByRole("button", { name: /^In-game updates \(0\)/ }).click();
  await expect(rail.getByText("No in-game updates yet.", { exact: true })).toBeVisible();
  await expect(page.locator("[data-nextjs-dialog]")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("one source capture exposes independent IGA and PP status", async ({ page }, testInfo) => {
  await fixtureRoutes(page, { mixed: true });
  await page.goto(`/lines/line-combo/${fixtureGame.id}`);
  const rail = railOf(page, "TBL");
  const iga = rail.getByRole("group", { name: "In-game change · Together", exact: true });
  const pp = rail.getByRole("group", { name: "Power play · PP 2", exact: true });
  await expect(iga.getByText("Observed in game", { exact: true })).toBeVisible();
  await expect(iga.getByText("During the game · This game · Reported", { exact: true })).toBeVisible();
  await expect(iga.getByText("Needs review")).toHaveCount(0);
  await expect(pp.getByText("Timing unclear · Game not identified · Reported", { exact: true })).toBeVisible();
  await expect(pp.getByText("Needs review", { exact: true })).toBeVisible();
  await expect(pp.getByText("We couldn't tell whether this is from before or during the game.", { exact: true })).toBeVisible();
  await expect(pp.getByText("We couldn't confirm which game this report is about.", { exact: true })).toBeVisible();
  await expect(rail.getByText(/claim_phase_unresolved|binding_decision_unverified/)).toHaveCount(0);
  await expect(pp.getByText("Observed in game", { exact: true })).toHaveCount(0);
  // Both claims come from one post, so it is listed once with its text once.
  await expect(rail.getByRole("list", { name: "TBL in-game updates", exact: true }).getByText("Source text", { exact: true })).toHaveCount(1);
  await expect(rail.getByText(/Holmberg\/Point\/Guentzel together/)).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("mixed-claims.png"), fullPage: true });
});
