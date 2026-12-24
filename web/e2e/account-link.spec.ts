import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * MADE-UP PEOPLE. Linking Yahoo and Patreon in a real browser: our site and the provider's are two different https sites, and the
 * provider sends the browser back with a real redirect. It needs the stand-ins for the providers and the database, so it runs only with them.
 */
const DATA = process.env.STAND_IN_DATA ? `http://127.0.0.1:${process.env.STAND_IN_DATA}` : null, SHOTS = process.env.LINK_SHOTS;
test.skip(!DATA, "needs the stand-in providers");
const ONE = "00000000-0000-4000-8000-000000000001", TWO = "00000000-0000-4000-8000-000000000002", KEY = "sb-127-auth-token";
const PROVIDERS = { yahoo: { name: "Yahoo", settings: "/account?section=connected-accounts", site: "https://api.login.yahoo.com/" }, patreon: { name: "Patreon", settings: "/account?section=patreon", site: "https://www.patreon.com/" } } as const;
type Provider = keyof typeof PROVIDERS;
const elsewhere = (name: string) => `Nothing new was linked. This page may have opened in a different browser or app from the one you started in, or the connection has expired. Go back to the browser you started in and press Connect ${name} again there. If it opens the app again, connect on a computer instead.`;

function sessionOf(id: string) {
  const expires_at = Math.floor(Date.now() / 1000) + 3600, part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return { access_token: `${part({ alg: "none", typ: "JWT" })}.${part({ sub: id, aud: "authenticated", role: "authenticated", exp: expires_at })}.fixture`, refresh_token: id, token_type: "bearer", expires_in: 3600, expires_at, user: { id, aud: "authenticated", role: "authenticated", email: `${id.slice(-1)}@example.test`, app_metadata: { providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" } };
}
const store = (page: Page, session: unknown) => page.evaluate(({ key, session }) => { if (session) localStorage.setItem(key, JSON.stringify(session)); else localStorage.removeItem(key); }, { key: KEY, session });
/** Signs somebody in, as an earlier visit would have. */
async function signIn(context: BrowserContext, id: string) { const page = await context.newPage(); await page.goto("/account/link"); await store(page, sessionOf(id)); await page.close(); }
const saved = async () => (await (await fetch(`${DATA}/__saved`)).json()) as Array<Record<string, string>>;
const cookies = async (context: BrowserContext) => (await context.cookies()).filter(({ name }) => /^fhfh_(yahoo|patreon)_/.test(name));
const shot = async (page: Page, name: string) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}-${page.viewportSize()!.width}.png`) }); };
/** From account settings to the provider's own site. */
async function connect(page: Page, provider: Provider) {
  const { name, settings, site } = PROVIDERS[provider]; await page.goto(settings);
  await page.getByRole("button", { name: new RegExp(`^(Connect|Reconnect) ${name}`) }).first().click({ timeout: 60_000 }); await page.waitForURL(`${site}**`); await expect(page.getByRole("link", { name: "Agree" })).toBeVisible();
}
const agree = (page: Page) => page.getByRole("link", { name: "Agree" }).click();
test.beforeEach(async () => { await fetch(`${DATA}/__saved`, { method: "DELETE" }); });

for (const [size, viewport] of [["1440", { width: 1440, height: 900 }], ["390", { width: 390, height: 844 }]] as const) for (const provider of ["yahoo", "patreon"] as const) test.describe(`${provider} at ${size}`, () => {
  const { name, settings } = PROVIDERS[provider]; test.use({ viewport });

  test("an ordinary connection works at the first try, and no address of ours shows the code", async ({ context, page }) => {
    await signIn(context, ONE); const visited: string[] = []; page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) visited.push(frame.url()); });
    await connect(page, provider); const [start] = await cookies(context); expect(start).toMatchObject({ name: `fhfh_${provider}_oauth`, httpOnly: true, secure: true, sameSite: "Lax" });
    const finish = page.waitForRequest((request) => request.url().endsWith(`/account/${provider}/finish`)); await agree(page); const headers = await (await finish).allHeaders();
    expect(headers.cookie).toContain(`fhfh_${provider}_link=`); await page.waitForURL(new RegExp(`${provider}_status=connected`), { timeout: 60_000 }); expect(page.url()).toContain(settings);
    expect(visited.some((url) => url.includes("/account/link?provider="))).toBe(true); expect(visited.filter((url) => url.startsWith("https://fhfh.test/") && /code=|state=/.test(url))).toEqual([]);
    const links = await saved(); expect(links.filter((entry) => entry.exchanged)).toHaveLength(1); expect(links).toContainEqual({ tokensFor: ONE, provider }); expect(links.filter((entry) => (entry.tokensFor ?? entry.accountFor ?? ONE) !== ONE)).toEqual([]);
    expect(await cookies(context)).toEqual([]); await expect(page.getByText(provider === "yahoo" ? /Yahoo synced 0 teams/ : /Patreon linked/).first()).toBeVisible(); await shot(page, `${provider}-connected`);
  });
  test("the approval lands in another browser: nothing is linked, it says what to do, and starting again works", async ({ browser, context, page }) => {
    await signIn(context, ONE); await connect(page, provider); const approval = page.url();
    for (const there of [null, ONE]) {
      const other = await browser.newContext({ viewport, ignoreHTTPSErrors: true, baseURL: "https://fhfh.test" }); if (there) await signIn(other, there); const landed = await other.newPage(); await landed.goto(approval); await agree(landed);
      await expect(landed.getByText(elsewhere(name))).toBeVisible({ timeout: 45_000 }); await expect(landed.getByRole("status").filter({ hasText: "One moment" })).toHaveCount(0); expect(await landed.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); if (!there) await shot(landed, `${provider}-other-browser`); await other.close();
    }
    expect(await saved()).toEqual([]); await connect(page, provider); await agree(page); await page.waitForURL(new RegExp(`${provider}_status=connected`), { timeout: 60_000 }); expect(await saved()).toContainEqual({ tokensFor: ONE, provider });
  });
  test("somebody else has signed in by then: refused, and a reload links nothing either", async ({ context, page }) => {
    await signIn(context, ONE); await connect(page, provider); await signIn(context, TWO); await agree(page);
    await expect(page.getByText("This connection was started by a different account, so nothing was linked.")).toBeVisible({ timeout: 45_000 }); await shot(page, `${provider}-other-person`); expect(await cookies(context)).toEqual([]);
    await page.reload(); await expect(page.getByText(`There is no ${name} connection waiting to be finished.`)).toBeVisible({ timeout: 45_000 }); expect(await saved()).toEqual([]);
  });
  test("nobody signed in when it comes back: it says so, and someone who signs in later gets no link", async ({ context, page }) => {
    await signIn(context, ONE); await connect(page, provider); const other = await context.newPage(); await other.goto("/account/link"); await store(other, null); await agree(page);
    await expect(page.getByText(`You're not signed in, so nothing new was linked. Sign in, then connect ${name} again.`)).toBeVisible({ timeout: 45_000 }); await shot(page, `${provider}-nobody`); await expect.poll(() => cookies(context)).toEqual([]);
    await other.evaluate(({ key, session }) => { localStorage.setItem(key, JSON.stringify(session)); const channel = new BroadcastChannel(key); channel.postMessage({ event: "SIGNED_IN", session }); channel.close(); }, { key: KEY, session: sessionOf(ONE) });
    // This tab has heard of it: on a phone that shows in the menu.
    if (viewport.width < 768) await page.getByRole("button", { name: "Open menu", exact: true }).click();
    await expect(viewport.width < 768 ? page.getByRole("dialog", { name: "Site menu" }).getByText("Account & league settings") : page.getByRole("button", { name: "Open account menu" })).toBeVisible({ timeout: 15_000 }); await page.waitForTimeout(1500); expect(await saved()).toEqual([]);
  });
  test("declined: a plain message in account settings, without the provider's words", async ({ context, page }) => {
    await signIn(context, ONE); await connect(page, provider); await page.getByRole("link", { name: "Decline" }).click(); await page.waitForURL(new RegExp(`${provider}_status=error`));
    await expect(page.getByText(`${name} was not connected, because the request was declined.`).first()).toBeVisible({ timeout: 45_000 }); expect(decodeURIComponent(page.url())).not.toContain("WORDS OF THE PROVIDER"); expect(await saved()).toEqual([]);
  });
  test("started again in a newer tab: the older one says so, and the newer one links", async ({ context, page }) => {
    await signIn(context, ONE); await connect(page, provider); const newer = await context.newPage(); await connect(newer, provider); await agree(page);
    await expect(page.getByText(`Nothing new was linked here, because you started connecting ${name} again in another tab. Finish it in that tab, or press Connect ${name} again.`)).toBeVisible({ timeout: 45_000 }); await shot(page, `${provider}-newer-tab`); expect(await saved()).toEqual([]);
    await agree(newer); await newer.waitForURL(new RegExp(`${provider}_status=connected`), { timeout: 60_000 }); expect((await saved()).filter((entry) => entry.exchanged)).toHaveLength(1);
  });
  test("Back to the approval page after linking, and agreeing again, links nothing more", async ({ context, page }) => {
    await signIn(context, ONE); await connect(page, provider); const approval = page.url(); await agree(page); await page.waitForURL(new RegExp(`${provider}_status=connected`), { timeout: 60_000 }); const before = await saved();
    await page.goto(approval); await agree(page); await expect(page.getByText(elsewhere(name))).toBeVisible({ timeout: 45_000 }); expect(await saved()).toEqual(before);
  });
});
