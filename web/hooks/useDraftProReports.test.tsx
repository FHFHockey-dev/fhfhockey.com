import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ listeners: [] as any[], getSession: vi.fn(async () => ({ data: { session: { access_token: "token", user: { id: "one" } } } })) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: auth.getSession, onAuthStateChange: (listener: any) => { auth.listeners.push(listener); return { data: { subscription: { unsubscribe: vi.fn() } } }; } } } }));
import { useDraftProReports } from "./useDraftProReports";
import { scenarioFingerprint } from "lib/draft-pro/scenarios";
const input: any = { roster: [], leagueType: "points", season: "20262027", source: { projection: { id: "p", version: "v1", origin: "server" }, schedule: { season: "20262027", startWeek: 1, endWeek: 1, lineupMode: "daily", rosterSlots: {} } }, scoring: {} };
const report: any = { schemaVersion: 1, reportType: "draft_summary", sourceFingerprint: "f", createdAt: "2026-09-07T00:00:00Z", season: "20262027", roster: { count: 0, players: [] }, totals: { rawVorp: 0, projectedPoints: 0, categories: {} }, strengths: [], weaknesses: [], schedule: { state: "ready", conflicts: [], diagnostics: [] }, analyticalInput: input, provenance: { projectionId: "p", projectionVersion: "v1", projectionOrigin: "server", season: "20262027", scoring: {}, sourceWeights: {}, freshness: { oldestFetchedAt: null, latestFetchedAt: null } } };
beforeEach(() => { auth.getSession.mockImplementation(async () => ({ data: { session: { access_token: "token", user: { id: "one" } } } })); });
afterEach(() => { cleanup(); auth.listeners.length = 0; vi.unstubAllGlobals(); });
describe("useDraftProReports", () => {
  it("uses the API row payload and retains its new summary", async () => { vi.stubGlobal("fetch", vi.fn(async (_url, init) => ({ ok: true, json: async () => ({ data: init?.method ? { id: "r", report_type: "draft_summary", source_fingerprint: "f", created_at: "2026-09-07T00:00:00Z", payload: report } : [] }) }))); const { result } = renderHook(() => useDraftProReports(true, scenarioFingerprint(input))); await act(async () => {}); await act(async () => { await result.current.generate(input, "draft_summary", { snapshot: { settings: {}, picks: [], keepers: [], team: {}, sourceWeights: {} } }); }); expect(result.current.report?.sourceFingerprint).toBe("f"); expect(result.current.saved[0]?.id).toBe("r"); });
  it("clears premium payload when eligibility is revoked", async () => { vi.stubGlobal("fetch", vi.fn(async (_url, init) => ({ ok: true, json: async () => ({ data: init?.method ? { id: "r", report_type: "draft_summary", source_fingerprint: "f", created_at: "2026-09-07T00:00:00Z", payload: report } : [] }) }))); const { result, rerender } = renderHook(({ eligible }) => useDraftProReports(eligible, scenarioFingerprint(input)), { initialProps: { eligible: true } }); await act(async () => {}); await act(async () => { await result.current.generate(input, "draft_summary", { snapshot: {} }); }); expect(result.current.report).not.toBeNull(); rerender({ eligible: false }); expect(result.current.report).toBeNull(); });
  it("loads retained names while initially inactive", async () => { vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: [{ id: "r", report_type: "draft_summary", source_fingerprint: "f", created_at: "2026-09-07T00:00:00Z" }] }) }))); const { result } = renderHook(() => useDraftProReports(false, null)); await act(async () => {}); expect(result.current.saved[0]?.id).toBe("r"); });
  it("retries the exact failed open", async () => { let opens = 0; vi.stubGlobal("fetch", vi.fn(async (url) => { if (String(url).includes("/reports/r")) { opens += 1; return opens === 1 ? { ok: false, json: async () => ({ error: { message: "Open failed" } }) } : { ok: true, json: async () => ({ data: { payload: report } }) }; } return { ok: true, json: async () => ({ data: [] }) }; })); const { result } = renderHook(() => useDraftProReports(true, scenarioFingerprint(input))); await act(async () => {}); await act(async () => { await result.current.open("r"); }); expect(result.current.error).toBe("Open failed"); await act(async () => { await result.current.retry(); }); expect(opens).toBe(2); expect(result.current.report?.sourceFingerprint).toBe("f"); });
  it("rejects a late response after the report context changes", async () => { let resolveAction!: (value: any) => void; vi.stubGlobal("fetch", vi.fn((url, init) => init?.method ? new Promise((resolve) => { resolveAction = resolve; }) : Promise.resolve({ ok: true, json: async () => ({ data: [] }) }))); const { result, rerender } = renderHook(({ context }) => useDraftProReports(true, context), { initialProps: { context: scenarioFingerprint(input) } }); await act(async () => {}); act(() => { void result.current.generate(input, "draft_summary", { snapshot: {} }); }); await act(async () => {}); rerender({ context: "changed" }); resolveAction({ ok: true, json: async () => ({ data: { id: "r", report_type: "draft_summary", source_fingerprint: "f", created_at: "2026-09-07", payload: report } }) }); await act(async () => {}); expect(result.current.report).toBeNull(); expect(result.current.status).toBe("idle"); });
});

