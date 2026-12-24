import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The approval of a Yahoo or Patreon link, from Connect to saving. Real routes, cookies and states; made-up people.
// Only the sign-in check, the database and the providers' answers are stand-ins.
const mocks = vi.hoisted(() => ({ user: vi.fn(), access: vi.fn(), discovery: vi.fn(), patreon: vi.fn(), transactions: new Map<string, any>(), saved: [] as any[], existing: null as any }));
vi.mock("lib/api/requireApiUser", () => ({ requireApiUser: async (req: any, res: any) => {
  const id = String(req.headers.authorization ?? "").replace("Bearer ", "") || null; mocks.user(id); if (!id) { res.status(401).json({ error: "Authentication required." }); return null; } return { id };
} }));
vi.mock("lib/integrations/providerSyncAccessServer", async (original) => ({ ...await original<any>(), requireProviderSyncAccess: mocks.access }));
vi.mock("lib/integrations/yahoo/discovery", () => ({ syncYahooDiscovery: mocks.discovery }));
vi.mock("lib/integrations/patreon/sync", () => ({ connectPatreonAccount: mocks.patreon }));
vi.mock("lib/supabase/server", () => ({ default: {
  rpc: async (name: string, args: any) => {
    const key = `${args.p_state_hash}:${args.p_browser_binding_hash}`;
    if (name === "create_yahoo_oauth_transaction") { mocks.transactions.set(key, { userId: args.p_user_id, redirectUri: args.p_redirect_uri, pkceCodeVerifier: args.p_pkce_code_verifier, safeNextPath: args.p_safe_next_path }); return { data: null, error: null }; }
    const found = mocks.transactions.get(key); mocks.transactions.delete(key); return found ? { data: found, error: null } : { data: null, error: { message: "invalid" } };
  },
  from: () => ({
    select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.existing, error: null }) }) }) }),
    insert: (row: any) => { mocks.saved.push({ insert: row }); return { select: () => ({ single: async () => ({ data: { id: "row", ...row }, error: null }) }) }; },
    update: (row: any) => { mocks.saved.push({ update: row }); return { eq: () => ({ select: () => ({ single: async () => ({ data: { ...mocks.existing, ...row }, error: null }) }) }) }; },
  }),
} }));
import yahooConnect from "pages/api/v1/account/yahoo/connect";
import yahooCallback from "pages/api/v1/account/yahoo/callback";
import yahooFinish from "pages/api/v1/account/yahoo/finish";
import patreonConnect from "pages/api/v1/account/patreon/connect";
import patreonCallback from "pages/api/v1/account/patreon/callback";
import patreonFinish from "pages/api/v1/account/patreon/finish";

const routes = { yahoo: { connect: yahooConnect, callback: yahooCallback, finish: yahooFinish }, patreon: { connect: patreonConnect, callback: patreonCallback, finish: patreonFinish } };
type Provider = keyof typeof routes; type Jar = Map<string, { value: string; line: string }>;
const providers = ["yahoo", "patreon"] as const; const CODE = "provider-code-1", SECRET_TEXT = "PROVIDER SAYS SECRET THINGS";
const home = { yahoo: "/account?section=connected-accounts", patreon: "/account?section=patreon" };
let exchanged: string[]; let exchange: () => Promise<Response>; let logged: unknown[];

