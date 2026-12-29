import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: null as { id: string } | null, isLoading: false }));
/** Whose session the browser holds: the signed-in person's unless a test says otherwise. `offline`: a due refresh can't reach the server. */
const session = vi.hoisted(() => ({ id: undefined as string | null | undefined, offline: false }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
// Every table read answers empty: a signed-in manager here has no saved account, league or preference.
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => { if (session.offline) return { data: { session: null }, error: new AuthRetryableFetchError("Failed to fetch", 0) }; const id = session.id === undefined ? auth.user?.id : session.id; return { data: { session: id ? { access_token: `token-${id}`, user: { id } } : null } }; } } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { ANONYMOUS_WORKSPACE_KEY, contextStorageKey, defaultWorkspace, readWorkspace, withWorkspaceWriter, workspaceStorageKey, WorkspaceWriterBusy, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { parkedPlan, parkPlan } from "lib/rosterScheduleOptimizer/newerPlan";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";
import { closeSettings, openSetting } from "./openSetting.fixture";

// A manual one-week plan, Dec 14 to 20. "The other tab" writes storage as a second page would; jsdom has no second page.
const players = [["1", "Kept Center", "NJD"], ["2", "Other Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const games = ["NJD", "LAK"].map(team => ({ id: `${team}23`, date: "2026-12-23", startsAt: "2026-12-24T00:00:00Z", teamAbbreviation: team, opponent: "NYR", home: true, status: "scheduled" as const, scheduleRevision: `s-${team}` }));
let account: (url: string) => unknown = () => ({ data: null }), capabilities: string[] = [], put: (body: { expectedVersion: number; workspace: PlanningWorkspace }) => { status: number; body: unknown } = () => ({ status: 500, body: {} });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
function save(change: (saved: PlanningWorkspace) => void = () => undefined, principal: string | null = null) {
  const saved = defaultWorkspace(new Date("2026-12-16T15:00:00Z"));
  saved.context = { ...saved.context, leagueId: "league", teamId: "team", startDate: "2026-12-14", endDate: "2026-12-20", timeZone: "America/New_York" };
  saved.roster = players.map(player => ({ playerId: player.id, position: "active" })); saved.manualPlayers = players;
  saved.rules = { ...saved.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "week", start: "2026-12-14T08:00:00Z", end: "2026-12-21T08:00:00Z", remaining: 2, source: "manager" }] };
  saved.realized = { GOALS: 9 }; saved.opponent = { roster: [], realized: { GOALS: 7 }, remaining: null };
  saved.lockedAssignments = [{ date: "2026-12-20", playerId: "former", slotId: "C#1", source: "manager" }];
  change(saved); writeWorkspace(localStorage, saved, [], principal); return saved;
}
function open(instant: string) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(instant)); vi.stubGlobal("Worker", undefined);
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return { ok: true, json: async () => ({ data: { eligible: capabilities.length > 0, capabilities } }) } as Response;
    if (init?.method === "PUT") { const answer = put(JSON.parse(String(init.body))); return { ok: answer.status === 200, status: answer.status, json: async () => answer.body } as Response; }
    if (url.includes("/workspace?")) return { ok: true, json: async () => account(url) } as Response;
    if (!url.includes("/data?")) return { ok: true, json: async () => ({ data: null }) } as Response;
    const at = new Date().toISOString();
    return { ok: true, json: async () => ({ success: true, data: { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: at, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } },
      read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at } }) } as Response;
  }));
  return render(<RosterScheduleOptimizer />);
}
afterEach(() => { cleanup(); auth.user = null; vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); account = () => ({ data: null }); capabilities = []; session.id = undefined; session.offline = false; vi.useRealTimers(); vi.unstubAllGlobals(); });

const NOON = "2026-12-16T17:00:00Z";
let plan: PlanningWorkspace;
const start = async (change?: (saved: PlanningWorkspace) => void, principal: string | null = null) => { plan = save(change, principal); open(NOON); await settle(); };
const inStorage = (principal: string | null = null) => readWorkspace(localStorage, plan.context, principal)!;
const goals = (workspace: PlanningWorkspace, GOALS: number, minutes = 5) => ({ ...workspace, realized: { GOALS }, context: { ...workspace.context, asOf: new Date(Date.parse(NOON) + minutes * 60_000).toISOString() } });
/** Another tab saves. Without the event, this tab was asleep and learns of it only when it looks. */
const otherTab = async (GOALS: number, { event = true, principal = null as string | null } = {}) => {
  writeWorkspace(localStorage, goals(inStorage(principal), GOALS), [], principal);
  if (event) await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: Object.keys(localStorage).find(key => key.includes(":context:") && !key.endsWith(":undo")) })); });
};
const notice = () => screen.queryByRole("region", { name: "Newer plan" }), tick = () => screen.getByRole("checkbox", { name: "Drop Kept Center" }) as HTMLInputElement;
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await settle(); };
const ticked = (workspace: PlanningWorkspace) => !workspace.intent.protectedPlayerIds.includes("1");
const edit = async () => { fireEvent.click(tick()); await settle(); };

