import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: null as { id: string } | null, isLoading: false }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
// Every table read answers empty: a signed-in manager here has no saved account, league or preference.
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: { session: null } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { ANONYMOUS_WORKSPACE_KEY, defaultWorkspace, readWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

// A manual two-week matchup, Dec 14 to 27, saved while the page showed week one. "Former Center" was locked on Sunday and has left the roster.
const players = [["1", "Kept Center", "NJD"], ["2", "Other Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const games = ["NJD", "LAK"].map(team => ({ id: `${team}23`, date: "2026-12-23", startsAt: "2026-12-24T00:00:00Z", teamAbbreviation: team, opponent: "NYR", home: true, status: "scheduled" as const, scheduleRevision: `s-${team}` }));
const stored = () => JSON.parse(localStorage.getItem(ANONYMOUS_WORKSPACE_KEY)!) as PlanningWorkspace;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
function save(change: (saved: PlanningWorkspace) => void = () => undefined, principal: string | null = null) {
  const saved = defaultWorkspace(new Date("2026-12-16T15:00:00Z"));
  saved.context = { ...saved.context, leagueId: "league", teamId: "team", startDate: "2026-12-14", endDate: "2026-12-20", timeZone: "America/New_York" };
  saved.roster = players.map(player => ({ playerId: player.id, position: "active" })); saved.manualPlayers = players;
  saved.rules = { ...saved.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "matchup", start: "2026-12-14T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 2, source: "manager" }] };
  saved.realized = { GOALS: 9 }; saved.opponent = { roster: [], realized: { GOALS: 7 }, remaining: null };
  saved.lockedAssignments = [{ date: "2026-12-20", playerId: "former", slotId: "C#1", source: "manager" }];
  change(saved); writeWorkspace(localStorage, saved, [], principal); return saved;
}
function open(instant: string) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(instant)); vi.stubGlobal("Worker", undefined);
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return { ok: true, json: async () => ({ data: { eligible: false, capabilities: [] } }) } as Response;
    if (!url.includes("/data?")) return { ok: true, json: async () => ({ data: null }) } as Response;
    const at = new Date().toISOString();
    return { ok: true, json: async () => ({ success: true, data: { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: at, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } },
      read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at } }) } as Response;
  }));
  return render(<RosterScheduleOptimizer />);
}
const activeGames = () => screen.getAllByText("Active games")[0].closest("article")!.querySelector("strong")!.textContent;
afterEach(() => { cleanup(); auth.user = null; vi.restoreAllMocks(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a manual two-week matchup through the second Monday (TJ #333)", () => {
  it("keeps its score, opponent, add limit and Sunday's lock on the page at 3:00 a.m., and that lock no longer limits the plan", async () => {
    const saved = save();
    for (const instant of ["2026-12-21T07:59:59Z", "2026-12-21T08:00:00Z", "2026-12-23T17:00:00Z"]) {
      open(instant); await settle();
      expect(stored(), instant).toMatchObject({ context: { startDate: "2026-12-14", endDate: "2026-12-27", leagueId: "league", teamId: "team" }, realized: saved.realized, opponent: saved.opponent,
        lockedAssignments: saved.lockedAssignments, rules: { periods: [{ id: "matchup", remaining: 2 }] } });
      expect(screen.queryByText(/(were|was) cleared|stays? with that/)).toBeNull();
      if (instant !== "2026-12-21T07:59:59Z") await waitFor(() => expect(activeGames()).toMatch(/^1\b/));
      cleanup();
    }
  });
  it("clears them at 3:00 a.m. after the matchup's last day", async () => {
    save(); open("2026-12-28T07:59:59Z"); await settle();
    expect(stored().realized).toEqual({ GOALS: 9 }); cleanup();
    open("2026-12-28T08:00:00Z"); await settle();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-28", endDate: "2027-01-03" }, realized: {}, opponent: null, lockedAssignments: [] });
  });
});

describe("\"This matchup continues\", when RSO can't tell (TJ #340)", () => {
  const weekly = (saved: PlanningWorkspace) => { saved.rules.periods = [{ id: "week", start: "2026-12-14T08:00:00Z", end: "2026-12-21T08:00:00Z", remaining: 1, source: "manager" }]; saved.rules.goalieMinimum = { ...saved.rules.goalieMinimum, credited: 2 }; };
  const MONDAY = "2026-12-21T08:00:00Z", offer = () => screen.queryByRole("button", { name: "This matchup continues" }), press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const panel = () => screen.getByRole("group", { name: "Bring back last week's matchup?" });
  const start = async (instant = MONDAY) => { open(instant); await settle(); };
  const again = async (instant = MONDAY) => { cleanup(); await start(instant); };

  it("asks, lists exactly what comes back, and restores it only after the second step; the question survives a reload", async () => {
    const saved = save(weekly); await start("2026-12-21T07:59:59Z"); expect(offer()).toBeNull(); expect(stored().realized).toEqual({ GOALS: 9 });
    await again(); expect(stored()).toMatchObject({ context: { startDate: "2026-12-21" }, realized: {}, opponent: null }); expect(offer()).not.toBeNull();
    await again(); press("This matchup continues");
    expect(panel().textContent).toContain("Your totals so far: Goals 9"); expect(panel().textContent).toContain("Opponent: Goals 7"); expect(panel().textContent).toContain("Goalie starts credited: 2");
    expect(panel().textContent).toContain("1 lineup lock from last week, as history only"); expect(panel().textContent).toMatch(/Not brought back: last week's moves and waiver budget, and Adds left\. .*could be a weekly limit or one for the whole matchup/);
    expect(stored().realized).toEqual({}); press("Cancel"); expect(stored().realized).toEqual({});
    press("This matchup continues"); const confirm = screen.getByRole("button", { name: "Bring it back" }); fireEvent.click(confirm); fireEvent.click(confirm); await settle();
    const whole = { context: { startDate: "2026-12-14", endDate: "2026-12-27" }, realized: { GOALS: 9 }, opponent: saved.opponent, lockedAssignments: saved.lockedAssignments, rules: { periods: [], goalieMinimum: { credited: 2 } } };
    expect(stored()).toMatchObject(whole); expect(offer()).toBeNull();
    await again("2026-12-23T17:00:00Z"); expect(stored()).toMatchObject(whole); expect(offer()).toBeNull();
    await again("2026-12-28T08:00:00Z"); expect(stored()).toMatchObject({ realized: {}, opponent: null }); expect(offer()).toBeNull();
  });
  it("undoes it in one step, also after a reload, and asks again", async () => {
    save(weekly); await start(); press("This matchup continues"); press("Bring it back"); await settle();
    press("Undo"); await settle(); expect(stored()).toMatchObject({ context: { startDate: "2026-12-21", endDate: "2026-12-27" }, realized: {}, opponent: null }); expect(offer()).not.toBeNull();
    press("This matchup continues"); press("Bring it back"); await again(); press("Undo"); await settle(); expect(stored().realized).toEqual({}); expect(offer()).not.toBeNull();
  });
  it("makes the manager choose where this week already holds a value", async () => {
    save(weekly); await start(); cleanup(); writeWorkspace(localStorage, { ...stored(), realized: { GOALS: 1 } }); await again(); press("This matchup continues");
    const confirm = screen.getByRole("button", { name: "Bring it back" }) as HTMLButtonElement; expect(confirm.disabled).toBe(true);
    fireEvent.click(within(panel()).getByRole("radio", { name: "This week: Goals 1" })); expect(confirm.disabled).toBe(false); fireEvent.click(confirm); await settle();
    expect(stored()).toMatchObject({ realized: { GOALS: 1 }, opponent: { realized: { GOALS: 7 } } });
  });
  it("stays dismissed", async () => { save(weekly); await start(); press("No, it ended"); expect(offer()).toBeNull(); await again(); expect(offer()).toBeNull(); });
  it("clears nothing and says so when the week can't be stored", async () => {
    const saved = save(weekly); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); }); await start();
    expect(within(screen.getByRole("group", { name: "Status messages" })).getByText(/Your Dec 14–20 plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing/)).toBeTruthy();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-14" }, realized: saved.realized }); expect(offer()).toBeNull();
  });
  it("never offers one account's matchup to another, and offers none after a missed week", async () => {
    save(weekly, "owner"); auth.user = { id: "owner" }; await start(); expect(offer()).not.toBeNull();
    auth.user = { id: "someone-else" }; await again(); expect(offer()).toBeNull(); auth.user = null; await again(); expect(offer()).toBeNull();
    localStorage.clear(); save(weekly); await again("2026-12-29T17:00:00Z"); expect(offer()).toBeNull();
  });
});

