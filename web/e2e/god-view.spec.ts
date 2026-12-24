import { expect, test, type Page } from "@playwright/test";
import { installDraftProAuthenticatedFixtures, installDraftProFreeFixtures, SIGNED_IN_SNAPSHOT_KEY } from "./draft-pro-fixtures";
import { siteFontsReady, serveSiteFonts } from "./fixtures/site-fonts";

const LONG_NAME = "The Incredibly Long Hockey Team Name That Still Needs To Fit";
const ROUNDS = 17; // the roster below: 2 + 2 + 2 + 4 + 2 + 1 + 4

/** Opens the Draft Dashboard on an empty snake draft. Returns a switch that ends the made-up Draft Pro access. */
async function setup(page: Page, teams: number, paid = true) {
  let enabled = paid;
  await serveSiteFonts(page);
  if (paid) await installDraftProAuthenticatedFixtures(page, () => ({ access: {
    eligible: enabled, grantingSources: enabled ? ["purchase"] : [], expiresAt: "2027-07-01T04:00:00Z", verifiedAt: null,
    nextVerificationAt: null, reason: enabled ? "eligible" : "expired", capabilities: enabled ? ["god_view"] : [], providerReadiness: { stripe: true, patreon: false, yahoo: false },
  } }));
  else await installDraftProFreeFixtures(page);
  await page.addInitScript(({ teams, key, name }) => {
    if (sessionStorage.getItem("god-view-fixture")) return;
    sessionStorage.setItem("god-view-fixture", "true");
    sessionStorage.setItem(key, JSON.stringify({ v: 2, configured: true, currentPick: 1, draftedPlayers: [], customTeamNames: { "Team 12": name }, draftSettings: {
      teamCount: teams, draftOrder: Array.from({ length: teams }, (_, i) => `Team ${i + 1}`), draftOrderMode: "snake",
      rosterConfig: { C: 2, LW: 2, RW: 2, D: 4, G: 2, utility: 1, bench: 4 },
    } }));
  }, { teams, key: paid ? SIGNED_IN_SNAPSHOT_KEY : "draft.snapshot.v2", name: LONG_NAME });
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/draft-dashboard");
  await expect(page.locator("#mobile-draft-panel-players tbody tr").first()).toBeVisible({ timeout: 60_000 });
  await siteFontsReady(page);
  const strip = page.getByRole("region", { name: "Draft Order", exact: true });
  await strip.getByRole("button", { name: "Expand All teams · God View Pro" }).click();
  const track = strip.getByRole("region", { name: "All draft picks" });
  return { strip, track, cards: track.getByRole("button", { name: /^View .* roster, pick \d+/ }), endAccess: () => { enabled = false; } };
}
const picks = (page: Page, key = SIGNED_IN_SNAPSHOT_KEY) =>
  page.evaluate((name) => JSON.parse(sessionStorage.getItem(name) || "{}").draftedPlayers?.length, key);
const draftFirst = (page: Page) =>
  page.locator("#mobile-draft-panel-players tbody tr").first().getByRole("button", { name: "Draft", exact: true }).click();

test("every pick of a snake draft is in one strip, in order, and a card opens that team's roster", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const { strip, track, cards } = await setup(page, 12);
  await expect(cards).toHaveCount(12 * ROUNDS);
  const order = await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")!.match(/^View (.+) roster, pick (\d+)/)!.slice(1)));
  const team = (pick: number) => { const round = Math.floor((pick - 1) / 12), slot = (pick - 1) % 12; return round % 2 ? 12 - slot : slot + 1; };
  expect(order).toEqual(Array.from({ length: 12 * ROUNDS }, (_, i) => [team(i + 1) === 12 ? LONG_NAME : `Team ${team(i + 1)}`, String(i + 1)]));
  await expect(track.locator('[aria-label^="Round "]')).toHaveCount(ROUNDS);
  await expect(cards.first()).toHaveAccessibleName("View Team 1 roster, pick 1, on the clock");
  await expect(track.locator('[data-on-clock="true"]')).toHaveCount(1);
  // One row of cards, each tall and wide enough for its own text; only a name may end in dots, and it keeps its full title.
  const layout = await cards.evaluateAll((nodes) => ({
    rows: new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().top))).size,
    spills: nodes.filter((node) => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1).length,
  }));
  expect(layout).toEqual({ rows: 1, spills: 0 });
  await expect(cards.nth(11).getByTitle(LONG_NAME)).toBeVisible();
  await cards.nth(1).click();
  await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(cards.nth(0)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#mobile-draft-panel-roster select").first()).toHaveValue("Team 2");
  expect(await picks(page)).toBe(0);
  const graph = strip.getByRole("button", { name: "Expand Draft Graph" });
  await graph.click();
  await expect(page.getByRole("dialog", { name: "Draft Graph" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(graph).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("strip-open.png") });
  await strip.getByRole("button", { name: "Collapse All teams · God View Pro" }).click();
  await expect(track).toBeHidden();
  await expect(page.locator("#mobile-draft-panel-suggested")).toBeVisible();
});