describe("one plan open in two tabs", () => {
  it("holds this tab's save when another tab saved first, and says so", async () => {
    await start(); const before = tick().checked; await otherTab(20, { event: false }); await edit();
    expect(inStorage().realized).toEqual({ GOALS: 20 }); expect(tick().checked).toBe(!before);
    expect(notice()!.textContent).toContain("This plan changed in another tab"); expect(notice()!.textContent).toContain("Your changes here aren't saved yet");
  });
  it("Keep mine saves this tab's plan, and Undo brings the other back", async () => {
    await start(); await otherTab(20, { event: false }); await edit(); const mine = tick().checked; await press("Keep mine");
    expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 9 }); expect(ticked(inStorage())).toBe(mine);
    await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 20 }); expect(notice()).toBeNull();
  });
  it("Load newer opens the other tab's plan, and Undo brings this one back", async () => {
    await start(); const before = tick().checked; await otherTab(20, { event: false }); await edit(); await press("Load newer");
    expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 20 }); expect(tick().checked).toBe(before);
    await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 9 }); expect(tick().checked).toBe(!before);
  });
  it("offers the newer plan before any edit, without calling anything unsaved", async () => {
    await start(); await otherTab(20); expect(notice()!.textContent).toContain("This plan changed in another tab"); expect(notice()!.textContent).not.toContain("aren't saved");
    expect(inStorage().realized).toEqual({ GOALS: 20 }); await press("Load newer"); await edit(); expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 20 });
  });
  it("notices on return after hours in the background with no event", async () => {
    await start(); await otherTab(20, { event: false }); expect(notice()).toBeNull();
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); expect(notice()).not.toBeNull();
  });
  it("says nothing when both tabs hold the same plan", async () => {
    await start(); await otherTab(9); expect(notice()).toBeNull(); await edit(); expect(notice()).toBeNull(); expect(ticked(inStorage())).toBe(tick().checked);
    await otherTab(9); expect(notice()).toBeNull();
  });
  it("puts the notice away when the other tab goes back to the same plan", async () => {
    await start(); await otherTab(20); expect(notice()).not.toBeNull(); await otherTab(9); expect(notice()).toBeNull();
  });
  it("offers the latest of three tabs, and Undo returns to it", async () => {
    await start(); await otherTab(20); await otherTab(30); await press("Keep mine"); expect(inStorage().realized).toEqual({ GOALS: 9 });
    await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 30 });
    await otherTab(40); await press("Load newer"); expect(inStorage().realized).toEqual({ GOALS: 40 });
  });
  it("keeps an unsaved plan through a reload, with the choice still open", async () => {
    await start(); await otherTab(20, { event: false }); await edit(); const mine = tick().checked; cleanup(); open(NOON); await settle();
    expect(tick().checked).toBe(mine); expect(notice()).not.toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 20 });
    await press("Keep mine"); expect(inStorage().realized).toEqual({ GOALS: 9 }); cleanup(); open(NOON); await settle(); expect(notice()).toBeNull(); expect(tick().checked).toBe(mine);
  });
  it("warns before the tab closes only while its changes are unsaved", async () => {
    const leaving = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
    await start(); await otherTab(20); expect(leaving()).toBe(false); await edit(); expect(leaving()).toBe(true); await press("Keep mine"); expect(leaving()).toBe(false);
  });
  it("never offers one person's plan to another", async () => {
    auth.user = { id: "owner" }; await start(undefined, "owner"); await otherTab(20, { event: false, principal: "owner" }); await edit(); expect(notice()).not.toBeNull();
    cleanup(); auth.user = { id: "someone-else" }; open(NOON); await settle(); expect(notice()).toBeNull(); expect(screen.queryByRole("checkbox", { name: "Drop Kept Center" })).toBeNull();
    cleanup(); auth.user = null; open(NOON); await settle(); expect(notice()).toBeNull(); expect(screen.queryByRole("checkbox", { name: "Drop Kept Center" })).toBeNull();
    cleanup(); auth.user = { id: "owner" }; open(NOON); await settle(); expect(notice()).not.toBeNull();
  });
  it("drops the offer when the account changes on an open page", async () => {
    auth.user = { id: "owner" }; plan = save(undefined, "owner"); const view = open(NOON); await settle(); await otherTab(20, { principal: "owner" }); expect(notice()).not.toBeNull();
    auth.user = { id: "someone-else" }; view.rerender(<RosterScheduleOptimizer />); await settle(); expect(notice()).toBeNull(); expect(inStorage("owner").realized).toEqual({ GOALS: 20 });
  });
  it("keeps asking when storage is full, and loses neither plan", async () => {
    await start(); await otherTab(20, { event: false }); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    await edit(); const mine = tick().checked; await press("Keep mine"); expect(notice()).not.toBeNull(); expect(tick().checked).toBe(mine); expect(inStorage().realized).toEqual({ GOALS: 20 });
    expect(screen.getAllByText(/could not save the workspace/).length).toBeGreaterThan(0);
    vi.restoreAllMocks(); await press("Keep mine"); expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 9 });
  });
  it("keeps saving when only the Undo steps no longer fit, and never blames another tab", async () => {
    await start(); const real = Storage.prototype.setItem; vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (key.endsWith(":undo")) throw new DOMException("full", "QuotaExceededError"); return real.call(this, key, value); });
    const from = inStorage().intent.revision;
    for (const index of [1, 2, 3]) { await edit(); expect(notice()).toBeNull(); expect(inStorage().intent.revision).toBe(from + index); expect(screen.getAllByText(/could not save the workspace/).length).toBeGreaterThan(0); }
    await otherTab(20, { event: false }); await edit(); await press("Keep mine"); expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 9 }); expect(inStorage().intent.revision).toBe(from + 4);
  });
  it("stores an edit made in the instant another tab was saving, and says so only if the lock stays taken", async () => {
    let busy = 0; vi.stubGlobal("navigator", Object.create(navigator, { locks: { value: { request: async (_name: string, _options: unknown, run: (lock: unknown) => unknown) => run(busy-- > 0 ? null : {}) } } }));
    await start(); const from = inStorage().intent.revision; busy = 1; await edit(); await settle(); expect(inStorage().intent.revision).toBe(from + 1); expect(screen.queryByText(/writer holds this workspace/)).toBeNull();
    busy = Infinity; await edit(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_500)); }); expect(inStorage().intent.revision).toBe(from + 1); expect(screen.getAllByText(/writer holds this workspace/).length).toBeGreaterThan(0);
  });
  it("reopens what was stored last when only part of a save fit", async () => {
    await start(); const real = Storage.prototype.setItem, before = tick().checked; const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (!key.includes(":context:") || key.endsWith(":undo")) throw new DOMException("full", "QuotaExceededError"); return real.call(this, key, value); });
    await edit(); full.mockRestore(); cleanup(); open(NOON); await settle(); expect(tick().checked).toBe(!before); expect(notice()).toBeNull();
  });
  it("still plans where storage is blocked, and offers nothing", async () => {
    await start(); vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); }); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    const before = tick().checked; await edit(); expect(tick().checked).toBe(!before); expect(notice()).toBeNull();
  });
  it("moves the keyboard to Undo after either choice", async () => {
    await start(); await otherTab(20); for (const name of ["Keep mine", "Load newer"]) { screen.getByRole("button", { name }).focus(); await press(name); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Undo" })); await otherTab(30 + name.length); }
  });
  it("doesn't carry an old plan into the next week over a newer one", async () => {
    await start(); openSetting("Week and dates"); vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); await otherTab(20, { event: false }); await press("Current week"); expect(notice()).not.toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 20 });
    await press("Load newer"); await press("Current week"); expect(readWorkspace(localStorage, { ...plan.context, startDate: "2026-12-21", endDate: "2026-12-27" })).not.toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 20 });
  });
  it("waits for a drag to end before showing", async () => {
    await start(); fireEvent.pointerDown(document.body); await otherTab(20); expect(notice()).toBeNull(); fireEvent.pointerUp(document.body); await settle(); expect(notice()).not.toBeNull();
  });
  it("opens and saves a draft from before this change without asking, then guards it", async () => {
    plan = save(); for (const key of Object.keys(localStorage)) if (key !== ANONYMOUS_WORKSPACE_KEY) localStorage.removeItem(key);
    open(NOON); await settle(); expect(notice()).toBeNull(); await edit(); expect(notice()).toBeNull(); expect(ticked(inStorage())).toBe(tick().checked); await otherTab(20); expect(notice()).not.toBeNull();
  });
});

