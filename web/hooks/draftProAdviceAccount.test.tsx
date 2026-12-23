import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pick advice is asked for, and shown, only for the account the page is showing. Real hooks and the real provider.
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
import AuthProvider from "contexts/AuthProviderContext";
import { useDraftProDust } from "./useDraftProDust";
import { useDraftProRecommendations } from "./useDraftProRecommendations";

const sessionOf = (id: string, version = 1) => ({ access_token: `token-${id}-${version}`, user: { id, email: null, user_metadata: {}, app_metadata: {} } });
const dustInput = { season: "20262027", lineupMode: "daily" as const, inputOrigin: "draft" as const, startWeek: 1, endWeek: 1, rosterSlots: { RW: 1 }, roster: [], candidates: [] };
const pickInput = { candidates: [], dataOrigin: "server" as const, leagueType: "points" as const, currentPick: 1, teamCount: 1 };
let sent: string[]; let hold: Promise<void> | null;
beforeEach(() => {
  vi.useFakeTimers(); auth.listeners.clear(); auth.session = sessionOf("one"); sent = []; hold = null;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const as = new Headers(init.headers).get("Authorization")!.replace("Bearer token-", ""), wait = hold; sent.push(as); await wait;
    return { ok: true, json: async () => ({ success: true, data: { state: "ready", insights: [{ playerId: `for-${as}` }] } }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(250); });
const hear = async (event: string) => { await act(async () => { for (const listener of [...auth.listeners]) await listener(event, auth.session); }); };
const wrapper = ({ children }: any) => <AuthProvider>{children}</AuthProvider>;

describe.each<[string, (week: number) => any]>([
  ["DUST", (week) => useDraftProDust(React.useMemo(() => ({ ...dustInput, endWeek: week }), [week]), true)],
  ["recommendations", (week) => useDraftProRecommendations(React.useMemo(() => ({ ...pickInput, currentPick: week }), [week]), true)],
])("%s", (_name, hook) => {
  const open = async () => { const view = renderHook(({ week }) => hook(week), { wrapper, initialProps: { week: 1 } }); await settle(); await settle(); return view; };
  it("asks as the page's account", async () => { const { result } = await open(); expect(sent).toEqual(["one-1"]); expect(result.current.status).toBe("ready"); });
  it("asks nobody else while the page has not heard of a change, and says why", async () => {
    const view = await open(); sent = []; auth.session = sessionOf("two"); view.rerender({ week: 2 }); await settle();
    expect(sent).toEqual([]); expect(view.result.current).toMatchObject({ status: "error", error: expect.stringContaining("different account") });
  });
  it("asks again once the same account is signed in again", async () => {
    const view = await open(); auth.session = null; view.rerender({ week: 2 }); await settle(); expect(view.result.current.status).toBe("error");
    sent = []; auth.session = sessionOf("one", 2); await hear("SIGNED_IN"); await settle(); expect(sent).toEqual(["one-2"]); expect(view.result.current.status).toBe("ready");
  });
  it("keeps good advice through a renewed session without asking again", async () => {
    const view = await open(); sent = []; auth.session = sessionOf("one", 2); await hear("TOKEN_REFRESHED"); await settle(); expect(sent).toEqual([]); expect(view.result.current.status).toBe("ready");
  });
  it("replaces the advice when the page moves to another account, and never shows the last one's", async () => {
    const view = await open(); expect(JSON.stringify(view.result.current)).toContain("for-one"); sent = []; auth.session = sessionOf("two"); await hear("SIGNED_IN");
    expect(JSON.stringify(view.result.current)).not.toContain("for-one"); await settle(); expect(sent).toEqual(["two-1"]); expect(JSON.stringify(view.result.current)).toContain("for-two");
  });
  it("shows nothing after a sign-out, late answers included", async () => {
    const view = await open(); let release!: () => void; hold = new Promise((resolve) => { release = resolve; }); view.rerender({ week: 2 }); await settle(); hold = null; sent = [];
    auth.session = null; await hear("SIGNED_OUT"); release(); await settle(); expect(JSON.stringify(view.result.current)).not.toContain("for-one"); expect(sent).toEqual([]);
  });
});