describe("\"Current week\" on a page left open past the turn follows the same rules", () => {
  const weekly = (saved: PlanningWorkspace) => { saved.rules.periods = [{ id: "week", start: "2026-12-14T08:00:00Z", end: "2026-12-21T08:00:00Z", remaining: 1, source: "manager" }]; };
  const offer = () => screen.queryByRole("button", { name: "This matchup continues" });
  /** Open on Sunday evening, left open, and pressed after Monday 3:00 a.m. */
  const press = async (instant = "2026-12-21T17:00:00Z") => { vi.setSystemTime(new Date(instant)); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle();
    fireEvent.click(screen.getAllByText("Current week", { selector: "button" })[0]); await settle(); };
  const sunday = async (change = weekly) => { const saved = save(change); open("2026-12-21T01:00:00Z"); await settle(); return saved; };

  it("does not carry last week's score over; it asks, and brings it back only on the second step", async () => {
    await sunday(); expect(stored().realized).toEqual({ GOALS: 9 }); await press();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-21", endDate: "2026-12-27" }, realized: {}, opponent: null, lockedAssignments: [] });
    fireEvent.click(offer()!); fireEvent.click(screen.getByRole("button", { name: "Bring it back" })); await settle();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-14", endDate: "2026-12-27" }, realized: { GOALS: 9 } });
  });
  it("keeps a matchup it knows runs on whole, without asking", async () => {
    await sunday(() => undefined); await press();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-14", endDate: "2026-12-27" }, realized: { GOALS: 9 } }); expect(offer()).toBeNull();
  });
  it("stays on the week and says so when it can't be stored", async () => {
    await sunday(); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); }); await press();
    expect(within(screen.getByRole("group", { name: "Status messages" })).getByText(/Your Dec 14–20 plan couldn't be saved on this device/)).toBeTruthy(); expect(stored()).toMatchObject({ context: { startDate: "2026-12-14" }, realized: { GOALS: 9 } });
  });
  it("still returns from a week the manager browsed to with this week's own values", async () => {
    await sunday(); await press(); cleanup(); writeWorkspace(localStorage, { ...stored(), realized: { GOALS: 2 } }); open("2026-12-22T17:00:00Z"); await settle();
    fireEvent.change(screen.getAllByLabelText("Through")[0], { target: { value: "2027-01-03" } }); fireEvent.change(screen.getAllByLabelText("From")[0], { target: { value: "2026-12-28" } }); await settle();
    fireEvent.click(screen.getAllByText("Current week", { selector: "button" })[0]); await settle();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-21", endDate: "2026-12-27" }, realized: { GOALS: 2 } });
  });
});