/** A browser's cookies: only those whose path matches are sent. */
async function call(handler: any, jar: Jar, request: { method: string; path: string; as?: string; query?: any; body?: any }) {
  const cookies: Record<string, string> = {}; for (const [name, { value, line }] of jar) if (request.path.startsWith(/Path=([^;]+)/.exec(line)![1])) cookies[name] = value;
  const res: any = { statusCode: 200, body: null, location: null, headers: {} as Record<string, any>, setHeader(name: string, value: any) { this.headers[name.toLowerCase()] = value; }, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; }, redirect(...args: any[]) { this.location = args.at(-1); return this; } };
  await handler({ method: request.method, query: request.query ?? {}, body: request.body, cookies, headers: { host: "fhfhockey.com", "x-forwarded-proto": "https", ...(request.as ? { authorization: `Bearer ${request.as}` } : {}) } }, res);
  for (const line of [res.headers["set-cookie"] ?? []].flat() as string[]) { const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!; if (/Max-Age=0/.test(line)) jar.delete(name); else jar.set(name, { value: decodeURIComponent(value), line }); }
  return res;
}
const connect = async (provider: Provider, jar: Jar, as: string, next = home[provider]) => { const res = await call(routes[provider].connect, jar, { method: "POST", path: `/api/v1/account/${provider}/connect`, as, body: { next } }); return new URL(res.body.authorizationUrl).searchParams.get("state")!; };
const back = (provider: Provider, jar: Jar, query: any) => call(routes[provider].callback, jar, { method: "GET", path: `/api/v1/account/${provider}/callback`, query });
const finish = (provider: Provider, jar: Jar, as?: string, method = "POST") => call(routes[provider].finish, jar, { method, path: `/api/v1/account/${provider}/finish`, as });
const linkedFor = () => [...mocks.discovery.mock.calls, ...mocks.patreon.mock.calls].map(([args]) => args.userId);
const nothingLinked = () => { expect(exchanged).toEqual([]); expect(linkedFor()).toEqual([]); expect(mocks.saved).toEqual([]); };
const pending = (jar: Jar, provider: Provider) => jar.get(`fhfh_${provider}_link`);

