import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: { id: "owner" } as { id: string } | null, isLoading: false }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: { session: { access_token: "token-owner", user: { id: "owner" } } } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { defaultWorkspace, readWorkspace, workspaceStorageKey, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

/** F-004 (TJ #611): a connected plan opens locked, because access is always checked after the page opens. When access arrives
 * later, last week's plan still has to move to this week. Dec 14 to 20 was last week; today is Wed, Dec 23. */
const players = [["1", "Kept Center", "NJD"], ["2", "Other Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const games = ["NJD", "LAK"].map(team => ({ id: `${team}23`, date: "2026-12-23", startsAt: "2026-12-24T00:00:00Z", teamAbbreviation: team, opponent: "NYR", home: true, status: "scheduled" as const, scheduleRevision: `s-${team}` }));
const matchupWeeks = [["2026-12-14", "2026-12-20", 11], ["2026-12-21", "2026-12-27", 12], ["2026-12-28", "2027-01-03", 13]].map(([startDate, endDate, week]) => ({ startDate, endDate, week, gameKey: "g" }));
const NOW = "2026-12-23T17:00:00Z", last = { startDate: "2026-12-14", endDate: "2026-12-20" }, current = { startDate: "2026-12-21", endDate: "2026-12-27" };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
/** Each access check waits until a test answers it. */
let answers: Array<(capabilities: string[] | "failed") => void>, reads: string[], loads: string[];
const answer = async (capabilities: string[] | "failed") => { for (const give of answers.splice(0)) await act(async () => give(capabilities)); await settle(); };
const arrives = () => answer(["rso_sync"]), again = async () => { act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle(); };
function save(provider: "yahoo" | "fantrax" | "manual", change: (saved: PlanningWorkspace) => void = () => undefined) {
  const saved = defaultWorkspace(new Date("2026-12-16T15:00:00Z"));
  saved.context = { ...saved.context, provider, leagueId: "league", teamId: "team", ...last, timeZone: "America/New_York" };
  saved.roster = players.map(player => ({ playerId: player.id, position: "active" })); saved.manualPlayers = players; saved.realized = { GOALS: 9 };
  saved.rules = { ...saved.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1 };
  change(saved); writeWorkspace(localStorage, saved, [], "owner"); return readWorkspace(localStorage, saved.context, "owner")!;
}
async function open() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return new Promise<Response>(resolve => answers.push(capabilities => resolve(capabilities === "failed" ? { ok: false, status: 503, json: async () => null } as Response
      : { ok: true, status: 200, json: async () => ({ data: { eligible: capabilities.length > 0, capabilities } }) } as Response)));
    if (url.endsWith("/provider")) { reads.push(String(init?.body)); return { ok: false, status: 503, json: async () => ({ success: false, error: "offline fixture" }) } as Response; }
    if (!url.includes("/data?")) return { ok: true, status: 200, json: async () => ({ data: null }) } as Response;
    loads.push(url); const at = new Date().toISOString();
    return { ok: true, status: 200, json: async () => ({ success: true, data: { players, games, matchupWeeks, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: at, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } },
      read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at } }) } as Response;
  }));
  render(<RosterScheduleOptimizer />); await settle();
}
const shown = () => ({ startDate: (screen.getAllByLabelText("From")[0] as HTMLInputElement).value, endDate: (screen.getAllByLabelText("Through")[0] as HTMLInputElement).value });
const everything = () => JSON.stringify(Object.entries(localStorage).filter(([key]) => key.includes("workspace")).sort());
beforeEach(() => { answers = []; reads = []; loads = []; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(NOW)); vi.stubGlobal("Worker", undefined); Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a connected plan saved for another week, when access arrives late: changed", () => {
  it.each(["yahoo", "fantrax"] as const)("moves a %s plan from last week to this week, without its score, and keeps the old one stored", async provider => {
    const saved = save(provider); await open(); expect(shown()).toEqual(last);
    await arrives(); expect(shown()).toEqual(current);
    expect(readWorkspace(localStorage, { ...saved.context, ...current }, "owner")).toMatchObject({ realized: {}, roster: saved.roster }); expect(readWorkspace(localStorage, saved.context, "owner")).toEqual(saved);
  });
  it("asks Yahoo for this week only, never for the week it is leaving", async () => {
    save("yahoo"); await open(); expect(reads).toEqual([]); await arrives(); expect(reads.length).toBeGreaterThan(0); expect(reads.filter(body => body.includes(last.startDate))).toEqual([]);
  });
  it("does it on a later check when the first one fails", async () => {
    save("yahoo"); await open(); await answer("failed"); expect(shown()).toEqual(last); await again(); await arrives(); expect(shown()).toEqual(current);
  });
  it("leaves a matchup behind that ended midweek (R06)", async () => {
    const saved = save("yahoo", item => { item.context.endDate = "2026-12-22"; item.rules.periods = [{ id: "matchup", start: "2026-12-14T08:00:00Z", end: "2026-12-23T08:00:00Z", remaining: 2, source: "manager" }]; });
    await open(); await arrives(); expect(shown()).toEqual(current); expect(readWorkspace(localStorage, { ...saved.context, ...current }, "owner")).toMatchObject({ realized: {}, rules: { periods: [] } }); expect(readWorkspace(localStorage, saved.context, "owner")).toEqual(saved);
  });
  it("opens the plan already stored for this week as it was left", async () => {
    const week = save("yahoo", item => { item.context = { ...item.context, ...current }; item.realized = { GOALS: 2 }; }); save("yahoo"); await open(); await arrives();
    expect(shown()).toEqual(current); expect(readWorkspace(localStorage, week.context, "owner")).toEqual(week);
  });
  it("goes to the week asked for in the address, not to this one", async () => {
    window.history.replaceState(null, "", "/?week=2026-12-28"); save("yahoo"); await open(); await arrives(); expect(shown()).toEqual({ startDate: "2026-12-28", endDate: "2027-01-03" });
  });
  it("does it once: a week picked afterwards stays when access drops and comes back", async () => {
    save("yahoo"); await open(); await arrives(); expect(shown()).toEqual(current);
    fireEvent.click(screen.getByRole("button", { name: "Previous matchup week" })); await settle(); expect(shown()).toEqual(last);
    await again(); await answer([]); await again(); await arrives(); expect(shown()).toEqual(last);
  });
});

