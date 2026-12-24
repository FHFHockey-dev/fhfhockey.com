import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, isLoading: false }) }));
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: { session: null } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { contextStorageKey, defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

// A finished week (P10 case E6): on Tuesday, Dec 22 the manager steps back to Dec 14 to 20.
const TUESDAY = "2026-12-22T17:00:00Z";
const players = [["1", "Kept Center", "NJD"], ["2", "Other Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const games = players.flatMap(player => [16, 23].map(day => ({ id: `${player.teamAbbreviation}${day}`, date: `2026-12-${day}`, startsAt: `2026-12-${day + 1}T00:00:00Z`, teamAbbreviation: player.teamAbbreviation, opponent: "NYR", home: true, status: day === 16 ? "final" as const : "scheduled" as const, scheduleRevision: "s" })));
const matchupWeeks = [["2026-12-14", "2026-12-20"], ["2026-12-21", "2026-12-27"], ["2026-12-28", "2027-01-03"]].map(([startDate, endDate], index) => ({ gameKey: "nhl", week: 11 + index, startDate, endDate }));
const plan = (startDate: string, endDate: string, goals: number): PlanningWorkspace => {
  const saved = defaultWorkspace(new Date(`${startDate}T15:00:00Z`));
  saved.context = { ...saved.context, leagueId: "league", teamId: "team", startDate, endDate, timeZone: "America/New_York" };
  saved.roster = players.map(player => ({ playerId: player.id, position: "active" })); saved.manualPlayers = players;
  saved.rules = { ...saved.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [] };
  saved.realized = { GOALS: goals };
  return saved;
};
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 150)); });
async function open(instant = TUESDAY) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(instant)); vi.stubGlobal("Worker", undefined);
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return { ok: true, json: async () => ({ data: { eligible: false, capabilities: [] } }) } as Response;
    if (!url.includes("/data?")) return { ok: true, json: async () => ({ data: null }) } as Response;
    const at = new Date().toISOString(), query = new URL(url, "http://localhost").searchParams;
    return { ok: true, json: async () => ({ success: true, data: { players, games: games.filter(game => game.date >= query.get("startDate")! && game.date <= query.get("endDate")!), matchupWeeks, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: at, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } },
      read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at } }) } as Response;
  }));
  render(<RosterScheduleOptimizer />); await settle();
  fireEvent.click(screen.getByRole("button", { name: /^Planner setup/ })); // holds the week controls, folded on desktop (TJ #522)
}
const last = plan("2026-12-14", "2026-12-20", 9), now = plan("2026-12-21", "2026-12-27", 2);
const slot = (saved: PlanningWorkspace) => localStorage.getItem(contextStorageKey(saved.context, null));
const stepBack = async () => { fireEvent.click(screen.getByRole("button", { name: "Previous matchup week" })); await settle(); };
const ticks = () => screen.getAllByRole("checkbox", { name: /drop/i }) as HTMLInputElement[];
const off = (control: HTMLElement) => control.matches(":disabled") || Boolean(control.closest("[inert]"));
// The page keeps its week in the address, so each test starts from a clean one.
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a finished week is read-only (TJ #497)", () => {
  it("says so, turns off every control that changes the plan, and stores nothing over the old week", async () => {
    writeWorkspace(localStorage, last, [], null); writeWorkspace(localStorage, now, [], null);
    await open(); await stepBack(); const before = slot(last);
    expect(before).not.toBeNull(); expect(JSON.parse(before!).realized).toEqual({ GOALS: 9 });
    expect(document.getElementById("rso-week-over")!.textContent).toMatch(/This week is over.*can't be changed/);
    const roster = screen.getByRole("region", { name: "Roster and setup" });
    for (const box of ticks()) { expect(off(box)).toBe(true); fireEvent.click(box); }
    for (const control of within(roster).queryAllByRole("combobox")) expect(off(control), control.getAttribute("aria-label") ?? control.id).toBe(true);
    expect(off(screen.getByRole("button", { name: /^Undo/ }))).toBe(true);
    await settle(); expect(slot(last)).toBe(before);
  });
  it("still steps between weeks, and Current week returns to a plan that can be changed", async () => {
    writeWorkspace(localStorage, last, [], null); writeWorkspace(localStorage, now, [], null);
    await open(); await stepBack();
    const next = screen.getByRole("button", { name: "Next matchup week" }); expect(off(next)).toBe(false);
    fireEvent.click(next); await settle(); expect(off(ticks()[0])).toBe(false);
    await stepBack(); fireEvent.click(screen.getByRole("button", { name: "Current week" })); await settle();
    const box = ticks()[0], was = box.checked; fireEvent.click(box); await settle();
    expect(ticks()[0].checked).toBe(!was); expect(JSON.parse(slot(now)!).realized).toEqual({ GOALS: 2 });
  });
  it("still opens on the current week when the last plan stored is a finished one", async () => {
    writeWorkspace(localStorage, now, [], null); writeWorkspace(localStorage, last, [], null);
    await open(); expect(off(ticks()[0])).toBe(false); expect(document.getElementById("rso-week-over")).toBeNull();
  });
  it("locks a page left open when its week ends at 3:00 a.m., and keeps what it held", async () => {
    writeWorkspace(localStorage, last, [], null);
    await open("2026-12-21T07:59:00Z"); expect(off(ticks()[0])).toBe(false); fireEvent.click(ticks()[0]); await settle(); const before = slot(last);
    vi.setSystemTime(new Date("2026-12-21T08:00:01Z")); fireEvent(document, new Event("visibilitychange")); expect(off(ticks()[0])).toBe(true); await settle();
    const box = ticks()[0], was = box.checked; fireEvent.click(box); await settle();
    expect(ticks()[0].checked).toBe(was); expect(slot(last)).toBe(before);
  });
  it("answers the first press of Current week on a page left open past its week", async () => {
    writeWorkspace(localStorage, last, [], null); await open("2026-12-20T17:00:00Z"); vi.setSystemTime(new Date(TUESDAY));
    fireEvent.click(screen.getByRole("button", { name: "Current week" })); await settle();
    expect(JSON.parse(slot(now)!).context).toMatchObject({ startDate: "2026-12-21", endDate: "2026-12-27" }); expect(off(ticks()[0])).toBe(false); expect(JSON.parse(slot(last)!).realized).toEqual({ GOALS: 9 });
  });
});

