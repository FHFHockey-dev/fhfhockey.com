import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The live draft tools belong to the account the page is showing. The stored session can change before the page hears of it.
// Real hooks and the real provider; the server is a stand-in that knows each league and draft by its account.
const auth = vi.hoisted(() => ({ session: null as any, listeners: new Set<any>() }));
vi.mock("lib/supabase/client", () => {
  const table: any = new Proxy({}, { get: (_target, key) => key === "then" ? (done: any) => Promise.resolve({ data: null, error: null }).then(done) : () => table });
  const channel: any = { on: () => channel, subscribe: (heard: any) => { heard("SUBSCRIBED"); return channel; } };
  return { default: { from: () => table, channel: () => channel, removeChannel: async () => undefined, auth: {
    getSession: async () => ({ data: { session: auth.session }, error: null }),
    onAuthStateChange: (listener: any) => { auth.listeners.add(listener); return { data: { subscription: { unsubscribe: () => auth.listeners.delete(listener) } } }; },
  } } };
});
vi.mock("lib/user-settings/ensureUserRecords", () => ({ ensureUserRecords: async () => undefined }));
import AuthProvider, { useAuth } from "contexts/AuthProviderContext";
import { espnAccountRequest, useEspnConnections } from "./useEspnConnections";
import { useEspnDraftSync } from "./useEspnDraftSync";
import { fantraxAccountRequest, useFantraxConnections } from "./useFantraxConnections";
import { useFantraxDraftSync } from "./useFantraxDraftSync";
import { useYahooDraftSync } from "./useYahooDraftSync";

const sessionOf = (id: string, version = 1) => ({ access_token: `token-${id}-${version}`, user: { id, email: null, user_metadata: {}, app_metadata: {} } });
const leagueOf = (id: string) => ({ id: `league-${id}`, externalLeagueId: `league-${id}`, name: `League ${id}`, isDefault: true, supported: true, settings: { liveDraftSupported: true }, teams: [{ id: `team-${id}`, isOwned: true }] });
const stateOf = (id: string, status = "active") => ({ session: { id: `draft-${id}`, status, providerStatus: status, externalLeagueId: `league-${id}`, snapshotVersion: 1 }, picks: [], teams: [{ yahooTeamKey: `key.${id}`, teamName: `Team ${id}`, draftPosition: 1 }] });
let sent: Array<{ what: string; as: string }>; let opened: string[]; let hold: ((what: string) => Promise<void> | undefined);

beforeEach(() => {
  auth.listeners.clear(); auth.session = sessionOf("one"); sent = []; opened = []; hold = () => undefined; sessionStorage.clear();
  vi.stubGlobal("location", { ...window.location, assign: (url: string) => { opened.push(url); } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const as = String(new Headers(init.headers).get("Authorization")).split("-")[1], what = `${init.method ?? "GET"} ${String(url).replace("/api/v1/account/", "")}`, path = what.split(" ")[1];
    sent.push({ what, as }); await hold(what);
    const reply = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body });
    if (path === "yahoo/connect") return reply(200, { authorizationUrl: `https://yahoo.example.test/${as}` });
    if (path === "yahoo/refresh") return reply(200, { success: true });
    if (path.endsWith("/connections")) return reply(200, { apiEnabled: true, accounts: [{ id: `linked-${as}`, label: `Linked ${as}`, leagues: [leagueOf(as)] }] });
    if (path.endsWith("/draft-sessions")) {
      if (!init.method) return reply(200, { enabled: true, eligible: true, leagues: [leagueOf(as)], ranking: null });
      return JSON.parse(String(init.body)).externalLeagueId === `league-${as}` ? reply(200, stateOf(as)) : reply(404, { error: "League not found." });
    }
    return path.includes(`draft-sessions/draft-${as}`) ? reply(200, stateOf(as, path.endsWith("/stop") ? "stopped" : "active")) : reply(404, { error: "Draft session not found." });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
const hear = async (event: string) => { await act(async () => { for (const listener of [...auth.listeners]) await listener(event, auth.session); }); await settle(); };
const run = async (action: () => unknown) => { await act(async () => { await Promise.resolve(action()).catch(() => undefined); }); await settle(); };
const wrapper = ({ children }: any) => <AuthProvider>{children}</AuthProvider>;
const useYahoo = () => { const { user } = useAuth(); return useYahooDraftSync(Boolean(user?.id), true); };
const useEspn = () => { const { user } = useAuth(); return useEspnDraftSync(Boolean(user?.id)); };
const useFantrax = () => { const { user, isLoading } = useAuth(); return useFantraxDraftSync(Boolean(user?.id), isLoading, true); };
const useEspnLinks = () => { const { user } = useAuth(); return useEspnConnections(Boolean(user?.id)); };
const useFantraxLinks = () => { const { user } = useAuth(); return useFantraxConnections(Boolean(user?.id)); };
/** The hook as the dashboard uses it, optionally following a live draft. */
async function open(hook: () => any, live?: (hook: any) => unknown) {
  const view = renderHook(hook, { wrapper }); await settle();
  if (live) { await run(() => live(view.result.current)); expect(view.result.current.draftState?.session.id).toBe("draft-one"); }
  sent = []; return view;
}
const shown = (view: { result: { current: unknown } }) => JSON.stringify(view.result.current);
/** Keeps the answer to one kind of request back until it is let go. */
function holdBack(match: string) { let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; }); hold = (what) => what.includes(match) ? held : undefined; return async () => { hold = () => undefined; await act(async () => { release(); }); await settle(); }; }