describe("a connected plan saved for another week, when access arrives late: unchanged", () => {
  it("without access it stays read-only on its own dates, stores nothing, and still finishes loading", async () => {
    const saved = save("yahoo"), before = everything(); await open(); expect(loads.length).toBeGreaterThan(0); await answer([]); await again(); await answer("failed");
    fireEvent.change(screen.getAllByLabelText("Through")[0], { target: { value: "2026-12-27" } }); await settle(); expect(shown()).toEqual(last); expect(everything()).toBe(before); expect(readWorkspace(localStorage, undefined, "owner")).toEqual(saved); expect(reads).toEqual([]);
  });
  it("a plan the manager took over by hand while waiting is left alone", async () => {
    save("yahoo"); await open(); if (!screen.queryByRole("button", { name: /^Continue manually/ })) fireEvent.click(screen.getByRole("button", { name: /^\d+ more$/ })); fireEvent.click(screen.getAllByRole("button", { name: /^Continue manually/ })[0]); await settle(); const taken = shown(); await arrives(); expect(shown()).toEqual(taken);
  });
  it("a newer plan held for a choice still waits", async () => {
    const saved = save("yahoo"); localStorage.setItem(workspaceStorageKey("owner"), JSON.stringify({ ...saved, realized: { GOALS: 12 } })); await open(); await arrives();
    expect(screen.queryByRole("region", { name: "Newer plan" })).not.toBeNull(); expect(shown()).toEqual(last); expect(readWorkspace(localStorage, saved.context, "owner")).toEqual(saved);
  });
  it.each([["a two-week matchup that still runs", { startDate: "2026-12-14", endDate: "2026-12-27" }], ["this week", current]] as const)("%s stays on its own dates, with its moves", async (_label, dates) => {
    const saved = save("yahoo", item => { item.context = { ...item.context, ...dates }; item.intent = { ...item.intent, steps: [{ id: "thu", type: "add", playerId: "2", at: "2026-12-24T17:00:00.000Z", effectiveAt: "2026-12-24T17:00:00.000Z", conditional: true, dependsOn: [] }] }; });
    await open(); await arrives(); expect(shown()).toEqual(dates); expect(readWorkspace(localStorage, saved.context, "owner")!.intent.steps).toEqual(saved.intent.steps);
  });
  it("a manual plan moves at once, before any access answer", async () => { save("manual"); await open(); expect(shown()).toEqual(current); await arrives(); expect(shown()).toEqual(current); });
});
