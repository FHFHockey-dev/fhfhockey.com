import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The page Yahoo and Patreon links come back to, with the real sign-in provider.
const auth = vi.hoisted(() => ({ session: null as any, listeners: new Set<any>(), read: null as null | (() => Promise<any>) }));
const route = vi.hoisted(() => ({ isReady: true, query: {} as Record<string, string>, replace: vi.fn() }));
vi.mock("lib/supabase/client", () => {
  const table: any = new Proxy({}, { get: (_target, key) => key === "then" ? (done: any) => Promise.resolve({ data: null, error: null }).then(done) : () => table });
  return { default: { from: () => table, auth: {
    getSession: () => auth.read ? auth.read() : Promise.resolve({ data: { session: auth.session }, error: null }),
    onAuthStateChange: (listener: any) => { auth.listeners.add(listener); return { data: { subscription: { unsubscribe: () => auth.listeners.delete(listener) } } }; },
  } } };
});
vi.mock("lib/user-settings/ensureUserRecords", () => ({ ensureUserRecords: async () => undefined }));
vi.mock("next/router", () => ({ useRouter: () => route }));
import AuthProvider from "contexts/AuthProviderContext";
import AccountLinkPage from "pages/account/link";
import seo from "lib/seo";

const sessionOf = (id: string) => ({ access_token: `token-${id}`, user: { id, email: null, user_metadata: {}, app_metadata: {} } });
let sent: Array<{ url: string; as: string | null; method?: string }>; let answer: () => Promise<any>;
const reply = (status: number, body: unknown) => async () => ({ ok: status < 300, status, json: async () => body });
beforeEach(() => {
  vi.useFakeTimers(); Object.assign(auth, { session: sessionOf("ann"), read: null }); auth.listeners.clear(); route.query = { provider: "yahoo" }; route.isReady = true; route.replace.mockReset().mockResolvedValue(true);
  sent = []; answer = reply(200, { status: "connected", next: "/draft-dashboard?yahoo_status=connected" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => { sent.push({ url, method: init.method, as: new Headers(init.headers).get("Authorization") }); return answer(); }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const settle = (ms = 0) => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); await vi.advanceTimersByTimeAsync(ms); });
const hear = async (event: string) => { await act(async () => { for (const listener of [...auth.listeners]) await listener(event, auth.session); }); await settle(); };
const page = () => <React.StrictMode><AuthProvider><AccountLinkPage /></AuthProvider></React.StrictMode>;
const open = async () => { const view = render(page()); await settle(); return view; };
const problem = () => screen.getByRole("alert").textContent;

describe.each([["yahoo", "Yahoo"], ["patreon", "Patreon"]])("%s", (provider, name) => {
  beforeEach(() => { route.query = { provider }; });
  it("finishes once, as the signed-in person, and goes on to where they started", async () => {
    const view = await open(); view.rerender(page()); await hear("TOKEN_REFRESHED"); await settle(5000);
    expect(sent).toEqual([{ url: `/api/v1/account/${provider}/finish`, method: "POST", as: "Bearer token-ann" }]); expect(route.replace.mock.calls).toEqual([["/draft-dashboard?yahoo_status=connected"]]);
  });
  it("shows the reason when it is refused, and does not move or try again", async () => {
    answer = reply(410, { error: `There is no ${name} connection waiting to be finished.` }); await open(); await hear("SIGNED_IN"); expect(problem()).toContain(`There is no ${name} connection waiting`); expect(route.replace).not.toHaveBeenCalled(); expect(sent).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Account settings" }).getAttribute("href")).toBe(`/account?section=${provider === "yahoo" ? "connected-accounts" : "patreon"}`);
  });
  it("a lost answer says it is not known, not that it failed", async () => { answer = async () => { throw new Error("offline"); }; await open(); expect(problem()).toContain("couldn't confirm whether"); });
  it("a session the server rejects asks to sign in", async () => { answer = reply(401, { error: "Invalid or expired session." }); await open(); expect(problem()).toBe(`Your sign-in has expired, so nothing new was linked. Sign in, then connect ${name} again.`); expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy(); });
});

describe("who is signed in", () => {
  it("waits for a slow sign-in instead of deciding that nobody is there", async () => {
    let arrive!: (value: unknown) => void; auth.read = () => new Promise((resolve) => { arrive = resolve; }); await open(); await settle(20_000); expect(screen.getByRole("status").textContent).toContain("One moment"); expect(sent).toEqual([]);
    auth.read = null; await act(async () => { arrive({ data: { session: auth.session }, error: null }); }); await settle(); expect(sent.map((call) => call.as)).toEqual(["Bearer token-ann"]);
  });
  it.each<[string, () => Promise<any>]>([["fails", async () => { throw new Error("offline"); }], ["ends in an error", async () => ({ data: { session: null }, error: new Error("offline") })]])("does not take a check that %s for nobody, and goes on once it works", async (_label, read) => {
    auth.read = read; await open(); await settle(2000); expect(screen.queryByRole("alert")).toBeNull(); auth.read = null; await hear("SIGNED_IN"); expect(sent).toHaveLength(1);
    cleanup(); sent = []; auth.read = read; await open(); for (let i = 0; i < 12; i += 1) await settle(1000); expect(problem()).toContain("couldn't confirm who is signed in"); expect(sent).toEqual([]);
  });
  it("nobody: the approval is thrown away, so whoever signs in later starts again", async () => {
    auth.session = null; answer = reply(401, { error: "Authentication required." }); await open(); expect(problem()).toBe("You're not signed in, so nothing new was linked. Sign in, then connect Yahoo again."); expect(sent).toEqual([{ url: "/api/v1/account/yahoo/finish", method: "POST", as: null }]);
    auth.session = sessionOf("ann"); await hear("SIGNED_IN"); await settle(5000); expect(sent).toHaveLength(1); expect(route.replace).not.toHaveBeenCalled(); expect(problem()).toContain("connect Yahoo again");
  });
  it("nobody, and throwing it away fails: the message stays the same", async () => { auth.session = null; answer = async () => { throw new Error("offline"); }; await open(); expect(problem()).toContain("not signed in"); });
  it("another account stored but not heard of: nothing is sent as either", async () => {
    const view = render(<React.StrictMode><AuthProvider><p>waiting</p></AuthProvider></React.StrictMode>); await settle(); auth.session = sessionOf("bob"); view.rerender(page()); await settle(); expect(sent).toEqual([]); expect(problem()).toContain("different account");
  });
  it("the account changes while the answer is on its way: it does not lead the next person to the last one's page", async () => {
    let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; }), good = answer; answer = async () => { await held; return good(); };
    await open(); auth.session = sessionOf("bob"); await hear("SIGNED_IN"); release(); await settle(); expect(route.replace).not.toHaveBeenCalled(); expect(problem()).toContain("different account"); expect(sent.map((call) => call.as)).toEqual(["Bearer token-ann"]);
  });
});
it.each(["https://elsewhere.example", "//elsewhere.example", "/\\elsewhere.example"])("never follows an answer off the site (%s)", async (next) => { answer = reply(200, { status: "connected", next }); await open(); expect(route.replace).not.toHaveBeenCalled(); });
it("waits for the address, and an unknown provider asks for nothing", async () => { route.isReady = false; route.query = {}; const view = await open(); expect(screen.queryByRole("alert")).toBeNull(); route.isReady = true; route.query = { provider: "other" }; view.rerender(page()); await settle(); expect(problem()).toContain("no connection to finish"); expect(sent).toEqual([]); });
it("stays out of search and the site map", () => { expect((seo as any).isNoindexPath("/account/link?provider=yahoo")).toBe(true); expect((seo as any).NOINDEX_PATHS).toContain("/account"); });