describe("two different copies of one plan in this browser (TJ #556)", () => {
  /** The last-opened copy says 12 goals, the one under its own dates 9, unless a test says otherwise. */
  const apart = (last: (saved: PlanningWorkspace) => PlanningWorkspace = saved => ({ ...saved, realized: { GOALS: 12 } }), principal: string | null = null) => {
    save(undefined, principal); plan = readWorkspace(localStorage, undefined, principal)!; localStorage.setItem(workspaceStorageKey(principal), JSON.stringify(last(plan)));
  };
  const lastOpened = (principal: string | null = null) => readWorkspace(localStorage, undefined, principal)!, everything = () => JSON.stringify(Object.entries(localStorage).sort());
  const again = async (instant = NOON) => { cleanup(); open(instant); await settle(); };
  it("opening a plan and only looking at it stores nothing", async () => {
    plan = save(); const before = everything(); open(NOON); await settle(); expect(everything()).toBe(before); await edit(); expect(everything()).not.toBe(before);
  });
  it("opens the last opened copy, keeps both and asks before the first save", async () => {
    apart(); const before = everything(); await again(); expect(everything()).toBe(before);
    expect(notice()!.textContent).toContain("they don't match: typed scores."); expect(notice()!.textContent).not.toMatch(/\btab\b|aren't saved/);
    await edit(); expect(everything()).toBe(before); expect(notice()!.textContent).toContain("Your changes here aren't saved yet");
  });
  it("Keep this one stores the plan on screen, and Undo brings back the other", async () => {
    apart(); await again(); await press("Keep this one"); expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 12 });
    await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 9 }); expect(lastOpened().realized).toEqual({ GOALS: 9 }); await again(); expect(notice()).toBeNull();
  });
  it("Load the other opens it, and Undo brings this one back with its edit", async () => {
    apart(); await again(); await edit(); const mine = tick().checked; await press("Load the other"); expect(notice()).toBeNull(); expect(lastOpened().realized).toEqual({ GOALS: 9 });
    await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 12 }); expect(tick().checked).toBe(mine); await again(); expect(notice()).toBeNull();
  });
  it("copies that differ only in when they were saved, or in values an older version left out, raise no question", async () => {
    apart(saved => ({ ...saved, context: { ...saved.context, asOf: "2026-12-16T16:00:00Z" }, intent: { ...saved.intent, revision: saved.intent.revision + 3 } })); await again(); expect(notice()).toBeNull(); await edit(); expect(ticked(inStorage())).toBe(tick().checked);
    cleanup(); localStorage.clear(); save(saved => { saved.realized = {}; saved.opponent = null; }); plan = lastOpened();
    const { realized: _realized, opponent: _opponent, ...older } = plan; localStorage.setItem(ANONYMOUS_WORKSPACE_KEY, JSON.stringify(older)); await again(); expect(notice()).toBeNull();
  });
  it("names everything that differs", async () => {
    apart(saved => ({ ...saved, realized: { GOALS: 12 }, intent: { ...saved.intent, protectedPlayerIds: ["2"], goalieCoverage: saved.intent.goalieCoverage === "cover" ? "accept_risk" : "cover" } })); await again();
    expect(notice()!.textContent).toContain("they don't match: protected players, typed scores and settings.");
  });
  it("asks too when the copy under its dates has more edits but wasn't made from the last opened one", async () => {
    apart(saved => ({ ...saved, realized: { GOALS: 12 } })); const key = contextStorageKey(plan.context), own = { ...plan, intent: { ...plan.intent, revision: plan.intent.revision + 4 } }; localStorage.setItem(key, JSON.stringify(own));
    await again(); expect(notice()).not.toBeNull(); await press("Load the other"); expect(inStorage().realized).toEqual({ GOALS: 12 }); await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 9 });
  });
  it("keeps asking, without blaming a tab, through an edit and a reload", async () => {
    apart(); await again(); await edit(); const mine = tick().checked; await again(); expect(tick().checked).toBe(mine); expect(notice()!.textContent).toContain("they don't match"); expect(inStorage().realized).toEqual({ GOALS: 9 });
    await press("Keep this one"); expect(inStorage().realized).toEqual({ GOALS: 12 }); await again(); expect(notice()).toBeNull();
  });
  it("stays usable when storage is full, and loses neither copy", async () => {
    apart(); await again(); const before = everything(), full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    const shown = tick().checked; await edit(); expect(tick().checked).toBe(!shown); await press("Keep this one"); expect(everything()).toBe(before); expect(notice()).not.toBeNull();
    full.mockRestore(); await press("Keep this one"); expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 12 });
  });
  it("on an old week with other scores it stays there and asks", async () => {
    apart(); const before = everything(); await again("2026-12-21T17:00:00Z"); expect(notice()).not.toBeNull(); expect(everything()).toBe(before);
    await press("Keep this one"); await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 9 }); expect(lastOpened().realized).toEqual({ GOALS: 9 }); expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    apart(); await again("2026-12-21T17:00:00Z"); await press("Load the other"); expect(inStorage().realized).toEqual({ GOALS: 9 }); expect(lastOpened().realized).toEqual({ GOALS: 9 }); await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 12 });
    openSetting("Week and dates"); await press("Current week"); expect(lastOpened().context.startDate).toBe("2026-12-21"); expect(inStorage().realized).toEqual({ GOALS: 12 });
  });
  it("on an old week with the same scores it moves on, keeps both copies, and asks when that week is opened again", async () => {
    apart(saved => ({ ...saved, intent: { ...saved.intent, protectedPlayerIds: ["2"] } })); await again("2026-12-21T17:00:00Z"); expect(notice()).toBeNull(); expect(lastOpened().context.startDate).toBe("2026-12-21");
    expect(inStorage().intent.protectedPlayerIds).toEqual(plan.intent.protectedPlayerIds); expect(parkedPlan(localStorage, plan.context, null)!.workspace.intent.protectedPlayerIds).toEqual(["2"]);
    // Back to that week in a later visit: its dates typed by hand.
    localStorage.setItem(ANONYMOUS_WORKSPACE_KEY, localStorage.getItem(contextStorageKey(plan.context))!); await again(); expect(notice()!.textContent).toContain("protected players");
    await press("Load the other"); expect(inStorage().intent.protectedPlayerIds).toEqual(["2"]); expect(parkedPlan(localStorage, plan.context, null)).toBeNull(); await again(); expect(notice()).toBeNull();
  });
  it("asks when the old week's dates are picked by hand in the same visit", async () => {
    apart(saved => ({ ...saved, intent: { ...saved.intent, protectedPlayerIds: ["2"] } })); const own = localStorage.getItem(contextStorageKey(plan.context)); await again("2026-12-09T17:00:00Z"); expect(lastOpened().context.startDate).toBe("2026-12-07"); expect(notice()).toBeNull();
    const date = (label: string, value: string) => { fireEvent.change(document.querySelector(`input[type="date"][aria-label="${label}"]`) ?? screen.getByLabelText(label), { target: { value } }); };
    date("Through", "2026-12-20"); await settle(); date("From", "2026-12-14"); await settle(); expect(notice()!.textContent).toContain("protected players"); expect(localStorage.getItem(contextStorageKey(plan.context))).toBe(own);
    await press("Load the other"); expect(inStorage().intent.protectedPlayerIds).toEqual(["2"]); await press("Undo"); expect(inStorage().intent.protectedPlayerIds).toEqual(plan.intent.protectedPlayerIds);
  });
  const undoOff = () => (screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled;
  it("on a finished week Undo takes back the pick only, never an edit or a corrected score made after it", async () => {
    const ended = "2026-12-21T17:00:00Z", weekEnds = async () => { vi.setSystemTime(new Date(ended)); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle(); };
    for (const choice of ["Keep this one", "Load the other"]) {
      apart(); await again(); await press(choice); await edit(); const kept = JSON.stringify(inStorage()); await weekEnds(); expect(undoOff()).toBe(true); expect(JSON.stringify(inStorage())).toBe(kept);
      apart(); await again(ended); await press(choice); expect(undoOff()).toBe(false); const total = screen.getByLabelText("Your totals so far GOALS total");
      fireEvent.change(total, { target: { value: "15" } }); fireEvent.blur(total); await settle(); expect(inStorage().realized).toEqual({ GOALS: 15 }); expect(undoOff()).toBe(true);
    }
    // With nothing done after it, the pick can still be taken back once the week is over; so can one whose later edit was undone first.
    apart(); await again(); await press("Keep this one"); await edit(); await press("Undo"); await weekEnds(); expect(undoOff()).toBe(false); await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 9 }); expect(undoOff()).toBe(true);
  });
  for (const choice of ["Keep this one", "Load the other"]) it(`${choice} that can't be saved on a finished week changes nothing and can be pressed again; no other finished week is stored after it`, async () => {
    let refuse = false; vi.stubGlobal("navigator", Object.create(navigator, { locks: { value: { request: async (_name: string, _options: unknown, run: (lock: unknown) => unknown) => run(refuse ? null : {}) } } }));
    const date = (label: string, value: string) => { fireEvent.change(document.querySelector(`input[type="date"][aria-label="${label}"]`) ?? screen.getByLabelText(label), { target: { value } }); };
    apart(); await again("2026-12-21T17:00:00Z"); const before = everything();
    refuse = true; await press(choice); await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_600)); }); refuse = false; expect(everything()).toBe(before); expect(notice()).not.toBeNull();
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); }); await press(choice); full.mockRestore(); expect(everything()).toBe(before); expect(notice()).not.toBeNull();
    await press(choice); expect(notice()).toBeNull(); expect(inStorage().realized).toEqual({ GOALS: choice === "Keep this one" ? 12 : 9 }); const picked = everything();
    date("From", "2026-12-07"); await settle(); date("Through", "2026-12-13"); await settle(); expect(everything()).toBe(picked);
    date("Through", "2026-12-20"); await settle(); date("From", "2026-12-14"); await settle(); expect(everything()).toBe(picked);
  }, 15_000);
  it("an Undo that can't be saved on a finished week changes nothing and can be pressed again", async () => {
    apart(); await again("2026-12-21T17:00:00Z"); await press("Load the other"); const before = everything(), full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    await press("Undo"); full.mockRestore(); expect(everything()).toBe(before); expect(undoOff()).toBe(false); await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 12 }); expect(undoOff()).toBe(true);
  });
  for (const choice of ["Keep this one", "Load the other"]) it(`${choice} on a finished Yahoo week keeps that week's own roster, not the provider's latest`, async () => {
    auth.user = { id: "owner" }; capabilities = ["rso_sync"]; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); plan = readWorkspace(localStorage, undefined, "owner")!; localStorage.setItem(workspaceStorageKey("owner"), JSON.stringify({ ...plan, realized: { GOALS: 12 } }));
    cleanup(); open("2026-12-21T17:00:00Z"); const other = globalThis.fetch; let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/provider")) return other(url, init); reads++;
      return { ok: true, status: 200, json: async () => ({ success: true, snapshot: { id: `yahoo:${reads}`, context: { ...plan.context, asOf: new Date().toISOString() }, players: [{ ...players[1] }], games: [], forecasts: [], roster: [{ playerId: "2", position: "active" }],
        rules: { ...plan.rules, goalieMinimum: { ...plan.rules.goalieMinimum, required: 3, credited: reads } }, lockedAssignments: [], realized: {}, opponent: null, evidence: {} }, capabilities: { roster: true, availability: true, limitations: [] } }) } as Response; }));
    await settle(); await settle(); expect(reads).toBe(1); expect(notice()).not.toBeNull();
    const asSaved = (GOALS: number) => { for (const stored of [inStorage("owner"), lastOpened("owner")]) { expect(stored.roster).toEqual(plan.roster); expect(stored.manualPlayers).toEqual(plan.manualPlayers); expect(stored.rules).toEqual(plan.rules); expect(stored.context).toEqual(plan.context); expect(stored.intent.protectedPlayerIds).toEqual(plan.intent.protectedPlayerIds); expect(stored.realized).toEqual({ GOALS }); } };
    const [picked, back] = choice === "Keep this one" ? [12, 9] : [9, 12];
    await press(choice); expect(notice()).toBeNull(); asSaved(picked); openSetting("League and team"); await press("Refresh provider"); await settle(); expect(reads).toBe(2); asSaved(picked);
    await press("Undo"); asSaved(back); expect(undoOff()).toBe(true);
  });
  it("Keep this one after a Yahoo week ended keeps an edit made while it was live, with that week's own roster", async () => {
    auth.user = { id: "owner" }; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); plan = readWorkspace(localStorage, undefined, "owner")!; localStorage.setItem(workspaceStorageKey("owner"), JSON.stringify({ ...plan, realized: { GOALS: 12 } }));
    capabilities = ["rso_sync"]; cleanup(); open(NOON); const other = globalThis.fetch; let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/provider")) return other(url, init); reads++;
      return { ok: true, status: 200, json: async () => ({ success: true, snapshot: { id: `yahoo:${reads}`, context: { ...plan.context, asOf: new Date().toISOString() }, players: players.map(player => ({ ...player })), games: [], forecasts: [], roster: reads === 1 ? plan.roster : [{ playerId: "2", position: "active" }],
        rules: plan.rules, lockedAssignments: [], realized: {}, opponent: null, evidence: {} }, capabilities: { roster: true, availability: true, limitations: [] } }) } as Response; }));
    await settle(); await settle(); await edit(); const mine = tick().checked; vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle();
    openSetting("League and team"); await press("Refresh provider"); await settle(); expect(reads).toBeGreaterThan(1); await press("Keep this one"); expect(ticked(inStorage("owner"))).toBe(mine); expect(inStorage("owner").roster).toEqual(plan.roster);
  });
  for (const choice of ["Keep this one", "Load the other"]) it(`${choice} after a Yahoo week ended never loses a score typed while it was live`, async () => {
    auth.user = { id: "owner" }; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); plan = readWorkspace(localStorage, undefined, "owner")!; localStorage.setItem(workspaceStorageKey("owner"), JSON.stringify({ ...plan, realized: { GOALS: 12 } }));
    capabilities = ["rso_sync"]; cleanup(); open(NOON); const other = globalThis.fetch; let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/provider")) return other(url, init); reads++;
      return { ok: true, status: 200, json: async () => ({ success: true, snapshot: { id: `yahoo:${reads}`, context: { ...plan.context, asOf: new Date().toISOString() }, players: players.map(player => ({ ...player })), games: [], forecasts: [], roster: reads === 1 ? plan.roster : [{ playerId: "2", position: "active" }],
        rules: plan.rules, lockedAssignments: [], realized: {}, opponent: null, evidence: {} }, capabilities: { roster: true, availability: true, limitations: [] } }) } as Response; }));
    await settle(); await settle(); const total = screen.getByLabelText("Your totals so far GOALS total"); fireEvent.change(total, { target: { value: "15" } }); fireEvent.blur(total); await settle(); expect(notice()).not.toBeNull();
    vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle(); openSetting("League and team"); await press("Refresh provider"); await settle(); expect(reads).toBeGreaterThan(1);
    await press(choice); if (choice === "Load the other") { expect(inStorage("owner").realized).toEqual({ GOALS: 9 }); await press("Undo"); } expect(inStorage("owner").realized).toEqual({ GOALS: 15 }); expect(inStorage("owner").roster).toEqual(plan.roster);
  });
  for (const choice of ["Keep this one", "Load the other"]) it(`Undo of ${choice} once a Yahoo week ended keeps the roster refreshed while it was still live`, async () => {
    auth.user = { id: "owner" }; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); plan = readWorkspace(localStorage, undefined, "owner")!; localStorage.setItem(workspaceStorageKey("owner"), JSON.stringify({ ...plan, realized: { GOALS: 12 } }));
    capabilities = ["rso_sync"]; cleanup(); open(NOON); const other = globalThis.fetch; let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/provider")) return other(url, init); reads++;
      return { ok: true, status: 200, json: async () => ({ success: true, snapshot: { id: `yahoo:${reads}`, context: { ...plan.context, asOf: new Date().toISOString() }, players: players.map(player => ({ ...player })), games: [], forecasts: [], roster: reads === 1 ? plan.roster : [{ playerId: "2", position: "active" }],
        rules: plan.rules, lockedAssignments: [], realized: {}, opponent: null, evidence: {} }, capabilities: { roster: true, availability: true, limitations: [] } }) } as Response; }));
    await settle(); await settle(); await press(choice); openSetting("League and team"); await press("Refresh provider"); await settle(); expect(inStorage("owner").roster).toEqual([{ playerId: "2", position: "active" }]);
    vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle(); await press("Undo");
    expect(inStorage("owner").realized).toEqual({ GOALS: choice === "Keep this one" ? 9 : 12 }); expect(inStorage("owner").roster).toEqual([{ playerId: "2", position: "active" }]);
  });
  /** A two-week plan with a second version put aside, and one of its weeks last opened. */
  const aside = (principal: string | null = null) => {
    plan = save(undefined, principal); const dates = { startDate: "2026-12-14", endDate: "2026-12-27" }, rules = { ...plan.rules, periods: [{ ...plan.rules.periods[0], end: "2026-12-28T08:00:00Z" }] };
    const whole = { ...goals(plan, 33), context: { ...goals(plan, 33).context, ...dates }, rules }, other = { ...whole, intent: { ...whole.intent, protectedPlayerIds: ["2"] } };
    writeWorkspace(localStorage, whole, [], principal); writeWorkspace(localStorage, plan, [], principal); parkPlan(localStorage, other, [], principal);
    return { whole, kept: () => parkedPlan(localStorage, whole.context, principal)?.workspace.intent.protectedPlayerIds, stored: () => readWorkspace(localStorage, whole.context, principal)!.intent.protectedPlayerIds };
  };
  it("Open newer changes asks at once about a version put aside, and loses neither", async () => {
    const { whole, kept, stored } = aside(); open(NOON); await settle(); await press("Open newer changes (Dec 14–Dec 27)"); expect(notice()!.textContent).toContain("they don't match: protected players."); expect(kept()).toEqual(["2"]);
    await press("Load the other"); expect(stored()).toEqual(["2"]); expect(kept()).toBeUndefined(); await press("Undo"); expect(stored()).toEqual(whole.intent.protectedPlayerIds); expect(notice()).toBeNull();
  });
  it("Load newer from the account keeps a version put aside, and it is asked about the next time that week opens", async () => {
    auth.user = { id: "owner" }; const { whole, kept } = aside("owner"); account = () => ({ data: null, other: { workspace: goals(whole, 40), snapshot: null, version: 3, updatedAt: "2026-12-16T17:30:00Z" } }); open(NOON); await settle();
    await press("Load newer"); expect(readWorkspace(localStorage, whole.context, "owner")!.realized).toEqual({ GOALS: 40 }); expect(kept()).toEqual(["2"]); account = () => ({ data: null }); await again(); expect(notice()!.textContent).toContain("protected players");
  });
  it("keeps the version put aside while the Undo steps that would hold it don't fit", async () => {
    const { kept } = aside(); open(NOON); await settle(); await press("Open newer changes (Dec 14–Dec 27)"); const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (key.endsWith(":undo")) throw new DOMException("full", "QuotaExceededError"); return real.call(this, key, value); });
    await press("Keep this one"); expect(kept()).toEqual(["2"]); expect(notice()).toBeNull(); full.mockRestore(); await edit(); expect(kept()).toBeUndefined();
  });
  it("a draft stored only as the last opened plan gets its own copy before the next week takes its place", async () => {
    plan = save(); const key = contextStorageKey(plan.context), draft = lastOpened(); for (const item of Object.keys(localStorage)) if (item !== ANONYMOUS_WORKSPACE_KEY) localStorage.removeItem(item);
    await again(); expect(localStorage.getItem(key)).toBeNull(); act(() => { vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); document.dispatchEvent(new Event("visibilitychange")); }); await settle(); openSetting("Week and dates"); await press("Current week");
    expect(lastOpened().context.startDate).toBe("2026-12-21"); expect(JSON.parse(localStorage.getItem(key)!)).toEqual(draft);
  });
  it("the same draft opened a week later keeps its week too", async () => {
    plan = save(); const key = contextStorageKey(plan.context), draft = lastOpened(); for (const item of Object.keys(localStorage)) if (item !== ANONYMOUS_WORKSPACE_KEY) localStorage.removeItem(item);
    await again("2026-12-21T17:00:00Z"); expect(lastOpened().context.startDate).toBe("2026-12-21"); expect(JSON.parse(localStorage.getItem(key)!)).toEqual(draft); expect(notice()).toBeNull();
  });
  it("moves on to no other week while the last opened copy can't be put aside", async () => {
    apart(saved => ({ ...saved, intent: { ...saved.intent, protectedPlayerIds: ["2"] } })); const last = localStorage.getItem(ANONYMOUS_WORKSPACE_KEY), real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (key.includes("unsaved-plan")) throw new DOMException("full", "QuotaExceededError"); return real.call(this, key, value); });
    await again("2026-12-21T17:00:00Z"); expect(localStorage.getItem(ANONYMOUS_WORKSPACE_KEY)).toBe(last); expect(screen.getAllByText(/out of storage/).length).toBeGreaterThan(0); const before = tick().checked; await edit(); expect(tick().checked).toBe(!before);
  });
  it("keeps each account's copies apart", async () => {
    auth.user = { id: "owner" }; apart(undefined, "owner"); await again(); expect(notice()).not.toBeNull();
    save(undefined, "second"); auth.user = { id: "second" }; await again(); expect(notice()).toBeNull(); auth.user = { id: "owner" }; await again(); expect(notice()).not.toBeNull();
  });
  it("another tab's later save is still asked about as another tab's", async () => {
    apart(); await again(); await otherTab(20); expect(notice()!.textContent).toContain("changed in another tab"); await press("Keep mine"); expect(inStorage().realized).toEqual({ GOALS: 12 }); await press("Undo"); expect(inStorage().realized).toEqual({ GOALS: 20 });
  });
});

