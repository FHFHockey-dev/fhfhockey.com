import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Draft Pro and in-season panels on the real account page, with the real sign-in provider.
// As auth-js does, each new listener is told the stored session once, and nobody else hears that.
const auth = vi.hoisted(() => ({ session: null as any, listeners: new Set<any>(), reads: 0, swapAt: null as null | { read: number; next: any } }));
const route = vi.hoisted(() => ({ query: {} as Record<string, string>, replace: vi.fn() }));
vi.mock("lib/supabase/client", () => {
  const builder: any = new Proxy({}, { get: (_t, key) => key === "then" ? (ok: any) => Promise.resolve({ data: null, count: 0, error: null }).then(ok) : () => builder });
  return { default: { from: () => builder, auth: {
    getSession: async () => { auth.reads += 1; if (auth.swapAt && auth.reads === auth.swapAt.read) auth.session = auth.swapAt.next; return { data: { session: auth.session }, error: null }; },
    signOut: async () => ({ error: null }),
    onAuthStateChange: (listener: any) => {
      auth.listeners.add(listener);
      void Promise.resolve().then(() => Promise.resolve()).then(() => { if (auth.listeners.has(listener)) listener("INITIAL_SESSION", auth.session); });
      return { data: { subscription: { unsubscribe: () => auth.listeners.delete(listener) } } };
    },
  } } };
});
vi.mock("lib/user-settings/ensureUserRecords", () => ({ ensureUserRecords: vi.fn().mockResolvedValue(undefined) }));
vi.mock("next/router", () => ({ useRouter: () => route }));
vi.mock("components/Layout/Container", () => ({ default: ({ children }: any) => <div>{children}</div> }));
vi.mock("components/ClientOnly", () => ({ default: ({ children }: any) => <>{children}</> }));

import AuthProvider from "contexts/AuthProviderContext";
import AccountPage from "pages/account";

const person = (id: string, n = 1) => ({ access_token: `${id}-token-${n}`, user: { id, email: `${id}@example.test`, app_metadata: { providers: ["email"] }, user_metadata: { full_name: id } } });
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 15)); });
/** Another tab changes the stored session; this tab hears only when `hear` is called. */
const store = (session: any) => { auth.session = session; };
const hear = async (event: string) => { await act(async () => { [...auth.listeners].forEach((listener) => listener(event, auth.session)); }); await settle(); };

type Sent = { method: string; path: string; as: string; body: any };
let sent: Sent[]; let assign: ReturnType<typeof vi.fn>; let answer: (request: Sent) => unknown;
const who = (request: Sent) => request.as.split("-")[0];
const account = (id: string) => ({
  access: { eligible: false, grantingSources: [], capabilities: [], expiresAt: null, verifiedAt: null, reason: "none", providerReadiness: { patreon: false } },
  passInfo: { priceCents: 599, expiresAt: "2027-07-01T04:00:00Z", renewal: "none" }, checkoutAvailability: { available: false, reason: "closed" }, configurationReadiness: {},
  purchases: [{ id: `${id}-purchase`, season: "2026", status: "active", activatedAt: "2026-12-20T00:00:00Z", expiresAt: "2027-07-01T04:00:00Z", amountCents: 599, currency: "usd", receiptUrl: null, refundEligibility: { eligible: true, deadline: "2026-12-30T00:00:00Z", reason: "eligible" } }],
  refundRequests: [], savedDrafts: [{ id: `${id}-draft`, name: `${id} private draft`, status: "active", updatedAt: "2026-12-20T00:00:00Z" }], privateImports: [],
});
const standard = (request: Sent): unknown => {
  const id = who(request);
  if (request.path.endsWith("/patreon/connect")) return { authorizationUrl: `https://patreon.test/${id}` };
  if (request.path.endsWith("/access-codes/redeem")) return { redeemed: true };
  if (request.path.endsWith("/checkout/verify")) return { state: "ineligible" };
  if (request.path.endsWith("/refund-requests")) return { data: { id: "refund", status: "open", emailStatus: "pending", reason: "other", submittedAt: "2026-12-23T00:00:00Z" } };
  if (request.path.endsWith("/account/draft-pro")) return { data: account(id) };
  if (request.path.includes("/provider-sync")) return { data: { access: { eligible: false, expiresAt: null, reason: "no_active_grant" } } };
  if (request.path.endsWith("/in-season/checkout")) return request.method === "POST" ? { data: { state: "confirming", url: null } } : { data: { seasonPassAvailable: true, monthlyAvailable: true, managementAvailable: true, initialMonthlyAmountCents: 499 } };
  if (request.path.endsWith("/in-season/subscriptions")) return { data: { subscriptions: [{ subscriptionId: `sub_${id}`, cancelledAt: null, billingStoppedAt: null, stopComplete: false }] } };
  if (request.path.endsWith("/in-season/cancel")) return { data: { accepted: true } };
  return { data: {} };
};
/** What a panel itself asks for. The shared access check follows the stored session and is not part of these panels. */
const panel = () => sent.filter((request) => request.path !== "/api/v1/account/provider-sync" && !request.path.startsWith("/api/v1/account/provider-sync?") && !(request.path.endsWith("/in-season/checkout") && request.method === "GET"));
const as = (id: string) => panel().filter((request) => who(request) === id);
const posts = () => panel().filter((request) => request.method === "POST");