// The stored session can change in another tab. Every request stays with the account this tab was opened for.
describe("useDraftProReports with a changing session", () => {
  const person = (id: string, version = 1) => ({ access_token: `${id}-${version}`, user: { id } });
  let stored: ReturnType<typeof person> | null; let sent: Array<{ what: string; as: string }>;
  const hear = (event: string) => act(async () => { auth.listeners[0](event, stored); });
  const openHook = async () => { const view = renderHook(() => useDraftProReports(true, scenarioFingerprint(input))); await act(async () => {}); return view; };
  beforeEach(() => {
    stored = person("ann"); sent = []; auth.getSession.mockImplementation((async () => ({ data: { session: stored } })) as any);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ what: `${init?.method ?? "GET"} ${url.replace("/api/v1/account/draft-pro/", "")}`, as: String(new Headers(init?.headers).get("Authorization")).replace("Bearer ", "") });
      return { ok: true, json: async () => ({ data: init?.method ? { id: "r", report_type: "draft_summary", source_fingerprint: "f", created_at: "now", payload: report } : url.endsWith("/r") ? { payload: report } : [] }) };
    }));
  });
  it.each<[string, (hook: any) => Promise<unknown>]>([
    ["a new report", (hook) => hook.generate(input, "draft_summary", { snapshot: {} })],
    ["opening a saved one", (hook) => hook.open("r")],
  ])("sends nothing for %s, and says why", async (_label, action) => {
    const { result } = await openHook(); sent = []; stored = person("bob");
    await act(async () => { expect(await action(result.current)).toBeNull(); });
    expect(sent).toEqual([]);
    expect(result.current).toMatchObject({ status: "error", error: expect.stringContaining("different account") });
  });
  it("reads the list only for the tab's account", async () => {
    auth.getSession.mockImplementationOnce((async () => { const now = stored; stored = person("bob"); return { data: { session: now } }; }) as any);
    const { result } = await openHook();
    expect([sent, result.current.saved]).toEqual([[], []]); expect(result.current.listError).toContain("different account");
  });
  it("there and back: trying again sends the same work for the tab's account", async () => {
    const { result } = await openHook(); sent = []; stored = person("bob");
    await act(async () => { await result.current.generate(input, "draft_summary"); }); stored = person("ann");
    await act(async () => { await result.current.retry(); });
    expect(sent.map((call) => call.as)).toEqual(["ann-1"]); expect(result.current).toMatchObject({ status: "idle", error: null });
  });
  it("there and back, heard by this tab: refused work is not sent later", async () => {
    const { result } = await openHook(); stored = person("bob"); await act(async () => { await result.current.generate(input, "draft_summary"); });
    await hear("SIGNED_IN"); stored = person("ann"); await hear("SIGNED_IN"); sent = [];
    await act(async () => { await result.current.retry(); }); expect(sent).toEqual([]);
  });
  it("keeps working through a renewed session for the same account", async () => {
    const { result } = await openHook(); sent = []; stored = person("ann", 2); await hear("TOKEN_REFRESHED");
    await act(async () => { await result.current.generate(input, "draft_summary"); });
    expect(sent.map((call) => call.as)).toEqual(["ann-2"]); expect(result.current).toMatchObject({ status: "idle", error: null });
  });
  it("sends the session it checked", async () => {
    const { result } = await openHook(); sent = []; auth.getSession.mockImplementation((async () => { const now = stored; stored = person("bob"); return { data: { session: now } }; }) as any);
    await act(async () => { await result.current.generate(input, "draft_summary"); }); expect(sent.map((call) => call.as)).toEqual(["ann-1"]);
  });
  it("keeps the first account it read", async () => {
    let answerFirst!: (value: any) => void; auth.getSession.mockImplementationOnce((() => new Promise((resolve) => { answerFirst = resolve; })) as any);
    const { result } = await openHook(); await act(async () => { await result.current.generate(input, "draft_summary"); }); stored = person("bob");
    await act(async () => { answerFirst({ data: { session: stored } }); }); sent = [];
    await act(async () => { await result.current.generate(input, "draft_summary"); }); expect(sent).toEqual([]);
  });
  it("after a sign-out this tab heard, waits to hear of the next sign-in", async () => {
    const { result } = await openHook(); stored = null; await hear("SIGNED_OUT"); stored = person("bob"); sent = [];
    await act(async () => { await result.current.generate(input, "draft_summary"); }); expect(sent).toEqual([]); expect(result.current.error).toBe("Sign in to use reports.");
    await hear("SIGNED_IN"); await act(async () => { await result.current.generate(input, "draft_summary"); }); expect([...new Set(sent.map((call) => call.as))]).toEqual(["bob-1"]);
  });
  it("a first read that finds nobody does not lock later work out", async () => {
    stored = null; const { result } = await openHook(); stored = person("ann");
    await act(async () => { await result.current.generate(input, "draft_summary"); }); expect(sent.map((call) => call.as)).toEqual(["ann-1"]); expect(result.current.error).toBeNull();
  });

  describe("opened with the page's account", () => {
    const openFor = async (account: string | null) => { const view = renderHook(() => (useDraftProReports as (...args: any[]) => ReturnType<typeof useDraftProReports>)(true, scenarioFingerprint(input), account)); await act(async () => {}); return view; };
    const refused = async (hook: ReturnType<typeof useDraftProReports>) => { sent = []; await act(async () => { await hook.generate(input, "draft_summary"); }); expect(sent).toEqual([]); };
    it("when the session changed just before", async () => { stored = person("bob"); const { result } = await openFor("ann"); expect(sent).toEqual([]); await refused(result.current); expect(result.current.error).toContain("different account"); });
    it("when the session changes before its first event", async () => { const { result } = await openFor("ann"); stored = person("bob"); await hear("INITIAL_SESSION"); await refused(result.current); expect(result.current.error).toContain("different account"); });
    it("when the first read finds nobody", async () => { stored = null; const { result } = await openFor("ann"); stored = person("bob"); await refused(result.current); });
    it("still follows a change this tab hears", async () => { const { result } = await openFor("ann"); stored = person("bob"); await hear("SIGNED_IN"); sent = []; await act(async () => { await result.current.generate(input, "draft_summary"); }); expect(sent.map((call) => call.as)).toEqual(["bob-1"]); });
    it("loads a list that failed once the same account signs in again, and one that did not fail only once", async () => {
      stored = null; const { result } = await openFor("ann"); expect([sent, result.current.listError]).toEqual([[], expect.stringContaining("session expired")]);
      stored = person("ann", 2); await hear("SIGNED_IN"); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
      expect(sent.map((call) => call.as)).toEqual(["ann-2"]); expect(result.current.listError).toBeNull();
      sent = []; await hear("SIGNED_IN"); await hear("TOKEN_REFRESHED"); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); expect(sent).toEqual([]);
    });
    it("without a page account, takes the first one found", async () => { const { result } = await openFor(null); sent = []; await act(async () => { await result.current.generate(input, "draft_summary"); }); expect(sent.map((call) => call.as)).toEqual(["ann-1"]); });
  });
});