describe("a newer plan saved to the account from another device", () => {
  const record = (workspace: PlanningWorkspace, updatedAt: string, version = 3) => ({ workspace, snapshot: null, version, updatedAt }), later = "2026-12-16T17:30:00Z", earlier = "2026-12-16T14:00:00Z";
  const visit = async (answer: (saved: PlanningWorkspace) => unknown) => { auth.user = { id: "owner" }; plan = save(undefined, "owner"); account = () => answer(plan); open(NOON); await settle(); };
  const whole = (saved: PlanningWorkspace) => ({ ...goals(saved, 20), context: { ...saved.context, startDate: "2026-12-14", endDate: "2026-12-27" }, rules: { ...saved.rules, periods: [{ ...saved.rules.periods[0], end: "2026-12-28T08:00:00Z" }] } });
  it("offers a newer copy of the same dates and never opens it by itself", async () => {
    await visit(saved => ({ data: record(goals(saved, 20), later) })); expect(notice()!.textContent).toContain("saved a newer version of this plan to your account");
    expect(inStorage("owner").realized).toEqual({ GOALS: 9 }); await press("Load newer"); expect(notice()).toBeNull(); expect(inStorage("owner").realized).toEqual({ GOALS: 20 });
    await press("Undo"); expect(inStorage("owner").realized).toEqual({ GOALS: 9 }); expect(notice()).toBeNull();
  });
  it("offers a two-week copy saved under other dates, with the way back", async () => {
    await visit(saved => ({ data: null, other: record(whole(saved), later) })); expect(notice()!.textContent).toContain("Dec 14–Dec 27"); await press("Load newer");
    expect(readWorkspace(localStorage, whole(plan).context, "owner")!.realized).toEqual({ GOALS: 20 }); expect(inStorage("owner").realized).toEqual({ GOALS: 9 });
    await press("Back to Dec 14–Dec 20"); expect(JSON.parse(localStorage.getItem("fhfh:rso:workspace:v1:principal:owner")!)).toMatchObject({ context: { endDate: "2026-12-20" }, realized: { GOALS: 9 } });
  });
  it("Keep mine settles that save for good, and a later save is offered again", async () => {
    const same = (saved: PlanningWorkspace) => ({ data: record(goals(saved, 20), later) }); await visit(same); await press("Keep mine"); expect(notice()).toBeNull(); cleanup(); await visit(same); expect(notice()).toBeNull();
    cleanup(); await visit(saved => ({ data: record(goals(saved, 30), "2026-12-16T18:00:00Z", 4) })); expect(notice()).not.toBeNull();
  });
  it("says nothing about an older save, or one that matches", async () => {
    await visit(saved => ({ data: record(goals(saved, 20), earlier) })); expect(notice()).toBeNull(); cleanup();
    await visit(saved => ({ data: record(saved, later) })); expect(notice()).toBeNull();
  });
  it("offers it on a device where nothing was entered yet", async () => {
    auth.user = { id: "owner" }; plan = save(); localStorage.clear(); const blank = defaultWorkspace(new Date(NOON));
    account = () => ({ data: record({ ...goals(plan, 20), context: { ...blank.context, asOf: earlier } }, earlier) }); open(NOON); await settle(); expect(notice()).not.toBeNull();
  });
  it("holds an account save until the choice is made, and offers the version a refused save ran into", async () => {
    const writes: number[] = []; let version = 3, minute = later; capabilities = ["rso_account_save"];
    account = url => ({ data: record(goals(plan, version * 10), minute, version) }); put = body => { writes.push(body.expectedVersion); if (body.expectedVersion !== version) return { status: 409, body: { error: {} } }; version++; return { status: 200, body: { data: record(body.workspace, "2026-12-16T18:00:00Z", version) } }; };
    auth.user = { id: "owner" }; plan = save(undefined, "owner"); open(NOON); await settle(); await press("Save to account"); expect(writes).toEqual([]); expect(screen.getAllByText(/Choose which plan to keep first/).length).toBeGreaterThan(0);
    await press("Keep mine"); version = 5; minute = "2026-12-16T09:00:00Z"; await press("Save to account"); expect(writes).toEqual([3]); expect(notice()).not.toBeNull();
    await press("Keep mine"); await press("Save to account"); expect(writes).toEqual([3, 5]); expect(notice()).toBeNull(); cleanup(); open(NOON); await settle(); expect(notice()).toBeNull();
  });
  const saver = (version = 3) => { const writes: Array<[number | null, unknown]> = []; capabilities = ["rso_account_save", "rso_sync"]; const row = { version, minute: earlier };
    put = body => { writes.push([body.expectedVersion, body.workspace.realized]); if (body.expectedVersion !== row.version) return { status: 409, body: { error: {} } }; row.version++; return { status: 200, body: { data: record(body.workspace, "2026-12-16T18:00:00Z", row.version) } }; };
    return { writes, row }; };
  it("a Yahoo save the account refused is asked about, not repeated over the other device", async () => {
    const { writes, row } = saver(); auth.user = { id: "owner" }; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); let theirs = goals(plan, 9); account = () => ({ data: record(theirs, later, row.version) }); open(NOON); await settle();
    row.version = 5; theirs = goals(plan, 20); await press("Save to account"); expect(writes).toHaveLength(1); expect(notice()!.textContent).toContain("Your account has a different version of this plan"); await press("Save to account"); expect(writes).toHaveLength(1); expect(notice()).not.toBeNull();
    await press("Keep mine"); await press("Save to account"); expect(writes.map(([version]) => version)).toEqual([3, 5]); expect(notice()).toBeNull();
  });
  it("asks at Save about another device's copy this browser never saw, even an older one", async () => {
    const { writes, row } = saver(); await visit(saved => ({ data: record(goals(saved, 20), row.minute, row.version) })); expect(notice()).toBeNull();
    await press("Save to account"); expect(writes).toEqual([]); expect(notice()!.textContent).toContain("Your account has a different version of this plan"); expect(notice()!.textContent).not.toContain("newer");
    await press("Load that one"); expect(inStorage("owner").realized).toEqual({ GOALS: 20 }); await press("Undo"); await press("Save to account"); expect(writes).toEqual([[3, { GOALS: 9 }]]);
    await edit(); await press("Save to account"); expect(writes).toHaveLength(2); expect(notice()).toBeNull();
  });
  it("says what to do next after the choice, and never to repeat a save that went through", async () => {
    const { writes, row } = saver(); await visit(saved => ({ data: record(goals(saved, 20), row.minute, row.version) })); const status = () => document.getElementById("rso-account-save-status")!.textContent!;
    await press("Save to account"); expect(status()).toBe("Choose which plan to keep first. Your account has a different one."); await press("Keep mine"); expect(status()).toBe("Kept yours. Save to account to finish.");
    const answer = put; put = body => { session.id = "someone-else"; return answer(body); }; await press("Save to account"); expect(writes).toHaveLength(1); expect(status()).toBe("This plan was saved, but your sign-in changed while it was saving. Refresh the page to continue.");
    cleanup(); session.id = undefined; row.version = 9; await visit(saved => ({ data: record(goals(saved, 40), earlier, 9) })); await press("Save to account"); await press("Load that one"); expect(status()).toBe("");
  });
  it("asks about a copy for the same dates in another time zone", async () => {
    const { writes } = saver(); await visit(saved => { const copy = goals(saved, 20); return { data: record({ ...copy, context: { ...copy.context, timeZone: "America/Chicago" } }, earlier) }; });
    await press("Save to account"); expect(writes).toEqual([]); expect(notice()).not.toBeNull(); await press("Keep mine"); await press("Save to account"); expect(writes).toHaveLength(1);
  });
  it("with two account copies waiting, a save always answers for its own dates", async () => {
    const { writes } = saver(); await visit(saved => ({ data: record(goals(saved, 20), later), other: record(whole(saved), "2026-12-16T17:45:00Z", 2) })); expect(notice()!.textContent).toContain("Dec 14–Dec 27");
    await press("Save to account"); expect(writes).toEqual([]); expect(notice()!.textContent).not.toContain("Dec 14–Dec 27"); await press("Keep mine"); expect(notice()!.textContent).toContain("Dec 14–Dec 27");
    await press("Save to account"); expect(writes).toHaveLength(1);
  });
  it("never offers or saves with a session that belongs to someone else", async () => {
    const { writes } = saver(), answer = (saved: PlanningWorkspace) => ({ data: record(goals(saved, 77), later), other: record(whole(saved), later) }); session.id = "someone-else"; await visit(answer); expect(notice()).toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).includes("/workspace") && JSON.stringify(init?.headers ?? {}).includes("someone-else"))).toEqual([]);
    cleanup(); session.id = undefined; await visit(() => ({ data: null })); session.id = "someone-else"; await press("Save to account"); expect(writes).toEqual([]); expect(screen.getAllByText(/signed in to a different account now, so nothing was saved/).length).toBeGreaterThan(0); expect(inStorage("owner").realized).toEqual({ GOALS: 9 });
  });
  it("doesn't call a dropped connection a sign-out, before a save or after one that went through", async () => {
    const { writes } = saver(), answer = put, status = () => document.getElementById("rso-account-save-status")!.textContent!; await visit(() => ({ data: null }));
    put = body => { session.offline = true; return answer(body.expectedVersion === null ? { ...body, expectedVersion: 3 } : body); };
    session.offline = true; await press("Save to account"); expect(writes).toEqual([]); expect(status()).toBe("We couldn't confirm your sign-in, so nothing was saved. Check your connection. Review the reason and try Save to account again.");
    session.offline = false; await press("Save to account"); expect(writes).toHaveLength(1); expect(status()).toBe("Saved to account.");
  });
  it("drops an account answer that arrives after the session changed hands", async () => {
    await visit(saved => { session.id = "someone-else"; return { data: record(goals(saved, 77), later), other: record(whole(saved), later) }; }); expect(notice()).toBeNull(); expect(inStorage("owner").realized).toEqual({ GOALS: 9 });
  });
  it("offers a loaded copy again if it could never be stored", async () => {
    const answer = (saved: PlanningWorkspace) => ({ data: record(goals(saved, 20), later) }); await visit(answer); const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) { if (!key.startsWith("fhfh:rso:settled-saves")) throw new DOMException("full", "QuotaExceededError"); return real.call(this, key, value); });
    await press("Load newer"); full.mockRestore(); cleanup(); open(NOON); await settle(); expect(inStorage("owner").realized).toEqual({ GOALS: 9 }); expect(notice()).not.toBeNull();
  });
  it("puts View account save away while a tab choice is open", async () => {
    await visit(saved => ({ data: { ...record(goals(saved, 9), earlier), snapshot: { id: "s", context: saved.context, players: [], games: [], forecasts: [], roster: [], rules: saved.rules, lockedAssignments: [], realized: {}, opponent: null, evidence: {} } } }));
    const view = () => screen.queryByRole("button", { name: "View account save" }); expect(view()).not.toBeNull(); await otherTab(30, { principal: "owner", event: false }); await edit(); expect(notice()).not.toBeNull(); expect(view()).toBeNull(); await press("Keep mine"); expect(view()).not.toBeNull();
  });
  it("asks once when another tab and another device both changed it", async () => {
    await visit(saved => ({ data: record(goals(saved, 20), later) })); await otherTab(30, { principal: "owner" });
    expect(screen.getAllByRole("region", { name: "Newer plan" })).toHaveLength(1); expect(notice()!.textContent).toContain("another tab");
  });
});

