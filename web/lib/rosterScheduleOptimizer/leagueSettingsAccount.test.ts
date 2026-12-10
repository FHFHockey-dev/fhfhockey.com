import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: null } }) } } }));

import { leagueConfirmationsFrom, leagueConfirmationsKey, readLeagueConfirmations, writeLeagueConfirmations, type LeagueConfirmations } from "./leagueConfirmations";
import { LEAGUE_SETTINGS_PATH, LeagueSettingsSync, useLeagueSettings } from "./leagueSettingsAccount";
import { defaultWorkspace } from "./workspace";
import type { PlanningWorkspace } from "./planningTypes";

const team = { provider: "yahoo" as const, seasonId: 20262027, leagueId: "league", teamId: "team" };
const key = leagueConfirmationsKey("user-1", team)!;
const session = async () => ({ accessToken: "fixture-token", userId: "user-1" });
const timingNote = "Add timing is inferred from Yahoo's weekly deadline (same-day); change it in League rules if your league differs.";
const accountRecord: LeagueConfirmations = { version: 1, confirmedRuleNotes: [timingNote], timeZone: "America/New_York", goalieCounts: "starts",
  setup: { goalieCoverage: "cover", goalieWindow: "late", goalieSplit: "mon_wed" } };

/** An in-memory account: one row per team, version compare-and-set like the route. */
function account(initial: { record: LeagueConfirmations; version: number } | null = null, options: { status?: number } = {}) {
  const server = { row: initial, gets: 0, puts: [] as Array<{ settings: LeagueConfirmations; expectedVersion: number | null }>, beforePut: null as null | (() => void) };
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    expect(String(url).startsWith(LEAGUE_SETTINGS_PATH)).toBe(true);
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer fixture-token");
    if (options.status) return new Response("{}", { status: options.status });
    if (!init?.method || init.method === "GET") {
      server.gets += 1;
      return Response.json({ data: server.row && { settings: server.row.record, version: server.row.version } });
    }
    const body = JSON.parse(String(init.body));
    expect(body.team).toEqual(team);
    if (server.beforePut) { const hook = server.beforePut; server.beforePut = null; hook(); }
    server.puts.push({ settings: body.settings, expectedVersion: body.expectedVersion });
    if ((server.row?.version ?? null) !== body.expectedVersion) return Response.json({ error: { code: "version_conflict" } }, { status: 409 });
    server.row = { record: body.settings, version: (body.expectedVersion ?? 0) + 1 };
    return Response.json({ data: { settings: server.row.record, version: server.row.version } });
  });
  return { server, fetchImpl: fetchImpl as unknown as typeof fetch };
}

