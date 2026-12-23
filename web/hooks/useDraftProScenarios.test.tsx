import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scenarioFingerprint } from "lib/draft-pro/scenarios";
const auth = vi.hoisted(() => ({ listeners: [] as Array<(event: string, session: any) => void>, getSession: vi.fn(async () => ({ data: { session: { access_token: "token", user: { id: "one" } } } })) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: auth.getSession, onAuthStateChange: (listener: any) => { auth.listeners.push(listener); return { data: { subscription: { unsubscribe: vi.fn() } } }; } } } }));
import { useDraftProScenarios } from "./useDraftProScenarios";
const source = { projection: { id: "p", version: "v1", origin: "server" as const }, schedule: { season: "20262027", startWeek: 1, endWeek: 1, lineupMode: "daily" as const, rosterSlots: { C: 1 } } };
const player = { id: "a", name: "A", role: "skater" as const, eligiblePositions: ["C"], teamAbbreviation: "AAA", projectionSeason: "20262027", globalVorp: 1, rankValue: 1, projectedPoints: 10 };
const input = { roster: [], candidateA: player, candidateB: { ...player, id: "b" }, leagueType: "points" as const, source };
const result = { fingerprint: "server", baseline: { rawVorp: 0, projectedPoints: 0, categories: {} }, schedule: { state: "ready", freshness: null, window: null, diagnostics: [] }, candidates: [] };
beforeEach(() => { auth.getSession.mockImplementation(async () => ({ data: { session: { access_token: "token", user: { id: "one" } } } })); });
afterEach(() => { cleanup(); auth.listeners.length = 0; vi.unstubAllGlobals(); });
describe("useDraftProScenarios", () => {
  it("resets after an obsolete roster response and successfully generates the new context", async () => { const pending: Array<{ signal: AbortSignal; resolve(value: any): void }> = []; vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((resolve) => pending.push({ signal: init.signal, resolve })))); const { result: hook, rerender } = renderHook(({ context }) => useDraftProScenarios(context, true), { initialProps: { context: scenarioFingerprint(input) } }); await act(async () => {}); act(() => { void hook.current.generate(input); }); await act(async () => {}); const changed = { ...input, candidateB: { ...input.candidateB, globalVorp: 99 } }; rerender({ context: scenarioFingerprint(changed) }); expect(pending.at(-1)?.signal.aborted).toBe(true); expect(hook.current.status).toBe("idle"); act(() => { void hook.current.generate(changed); }); await act(async () => {}); pending.at(-1)?.resolve({ ok: true, json: async () => ({ data: result }) }); await act(async () => {}); expect(hook.current.result?.fingerprint).toBe("server"); });
  it("retries the exact failed save operation", async () => { let attempts = 0; vi.stubGlobal("fetch", vi.fn(async (url, init) => { if (String(url).endsWith("/scenarios") && init?.method === "POST" && ++attempts === 1) return { ok: false, json: async () => ({ error: { message: "Save failed" } }) }; return { ok: true, json: async () => ({ data: init?.method === "POST" ? { id: "saved", name: "Choice", updated_at: "2026-09-07T00:00:00Z", source_fingerprint: "server", result } : [] }) }; })); const { result: hook } = renderHook(() => useDraftProScenarios(scenarioFingerprint(input), true)); await act(async () => {}); await act(async () => { await hook.current.save("Choice", input); }); expect(hook.current.error).toBe("Save failed"); await act(async () => { await hook.current.retry(); }); expect(attempts).toBe(2); expect(hook.current.openedId).toBe("saved"); });
  it("clears and locks payload state on eligibility loss or account change", async () => { vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) })); const { result: hook, rerender } = renderHook(({ eligible }) => useDraftProScenarios(scenarioFingerprint(input), eligible), { initialProps: { eligible: true } }); await act(async () => {}); rerender({ eligible: false }); expect(hook.current.result).toBeNull(); await act(async () => { auth.listeners[0]?.("SIGNED_IN", { user: { id: "two" }, access_token: "two-token" }); }); expect(hook.current.saved).toEqual([]); });
  it("ignores a late initial session after an account change", async () => { let resolveInitial!: (value: any) => void; auth.getSession.mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; })).mockResolvedValue({ data: { session: { access_token: "two-token", user: { id: "two" } } } }); const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) }); vi.stubGlobal("fetch", fetchMock); renderHook(() => useDraftProScenarios(scenarioFingerprint(input), true)); await act(async () => { auth.listeners[0]?.("SIGNED_IN", { user: { id: "two" }, access_token: "two-token" }); }); resolveInitial({ data: { session: { access_token: "old-token", user: { id: "one" } } } }); await act(async () => {}); expect(fetchMock).toHaveBeenCalledTimes(1); expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer two-token"); });
  it("keeps names-list loading independent from draft context changes", async () => { let resolveList!: (value: any) => void; vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { resolveList = resolve; }))); const { result: hook, rerender } = renderHook(({ context }) => useDraftProScenarios(context, true), { initialProps: { context: scenarioFingerprint(input) } }); await act(async () => {}); const changed = { ...input, candidateB: { ...input.candidateB, globalVorp: 7 } }; rerender({ context: scenarioFingerprint(changed) }); resolveList({ ok: true, json: async () => ({ data: [{ id: "saved", name: "Saved", updated_at: "2026-09-07T00:00:00Z" }] }) }); await act(async () => {}); expect(hook.current.saved[0]?.name).toBe("Saved"); expect(hook.current.listLoading).toBe(false); });
  it("clears a retry bound to obsolete inputs", async () => { const fetchMock = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: { message: "Failed" } }) }); vi.stubGlobal("fetch", fetchMock); const { result: hook, rerender } = renderHook(({ context }) => useDraftProScenarios(context, true), { initialProps: { context: scenarioFingerprint(input) } }); await act(async () => {}); await act(async () => { await hook.current.generate(input); }); const calls = fetchMock.mock.calls.length; rerender({ context: scenarioFingerprint({ ...input, candidateB: { ...input.candidateB, globalVorp: 8 } }) }); await act(async () => { await hook.current.retry(); }); expect(fetchMock).toHaveBeenCalledTimes(calls); expect(hook.current.status).toBe("idle"); });
  it("retries a failed names list without replacing a concurrent action retry", async () => { let listAttempts = 0; let saveAttempts = 0; vi.stubGlobal("fetch", vi.fn(async (url, init) => { if (!init?.method) { listAttempts += 1; return listAttempts === 1 ? { ok: false, json: async () => ({ error: { message: "List failed" } }) } : { ok: true, json: async () => ({ data: [{ id: "owned", name: "Owned", updated_at: "2026-09-07T00:00:00Z" }] }) }; } saveAttempts += 1; return saveAttempts === 1 ? { ok: false, json: async () => ({ error: { message: "Save failed" } }) } : { ok: true, json: async () => ({ data: { id: "saved", name: "Choice", updated_at: "2026-09-07T00:00:00Z", source_fingerprint: "server", result } }) }; })); const { result: hook } = renderHook(() => useDraftProScenarios(scenarioFingerprint(input), true)); await act(async () => {}); expect(hook.current.listError).toBe("List failed"); await act(async () => { await hook.current.save("Choice", input); }); expect(hook.current.error).toBe("Save failed"); await act(async () => { await hook.current.list(); }); expect(hook.current.saved[0]?.name).toBe("Owned"); await act(async () => { await hook.current.retry(); }); expect(saveAttempts).toBe(2); expect(hook.current.openedId).toBe("saved"); });
});