describe("correcting a finished week by hand in a manual league (TJ #508)", () => {
  const total = () => screen.getByLabelText("Your totals so far GOALS total") as HTMLInputElement;
  const openLastWeek = async () => { writeWorkspace(localStorage, last, [], null); writeWorkspace(localStorage, now, [], null); await open(); await stepBack(); };
  it("saves a late score, says it was corrected by hand, and changes nothing else in that week's plan", async () => {
    await openLastWeek(); expect(screen.queryByText(/corrected by hand/)).toBeNull(); expect(off(total())).toBe(false);
    fireEvent.change(total(), { target: { value: "11" } }); await settle();
    const kept = JSON.parse(slot(last)!) as PlanningWorkspace; expect(kept.realized).toEqual({ GOALS: 11 });
    for (const part of ["roster", "manualPlayers", "rules", "intent", "lockedAssignments", "unresolvedNames"] as const) expect(kept[part], part).toEqual(JSON.parse(JSON.stringify(last))[part]);
    expect(screen.getByText(/Score corrected by hand on Tue, Dec 22/)).toBeTruthy();
    for (const box of ticks()) { expect(off(box)).toBe(true); fireEvent.click(box); }
    await settle(); expect((JSON.parse(slot(last)!) as PlanningWorkspace).intent).toEqual(JSON.parse(JSON.stringify(last)).intent);
    // It is still there after leaving and coming back, and the current week knows nothing of it.
    fireEvent.click(screen.getByRole("button", { name: "Current week" })); await settle(); expect(screen.queryByText(/corrected by hand/)).toBeNull(); expect(JSON.parse(slot(now)!).realized).toEqual({ GOALS: 2 });
    await stepBack(); expect(total().value).toBe("11"); expect(screen.getByText(/Score corrected by hand on Tue, Dec 22/)).toBeTruthy();
  });
  it("leaves the current week's edits as they were, without the mark", async () => {
    writeWorkspace(localStorage, now, [], null); await open(); fireEvent.change(total(), { target: { value: "3" } }); fireEvent.click(ticks()[0]); await settle();
    const kept = JSON.parse(slot(now)!) as PlanningWorkspace; expect(kept.realized).toEqual({ GOALS: 3 }); expect(kept.intent.protectedPlayerIds.length).toBeGreaterThan(0); expect(JSON.stringify(kept)).not.toContain("rso-week-corrected");
  });
});
