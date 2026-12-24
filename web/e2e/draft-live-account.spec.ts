import { expect, test, type Page } from "@playwright/test";
import { installDraftProAuthenticatedFixtures, installDraftProFreeFixtures } from "./draft-pro-fixtures";

/** MADE-UP PEOPLE. A followed live draft belongs to the account the page is showing, in a real browser with its real storage. */
const ONE = "00000000-0000-4000-8000-000000000001", TWO = "00000000-0000-4000-8000-000000000002";
const KEY = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "http://127.0.0.1").hostname.split(".")[0]}-auth-token`;
const NAMES: Record<string, string> = { [ONE]: "Harbor", [TWO]: "Summit" };
const account = () => ({ access: { eligible: false, grantingSources: [], accessUntil: null, nextVerificationAt: null, reason: "no_entitlement", capabilities: [], providerReadiness: { stripe: false, patreon: false, yahoo: false } } }) as unknown as ReturnType<Parameters<typeof installDraftProAuthenticatedFixtures>[1]>;

function sessionOf(id: string, version = "first") {
  const expires_at = Math.floor(Date.now() / 1000) + 3600, part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return { access_token: `${part({ alg: "none", typ: "JWT" })}.${part({ sub: id, aud: "authenticated", role: "authenticated", exp: expires_at, version })}.fixture`, refresh_token: `${id}-${version}`, token_type: "bearer", expires_in: 3600, expires_at,
    user: { id, aud: "authenticated", role: "authenticated", email: `${NAMES[id].toLowerCase()}@example.test`, app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00.000Z" } };
}
function leagueOf(id: string) {
  const name = NAMES[id], teams = [{ externalTeamKey: "1", name: `${name} Team`, abbreviation: null, divisionId: null, isOwned: true }, { externalTeamKey: "2", name: `${name} Rival`, abbreviation: null, divisionId: null, isOwned: false }];
  return { id: `league-${name}`, connectedAccountId: `linked-${name}`, externalLeagueKey: `espn.${name}`, espnLeagueId: name, name: `${name} League`, seasonKey: "20262027", importedAt: null, isDefault: true, settingsChanged: false, syncStatus: null, syncErrorCode: null, teams: teams.map((team) => ({ ...team, id: `team-${name}-${team.externalTeamKey}` })),
    settings: { version: 1, mappingVersion: "espn-fhl-v1", externalLeagueKey: `espn.${name}`, espnLeagueId: name, leagueName: `${name} League`, seasonKey: "20262027", leagueType: "points", scoringType: "H2H_POINTS", teamCount: 2, teams, skaterScoringCategories: { GOALS: 3 }, goalieScoringCategories: {}, categoryWeights: {}, rosterConfig: { C: 1, bench: 1 }, draftOrderType: "snake", draftOrder: ["1", "2"], draftType: "SNAKE", liveDraftSupported: true, sourceHash: name, fetchedAt: "2026-10-01T00:00:00.000Z", diagnostics: { status: "supported", warnings: [], unsupported: [] } } };
}
const draftOf = (id: string, status = "active", version = 1) => ({ session: { id: `draft-${NAMES[id]}`, externalLeagueId: `league-${NAMES[id]}`, externalTeamId: null, status, providerStatus: "drafting", snapshotVersion: version, lastSnapshotAt: "2026-10-01T00:00:00.000Z", nextPollAt: "2026-10-01T00:00:30.000Z", lastErrorCode: null, lastErrorMessage: null }, league: leagueOf(id), poll: { claimed: true, retryAfterSeconds: 30 },
  picks: [{ externalPickKey: "1", pickNumber: 1, roundNumber: 1, pickInRound: 1, externalTeamKey: "1", externalPlayerId: "1001", nhlPlayerId: 1001, mappingStatus: "mapped", playerName: "Fixture Center", position: "C", proTeamId: null, isKeeper: false, bidAmount: null }] });

type Sent = { what: string; as: string; version: string };
/** The server's answers for live drafts, by whoever the request is signed in as. */
async function open(page: Page) {
  const sent: Sent[] = []; let version = 1;
  await installDraftProAuthenticatedFixtures(page, account);
  await page.addInitScript(({ key, session }) => { localStorage.setItem(key, JSON.stringify(session)); }, { key: KEY, session: sessionOf(ONE) });
  await page.route("**/auth/v1/logout**", (route) => route.fulfill({ status: 204, body: "" }));
  await page.route("**/api/v1/account/provider-sync**", (route) => route.fulfill({ json: { data: { access: { eligible: true, expiresAt: null, nextVerificationAt: null, reason: "rollout_free" } } } }));
  await page.route(/\/api\/v1\/account\/(espn|yahoo|fantrax)\//, (route) => {
    const request = route.request(), path = new URL(request.url()).pathname.replace("/api/v1/account/", ""), claims = JSON.parse(Buffer.from((request.headers().authorization ?? "").split(".")[1] ?? "e30", "base64url").toString() || "{}"), id = claims.sub as string;
    sent.push({ what: `${request.method()} ${path}`, as: NAMES[id] ?? "nobody", version: claims.version });
    if (!NAMES[id]) return route.fulfill({ status: 401, json: { error: "Authentication is required." } });
    if (path === "yahoo/connect") return route.fulfill({ json: { authorizationUrl: `/draft-dashboard?approve=${NAMES[id]}` } });
    if (path === "yahoo/draft-sessions") return route.fulfill({ json: { enabled: true, eligible: true, leagues: [], ranking: null } });
    if (path.startsWith("fantrax/")) return route.fulfill({ json: { apiEnabled: false, enabled: false, eligible: false, accounts: [] } });
    if (path === "espn/connections") return route.fulfill({ json: { apiEnabled: true, liveDraftEnabled: true, accounts: [{ id: `linked-${NAMES[id]}`, label: `${NAMES[id]} Account`, status: "connected", lastSyncedAt: null, leagues: [leagueOf(id)] }], defaultExternalLeagueId: null, defaultExternalTeamId: null } });
    if (path === "espn/draft-sessions" && request.method() === "GET") return route.fulfill({ json: { enabled: true, leagues: [leagueOf(id)], sessions: [] } });
    if (path === "espn/draft-sessions" || path.startsWith(`espn/draft-sessions/draft-${NAMES[id]}`)) return route.fulfill({ json: draftOf(id, path.endsWith("/stop") ? "stopped" : "active", path.endsWith("/poll") ? ++version : version) });
    return route.fulfill({ status: 404, json: { error: "Draft session not found." } });
  });
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/draft-dashboard");
  await integrations(page);
  return sent;
}
const panel = (page: Page) => page.getByRole("region", { name: "ESPN Fantasy Draft Sync" });
async function integrations(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Draft Settings", exact: true }), full = page.getByRole("button", { name: "Open full draft settings", exact: true });
  await expect(full).toBeVisible({ timeout: 45_000 });
  if (!await dialog.isVisible()) await full.click();
  await dialog.getByRole("tab", { name: "Integrations", exact: true }).click();
}
async function follow(page: Page) { await panel(page).getByRole("button", { name: "Start live sync" }).click(); await expect(panel(page).getByText("Live", { exact: true })).toBeVisible(); }
/** What the sign-in library does in every tab when another tab signs in: the stored session changes, then the other tabs hear of it. */
const store = (page: Page, session: unknown) => page.evaluate(({ key, session }) => { localStorage.setItem(key, JSON.stringify(session)); }, { key: KEY, session });
const tell = (page: Page, event: string, session: unknown) => page.evaluate(({ key, event, session }) => { const channel = new BroadcastChannel(key); channel.postMessage({ event, session }); channel.close(); }, { key: KEY, event, session });

test("a sign-out in another tab ends what this tab shows of the live draft", async ({ context, page }) => {
  const sent = await open(page); await follow(page);
  await expect(page.locator("body")).toContainText("Harbor League");
  const other = await context.newPage(); await installDraftProFreeFixtures(other, { seedSnapshot: false });
  await other.route("**/auth/v1/logout**", (route) => route.fulfill({ status: 204, body: "" }));
  await other.goto("/auth"); await other.getByRole("button", { name: "Sign Out", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Open account menu" })).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("body")).not.toContainText("Harbor"); const before = sent.length;
  await integrations(page); await expect(panel(page)).toHaveCount(0); await expect(page.locator("body")).not.toContainText("Harbor");
  expect(sent.slice(before)).toEqual([]);
});

test("another account in this browser gets its own leagues and live draft, and nothing of the last one", async ({ page }) => {
  const sent = await open(page); await follow(page); const next = sessionOf(TWO);
  await store(page, next); const before = sent.length;
  await panel(page).getByRole("button", { name: "Sync now" }).click();
  await expect(panel(page).getByRole("alert")).toContainText("different account"); expect(sent.slice(before)).toEqual([]);
  await expect(panel(page).getByText("Live", { exact: true })).toBeVisible();
  await tell(page, "SIGNED_IN", next);
  await expect(page.locator("body")).not.toContainText("Harbor", { timeout: 15_000 });
  // A first visit opens the league review by itself once the account's settings are in. Going to another section before that is undone.
  await expect(page.getByText("Review your league setup, then select Done to start drafting.")).toBeVisible();
  await integrations(page); await expect(panel(page)).toContainText("Summit League"); await expect(panel(page)).toContainText("Not syncing");
  await follow(page); await expect(page.locator("body")).not.toContainText("Harbor");
  expect(sent.slice(before).filter((call) => call.as !== "Summit")).toEqual([]);
});

test("a live draft goes on through a renewed session, and a reload picks it up", async ({ page }) => {
  const sent = await open(page); await follow(page); const renewed = sessionOf(ONE, "second");
  await store(page, renewed); await tell(page, "TOKEN_REFRESHED", renewed); const before = sent.length;
  await panel(page).getByRole("button", { name: "Sync now" }).click();
  await expect(panel(page)).toContainText("snapshot 2"); await expect(panel(page).getByText("Live", { exact: true })).toBeVisible(); await expect(panel(page).getByRole("alert")).toHaveCount(0);
  expect(sent.slice(before)).toContainEqual({ what: "POST espn/draft-sessions/draft-Harbor/poll", as: "Harbor", version: "second" });
  await page.reload(); await integrations(page); await expect(panel(page).getByText("Live", { exact: true })).toBeVisible(); await expect(panel(page)).toContainText("Harbor League");
});

test("connecting Yahoo never starts for an account the page is not showing", async ({ page }) => {
  const sent = await open(page); const connect = page.getByRole("button", { name: "Connect Yahoo", exact: true }).first(); await expect(connect).toBeEnabled();
  await store(page, sessionOf(TWO)); await connect.click(); await expect(page.getByText(/different account/).first()).toBeVisible();
  expect(sent.filter((call) => call.what.includes("connect") && call.what.includes("yahoo"))).toEqual([]); expect(page.url()).not.toContain("approve");
  await store(page, sessionOf(ONE)); await connect.click(); await page.waitForURL(/approve=Harbor/);
});