// The stored session can change in another tab. Every request stays with the account this tab was opened for.
describe("useDraftProScenarios with a changing session", () => {
  const person = (id: string, version = 1) => ({ access_token: `${id}-${version}`, user: { id } });
  let stored: ReturnType<typeof person> | null; let sent: Array<{ what: string; as: string }>;
  const hear = (event: string) => act(async () => { auth.listeners[0](event, stored); });
  const openHook = async () => { const view = renderHook(() => useDraftProScenarios(scenarioFingerprint(input), true)); await act(async () => {}); return view; };
  beforeEach(() => {
    stored = person("ann"); sent = []; auth.getSession.mockImplementation((async () => ({ data: { session: stored } })) as any);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ what: `${init?.method ?? "GET"} ${url.replace("/api/v1/account/draft-pro/", "")}`, as: String(new Headers(init?.headers).get("Authorization")).replace("Bearer ", "") });
      return { ok: true, json: async () => ({ data: init?.method ? { id: "s", name: "Name", updated_at: "now", source_fingerprint: "server", result } : url.endsWith("/s") ? { id: "s", source_fingerprint: "server", input, result } : [] }) };
    }));
  });
  it.each<[string, (hook: any) => Promise<unknown>]>([
    ["an analysis", (hook) => hook.generate(input)],
    ["a save", (hook) => hook.save("Name", input)],
    ["opening a saved one", (hook) => hook.open("s")],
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
    await act(async () => { await result.current.save("Name", input); }); stored = person("ann");
    await act(async () => { await result.current.retry(); });
    expect(sent.map((call) => call.as)).toEqual(["ann-1"]); expect(result.current).toMatchObject({ status: "idle", error: null });
  });
  it("there and back, heard by this tab: refused work is not sent later", async () => {
    const { result } = await openHook(); stored = person("bob"); await act(async () => { await result.current.save("Name", input); });
    await hear("SIGNED_IN"); stored = person("ann"); await hear("SIGNED_IN"); sent = [];
    await act(async () => { await result.current.retry(); }); expect(sent).toEqual([]);
  });
  it("keeps working through a renewed session for the same account", async () => {
    const { result } = await openHook(); sent = []; stored = person("ann", 2); await hear("TOKEN_REFRESHED");
    await act(async () => { await result.current.save("Name", input); });
    expect(sent.map((call) => call.as)).toEqual(["ann-2"]); expect(result.current).toMatchObject({ status: "idle", error: null });
  });
  it("sends the session it checked", async () => {
    const { result } = await openHook(); sent = []; auth.getSession.mockImplementation((async () => { const now = stored; stored = person("bob"); return { data: { session: now } }; }) as any);
    await act(async () => { await result.current.save("Name", input); }); expect(sent.map((call) => call.as)).toEqual(["ann-1"]);
  });
  it("keeps the first account it read", async () => {
    let answerFirst!: (value: any) => void; auth.getSession.mockImplementationOnce((() => new Promise((resolve) => { answerFirst = resolve; })) as any);
    const { result } = await openHook(); await act(async () => { await result.current.save("Name", input); }); stored = person("bob");
    await act(async () => { answerFirst({ data: { session: stored } }); }); sent = [];
    await act(async () => { await result.current.save("Name", input); }); expect(sent).toEqual([]);
  });
  it("after a sign-out this tab heard, waits to hear of the next sign-in", async () => {
    const { result } = await openHook(); stored = null; await hear("SIGNED_OUT"); stored = person("bob"); sent = [];
    await act(async () => { await result.current.save("Name", input); }); expect(sent).toEqual([]); expect(result.current.error).toBe("Sign in to use saved scenarios.");
    await hear("SIGNED_IN"); await act(async () => { await result.current.save("Name", input); }); expect([...new Set(sent.map((call) => call.as))]).toEqual(["bob-1"]);
  });
  it("a first read that finds nobody does not lock later work out", async () => {
    stored = null; const { result } = await openHook(); stored = person("ann");
    await act(async () => { await result.current.save("Name", input); }); expect(sent.map((call) => call.as)).toEqual(["ann-1"]); expect(result.current.error).toBeNull();
  });

  describe("opened with the page's account", () => {
    const openFor = async (account: string | null) => { const view = renderHook(() => (useDraftProScenarios as (...args: any[]) => ReturnType<typeof useDraftProScenarios>)(scenarioFingerprint(input), true, account)); await act(async () => {}); return view; };
    const refused = async (hook: ReturnType<typeof useDraftProScenarios>) => { sent = []; await act(async () => { await hook.save("Name", input); }); expect(sent).toEqual([]); };
    it("when the session changed just before", async () => { stored = person("bob"); const { result } = await openFor("ann"); expect(sent).toEqual([]); await refused(result.current); expect(result.current.error).toContain("different account"); });
    it("when the session changes before its first event", async () => { const { result } = await openFor("ann"); stored = person("bob"); await hear("INITIAL_SESSION"); await refused(result.current); expect(result.current.error).toContain("different account"); });
    it("when the first read finds nobody", async () => { stored = null; const { result } = await openFor("ann"); stored = person("bob"); await refused(result.current); });
    it("still follows a change this tab hears", async () => { const { result } = await openFor("ann"); stored = person("bob"); await hear("SIGNED_IN"); sent = []; await act(async () => { await result.current.save("Name", input); }); expect(sent.map((call) => call.as)).toEqual(["bob-1"]); });
    it("loads a list that failed once the same account signs in again, and one that did not fail only once", async () => {
      stored = null; const { result } = await openFor("ann"); expect([sent, result.current.listError]).toEqual([[], expect.stringContaining("session expired")]);
      stored = person("ann", 2); await hear("SIGNED_IN"); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
      expect(sent.map((call) => call.as)).toEqual(["ann-2"]); expect(result.current.listError).toBeNull();
      sent = []; await hear("SIGNED_IN"); await hear("TOKEN_REFRESHED"); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); expect(sent).toEqual([]);
    });
    it("without a page account, takes the first one found", async () => { const { result } = await openFor(null); sent = []; await act(async () => { await result.current.save("Name", input); }); expect(sent.map((call) => call.as)).toEqual(["ann-1"]); });
  });
});