beforeEach(() => {
  Object.assign(auth, { session: person("ann"), reads: 0, swapAt: null }); auth.listeners.clear(); route.query = {}; sessionStorage.clear();
  sent = []; answer = standard; assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
    const request = { method: init.method ?? "GET", path: String(path), as: String(init.headers?.Authorization ?? "nobody").replace("Bearer ", ""), body: init.body ? JSON.parse(init.body) : null };
    sent.push(request); const body = await answer(request); return { ok: true, status: 200, json: async () => body };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = async (section: string, extra: Record<string, string> = {}) => { route.query = { section, ...extra }; const view = render(<AuthProvider><AccountPage /></AuthProvider>); await settle(); return view; };
/** The page is Ann's and opens the panel just after another tab signed `next` in, before this tab has heard. */
const openAfterSwitch = async (section: string, next: any, extra: Record<string, string> = {}) => {
  const view = render(<AuthProvider><p>waiting</p></AuthProvider>); await settle(); store(next); route.query = { section, ...extra };
  view.rerender(<AuthProvider><AccountPage /></AuthProvider>); await settle(); return view;
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string | RegExp) => { fireEvent.click(button(name)); await settle(); };

type Action = { name: string; section: string; extra?: Record<string, string>; path: string; run: () => Promise<void>; body?: unknown };
const redeem = async (code: string) => { type("Draft Pro access code", code); fireEvent.submit(screen.getByLabelText("Draft Pro access code").closest("form")!); await settle(); };
const DRAFT_PRO: Action[] = [
  { name: "an access code", section: "draft-pro", path: "/api/v1/account/draft-pro/access-codes/redeem", run: () => redeem("ANN-CODE"), body: { code: "ANN-CODE" } },
  { name: "a recovery code", section: "draft-pro", path: "/api/v1/account/draft-pro/checkout/verify", run: () => redeem("DPRO-ANN"), body: { recoveryCode: "DPRO-ANN" } },
  { name: "Connect Patreon", section: "draft-pro", path: "/api/v1/account/patreon/connect", run: () => press("Connect Patreon") },
  { name: "Refresh Patreon", section: "draft-pro", path: "/api/v1/account/patreon/refresh", run: () => press("Refresh Patreon") },
  { name: "a refund request", section: "draft-pro", path: "/api/v1/account/draft-pro/refund-requests", run: async () => { type(/explanation/i, "Ann wrote this explanation"); await act(async () => { fireEvent.submit(button("Submit request").closest("form")!); }); await settle(); } },
];
const IN_SEASON: Action[] = [
  { name: "Buy season pass", section: "in-season", path: "/api/v1/account/in-season/checkout", run: () => press(/Buy season pass/), body: { plan: "season_pass" } },
  { name: "Start monthly", section: "in-season", path: "/api/v1/account/in-season/checkout", run: () => press(/Start monthly/), body: { plan: "monthly" } },
  { name: "Cancel monthly access", section: "in-season", path: "/api/v1/account/in-season/cancel", run: async () => { await press("Cancel monthly access"); await press("Confirm cancellation"); } },
];
const ALL = [...DRAFT_PRO, ...IN_SEASON];
const named = (actions: Action[]) => actions.map((action) => [action.name, action] as const);

describe("ordinary use", () => {
  it.each(named(ALL))("sends %s as the page's person", async (_name, action) => {
    await open(action.section); await action.run();
    expect(posts()).toHaveLength(1); expect(posts()[0]).toMatchObject({ path: action.path, as: "ann-token-1" });
    if (action.body) expect(posts()[0].body).toEqual(action.body);
    expect(as("bob")).toEqual([]);
    if (action.name === "Connect Patreon") expect(assign).toHaveBeenCalledWith("https://patreon.test/ann");
  });
});

describe("opened just after a switch this tab has not heard of", () => {
  it.each([["someone else", () => person("bob")], ["nobody", () => null]])("Draft Pro asks for nothing and offers nothing while %s is signed in", async (_who, next) => {
    await openAfterSwitch("draft-pro", next());
    expect(panel()).toEqual([]); expect(document.body.textContent).not.toMatch(/bob/);
    expect(screen.queryByLabelText("Draft Pro access code")).toBeNull(); expect(screen.queryByRole("button", { name: /Patreon|Submit request/ })).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/different account|expired/);
  });
  it("Draft Pro never opens for the other person when that sign-in lands during the first read", async () => {
    const view = render(<AuthProvider><p>waiting</p></AuthProvider>); await settle(); route.query = { section: "draft-pro" };
    answer = async (request) => { if (request.path.endsWith("/account/draft-pro")) store(person("bob")); return standard(request); };
    view.rerender(<AuthProvider><AccountPage /></AuthProvider>); await settle();
    expect(as("bob")).toEqual([]); expect(screen.getByText("ann private draft")).toBeTruthy(); await press("Connect Patreon"); expect(posts()).toEqual([]);
  });
  it("Draft Pro comes back by itself when the page's person is signed in again", async () => {
    await openAfterSwitch("draft-pro", person("bob")); store(person("ann", 2)); await hear("SIGNED_IN");
    expect(screen.getByText("ann private draft")).toBeTruthy(); await redeem("ANN-CODE"); expect(posts()[0]).toMatchObject({ as: "ann-token-2", body: { code: "ANN-CODE" } }); expect(as("bob")).toEqual([]);
  });
  it("a purchase in the address is not checked as the other person", async () => {
    await openAfterSwitch("draft-pro", person("bob"), { draft_pro_checkout: "cs_test_ann" }); expect(panel()).toEqual([]);
  });
  it.each([["someone else", () => person("bob")], ["nobody", () => null]])("in-season lists no billing and sends nothing while %s is signed in", async (_who, next) => {
    await openAfterSwitch("in-season", next()); expect(panel()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Cancel monthly access" })).toBeNull();
    for (const name of [/Buy season pass/, /Start monthly/]) { const found = screen.queryByRole("button", { name }) as HTMLButtonElement | null; if (found && !found.disabled) { fireEvent.click(found); await settle(); } }
    expect(panel()).toEqual([]);
  });
  it("in-season keeps the page's person's unresolved cancellation, and uses it once they are back", async () => {
    const key = "fhfh:in-season-cancellation:v1", requestId = "11111111-2222-4333-8444-555555555555";
    const saved = JSON.stringify({ ownerId: "ann", requests: { sub_ann: { requestId, savedAt: Date.now() - 1000 } } }); sessionStorage.setItem(key, saved);
    await openAfterSwitch("in-season", person("bob")); expect(sessionStorage.getItem(key)).toBe(saved);
    store(person("ann", 2)); await hear("SIGNED_IN"); await press("Cancel monthly access"); await press("Confirm cancellation");
    expect(posts()).toHaveLength(1); expect(posts()[0]).toMatchObject({ as: "ann-token-2", body: { subscriptionId: "sub_ann", requestId } });
  });
});

describe("a switch while the panel is open", () => {
  it.each(named(ALL))("refuses %s until this tab hears, says why, and works again for the same person", async (_name, action) => {
    await open(action.section); store(person("bob")); await action.run();
    expect(posts()).toEqual([]); expect(as("bob")).toEqual([]); expect(assign).not.toHaveBeenCalled();
    expect(screen.getByText(/signed in to a different account now/)).toBeTruthy();
    store(person("ann", 2)); if (action.name === "Cancel monthly access") await press("Confirm cancellation"); else await action.run();
    expect(posts()).toHaveLength(1); expect(posts()[0]).toMatchObject({ path: action.path, as: "ann-token-2" });
  });
  it.each(named(ALL))("once heard, %s belongs to the new person and nothing of the first is left", async (_name, action) => {
    await open(action.section); if (action.section === "draft-pro") { type("Draft Pro access code", "ANN-CODE"); type(/explanation/i, "Ann wrote this"); } else await press("Cancel monthly access");
    store(person("bob")); await hear("SIGNED_IN");
    expect(document.body.innerHTML).not.toMatch(/ann private draft|ann-purchase|ANN-CODE|Ann wrote|ann@/); expect(screen.queryByRole("alertdialog")).toBeNull();
    [...document.querySelectorAll("input, textarea")].forEach((field) => expect((field as HTMLInputElement).value).not.toMatch(/ann/i));
    await action.run(); expect(posts()).toHaveLength(1); expect(who(posts()[0])).toBe("bob");
  });
  it.each([2, 1])("does not leave for Patreon when the person changes while the link is being made (%s sign-in left)", async (left) => {
    await open("draft-pro"); answer = async (request) => { if (request.path.endsWith("/patreon/connect")) store(left === 2 ? person("bob") : null); return standard(request); };
    await press("Connect Patreon"); expect(posts()).toHaveLength(1); expect(assign).not.toHaveBeenCalled(); expect(button("Connect Patreon").disabled).toBe(false);
  });
  it("does not check a purchase again as the other person", async () => {
    answer = (request) => request.path.endsWith("/checkout/verify") ? { state: "confirming" } : standard(request);
    await open("draft-pro", { draft_pro_checkout: "cs_test_ann" }); expect(posts()).toHaveLength(1); store(person("bob"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 850)); });
    expect(as("bob")).toEqual([]); expect(posts()).toHaveLength(1); expect(screen.getByText(/signed in to a different account now/)).toBeTruthy();
    await press("Check purchase status again"); expect(as("bob")).toEqual([]);
  });
  it("does not list the other person's billing after Refresh access", async () => {
    await open("in-season"); sent = []; store(person("bob")); await press("Refresh access"); expect(panel()).toEqual([]);
  });
  it("saves a cancellation's request ID only under the page's person", async () => {
    const key = "fhfh:in-season-cancellation:v1"; answer = (request) => { if (request.path.endsWith("/cancel")) throw new Error("answer lost"); return standard(request); };
    await open("in-season"); store(person("bob")); await press("Cancel monthly access"); await press("Confirm cancellation");
    expect(sessionStorage.getItem(key) ?? "").not.toMatch(/bob/);
    store(person("ann", 2)); await press("Confirm cancellation"); expect(JSON.parse(sessionStorage.getItem(key)!).ownerId).toBe("ann");
  });
});