test("the strip stays one row at every width, and leaves Suggested Picks its room", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const { cards } = await setup(page, 12);
  for (const width of [1920, 1919, 1024]) {
    await page.setViewportSize({ width, height: 1080 });
    await expect.poll(() => cards.evaluateAll((nodes) => new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().top))).size), { message: `rows at ${width}` }).toBe(1);
    await expect(cards.first()).toBeInViewport();
    expect((await page.locator("#mobile-draft-panel-suggested").boundingBox())!.height, `at ${width}`).toBeGreaterThanOrEqual(210);
  }
});

test("the strip follows the draft, and Current pick brings the reader back", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const { strip, track, cards } = await setup(page, 13);
  const fromLeft = (index: number) => cards.nth(index).evaluate((card) => Math.round(card.getBoundingClientRect().left - card.parentElement!.getBoundingClientRect().left));
  await track.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
  await expect(cards.last()).toBeInViewport();
  await expect(cards.first()).not.toBeInViewport();
  await strip.getByRole("button", { name: "Current pick", exact: true }).click();
  await expect.poll(async () => Math.abs(await fromLeft(0) - 8)).toBeLessThanOrEqual(1);
  await expect(cards.first()).toBeInViewport();
  await track.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
  await draftFirst(page);
  await expect(cards.nth(1)).toHaveAccessibleName("View Team 2 roster, pick 2, on the clock");
  await expect.poll(async () => Math.abs(await fromLeft(1) - 8)).toBeLessThanOrEqual(1);
  await expect(cards.first()).toContainText("Fixture");
  await expect(cards.first()).toHaveAttribute("data-status", "completed");
  expect(await picks(page)).toBe(1);
});

test("on a phone the strip moves by touch and by keyboard, and the page doesn't", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { track, cards } = await setup(page, 13);
  const left = () => track.evaluate((element) => element.scrollLeft);
  const start = await left();
  await expect(cards.first()).toBeInViewport();
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const box = (await track.boundingBox())!;
  await touch.send("Input.synthesizeScrollGesture", { x: box.x + box.width / 2, y: box.y + 40, xDistance: -150, yDistance: 0, gestureSourceType: "touch" });
  await expect.poll(left).toBeGreaterThan(start + 50);
  await touch.detach();
  const swiped = await left();
  await track.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(left).toBeGreaterThan(swiped);
  await expect(track).toBeFocused();
  expect(await page.evaluate(() => [window.scrollX, document.documentElement.scrollWidth <= innerWidth])).toEqual([0, true]);
  await cards.nth(1).click();
  await expect(page.locator("#mobile-draft-panel-roster select").first()).toHaveValue("Team 2");
  await page.screenshot({ path: testInfo.outputPath("strip-phone.png"), fullPage: true });
});

test("without Draft Pro the strip says so, stays that way after a reload, and drafting still works", async ({ page }) => {
  const { strip, cards } = await setup(page, 2, false);
  const locked = strip.getByText("God View is available to existing Draft Pro accounts. New purchases are closed.");
  await expect(locked).toBeVisible();
  await expect(locked.getByRole("link", { name: "View existing Draft Pro access" })).toHaveAttribute("href", "/account?section=draft-pro");
  await expect(cards).toHaveCount(0);
  await expect(strip.getByRole("button", { name: "Current pick", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(strip.getByRole("button", { name: "Collapse All teams · God View Pro" })).toHaveAttribute("aria-expanded", "true");
  await expect(locked).toBeVisible();
  await draftFirst(page);
  await expect.poll(() => picks(page, "draft.snapshot.v2")).toBe(1);
});

test("when Draft Pro access ends the cards go, and the draft stays", async ({ page }) => {
  const { strip, cards, endAccess } = await setup(page, 13);
  await expect(cards).toHaveCount(13 * ROUNDS);
  await draftFirst(page);
  await expect.poll(() => picks(page)).toBe(1);
  endAccess();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(strip.getByText(/^God View is available to existing Draft Pro accounts/)).toBeVisible();
  await expect(cards).toHaveCount(0);
  expect(await picks(page)).toBe(1);
});

test("at 200 percent zoom the strip still scrolls by keyboard and its cards still fit", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const { track, cards } = await setup(page, 12);
  await page.evaluate(() => { document.body.style.zoom = "2"; });
  await page.waitForTimeout(300); // The strip returns to the current pick after the resize.
  const start = await track.evaluate((element) => element.scrollLeft);
  await track.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => track.evaluate((element) => element.scrollLeft)).toBeGreaterThan(start);
  await expect(track).toBeFocused();
  expect(await cards.evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).length)).toBe(0);
  await page.screenshot({ path: testInfo.outputPath("strip-zoom.png"), fullPage: true });
});