describe("the four actions that store outside an ordinary save take the same lock (E06)", () => {
  /** The browser's lock, one holder at a time. `other` is the second tab; every plan or matchup key this page writes without holding it is listed. */
  const browserLock = () => {
    const lock = { holder: null as "other" | "this" | null, unlocked: [] as string[], refused: 0, tryOther: false };
    vi.stubGlobal("navigator", Object.create(navigator, { locks: { value: { request: async (_name: string, _options: unknown, run: (held: unknown) => unknown) => {
      if (lock.holder) return run(null);
      lock.holder = "this"; try { return await run({}); } finally { lock.holder = null; } } } } }));
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (this === localStorage && /^fhfh:rso:(workspace|matchup-turn):/.test(key)) {
        if (lock.holder !== "this") lock.unlocked.push(key);
        // The second tab tries to save in the middle of this one's: the browser turns it away.
        if (lock.tryOther && lock.holder === "this") { lock.tryOther = false; void withWorkspaceWriter(navigator.locks, () => real.call(localStorage, "second-tab", "in the middle")).catch(error => { if (error instanceof WorkspaceWriterBusy) lock.refused++; }); }
      }
      return real.call(this, key, value);
    });
    return lock;
  };
  const weekTwo = { startDate: "2026-12-21", endDate: "2026-12-27" }, both = { startDate: "2026-12-14", endDate: "2026-12-27" };
  const at = (dates: { startDate: string; endDate: string }, principal: string | null = null) => readWorkspace(localStorage, { ...plan.context, ...dates }, principal);
  const twoWeeks = (saved: PlanningWorkspace) => ({ ...goals(saved, 33), context: { ...goals(saved, 33).context, ...both }, rules: { ...saved.rules, periods: [{ ...saved.rules.periods[0], end: "2026-12-28T08:00:00Z" }] } });
  /** Left open past the turn: the page learns the new day when it is looked at again. */
  const monday = async () => { vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle(); };
  /** Opens the page, up to the button. `shown`: the dates on screen, `next`: the dates the action goes to, `stored`: goals found there after it. */
  const actions = {
    "Current week": { shown: undefined, next: weekTwo, stored: undefined, principal: null, open: async () => { await start(); openSetting("Week and dates"); await monday(); }, button: "Current week" },
    "This matchup continues": { shown: weekTwo, next: both, stored: 9, principal: null, open: async () => { plan = save(); open("2026-12-21T17:00:00Z"); await settle(); fireEvent.click(screen.getByRole("button", { name: "This matchup continues" })); }, button: "Bring it back" },
    "Open newer changes": { shown: undefined, next: both, stored: 33, principal: null, open: async () => { const first = save(); writeWorkspace(localStorage, twoWeeks(first)); plan = save(); open(NOON); await settle(); }, button: "Open newer changes (Dec 14–Dec 27)" },
    "Load an account save": { shown: undefined, next: both, stored: 33, principal: "owner", open: async () => { auth.user = { id: "owner" }; plan = save(undefined, "owner"); account = () => ({ data: null, other: { workspace: twoWeeks(plan), snapshot: null, version: 3, updatedAt: "2026-12-16T17:30:00Z" } }); open(NOON); await settle(); }, button: "Load newer" },
  };
  const secondTabSaves = (dates: { startDate: string; endDate: string } | undefined, principal: string | null) => writeWorkspace(localStorage, goals(dates ? at(dates, principal)! : inStorage(principal), 20, 6 * 24 * 60), [], principal);
  const pointer = (principal: string | null) => readWorkspace(localStorage, undefined, principal)!.context.endDate;

  it.each(Object.entries(actions))("%s: the other tab saves first, so this one waits, keeps that save and asks", async (_, { shown, next, principal, open: go, button }) => {
    const lock = browserLock(); await go(); lock.unlocked = []; const there = at(next, principal);
    lock.holder = "other"; await press(button); const from = shown ?? plan.context;
    expect(lock.unlocked).toEqual([]); expect(pointer(principal)).toBe(from.endDate); expect(at(next, principal)).toEqual(there);
    secondTabSaves(shown, principal); lock.holder = null; lock.unlocked = []; await settle();
    expect(at(from, principal)!.realized).toEqual({ GOALS: 20 }); expect(at(next, principal)).toEqual(there); expect(pointer(principal)).toBe(from.endDate);
    expect(notice()!.textContent).toContain("This plan changed in another tab"); expect(lock.unlocked).toEqual([]);
  });
  it.each(Object.entries(actions))("%s: this tab goes first, the other can't save in the middle, and both plans are kept", async (_, { shown, next, stored, principal, open: go, button }) => {
    const lock = browserLock(); await go(); lock.unlocked = []; lock.tryOther = true; await press(button);
    expect(lock).toMatchObject({ unlocked: [], refused: 1 }); expect(localStorage.getItem("second-tab")).toBeNull(); expect(pointer(principal)).toBe(next.endDate);
    if (stored !== undefined) expect(at(next, principal)!.realized).toEqual({ GOALS: stored });
    const moved = at(next, principal)!.realized; lock.holder = "other"; secondTabSaves(shown, principal); lock.holder = null; await settle();
    expect(at(shown ?? plan.context, principal)!.realized).toEqual({ GOALS: 20 }); expect(at(next, principal)!.realized).toEqual(moved);
  });
  it("the week turn on opening waits for the lock too", async () => {
    const lock = browserLock(); plan = save(); lock.unlocked = []; lock.holder = "other"; open("2026-12-21T17:00:00Z"); await settle(); expect(at(weekTwo)).toBeNull(); expect(lock.unlocked).toEqual([]);
    lock.holder = null; await settle(); expect(at(weekTwo)!.realized).toEqual({}); expect(lock.unlocked).toEqual([]); expect(inStorage().realized).toEqual({ GOALS: 9 });
  });
  it("an edit made just before opening the newer changes is stored with its week", async () => {
    const lock = browserLock(), { open: go, button } = actions["Open newer changes"]; await go(); const from = inStorage().intent.revision;
    lock.unlocked = []; lock.holder = "other"; fireEvent.click(tick()); fireEvent.click(screen.getByRole("button", { name: button })); await settle(); expect(inStorage().intent.revision).toBe(from);
    lock.holder = null; await settle(); expect(inStorage().intent.revision).toBe(from + 1); expect(pointer(null)).toBe(both.endDate); expect(at(both)!.realized).toEqual({ GOALS: 33 }); expect(lock.unlocked).toEqual([]);
  });
  it.each(Object.entries(actions))("%s: stays where it is and says so when the lock never comes", async (_, { shown, next, principal, open: go, button }) => {
    const lock = browserLock(); await go(); const there = at(next, principal); lock.holder = "other"; await press(button); await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_500)); });
    expect(pointer(principal)).toBe((shown ?? plan.context).endDate); expect(at(next, principal)).toEqual(there); expect(screen.getAllByText(/Another RSO tab is saving, so this plan stayed open/).length).toBeGreaterThan(0);
    lock.holder = null; await press(button); expect(pointer(principal)).toBe(next.endDate); expect(screen.queryByText(/Another RSO tab is saving/)).toBeNull();
  });
  it("asks the server only for the week it opens on, also while it waits, and for the old week when it has to stay", async () => {
    const asked = () => vi.mocked(fetch).mock.calls.flatMap(([url]) => { const from = /(workspace|data)\?.*startDate=([^&]*)/.exec(String(url)); return from ? [`${from[1]} ${from[2]}`] : []; }).sort();
    const lock = browserLock(); plan = save(); open("2026-12-21T17:00:00Z"); await settle(); expect(asked()).toEqual(["data 2026-12-21", "workspace 2026-12-21"]); cleanup(); localStorage.clear();
    plan = save(); lock.holder = "other"; open("2026-12-21T17:00:00Z"); await settle(); expect(asked()).toEqual([]);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 4_500)); }); expect(screen.getAllByText(/Another RSO tab is saving/).length).toBeGreaterThan(0); expect(asked()).toEqual(["data 2026-12-14", "workspace 2026-12-14"]); cleanup(); localStorage.clear(); lock.holder = null;
    // On the current week already, nothing has to be stored first, so a busy lock delays nothing.
    plan = save(); lock.unlocked = []; lock.holder = "other"; open(NOON); await settle(); expect(asked()).toEqual(["data 2026-12-14", "workspace 2026-12-14"]); expect(lock.unlocked).toEqual([]);
  }, 15_000);
  it("opening on another week leaves that week's own stored plan exactly as it was, also while it waits", async () => {
    for (const busy of [false, true]) {
      const lock = browserLock(); save(); plan = inStorage(); const key = Object.keys(localStorage).find(item => item.includes(":context:") && !item.endsWith(":undo"))!, own = JSON.stringify({ ...plan, intent: { ...plan.intent, protectedPlayerIds: ["2"] } });
      localStorage.setItem(key, own); if (busy) lock.holder = "other"; open("2026-12-21T17:00:00Z"); await settle(); expect(localStorage.getItem(key)).toBe(own);
      lock.holder = null; await settle(); expect(localStorage.getItem(key)).toBe(own); expect(pointer(null)).toBe(weekTwo.endDate); cleanup(); localStorage.clear(); vi.restoreAllMocks();
    }
  });
  it("opens the next account on its own week though the last one's page was still waiting", async () => {
    const lock = browserLock(); save(undefined, "owner"); plan = save(undefined, "second"); auth.user = { id: "owner" }; lock.holder = "other"; const view = open("2026-12-21T17:00:00Z"); await settle();
    auth.user = { id: "second" }; view.rerender(<RosterScheduleOptimizer />); await settle(); lock.holder = null; await settle(); await settle(); expect(pointer("second")).toBe(weekTwo.endDate); expect(at(weekTwo, "second")).not.toBeNull(); expect(at(weekTwo, "owner")).toBeNull(); expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/data?")).map(([url]) => /startDate=([^&]*)/.exec(String(url))![1])).toEqual([weekTwo.startDate]);
  });
  it("puts the message away once an ordinary edit has been stored", async () => {
    const lock = browserLock(), { open: go, button } = actions["Open newer changes"]; await go(); lock.holder = "other"; await press(button); await act(async () => { await new Promise(resolve => setTimeout(resolve, 2_500)); }); expect(screen.getAllByText(/Another RSO tab is saving/).length).toBeGreaterThan(0);
    lock.holder = null; await edit(); expect(screen.queryByText(/Another RSO tab is saving/)).toBeNull(); expect(ticked(inStorage())).toBe(tick().checked);
  });
  it("a second press while it waits does nothing more", async () => {
    const lock = browserLock(), { open: go, button } = actions["This matchup continues"]; await go(); lock.holder = "other"; const confirm = screen.getByRole("button", { name: button });
    fireEvent.click(confirm); fireEvent.click(confirm); await settle(); lock.holder = null; await settle();
    expect(at(both)!.realized).toEqual({ GOALS: 9 }); expect(screen.queryByText(/nothing was brought back/)).toBeNull();
  });
  it("brings nothing back when another tab changed last week while this one waited, and shows the new values", async () => {
    const lock = browserLock(), { open: go, button } = actions["This matchup continues"]; await go(); lock.holder = "other"; await press(button);
    writeWorkspace(localStorage, goals(at(plan.context)!, 21)); lock.holder = null; await settle(); expect(at(both)).toBeNull();
    expect(screen.getByRole("group", { name: "Bring back last week's matchup?" }).textContent).toContain("Goals 21"); await press(button); expect(at(both)!.realized).toEqual({ GOALS: 21 });
  });
});