describe("the same person and sign-out", () => {
  it.each(named(ALL))("keeps %s working through a renewed sign-in", async (_name, action) => {
    await open(action.section); if (action.section === "draft-pro") type(/explanation/i, "Ann is still typing");
    store(person("ann", 2)); await hear("TOKEN_REFRESHED"); await hear("SIGNED_IN");
    if (action.section === "draft-pro") expect((screen.getByLabelText(/explanation/i) as HTMLTextAreaElement).value).toBe("Ann is still typing");
    await action.run(); expect(posts()).toHaveLength(1); expect(posts()[0].as).toBe("ann-token-2");
  });
  it.each(["draft-pro", "in-season"])("%s: signing out clears the panel and sends nothing more", async (section) => {
    await open(section); if (section === "draft-pro") type("Draft Pro access code", "ANN-CODE"); sent = [];
    store(null); await hear("SIGNED_OUT"); expect(document.body.innerHTML).not.toMatch(/ann private|ANN-CODE|Cancel monthly/); expect(panel()).toEqual([]);
  });
  it.each(named(ALL))("refuses %s when the sign-in has ended but this tab has not heard", async (_name, action) => {
    await open(action.section); store(null); await action.run(); expect(posts()).toEqual([]); expect(screen.getByText(/expired/)).toBeTruthy();
  });
});