beforeEach(() => {
  vi.clearAllMocks(); mocks.transactions.clear(); mocks.saved.length = 0; mocks.existing = null; exchanged = []; logged = [];
  vi.stubEnv("YAHOO_CONSUMER_KEY", "yahoo-id"); vi.stubEnv("YAHOO_CONSUMER_SECRET", "same-secret"); vi.stubEnv("YAHOO_REDIRECT_URI", "https://fhfhockey.com/api/v1/account/yahoo/callback");
  vi.stubEnv("PATREON_CLIENT_ID", "patreon-id"); vi.stubEnv("PATREON_CLIENT_SECRET", "same-secret"); vi.stubEnv("PATREON_CAMPAIGN_ID", "campaign");
  mocks.access.mockResolvedValue({ eligible: true }); mocks.discovery.mockResolvedValue({ leagueCount: 2, teamCount: 3 }); mocks.patreon.mockResolvedValue({ snapshot: { isEligibleSupporter: true } });
  exchange = async () => new Response(JSON.stringify({ access_token: "access", refresh_token: "refresh", xoauth_yahoo_guid: "guid" }), { status: 200 });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: any) => { exchanged.push(new URLSearchParams(init.body).get("code")!); return exchange(); }));
  for (const level of ["error", "warn", "log", "info"] as const) vi.spyOn(console, level).mockImplementation((...args) => { logged.push(...args); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.each(providers)("%s", (provider) => {
  const approve = async (as = "ann", next?: string) => { const jar: Jar = new Map(); const state = await connect(provider, jar, as, next); return { jar, state, res: await back(provider, jar, { code: CODE, state }) }; };

  it("coming back saves nothing and shows no code; the person who asked finishes it first try", async () => {
    const { jar, state, res } = await approve(); expect(res.location).toBe(`/account/link?provider=${provider}`); nothingLinked();
    expect(res.headers["cache-control"]).toBe("no-store"); const line = pending(jar, provider)!.line;
    for (const part of ["HttpOnly", "Secure", "SameSite=Strict", `Path=/api/v1/account/${provider}/finish;`, "Max-Age=300"]) expect(`${line};`).toContain(part);
    for (const secret of [CODE, state, "ann"]) { expect(line).not.toContain(secret); expect(Buffer.from(pending(jar, provider)!.value, "base64url").toString("latin1")).not.toContain(secret); }
    const done = await finish(provider, jar, "ann"); expect(done).toMatchObject({ statusCode: 200, body: { status: "connected" } }); expect(done.headers["cache-control"]).toBe("no-store");
    expect(done.body.next).toContain(`${provider}_status=connected`); expect(exchanged).toEqual([CODE]); expect(linkedFor()).toEqual(["ann"]); expect(jar.size).toBe(0);
  });
  it.each([home[provider], "/draft-dashboard", "/roster-schedule-optimizer?week=3", "/account?section=draft-pro"])("goes back to %s", async (next) => {
    const { jar } = await approve("ann", next); const { body } = await finish(provider, jar, "ann"); const url = new URL(body.next, "https://fhfhockey.com"), asked = new URL(next, "https://fhfhockey.com");
    expect(url.pathname).toBe(asked.pathname); for (const [key, value] of asked.searchParams) expect(url.searchParams.get(key)).toBe(value);
  });
  it.each(["https://elsewhere.example/", "//elsewhere.example", "/\\elsewhere.example"])("never leaves the site for %s", async (next) => { const { jar } = await approve("ann", next); expect((await finish(provider, jar, "ann")).body.next.startsWith(home[provider])).toBe(true); });
  it("fits in a browser's cookie with the longest path and code it takes, and falls back beyond that", async () => {
    const jar: Jar = new Map(), next = `/${"é".repeat(255)}`; const state = await connect(provider, jar, "ann", next); await back(provider, jar, { code: "c".repeat(512), state }); expect(pending(jar, provider)!.line.length).toBeLessThan(4096);
    expect((await finish(provider, jar, "ann")).body.next).toContain(provider === "patreon" ? "%C3%A9" : "é");
    expect((await approve("ann", `/${"a".repeat(512)}`)).res.location).toBe(`/account/link?provider=${provider}`); expect((await finish(provider, (await approve("ann", `/${"a".repeat(512)}`)).jar, "ann")).body.next.startsWith(home[provider])).toBe(true);
  });
  it("someone else signed in by then: refused before the code is used, and it cannot be tried again", async () => {
    const { jar } = await approve(); const res = await finish(provider, jar, "bob"); expect(res.statusCode).toBe(403); expect(res.body.error).toContain("different account"); nothingLinked(); expect(pending(jar, provider)).toBeUndefined();
    expect((await finish(provider, jar, "ann")).statusCode).toBe(410); nothingLinked();
  });
  it("nobody signed in, or the wrong method: the approval is gone, also for somebody who signs in afterwards", async () => {
    for (const [as, method, status] of [[undefined, "POST", 401], ["ann", "GET", 405]] as const) { const { jar } = await approve(); const res = await finish(provider, jar, as, method); expect([res.statusCode, res.headers["cache-control"], pending(jar, provider)]).toEqual([status, "no-store", undefined]); expect((await finish(provider, jar, "ann")).statusCode).toBe(410); } nothingLinked();
  });
  it.each([["the same person", "ann"], ["someone else", "bob"], ["nobody", undefined]])("an approval that lands in another browser, with %s signed in there, is refused; the first browser can start again", async (_who, there) => {
    const jar: Jar = new Map(); const state = await connect(provider, jar, "ann"), other: Jar = new Map(); const res = await back(provider, other, { code: CODE, state }); expect((await finish(provider, other, there)).statusCode).toBe(there ? 410 : 401);
    expect((await back(provider, new Map(), { error: "access_denied", state })).location).toBe(`/account/link?provider=${provider}&problem=browser`);
    expect(res.location).toBe(`/account/link?provider=${provider}&problem=browser`); nothingLinked(); const again = await connect(provider, jar, "ann"); await back(provider, jar, { code: "again", state: again }); expect((await finish(provider, jar, "ann")).statusCode).toBe(200); exchanged.length = 0; mocks.discovery.mockClear(); mocks.patreon.mockClear(); mocks.saved.length = 0; expect(other.size).toBe(0); expect((await finish(provider, other, "ann")).statusCode).toBe(410); nothingLinked();
  });
  it("a changed, expired or other provider's cookie is refused", async () => {
    const other = provider === "yahoo" ? "patreon" : "yahoo";
    const changed = await approve(); const cookie = pending(changed.jar, provider)!; for (const at of [0, 20, cookie.value.length - 2]) { const jar: Jar = new Map([[`fhfh_${provider}_link`, { ...cookie, value: `${cookie.value.slice(0, at)}${cookie.value[at] === "A" ? "B" : "A"}${cookie.value.slice(at + 1)}` }]]); expect((await finish(provider, jar, "ann")).statusCode).toBe(410); }
    const mine = await approve(); const moved: Jar = new Map([[`fhfh_${other}_link`, { value: pending(mine.jar, provider)!.value, line: `x; Path=/api/v1/account/${other}/finish; ` }]]); expect((await finish(other, moved, "ann")).statusCode).toBe(410);
    const started: Jar = new Map(); await connect(provider, started, "ann"); const early: Jar = new Map([[`fhfh_${provider}_link`, { value: started.get(`fhfh_${provider}_oauth`)!.value, line: `x; Path=/api/v1/account/${provider}/finish; ` }]]); expect((await finish(provider, early, "ann")).statusCode).toBe(410);
    const late = await approve(); vi.useFakeTimers({ now: Date.now() + 301_000 }); expect((await finish(provider, late.jar, "ann")).statusCode).toBe(410); nothingLinked();
  });
  it("too long on the approval page: start again", async () => { const jar: Jar = new Map(); const state = await connect(provider, jar, "ann"); vi.useFakeTimers({ now: Date.now() + 901_000 }); expect((await back(provider, jar, { code: CODE, state })).location).toBe(`/account/link?provider=${provider}&problem=browser`); expect(pending(jar, provider)).toBeUndefined(); nothingLinked(); });
  it("declined or failed at the provider: a plain message where they started, without the provider's words", async () => {
    for (const error of ["access_denied", SECRET_TEXT]) { const jar: Jar = new Map(); const state = await connect(provider, jar, "ann", "/draft-dashboard"); const { location } = await back(provider, jar, { error, error_description: SECRET_TEXT, state }); expect(location).toContain("/draft-dashboard?"); expect(location).toContain(`${provider}_status=error`); expect(decodeURIComponent(location)).not.toMatch(/access_denied|SECRET/); expect(jar.size).toBe(0); }
    const jar: Jar = new Map(); const state = await connect(provider, jar, "ann"); expect((await back(provider, jar, { state })).location).toContain(`${provider}_status=error`); nothingLinked();
  });
  it("the provider refuses the code: nothing is saved, and neither the answer nor the log repeats its words", async () => {
    const { jar, state } = await approve(); exchange = async () => new Response(JSON.stringify({ errors: [{ detail: SECRET_TEXT }] }), { status: 400 }); const res = await finish(provider, jar, "ann");
    expect(res.statusCode).toBe(502); expect(linkedFor()).toEqual([]); expect(mocks.saved).toEqual([]); const seen = JSON.stringify([res.body, logged.map((entry) => entry instanceof Error ? entry.message : entry)]); for (const word of [SECRET_TEXT, CODE, state]) expect(seen).not.toContain(word);
  });
  it("a second try with the same cookie, at once or later, links once", async () => {
    const { jar } = await approve(); let uses = 0; exchange = async () => (uses += 1) === 1 ? new Response(JSON.stringify({ access_token: "access", refresh_token: "refresh" })) : new Response("{}", { status: 400 });
    const copy: Jar = new Map(jar); const both = await Promise.all([finish(provider, jar, "ann"), finish(provider, copy, "ann")]); expect(both.map((res) => res.statusCode).filter((status) => status === 200)).toHaveLength(1); expect(linkedFor()).toEqual(["ann"]); expect((await finish(provider, jar, "ann")).statusCode).toBe(410);
  });
  it("two tabs connecting at once: the last one started works, the other says to start again and does not spoil it", async () => {
    const jar: Jar = new Map(); const first = await connect(provider, jar, "ann"), second = await connect(provider, jar, "ann"); expect((await back(provider, jar, { code: "first", state: first })).location).toBe(`/account/link?provider=${provider}&problem=newer`);
    expect((await back(provider, jar, { code: "second", state: second })).location).toBe(`/account/link?provider=${provider}`); expect((await finish(provider, jar, "ann")).statusCode).toBe(200); expect(exchanged).toEqual(["second"]);
  });
  it("Back to the approval page and approving again asks to start again", async () => { const { jar, state } = await approve(); await finish(provider, jar, "ann"); expect((await back(provider, jar, { code: "again", state })).location).toBe(`/account/link?provider=${provider}&problem=browser`); expect(exchanged).toEqual([CODE]); });
});

it("Yahoo: linking again keeps the account's row, and a new one is made only when there is none", async () => {
  const run = async () => { const jar: Jar = new Map(); const state = await connect("yahoo", jar, "ann"); await back("yahoo", jar, { code: CODE, state }); expect((await finish("yahoo", jar, "ann")).statusCode).toBe(200); };
  await run(); expect(mocks.saved).toEqual([{ insert: expect.objectContaining({ user_id: "ann", provider: "yahoo", provider_user_id: "guid" }) }]);
  mocks.saved.length = 0; mocks.existing = { id: "old", user_id: "ann", provider: "yahoo", provider_user_id: "guid", account_label: "My label", metadata: { kept: true } }; await run();
  expect(mocks.saved).toEqual([{ update: expect.objectContaining({ status: "syncing", account_label: "My label", metadata: expect.objectContaining({ kept: true }) }) }]); expect(mocks.discovery.mock.lastCall![0]).toMatchObject({ userId: "ann", accessToken: "access", refreshToken: "refresh", providerUserId: "guid" });
});
it.each([403, 503])("Yahoo: sync access is checked before the code is used (%s)", async (status) => {
  const { ProviderSyncAccessError } = await import("lib/integrations/providerSyncAccessServer"); const jar: Jar = new Map(); const state = await connect("yahoo", jar, "ann"); await back("yahoo", jar, { code: CODE, state });
  mocks.access.mockRejectedValueOnce(new ProviderSyncAccessError(status as any, "expired" as any, "Premium access required")); const res = await finish("yahoo", jar, "ann"); expect(res).toMatchObject({ statusCode: status, body: { error: "Premium access required" } }); nothingLinked();
});
it("Patreon: an identity that belongs to another account still says so", async () => {
  const { PatreonApiError } = await import("lib/integrations/patreon/oauth"); const jar: Jar = new Map(); const state = await connect("patreon", jar, "ann"); await back("patreon", jar, { code: CODE, state });
  mocks.patreon.mockRejectedValueOnce(new PatreonApiError("This Patreon identity is already linked to another FHFH account.", 409)); expect(await finish("patreon", jar, "ann")).toMatchObject({ statusCode: 409, body: { error: "This Patreon identity is already linked to another FHFH account." } });
});
it("the person stored with the link, or signed into it, must be the same one too", async () => {
  const jar: Jar = new Map(); const state = await connect("yahoo", jar, "ann"); for (const stored of mocks.transactions.values()) stored.userId = "bob"; await back("yahoo", jar, { code: CODE, state }); expect((await finish("yahoo", jar, "ann")).statusCode).toBe(403);
  const { startLinkCookie } = await import("lib/integrations/accountLink"), { createPatreonOAuthState } = await import("lib/integrations/patreon/oauth"); const other = createPatreonOAuthState("bob", home.patreon);
  const line = startLinkCookie({ provider: "patreon", personId: "ann", next: home.patreon, state: other, callbackUrl: "https://fhfhockey.com/api/v1/account/patreon/callback" }); const mixed: Jar = new Map([["fhfh_patreon_oauth", { value: line.slice(line.indexOf("=") + 1, line.indexOf(";")), line }]]);
  await back("patreon", mixed, { code: CODE, state: other }); expect((await finish("patreon", mixed, "ann")).statusCode).toBe(403); nothingLinked();
});
it("the seal itself holds for one provider and one step only, even with the same secret", async () => {
  const { takePendingLink } = await import("lib/integrations/accountLink"); const values: Record<string, string> = {};
  for (const provider of providers) { const jar: Jar = new Map(); const state = await connect(provider, jar, "ann"); values[`${provider} start`] = jar.get(`fhfh_${provider}_oauth`)!.value; await back(provider, jar, { code: CODE, state }); values[`${provider} finish`] = pending(jar, provider)!.value; }
  for (const provider of providers) for (const [name, value] of Object.entries(values)) {
    const res: any = { setHeader: vi.fn(), status: () => res, json: vi.fn() }; const taken = await takePendingLink({ method: "POST", headers: { authorization: "Bearer ann" }, cookies: { [`fhfh_${provider}_link`]: value } } as any, res, { provider, providerName: provider, callbackUrl: "https://fhfhockey.com/" });
    expect([name, taken?.personId ?? null]).toEqual([name, name === `${provider} finish` ? "ann" : null]);
  }
});