describe("a failed Yahoo refresh with Planner Setup folded (TJ #522)", () => {
  it("offers Refresh in the message itself, and keeps the keyboard focus there", async () => {
    auth.user = { id: "owner" }; capabilities = ["rso_sync"]; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); open(NOON);
    const other = globalThis.fetch; let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/provider")) return other(url, init); reads++;
      return { ok: false, status: 503, json: async () => ({ success: false, error: { message: "Provider temporarily unavailable." } }) } as Response; }));
    await settle(); await settle(); expect(reads).toBe(1);
    const message = document.getElementById("rso-provider-refresh-status")!; expect(message.textContent).toContain("Provider temporarily unavailable.");
    const again = screen.getByRole("button", { name: "Refresh provider" }); expect(message.contains(again)).toBe(true);
    again.focus(); fireEvent.click(again); expect(document.activeElement).toBe(screen.getByRole("group", { name: "Status messages" })); await settle(); expect(reads).toBe(2);
    // With Planner Setup open its own button is on screen, so there is still only one.
    openSetting("League and team"); expect(message.contains(screen.getByRole("button", { name: "Refresh provider" }))).toBe(false); expect(message.textContent).toContain("Try Refresh provider again.");
  });
  it("says until when the refresh is paused, offers no Refresh there meanwhile, and offers it again once the pause is over (TJ #542)", async () => {
    auth.user = { id: "owner" }; capabilities = ["rso_sync"]; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); open(NOON);
    const other = globalThis.fetch; let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/provider")) return other(url, init); reads++;
      return { ok: false, status: 429, json: async () => ({ success: false, code: "yahoo_rate_limited", retryAfterSeconds: 1, error: "Yahoo asked us to slow down." }) } as Response; }));
    await settle(); await settle(); expect(reads).toBe(1);
    const message = document.getElementById("rso-provider-refresh-status")!, until = `Refresh paused until ${new Date(Date.parse(NOON) + 60_000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
    const paused = () => { expect(message.textContent).toContain(until); expect(message.textContent).not.toContain("Try Refresh provider again"); expect(within(message).queryByRole("button")).toBeNull(); };
    paused(); expect(message.textContent).toContain("Yahoo asked us to slow down.");
    // Planner Setup's own button only brings up the same message while it lasts.
    openSetting("League and team"); paused(); fireEvent.click(screen.getByRole("button", { name: "Refresh provider" })); await settle(); expect(reads).toBe(1); paused();
    closeSettings(); paused();
    vi.setSystemTime(new Date(Date.parse(NOON) + 1000));
    const again = await waitFor(() => within(message).getByRole("button", { name: "Refresh provider" }), { timeout: 3000 }); expect(message.textContent).not.toContain("paused until");
    fireEvent.click(again); await settle(); expect(reads).toBe(2);
  });
  describe("the end of the pause", () => {
    const message = () => document.getElementById("rso-provider-refresh-status")!, refresh = () => within(message()).queryByRole("button", { name: "Refresh provider" });
    const wait = (ms: number) => act(async () => { await new Promise(done => setTimeout(done, ms)); });
    const begin = async (retryAfterSeconds: number) => {
      auth.user = { id: "owner" }; capabilities = ["rso_sync"]; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); open(NOON); const other = globalThis.fetch;
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => !url.endsWith("/provider") ? other(url, init)
        : { ok: false, status: 429, json: async () => ({ success: false, code: "yahoo_rate_limited", retryAfterSeconds, error: "Yahoo asked us to slow down." }) } as Response));
      await settle(); await settle(); expect(message().textContent).toContain("Refresh paused until"); expect(refresh()).toBeNull();
    };
    it("is waited for again when the timer fires early", async () => {
      await begin(1); await wait(1300); expect(message().textContent).toContain("Refresh paused until"); expect(refresh()).toBeNull();
      vi.setSystemTime(new Date(Date.parse(NOON) + 1000)); await wait(1300); expect(refresh()).toBeTruthy();
    });
    it("is looked for every 30 seconds, so a computer that slept through it catches up", async () => {
      // Half a minute passes in a moment here; every other wait keeps its length.
      const real = globalThis.setTimeout; vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => real(run, ms === 30_000 ? 50 : ms)) as typeof setTimeout);
      await begin(1200); await wait(200); expect(refresh()).toBeNull();
      vi.setSystemTime(new Date(Date.parse(NOON) + 1_200_000)); await wait(200); expect(refresh()).toBeTruthy();
    });
  });
});

describe("a finished Yahoo week (TJ #497)", () => {
  it("reads late stats on Sync now and leaves what was saved for that week as it was", async () => {
    auth.user = { id: "owner" }; capabilities = ["rso_sync"]; plan = save(saved => { saved.context.provider = "yahoo"; }, "owner"); open(NOON);
    const other = globalThis.fetch, reads: string[] = [];
    const answer = (credited: number) => ({ id: `yahoo:${reads.length}`, context: { ...plan.context, asOf: new Date().toISOString() }, players: [{ ...players[1] }], games: [], forecasts: [], roster: [{ playerId: "2", position: "active" }],
      rules: { ...plan.rules, goalieMinimum: { ...plan.rules.goalieMinimum, required: 3, credited } }, lockedAssignments: [], realized: {}, opponent: null, evidence: {} });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (!url.endsWith("/provider")) return other(url, init); reads.push(url);
      return { ok: true, status: 200, json: async () => ({ success: true, snapshot: answer(reads.length), capabilities: { roster: true, availability: true, limitations: [] } }) } as Response; }));
    await settle(); await settle(); expect(reads).toHaveLength(1); expect(inStorage("owner").roster).toEqual([{ playerId: "2", position: "active" }]);
    vi.setSystemTime(new Date("2026-12-22T17:00:00Z")); await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); await settle();
    const kept = JSON.stringify(inStorage("owner")); openSetting("League and team"); await press("Refresh provider"); await settle(); expect(reads).toHaveLength(2);
    expect(JSON.stringify(inStorage("owner"))).toBe(kept); expect(screen.getByTitle("Goalie starts so far this week / league minimum").textContent).toMatch(/2/);
    // The provider supplies a connected league's results, so they can't be corrected by hand (TJ #508).
    const total = screen.getByLabelText("Your totals so far GOALS total") as HTMLInputElement, shown = total.value; expect(total.closest("[inert]")).not.toBeNull();
    fireEvent.change(total, { target: { value: "99" } }); await settle(); expect(total.value).toBe(shown); expect(JSON.stringify(inStorage("owner"))).toBe(kept);
  });
});
