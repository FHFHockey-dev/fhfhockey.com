import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { installDraftProAuthenticatedFixtures, installDraftProFreeFixtures, SIGNED_IN_SNAPSHOT_KEY } from "./draft-pro-fixtures";

/** MADE-UP PEOPLE. Two people on one computer, in a real browser with its real storage. */
const SHOTS = process.env.DRAFT_OWNER_SHOTS, access = () => ({ access: { eligible: false, grantingSources: [], accessUntil: null, nextVerificationAt: null, reason: "no_entitlement", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }) as any;
const shot = async (page: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };
const picks = (page: Page, key = SIGNED_IN_SNAPSHOT_KEY) => page.evaluate((name) => JSON.parse(sessionStorage.getItem(name) || "{}").draftedPlayers?.length ?? null, key);
const player = (page: Page) => page.locator('#mobile-draft-panel-players tr[data-player-id="1001"]');
async function draftOne(page: Page) { await player(page).getByRole("button", { name: /^Draft/ }).first().click(); }

test("a sign-out in another tab puts the draft away here too, and nothing is lost", async ({ context, page }) => {
  await installDraftProAuthenticatedFixtures(page, access);
  await page.route("**/auth/v1/logout**", route => route.fulfill({ status: 204, body: "" }));
  page.on("dialog", dialog => dialog.accept());
  await page.goto("/draft-dashboard");
  await expect(player(page)).toBeVisible({ timeout: 60_000 });
  await draftOne(page);
  await expect.poll(() => picks(page)).toBe(1);
  const other = await context.newPage();
  await installDraftProFreeFixtures(other, { seedSnapshot: false });
  await other.route("**/auth/v1/logout**", route => route.fulfill({ status: 204, body: "" }));
  await other.goto("/auth");
  await other.getByRole("button", { name: "Sign Out", exact: true }).first().click();
  await expect.poll(() => picks(page, "draft.snapshot.v2"), { timeout: 15_000 }).toBe(0);
  await expect(page.getByRole("button", { name: "Open account menu" })).toHaveCount(0);
  expect(await picks(page)).toBe(1);
});

/** A draft from when nobody was signed in: three picks, last saved on a fixed day. */
const signedOutDraft = { v: 2, configured: true, currentPick: 4, ts: new Date(2026, 9, 3, 20, 15).getTime(), draftedPlayers: ["1001", "1002", "1003"].map((playerId, i) => ({ playerId, teamId: i === 1 ? "Team 2" : "Team 1", pickNumber: i + 1, round: Math.floor(i / 2) + 1, pickInRound: i % 2 + 1 })),
  draftSettings: { teamCount: 2, draftOrder: ["Team 1", "Team 2"], draftOrderMode: "standard", rosterConfig: { C: 2, LW: 1, RW: 1, D: 1, G: 1, utility: 0, bench: 2 } } };
/** Adds the signed-out draft once. `alone` takes the signed-in person's own draft away. */
const addSignedOutDraft = (page: Page, alone: boolean) => page.addInitScript(({ mine, draft, alone }) => {
  if (sessionStorage.getItem("seeded")) return; sessionStorage.setItem("seeded", "1");
  if (alone) sessionStorage.removeItem(mine);
  sessionStorage.setItem("draft.snapshot.v2", JSON.stringify(draft));
}, { mine: SIGNED_IN_SNAPSHOT_KEY, draft: signedOutDraft, alone });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

for (const [size, viewport] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) {
  test(`asks before taking over a signed-out draft: ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installDraftProAuthenticatedFixtures(page, access); await addSignedOutDraft(page, true);
    page.on("dialog", dialog => dialog.accept());
    await page.goto("/draft-dashboard");
    await expect(page.getByRole("heading", { name: "Is this your draft?" })).toBeFocused({ timeout: 60_000 });
    await expect(page.getByText("It was last saved Oct 3, 8:15 PM and has 3 picks.")).toBeVisible();
    await fits(page); await shot(page, `question-${size}`);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Yes, it's mine" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => picks(page)).toBe(3);
    expect(await page.evaluate(() => sessionStorage.getItem("draft.snapshot.v2"))).toBeNull();
    // A wrong yes can be undone, also after a reload.
    await page.reload();
    await expect(player(page).or(page.getByText("Fixture Goalie")).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Put it back" })).toBeVisible();
    await fits(page); await shot(page, `put-back-offer-${size}`);
    await page.getByRole("button", { name: "Put it back" }).click();
    await expect(page.getByText("The draft was put back. Sign out to open it.")).toBeVisible();
    await expect(player(page)).toBeVisible();
    await fits(page); await shot(page, `put-back-done-${size}`);
    expect(await picks(page, "draft.snapshot.v2")).toBe(3);
    expect(await picks(page)).toBe(0);
  });

  test(`says where the other draft is: ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installDraftProAuthenticatedFixtures(page, access); await addSignedOutDraft(page, false);
    page.on("dialog", dialog => dialog.accept());
    await page.goto("/draft-dashboard");
    await expect(page.getByText("A draft made while nobody was signed in is also on this computer. Sign out to open it.")).toBeVisible({ timeout: 60_000 });
    await expect(player(page)).toBeVisible();
    await fits(page); await shot(page, `other-draft-${size}`);
    expect(await picks(page)).toBe(0);
    expect(await picks(page, "draft.snapshot.v2")).toBe(3);
  });

  test(`opens no draft while sign-in hasn't answered: ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installDraftProAuthenticatedFixtures(page, access); await addSignedOutDraft(page, false);
    // The saved sign-in has run out, and the answer to its renewal is held back.
    await page.addInitScript(() => { if (sessionStorage.getItem("expired")) return; sessionStorage.setItem("expired", "1"); const key = Object.keys(localStorage).find(name => /^sb-.*-auth-token$/.test(name))!; localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), expires_at: 1 })); });
    let answer = () => {}; const held = new Promise<void>(done => { answer = done; });
    await page.route("**/auth/v1/token**", async route => { await held; await route.fallback(); });
    page.on("dialog", dialog => dialog.accept());
    await page.goto("/draft-dashboard");
    await expect(page.getByRole("heading", { name: "Still checking who's signed in" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Continue signed out" })).toBeVisible();
    await expect(player(page)).toHaveCount(0);
    await fits(page); await shot(page, `still-checking-${size}`);
    answer();
    await expect(player(page)).toBeVisible({ timeout: 30_000 });
    expect(await picks(page)).toBe(0);
  });
}