describe.each([["yahoo", "Yahoo"], ["patreon", "Patreon"]])("%s came back in another browser or app", (provider, name) => {
  const words = `Nothing new was linked. This page may have opened in a different browser or app from the one you started in, or the connection has expired. Go back to the browser you started in and press Connect ${name} again there. If it opens the app again, connect on a computer instead.`;
  it.each<[string, () => void]>([["nobody", () => { auth.session = null; }], ["the same person", () => undefined], ["a sign-in check that never answers", () => { auth.read = () => new Promise(() => undefined); }]])("says what to do at once with %s there, and asks for nothing", async (_who, prepare) => {
    prepare(); route.query = { provider, problem: "browser" }; await open(); expect(problem()).toBe(words); expect(screen.queryByRole("status")).toBeNull(); await hear("SIGNED_IN"); await settle(20_000); expect(problem()).toBe(words); expect(sent).toEqual([]); expect(route.replace).not.toHaveBeenCalled();
  });
  it("a newer one in another tab", async () => { route.query = { provider, problem: "newer" }; await open(); expect(problem()).toBe(`Nothing new was linked here, because you started connecting ${name} again in another tab. Finish it in that tab, or press Connect ${name} again.`); expect(sent).toEqual([]); });
});
it("an unknown reason in the address changes nothing", async () => { route.query = { provider: "yahoo", problem: "constructor" }; await open(); expect(sent).toHaveLength(1); });
it("says nothing that an earlier link could make untrue", async () => {
  const seen: string[] = []; const look = async () => { await settle(); seen.push(document.querySelector("main, body")!.textContent!); cleanup(); };
  for (const reason of ["browser", "newer"]) { route.query = { provider: "yahoo", problem: reason }; render(page()); await look(); }
  route.query = { provider: "yahoo" }; answer = reply(401, {}); render(page()); await look(); auth.session = null; render(page()); await look();
  auth.read = async () => { throw new Error("offline"); }; render(page()); for (let i = 0; i < 12; i += 1) await settle(1000); await look();
  expect(seen).toHaveLength(5); for (const text of seen) { expect(text).toMatch(/nothing new was linked/i); expect(text).not.toMatch(/nothing was linked|not connected/i); expect(text).toContain("Yahoo connection"); }
});