const start = (hook: any) => hook.start();
describe("Yahoo", () => {
  it.each<[string, boolean, (hook: any) => unknown]>([
    ["connecting", false, (h) => h.connect()], ["refreshing leagues", false, (h) => h.refreshAccount()], ["starting", false, start],
    ["updating", true, (h) => h.refreshDraft()], ["stopping", true, (h) => h.stop()],
  ])("%s waits for the page's own account, and changes nothing meanwhile", async (_label, live, action) => {
    const view = await open(useYahoo, live ? start : undefined), before = JSON.stringify([view.result.current.leagues, view.result.current.draftState]);
    auth.session = sessionOf("two"); await run(() => action(view.result.current));
    expect([sent, opened]).toEqual([[], []]); expect(view.result.current.error).toContain("different account");
    expect(JSON.stringify([view.result.current.leagues, view.result.current.draftState])).toBe(before);
    auth.session = sessionOf("one"); await run(() => action(view.result.current));
    expect(sent[0].as).toBe("one"); expect(view.result.current.error).toBeNull();
  });
  it("uses a renewed session of the same account and keeps the live draft", async () => {
    const view = await open(useYahoo, start); auth.session = sessionOf("one", 2); await hear("TOKEN_REFRESHED"); await run(() => view.result.current.refreshDraft());
    expect(sent.map((call) => call.as)).toEqual(["one"]); expect(view.result.current.draftState?.session.id).toBe("draft-one");
  });
  it.each([["another account", "two"], ["nobody", null]])("shows nothing of the last account once the page is for %s", async (_label, next) => {
    const view = await open(useYahoo, start); auth.session = next ? sessionOf(next) : null; await hear(next ? "SIGNED_IN" : "SIGNED_OUT");
    expect(shown(view)).not.toMatch(/-one|League one/); expect(view.result.current).toMatchObject({ draftState: null, sessionId: null, terminalSessionMissing: true });
    expect(view.result.current.leagues).toHaveLength(next ? 1 : 0); expect(sent.every((call) => call.as === next)).toBe(true);
  });
  it("drops an answer that comes after the page has moved on, and does not hold up the next account", async () => {
    const view = await open(useYahoo, start), release = holdBack("draft-one"); await act(async () => { window.dispatchEvent(new Event("online")); }); await settle();
    auth.session = sessionOf("two"); await hear("SIGNED_IN"); await run(() => view.result.current.start());
    expect(view.result.current.draftState?.session.id).toBe("draft-two");
    await run(() => view.result.current.refreshDraft()); expect(sent.at(-1)?.what).toContain("draft-two/poll");
    await release(); expect(view.result.current.draftState?.session.id).toBe("draft-two"); expect(shown(view)).not.toMatch(/-one/);
  });
  it("connecting asks to come back to the Draft Dashboard", async () => {
    const view = await open(useYahoo); vi.mocked(fetch).mockClear(); await run(() => view.result.current.connect());
    expect(vi.mocked(fetch).mock.calls.map(([url, init]) => [url, init?.body])).toEqual([["/api/v1/account/yahoo/connect", JSON.stringify({ next: "/draft-dashboard" })]]);
  });
  it("does not open the approval page once the page is for another account", async () => {
    const view = await open(useYahoo), release = holdBack("yahoo/connect"); act(() => { void view.result.current.connect(); }); await settle();
    auth.session = sessionOf("two"); await hear("SIGNED_IN"); await release(); expect(opened).toEqual([]);
    await run(() => view.result.current.connect()); expect(opened).toEqual(["https://yahoo.example.test/two"]);
  });
});

