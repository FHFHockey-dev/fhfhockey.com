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
import { ANONYMOUS_WORKSPACE_KEY, defaultWorkspace, readWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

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
  it("opens the last opened copy when the one under its dates holds no later edit", async () => {
    await start(); cleanup(); localStorage.setItem(ANONYMOUS_WORKSPACE_KEY, JSON.stringify({ ...inStorage(), realized: { GOALS: 12 } })); open(NOON); await settle(); expect(inStorage().realized).toEqual({ GOALS: 12 }); expect(notice()).toBeNull();
  });
  it("still plans where storage is blocked, and offers nothing", async () => {
    await start(); vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); }); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    const before = tick().checked; await edit(); expect(tick().checked).toBe(!before); expect(notice()).toBeNull();
  });
  it("moves the keyboard to Undo after either choice", async () => {
    await start(); await otherTab(20); for (const name of ["Keep mine", "Load newer"]) { screen.getByRole("button", { name }).focus(); await press(name); expect(document.activeElement).toBe(screen.getByRole("button", { name: "Undo" })); await otherTab(30 + name.length); }
  });
  it("doesn't carry an old plan into the next week over a newer one", async () => {
    await start(); await press(/^Planner setup/); vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); await otherTab(20, { event: false }); await press("Current week"); expect(notice()).not.toBeNull(); expect(inStorage().realized).toEqual({ GOALS: 20 });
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
    await press(/^Planner setup/); expect(message.contains(screen.getByRole("button", { name: "Refresh provider" }))).toBe(false); expect(message.textContent).toContain("Try Refresh provider again.");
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
    await press(/^Planner setup/); paused(); fireEvent.click(screen.getByRole("button", { name: "Refresh provider" })); await settle(); expect(reads).toBe(1); paused();
    await press(/^Planner setup/); paused();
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
    const kept = JSON.stringify(inStorage("owner")); await press(/^Planner setup/); await press("Refresh provider"); await settle(); expect(reads).toHaveLength(2);
    expect(JSON.stringify(inStorage("owner"))).toBe(kept); expect(screen.getByTitle("Goalie starts so far this week / league minimum").textContent).toMatch(/2/);
    // The provider supplies a connected league's results, so they can't be corrected by hand (TJ #508).
    const total = screen.getByLabelText("Your totals so far GOALS total") as HTMLInputElement, shown = total.value; expect(total.closest("[inert]")).not.toBeNull();
    fireEvent.change(total, { target: { value: "99" } }); await settle(); expect(total.value).toBe(shown); expect(JSON.stringify(inStorage("owner"))).toBe(kept);
  });
});