describe("LeagueSettingsSync", () => {
  it("makes an existing account record authoritative over this browser's, reading each team once", async () => {
    const { server, fetchImpl } = account({ record: accountRecord, version: 3 });
    const sync = new LeagueSettingsSync({ session, fetchImpl });
    const browser = { version: 1 as const, confirmedRuleNotes: ["forgotten elsewhere"], timeZone: "America/Chicago" };
    await expect(sync.load(key, team, "user-1", browser)).resolves.toEqual({ record: accountRecord, fromAccount: true });
    // A later load (the team switched back to) reads nothing and never asks the page to overwrite its newer copy.
    await expect(sync.load(key, team, "user-1", browser)).resolves.toEqual({ record: accountRecord, fromAccount: false });
    expect(server.gets).toBe(1);
  });

  it("keeps an edit queued while a write is in flight and sends it next", async () => {
    const { server, fetchImpl } = account({ record: accountRecord, version: 3 });
    const sync = new LeagueSettingsSync({ session, fetchImpl, debounceMs: 10_000 });
    await sync.load(key, team, "user-1", null);
    server.beforePut = () => sync.save(key, base => ({ ...base!, goaliePenalty: "none" }));
    sync.save(key, base => ({ ...base!, acquisitionTiming: "next_day" }));
    await sync.flush(key);
    await sync.flushAll();
    expect(server.puts.map(put => put.expectedVersion)).toEqual([3, 4]);
    expect(server.row!.record).toMatchObject({ acquisitionTiming: "next_day", goaliePenalty: "none" });
  });

  it("treats a stalled read as unavailable, so the page keeps its browser record", async () => {
    const stalled = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const sync = new LeagueSettingsSync({ session, fetchImpl: stalled, readTimeoutMs: 20 });
    const browser = leagueConfirmationsFrom({ timeZone: "America/New_York" });
    await expect(sync.load(key, team, "user-1", browser)).resolves.toEqual({ record: browser, fromAccount: false });
    sync.save(key, base => base);
    await sync.flush(key);
    expect(stalled).toHaveBeenCalledTimes(1);
  });

  it("seeds a missing account record from this browser on the first change, and never creates an empty row", async () => {
    const browser = leagueConfirmationsFrom({ timeZone: "America/New_York" });
    const seeded = account();
    const sync = new LeagueSettingsSync({ session, fetchImpl: seeded.fetchImpl, debounceMs: 10_000 });
    await expect(sync.load(key, team, "user-1", browser)).resolves.toEqual({ record: browser, fromAccount: false });
    sync.save(key, base => base);
    await sync.flush(key);
    expect(seeded.server.puts).toEqual([{ settings: browser, expectedVersion: null }]);
    expect(seeded.server.row).toEqual({ record: browser, version: 1 });

    const empty = account();
    const emptySync = new LeagueSettingsSync({ session, fetchImpl: empty.fetchImpl });
    await emptySync.load(key, team, "user-1", null);
    emptySync.save(key, base => base ?? { version: 1, confirmedRuleNotes: [] });
    await emptySync.flush(key);
    expect(empty.server.puts).toEqual([]);
  });

  it("debounces changes into one compare-and-set write and skips an unchanged record", async () => {
    vi.useFakeTimers();
    try {
      const { server, fetchImpl } = account({ record: accountRecord, version: 3 });
      const sync = new LeagueSettingsSync({ session, fetchImpl, debounceMs: 1500 });
      await sync.load(key, team, "user-1", null);
      sync.save(key, base => ({ ...base!, acquisitionTiming: "same_day" }));
      sync.save(key, base => ({ ...base!, goaliePenalty: "none" }));
      await vi.advanceTimersByTimeAsync(1499);
      expect(server.puts).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      await sync.flushAll();
      expect(server.puts).toEqual([{ settings: { ...accountRecord, acquisitionTiming: "same_day", goaliePenalty: "none" }, expectedVersion: 3 }]);
      sync.save(key, base => base);
      await sync.flush(key);
      expect(server.puts).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("re-reads after another device saved first and applies the same edits to its record once more", async () => {
    const { server, fetchImpl } = account({ record: accountRecord, version: 3 });
    const sync = new LeagueSettingsSync({ session, fetchImpl, debounceMs: 10_000 });
    await sync.load(key, team, "user-1", null);
    // The other device forgot the zone ("Ask again") before this write lands.
    server.beforePut = () => { const { timeZone: _zone, ...rest } = accountRecord; server.row = { record: rest, version: 4 }; };
    sync.save(key, base => ({ ...base!, goaliePenalty: "none" }));
    await sync.flush(key);
    expect(server.puts.map(put => put.expectedVersion)).toEqual([3, 4]);
    expect(server.row!.record.timeZone).toBeUndefined();
    expect(server.row!.record.goaliePenalty).toBe("none");
  });

  it("stays browser-only when the account cannot be read, or the session belongs to someone else", async () => {
    const missing = account(null, { status: 503 });
    const sync = new LeagueSettingsSync({ session, fetchImpl: missing.fetchImpl });
    const browser = leagueConfirmationsFrom({ timeZone: "America/New_York" });
    await expect(sync.load(key, team, "user-1", browser)).resolves.toEqual({ record: browser, fromAccount: false });
    sync.save(key, base => ({ ...base!, goaliePenalty: "none" }));
    await sync.flush(key);
    expect(missing.fetchImpl).toHaveBeenCalledTimes(1);

    const other = account({ record: accountRecord, version: 1 });
    const otherSync = new LeagueSettingsSync({ session: async () => ({ accessToken: "fixture-token", userId: "user-2" }), fetchImpl: other.fetchImpl });
    await expect(otherSync.load(key, team, "user-1", browser)).resolves.toEqual({ record: browser, fromAccount: false });
    otherSync.save(key, base => base);
    await otherSync.flush(key);
    expect(other.fetchImpl).not.toHaveBeenCalled();
    // A key that was never loaded is never saved.
    otherSync.save("unknown", base => base);
    await otherSync.flush("unknown");
    expect(other.fetchImpl).not.toHaveBeenCalled();
  });
});

describe("useLeagueSettings", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  function render(workspace: PlanningWorkspace, sync: LeagueSettingsSync) {
    return renderHook(() => {
      const [current, setWorkspace] = useState(workspace);
      return { workspace: current, setWorkspace, league: useLeagueSettings({ principalId: "user-1", workspace: current, ready: true, setWorkspace, sync }) };
    });
  }
  const yahooWorkspace = (): PlanningWorkspace => ({ ...defaultWorkspace(new Date("2026-12-07T12:00:00Z")), context: { ...defaultWorkspace().context, ...team } });

  it("carries the account's answers and goalie setup into a new device's plan, without counting week values", async () => {
    window.localStorage.setItem(key, JSON.stringify({ version: 1, confirmedRuleNotes: ["stale browser note"] }));
    const { server, fetchImpl } = account({ record: accountRecord, version: 2 });
    const sync = new LeagueSettingsSync({ session, fetchImpl, debounceMs: 10_000 });
    const { result } = render(yahooWorkspace(), sync);
    await waitFor(() => expect(result.current.workspace.managerRuleOverrides?.timeZone).toBe("America/New_York"));
    await waitFor(() => expect(result.current.workspace.intent).toMatchObject(accountRecord.setup!));
    expect(result.current.workspace.managerRuleOverrides).toEqual({ confirmedRuleNotes: [timingNote], timeZone: "America/New_York", goalieMinimum: { counts: "starts" } });
    expect(result.current.league.carriedIds).toEqual([`note:${timingNote}`, "timeZone", "goalieCounts"]);
    expect(readLeagueConfirmations(window.localStorage, key)).toEqual(accountRecord);
    await act(() => sync.flushAll());
    // Opening the range pushed nothing new: the account already holds these answers and this setup.
    expect(server.puts).toEqual([]);
  });

  it("saves a setup change and an Ask again to the account, and opening a range never pushes its setup", async () => {
    const { server, fetchImpl } = account({ record: accountRecord, version: 2 });
    const sync = new LeagueSettingsSync({ session, fetchImpl, debounceMs: 10_000 });
    const edited = { ...yahooWorkspace(), intent: { ...yahooWorkspace().intent, revision: 3 } };
    const { result } = render(edited, sync);
    await waitFor(() => expect(result.current.league.carriedIds).toContain("timeZone"));
    await act(() => sync.flushAll());
    // An edited plan keeps its own (default) setup and does not write it over the league's choice.
    expect(result.current.workspace.intent.goalieCoverage).toBe("accept_risk");
    expect(server.puts).toEqual([]);

    act(() => result.current.setWorkspace(current => ({ ...current, intent: { ...current.intent, goalieCoverage: "cover", goalieWindow: "any", revision: 4 } })));
    act(() => {
      result.current.league.forget("timeZone");
      result.current.setWorkspace(current => { const { timeZone: _zone, ...overrides } = current.managerRuleOverrides ?? {}; return { ...current, managerRuleOverrides: overrides }; });
    });
    await act(() => sync.flushAll());
    expect(server.puts).toHaveLength(1);
    expect(server.row!.record).toEqual({ version: 1, confirmedRuleNotes: [timingNote], goalieCounts: "starts",
      setup: { goalieCoverage: "cover", goalieWindow: "any", goalieSplit: "mon_thu" } });
    expect(result.current.league.carriedIds).not.toContain("timeZone");
    expect(readLeagueConfirmations(window.localStorage, key)?.timeZone).toBeUndefined();
  });

  it("keeps an Ask again made here when the page reloads the team (ready toggles), in this browser, the range and the account", async () => {
    const { server, fetchImpl } = account({ record: accountRecord, version: 2 });
    const sync = new LeagueSettingsSync({ session, fetchImpl, debounceMs: 10_000 });
    const { result, rerender } = renderHook(({ ready }) => {
      const [current, setWorkspace] = useState(yahooWorkspace);
      return { workspace: current, setWorkspace, league: useLeagueSettings({ principalId: "user-1", workspace: current, ready, setWorkspace, sync }) };
    }, { initialProps: { ready: true } });
    await waitFor(() => expect(result.current.workspace.managerRuleOverrides?.timeZone).toBe("America/New_York"));
    act(() => {
      result.current.league.forget("timeZone");
      result.current.setWorkspace(current => { const { timeZone: _zone, ...overrides } = current.managerRuleOverrides ?? {}; return { ...current, managerRuleOverrides: overrides }; });
    });
    rerender({ ready: false });
    rerender({ ready: true });
    await act(() => sync.flushAll());
    expect(readLeagueConfirmations(window.localStorage, key)?.timeZone).toBeUndefined();
    expect(result.current.workspace.managerRuleOverrides?.timeZone).toBeUndefined();
    expect(server.row!.record.timeZone).toBeUndefined();
    expect(server.gets).toBe(1);
  });

  it("reads and saves nothing for a manual league or a signed-out visitor", async () => {
    const { fetchImpl } = account({ record: accountRecord, version: 2 });
    const sync = new LeagueSettingsSync({ session, fetchImpl });
    const manual = renderHook(() => useLeagueSettings({ principalId: "user-1", workspace: defaultWorkspace(), ready: true, setWorkspace: () => undefined, sync }));
    const signedOut = renderHook(() => useLeagueSettings({ principalId: null, workspace: yahooWorkspace(), ready: true, setWorkspace: () => undefined, sync }));
    expect(manual.result.current.leagueKey).toBeNull();
    expect(signedOut.result.current.leagueKey).toBeNull();
    writeLeagueConfirmations(window.localStorage, key, accountRecord);
    await act(() => sync.flushAll());
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
