import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Access is read for the account the page is showing, and shown only to it. Real hooks and the real provider.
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
import { useDraftProAccess } from "./useDraftProAccess";
import { useProviderSyncAccess } from "./useProviderSyncAccess";

const sessionOf = (id: string, version = 1) => ({ access_token: `token-${id}-${version}`, user: { id, email: null, user_metadata: {}, app_metadata: {} } });
let sent: string[]; let hold: Promise<void> | null;
beforeEach(() => {
  auth.listeners.clear(); auth.session = sessionOf("one"); sent = []; hold = null;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const as = new Headers(init.headers).get("Authorization")!.replace("Bearer token-", ""), wait = hold; sent.push(as); await wait;
    return { ok: true, status: 200, json: async () => ({ data: { access: { eligible: true, expiresAt: null, reason: `for-${as}` } } }) };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
const hear = async (event: string) => { await act(async () => { for (const listener of [...auth.listeners]) await listener(event, auth.session); }); await settle(); };
const wrapper = ({ children }: any) => <AuthProvider>{children}</AuthProvider>;
const focus = async () => { act(() => { window.dispatchEvent(new Event("focus")); }); await settle(); };

describe.each<[string, () => any]>([["Draft Pro", useDraftProAccess], ["provider sync", () => useProviderSyncAccess()], ["a page that names its account", () => useProviderSyncAccess({ accountId: "one" } as any)]])("%s access", (name, hook) => {
  const open = async () => { const seen: string[] = []; const view = renderHook(() => { const value = hook(); /* Only what reaches the screen. */ React.useLayoutEffect(() => { seen.push(JSON.stringify(value)); }); return value; }, { wrapper }); await settle(); return { ...view, seen }; };
  it("reads it as the page's account, and again when the tab gets the focus", async () => {
    const { result } = await open(); expect(result.current).toMatchObject({ status: "ready", access: { reason: "for-one-1" } }); sent = [];
    await focus(); expect(sent).toEqual(["one-1"]); expect(result.current.status).toBe("ready");
  });
  it.each<[string, (hook: any) => Promise<unknown>]>([["the focus", focus], ["a refresh", (value) => act(async () => { await value.refresh(); })]])("never reads it as another account on %s", async (_label, action) => {
    const { result } = await open(); sent = []; auth.session = sessionOf("two"); await action(result.current); await settle();
    expect(sent).toEqual([]); expect(result.current).toMatchObject({ status: "error", access: null });
    auth.session = sessionOf("one"); await focus(); expect(result.current).toMatchObject({ status: "ready", access: { reason: "for-one-1" } });
  });
  it("says it is checking, not to sign in, until it is known who is signed in", async () => {
    const { seen } = await open(); const states = seen.map((value) => JSON.parse(value).status); if (name !== "a page that names its account") expect(states[0]).toBe("loading"); expect(states.at(-1)).toBe("ready"); if (name !== "a page that names its account") expect(states).not.toContain("idle");
    cleanup(); auth.session = null; const { result } = await open(); expect(result.current.status).toBe("idle");
  });
  it("closes when the page's session is gone, and opens again after signing in", async () => {
    const { result } = await open(); auth.session = null; await hear("SIGNED_OUT"); expect(result.current).toMatchObject({ status: "idle", access: null });
    auth.session = sessionOf("one", 2); await hear("SIGNED_IN"); expect(result.current).toMatchObject({ status: "ready", access: { reason: "for-one-2" } });
  });
  it("asks to sign in, not to try again, when the session has lapsed unnoticed", async () => {
    const { result } = await open(); auth.session = null; await focus(); expect(result.current).toMatchObject({ status: "idle", access: null });
  });
  it("drops an answer that comes after a sign-out", async () => {
    const { result } = await open(); let release!: () => void; hold = new Promise((resolve) => { release = resolve; }); await focus();
    auth.session = null; await hear("SIGNED_OUT"); release(); await settle(); expect(result.current).toMatchObject({ status: "idle", access: null });
  });
  it("on a switch the last account's access is gone before the page is drawn again", async () => {
    const { result, seen } = await open(); seen.length = 0; sent = []; auth.session = sessionOf("two"); await hear("SIGNED_IN");
    if (name === "a page that names its account") { expect(sent).toEqual([]); expect(result.current.access).toBeNull(); return; }
    expect(seen.filter((value) => value.includes("for-one"))).toEqual([]); expect(new Set(sent)).toEqual(new Set(["two-1"])); expect(result.current.access.reason).toBe("for-two-1");
  });
});

describe("provider verification deadline", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("rechecks a late answer within a minute and bounds repeats if the clock stays ahead", async () => {
    const deadline = new Date(Date.now() - 1).toISOString();
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true, status: 200, json: async () => ({ data: { access: { eligible: true, expiresAt: null, nextVerificationAt: deadline } } }),
    })));
    const { result } = renderHook(() => useProviderSyncAccess(), { wrapper });
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(2 * 3_600_000); });
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(result.current).toMatchObject({ status: "error", access: null });
    await focus();
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("preserves the Draft Pro schedule for an elapsed verification time", async () => {
    const deadline = new Date(Date.now() - 1).toISOString();
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true, status: 200, json: async () => ({ data: { access: { eligible: true, expiresAt: null, nextVerificationAt: deadline } } }),
    })));
    renderHook(() => useDraftProAccess(), { wrapper });
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