describe("a matchup that ends midweek (R06)", () => {
  /** Dec 14 to 22, shown whole. */
  const midweek = (saved: PlanningWorkspace) => { saved.context.endDate = "2026-12-22"; saved.lockedAssignments = [{ date: "2026-12-22", playerId: "former", slotId: "C#1", source: "manager" }];
    saved.rules.periods = [{ id: "matchup", start: "2026-12-14T08:00:00Z", end: "2026-12-23T08:00:00Z", remaining: 2, source: "manager" }]; saved.rules.goalieMinimum = { ...saved.rules.goalieMinimum, required: 4, credited: 2 }; };
  const fresh = { context: { startDate: "2026-12-21", endDate: "2026-12-27" }, realized: {}, opponent: null, lockedAssignments: [], rules: { periods: [], goalieMinimum: { required: 4, credited: null } } };
  const own = (saved: PlanningWorkspace) => readWorkspace(localStorage, saved.context), full = () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  const later = async (instant: string) => { vi.setSystemTime(new Date(instant)); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle(); };
  const current = async () => { fireEvent.click(screen.getAllByText("Current week", { selector: "button" })[0]); await settle(); };

  it("changed: opens on this week from 3:00 a.m. on Dec 23, with the old matchup kept whole", async () => {
    const saved = save(midweek); open("2026-12-23T07:59:59Z"); await settle(); expect(stored()).toMatchObject({ context: { endDate: "2026-12-22" }, realized: { GOALS: 9 } }); cleanup();
    open("2026-12-23T08:00:00Z"); await settle(); expect(stored()).toMatchObject(fresh); expect(own(saved)).toEqual(saved);
  });
  it("changed: \"Current week\" does the same on a page left open", async () => {
    const saved = save(midweek); open("2026-12-23T01:00:00Z"); await settle(); await later("2026-12-23T17:00:00Z"); await current();
    expect(stored()).toMatchObject(fresh); expect(own(saved)).toEqual(saved);
  });
  it("changed: brings no old score along when a date is changed by hand after it ended", async () => {
    const saved = save(midweek); open("2026-12-23T01:00:00Z"); await settle(); await later("2026-12-23T17:00:00Z");
    fireEvent.change(screen.getAllByLabelText("Through")[0], { target: { value: "2026-12-21" } }); await settle(); await current();
    expect(stored()).toMatchObject(fresh); expect(own(saved)).toEqual(saved);
  });
  it("changed: stops offering another copy of it when the day turns on an open page", async () => {
    save(item => { midweek(item); item.context = { ...item.context, startDate: "2026-12-21", asOf: "2026-12-21T12:00:00.000Z" }; item.realized = { GOALS: 11 }; }); save(midweek);
    open("2026-12-23T07:00:00Z"); await settle(); const offer = () => screen.queryByRole("button", { name: /Open newer changes/ }); expect(offer()).not.toBeNull();
    await later("2026-12-23T08:01:00Z"); expect(offer()).toBeNull();
  });
  it("changed: opens a plan already stored for this week as it was, and keeps the old matchup first", async () => {
    const week = save(item => { item.context = { ...item.context, startDate: "2026-12-21", endDate: "2026-12-27" }; item.realized = { GOALS: 2 }; item.lockedAssignments = []; item.rules.periods = [{ id: "week", start: "2026-12-21T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 4, source: "manager" }]; });
    const saved = save(midweek); open("2026-12-23T01:00:00Z"); await settle(); await later("2026-12-23T17:00:00Z"); await current();
    expect(stored()).toEqual(week); expect(own(saved)).toEqual(saved);
  });
  it("changed: a matchup with only moves, and an edit not saved yet, stay on the page when storage is full", async () => {
    const saved = save(item => { midweek(item); item.realized = {}; item.opponent = null; item.lockedAssignments = []; item.rules.goalieMinimum.credited = null; });
    open("2026-12-23T01:00:00Z"); await settle(); full(); fireEvent.change(screen.getAllByLabelText("Adds left")[0], { target: { value: "1" } }); fireEvent.blur(screen.getAllByLabelText("Adds left")[0]); await settle();
    await later("2026-12-23T17:00:00Z"); await current();
    expect(within(screen.getByRole("group", { name: "Status messages" })).getByText(/Your Dec 14–22 plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing/)).toBeTruthy(); expect(own(saved)).toEqual(saved);
    expect((screen.getAllByLabelText("Adds left")[0] as HTMLInputElement).value).toBe("1");
  });
  it("writes over neither of two stored copies of a matchup that ended midweek", async () => {
    const midweek = (item: PlanningWorkspace) => { item.context.endDate = "2026-12-22"; item.rules.periods = [{ id: "matchup", start: "2026-12-14T08:00:00Z", end: "2026-12-23T08:00:00Z", remaining: 2, source: "manager" }]; };
    const marked = (id: string) => (item: PlanningWorkspace) => { midweek(item); item.intent = { ...item.intent, protectedPlayerIds: [id] }; };
    // The matchup's own dates hold one copy, the last plan opened another: they differ only in a protected player.
    const shown = save(marked("2")), last = localStorage.getItem(ANONYMOUS_WORKSPACE_KEY)!, dated = save(marked("1")); localStorage.setItem(ANONYMOUS_WORKSPACE_KEY, last);
    open("2026-12-23T17:00:00Z"); await settle();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-21" }, realized: {} });
    expect(readWorkspace(localStorage, dated.context)!.intent.protectedPlayerIds).toEqual(["1"]);
    expect(Object.values(localStorage).some(value => String(value).includes('"protectedPlayerIds":["2"]')), "the other copy is still stored").toBe(true); expect(shown.intent.protectedPlayerIds).toEqual(["2"]);
  });
  it("changed: \"Current week\" stays on a running matchup that began midweek", async () => {
    save(item => { item.context = { ...item.context, startDate: "2026-12-23", endDate: "2027-01-03" }; item.lockedAssignments = []; item.rules.periods = [{ id: "matchup", start: "2026-12-23T08:00:00Z", end: "2027-01-04T08:00:00Z", remaining: 2, source: "manager" }]; });
    open("2026-12-24T17:00:00Z"); await settle(); expect(stored().context.startDate).toBe("2026-12-23"); await current();
    expect(stored()).toMatchObject({ context: { startDate: "2026-12-23", endDate: "2027-01-03" }, realized: { GOALS: 9 } });
  });
  it("unchanged: stepping back to longer dates that are over stores nothing for them, and \"Current week\" returns to the plan as it was", async () => {
    const week = save(item => { item.context = { ...item.context, startDate: "2026-12-21", endDate: "2026-12-27" }; item.lockedAssignments = []; item.rules.periods = [{ id: "week", start: "2026-12-21T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 4, source: "manager" }]; });
    open("2026-12-24T17:00:00Z"); await settle();
    fireEvent.change(screen.getAllByLabelText("From")[0], { target: { value: "2026-12-07" } }); await settle(); fireEvent.change(screen.getAllByLabelText("Through")[0], { target: { value: "2026-12-20" } }); await settle();
    const old = () => Object.keys(localStorage).filter(key => decodeURIComponent(key).includes('"2026-12-07","2026-12-20"')); expect(old()).toEqual([]);
    await current(); expect(stored()).toEqual(week); expect(old()).toEqual([]);
  });
  it("unchanged: looking back at a stored matchup that is over, and returning to a stored week, says nothing was cleared", async () => {
    const old = save(), week = save(item => { item.context = { ...item.context, startDate: "2026-12-28", endDate: "2027-01-03" }; item.realized = { GOALS: 2 }; item.lockedAssignments = []; item.rules.periods = [{ id: "week", start: "2026-12-28T08:00:00Z", end: "2027-01-04T08:00:00Z", remaining: 4, source: "manager" }]; });
    open("2026-12-29T17:00:00Z"); await settle(); expect(stored()).toEqual(week);
    fireEvent.change(screen.getAllByLabelText("From")[0], { target: { value: "2026-12-14" } }); await settle(); fireEvent.change(screen.getAllByLabelText("Through")[0], { target: { value: "2026-12-20" } }); await settle();
    await current(); expect(stored()).toEqual(week); expect(own(old)).toEqual(old); expect((screen.getAllByLabelText("From")[0] as HTMLInputElement).value).toBe("2026-12-28");
    expect(screen.queryByText(/(were|was) cleared|stays? with that/)).toBeNull();
  });
  it("unchanged: \"Current week\" keeps the score of a week narrowed or widened by hand", async () => {
    for (const dates of [{ startDate: "2026-12-23", endDate: "2026-12-27" }, { startDate: "2026-12-21", endDate: "2026-12-22" }, { startDate: "2026-12-21", endDate: "2026-12-28" }]) {
      save(item => { item.context = { ...item.context, startDate: "2026-12-21", endDate: "2026-12-27" }; item.opponent = null; item.lockedAssignments = []; item.rules.periods = [{ id: "week", start: "2026-12-21T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 4, source: "manager" }]; });
      open("2026-12-24T17:00:00Z"); await settle(); const own = stored(); localStorage.clear(); expect(own.realized).toEqual({ GOALS: 9 });
      if (dates.endDate !== "2026-12-27") fireEvent.change(screen.getAllByLabelText("Through")[0], { target: { value: dates.endDate } });
      if (dates.startDate !== "2026-12-21") fireEvent.change(screen.getAllByLabelText("From")[0], { target: { value: dates.startDate } });
      await settle(); expect((screen.getAllByLabelText("Through")[0] as HTMLInputElement).value).toBe(dates.endDate); expect((screen.getAllByLabelText("From")[0] as HTMLInputElement).value).toBe(dates.startDate); await current(); 
      // Eight days with a score are a matchup of their own, and it holds today.
      expect(stored()).toMatchObject({ context: { startDate: "2026-12-21", endDate: dates.endDate === "2026-12-28" ? "2026-12-28" : "2026-12-27" }, realized: { GOALS: 9 } });
      cleanup(); localStorage.clear();
    }
  });
});