const startFantrax = (hook: any) => hook.start("league-one", "team-one");
const tools: Array<[string, () => any, (hook: any) => unknown, (hook: any) => unknown]> = [
  ["ESPN", useEspn, start, (h) => h.refresh()],
  ["Fantrax", useFantrax, startFantrax, (h) => h.poll()],
];
describe.each(tools)("%s", (name, hook, begin, update) => {
  it.each<[string, boolean, (hook: any) => unknown]>([["starting", false, begin], ["updating", true, update], ["stopping", true, (h) => h.stop()]])("%s waits for the page's own account, and the live draft goes on after", async (_label, live, action) => {
    const view = await open(hook, live ? begin : undefined), before = JSON.stringify(view.result.current.draftState);
    auth.session = sessionOf("two"); await run(() => action(view.result.current));
    expect(sent).toEqual([]); expect(view.result.current.error).toContain("different account"); expect(JSON.stringify(view.result.current.draftState)).toBe(before);
    auth.session = sessionOf("one"); await run(() => action(view.result.current));
    expect(sent[0].as).toBe("one"); expect(view.result.current.error).toBeNull();
  });
  it("picks a saved live draft up again once the page knows its account", async () => {
    const key = `fhfh:${name.toLowerCase()}:draft-dashboard:live-session:v1`;
    sessionStorage.setItem(key, name === "ESPN" ? JSON.stringify({ version: 1, sessionId: "draft-one" }) : "draft-one");
    const view = renderHook(hook, { wrapper }); await settle(); expect(view.result.current.draftState?.session.id).toBe("draft-one");
  });
  it.each([["another account", "two"], ["nobody", null]])("shows nothing of the last account once the page is for %s", async (_label, next) => {
    const view = await open(hook, begin); auth.session = next ? sessionOf(next) : null; await hear(next ? "SIGNED_IN" : "SIGNED_OUT");
    expect(shown(view)).not.toMatch(/-one|League one/); expect(view.result.current.draftState).toBeNull(); expect(sent.every((call) => call.as === next)).toBe(true);
  });
  it("drops an answer that comes after the page has moved on, and does not hold up the next account", async () => {
    const view = await open(hook, begin), release = holdBack("poll"); act(() => { void update(view.result.current); }); await settle();
    auth.session = sessionOf("two"); await hear("SIGNED_IN"); hold = () => undefined;
    await run(() => name === "ESPN" ? view.result.current.start() : view.result.current.start("league-two", "team-two")); await run(() => update(view.result.current));
    expect(sent.at(-1)?.what).toContain("draft-two/poll"); await release();
    expect(view.result.current.draftState?.session.id).toBe("draft-two"); expect(view.result.current.isPolling).toBe(false);
  });
});

describe.each<[string, () => any]>([["ESPN connections", useEspnLinks], ["Fantrax connections", useFantraxLinks]])("%s", (_name, hook) => {
  it("reload waits for the page's own account and keeps what is shown", async () => {
    const view = await open(hook); expect(shown(view)).toContain("Linked one"); auth.session = sessionOf("two"); await run(() => view.result.current.reload());
    expect(sent).toEqual([]); expect(shown(view)).toContain("Linked one"); expect(shown(view)).not.toContain("Linked two");
  });
  it("shows the next account's, and nobody's after a sign-out", async () => {
    const view = await open(hook); auth.session = sessionOf("two"); await hear("SIGNED_IN"); expect(shown(view)).toContain("Linked two"); expect(shown(view)).not.toContain("Linked one");
    auth.session = null; await hear("SIGNED_OUT"); expect(view.result.current.data).toMatchObject({ apiEnabled: false, accounts: [] });
  });
  it("is not left loading by a sign-out during a load", async () => {
    const view = await open(hook), release = holdBack("connections"); act(() => { void view.result.current.reload(); }); await settle(); expect(view.result.current.isLoading).toBe(true);
    auth.session = null; await hear("SIGNED_OUT"); expect(view.result.current.isLoading).toBe(false); await release(); expect(view.result.current).toMatchObject({ isLoading: false, data: { accounts: [] } });
  });
  it("drops an answer that comes after the page has moved on", async () => {
    const view = await open(hook), release = holdBack("connections"); act(() => { void view.result.current.reload(); }); await settle();
    hold = () => undefined; auth.session = sessionOf("two"); await hear("SIGNED_IN"); await release(); expect(shown(view)).toContain("Linked two"); expect(shown(view)).not.toContain("Linked one");
  });
});
it("a page that knows its account asks only for that one", async () => {
  auth.session = sessionOf("two"); const view = renderHook(() => [useEspnConnections(true, "one"), useFantraxConnections(true, "one")]); await settle();
  expect(sent).toEqual([]); expect(view.result.current.map((links) => links.error)).toEqual([expect.stringContaining("different account"), expect.stringContaining("different account")]);
  await expect(espnAccountRequest("/api/v1/account/espn/connections", {}, "one")).rejects.toThrow("different account");
  await expect(fantraxAccountRequest("/api/v1/account/fantrax/connections", {}, "one")).rejects.toThrow("different account");
});