describe("the page's person renews their sign-in", () => {
  it.each(named(IN_SEASON))("%s: the answer on its way still counts", async (_name, action) => {
    await open(action.section); let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
    answer = async (request) => { if (request.method === "POST") await held; return standard(request); };
    await action.run(); expect(posts()).toHaveLength(1); store(person("ann", 2)); await hear("TOKEN_REFRESHED"); await hear("SIGNED_IN");
    release(); await settle(); expect(document.body.textContent).toMatch(action.name === "Cancel monthly access" ? /Cancellation saved/ : /Checking payment confirmation/); expect(posts()).toHaveLength(1);
  });
  it("buying: the way to the payment page is not lost", async () => {
    await open("in-season"); let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
    answer = async (request) => { if (request.method !== "POST") return standard(request); await held; return { data: { url: "https://checkout.stripe.com/c/ann" } }; };
    await press(/Buy season pass/); store(person("ann", 2)); await hear("SIGNED_IN"); release(); await settle(); expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/ann");
  });
  it("in-season loads the billing once they are back after a lapse", async () => {
    await openAfterSwitch("in-season", null); store(person("ann", 2)); await hear("SIGNED_IN"); expect(button("Cancel monthly access")).toBeTruthy();
  });
  it("Draft Pro checks a purchase in the address once they are back after a lapse, and only once", async () => {
    await openAfterSwitch("draft-pro", null, { draft_pro_checkout: "cs_test_ann" }); expect(panel()).toEqual([]);
    store(person("ann", 2)); await hear("SIGNED_IN"); await hear("TOKEN_REFRESHED");
    expect(posts()).toEqual([expect.objectContaining({ path: "/api/v1/account/draft-pro/checkout/verify", as: "ann-token-2", body: { sessionId: "cs_test_ann" } })]);
  });
});

describe("where linking a Yahoo or Patreon account can start on this page", () => {
  it.each([["connected-accounts", /^Connect Yahoo/, "yahoo", "/account?section=connected-accounts"], ["patreon", /^Connect Patreon/, "patreon", "/account?section=patreon"], ["draft-pro", /^Connect Patreon/, "patreon", "/account?section=patreon"]] as const)("%s", async (section, name, provider, next) => {
    answer = (request) => request.path.endsWith(`/${provider}/connect`) ? { authorizationUrl: `https://${provider}.test/ann` } : request.path.includes("/provider-sync") ? { data: { access: { eligible: true, expiresAt: null, reason: "rollout_free" } } } : request.path.endsWith("/account/patreon") ? { configured: true, account: null, entitlement: null, latestRun: null } : standard(request);
    await open(section); await settle(); fireEvent.click(screen.getAllByRole("button", { name })[0]); await settle();
    expect(posts().filter((request) => request.path.endsWith("/connect"))).toEqual([expect.objectContaining({ path: `/api/v1/account/${provider}/connect`, as: "ann-token-1", body: { next } })]); expect(assign.mock.calls).toEqual([[`https://${provider}.test/ann`]]);
  });
});
