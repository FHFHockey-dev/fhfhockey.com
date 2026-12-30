import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: { id: "owner" } as { id: string } | null, isLoading: false }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: { session: { access_token: "token-owner", user: { id: "owner" } } } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { contextStorageKey, defaultWorkspace, workspaceStorageKey, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { leagueConfirmationsKey, writeLeagueConfirmations } from "lib/rosterScheduleOptimizer/leagueConfirmations";
import { parkPlan } from "lib/rosterScheduleOptimizer/newerPlan";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";
import { openSetting } from "./openSetting.fixture";

/** TJ, Dec 27, 2026: "A failed save must leave the old plan and unsaved edits intact." Every way RSO turns a plan to this
 * week, for every kind of plan, with storage that fails in every way it can. Dec 14 to 20 is last week; today is Wed, Dec 23. */
type Provider = "manual" | "yahoo" | "fantrax";
const KINDS: Provider[] = ["manual", "yahoo", "fantrax"], CONNECTED: Provider[] = ["yahoo", "fantrax"];
const players = [["1", "Kept Center", "NJD"], ["2", "Other Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const games = ["NJD", "LAK"].flatMap(team => ["2026-12-16", "2026-12-23", "2026-12-30"].map(date => ({ id: `${team}${date}`, date, startsAt: `${date}T23:59:00Z`, teamAbbreviation: team, opponent: "NYR", home: true, status: date < "2026-12-20" ? "final" as const : "scheduled" as const, scheduleRevision: `s-${team}` })));
const last = { startDate: "2026-12-14", endDate: "2026-12-20" }, current = { startDate: "2026-12-21", endDate: "2026-12-27" }, next = { startDate: "2026-12-28", endDate: "2027-01-03" }, third = { startDate: "2027-01-04", endDate: "2027-01-10" };
const matchupWeeks = [last, current, next, third].map((dates, index) => ({ ...dates, week: 11 + index, gameKey: "g" }));
const LIVE = "2026-12-20T17:00:00Z", TODAY = "2026-12-23T17:00:00Z";
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 90)); });

function plan(provider: Provider, dates = last, change: (saved: PlanningWorkspace) => void = () => undefined) {
  const saved = defaultWorkspace(new Date(`${dates.startDate}T15:00:00Z`));
  saved.context = { ...saved.context, provider, leagueId: "league", teamId: "team", ...dates, timeZone: "America/New_York" };
  saved.roster = players.map(player => ({ playerId: player.id, position: "active" })); saved.manualPlayers = players;
  saved.rules = { ...saved.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1 };
  saved.intent = { ...saved.intent, steps: [{ id: "move", type: "add", playerId: "2", at: `${dates.endDate}T17:00:00.000Z`, effectiveAt: `${dates.endDate}T17:00:00.000Z`, conditional: true, dependsOn: [] }] };
  change(saved); return saved;
}
const key = (dates = last, provider: Provider = "manual") => contextStorageKey(plan(provider, dates).context, "owner"), pointer = workspaceStorageKey("owner");
let answers: Array<(open: boolean) => void>, provided: ((body: { startDate: string; endDate: string }) => unknown) | null;
async function access(open = true) { for (const give of answers.splice(0)) await act(async () => give(open)); await settle(); }
async function open(instant: string) {
  vi.setSystemTime(new Date(instant));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return new Promise<Response>(resolve => answers.push(allowed => resolve({ ok: true, status: 200, json: async () => ({ data: { eligible: allowed, capabilities: allowed ? ["rso_sync"] : [] } }) } as Response)));
    if (url.endsWith("/provider") && provided) { const snapshot = provided(JSON.parse(String(init?.body))); return { ok: true, status: 200, json: async () => ({ success: true, snapshot, capabilities: { roster: true, availability: true, rules: true, matchup: true, acquisitions: true, limitations: [] } }) } as Response; }
    if (url.endsWith("/provider")) return { ok: false, status: 503, json: async () => ({ success: false, error: "offline fixture" }) } as Response;
    if (!url.includes("/data?")) return { ok: true, status: 200, json: async () => ({ data: null }) } as Response;
    const at = new Date().toISOString(), query = new URL(url, "http://localhost").searchParams;
    return { ok: true, status: 200, json: async () => ({ success: true, data: { players, games: games.filter(game => game.date >= query.get("startDate")! && game.date <= query.get("endDate")!), matchupWeeks, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: at, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } },
      read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at } }) } as Response;
  }));
  render(<RosterScheduleOptimizer />); await settle();
}
const later = async (instant = TODAY) => { vi.setSystemTime(new Date(instant)); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); await settle(); };
const press = async () => { fireEvent.click(screen.getAllByText("Current week", { selector: "button" })[0]); await settle(); };
const shown = () => ({ startDate: (screen.getAllByLabelText("From")[0] as HTMLInputElement).value, endDate: (screen.getAllByLabelText("Through")[0] as HTMLInputElement).value });
const tick = (index: number) => screen.getAllByRole("checkbox", { name: `Drop ${players[index].name}` })[0] as HTMLInputElement;
const flip = async (index: number) => { fireEvent.click(tick(index)); await settle(); };
const marks = (saved: PlanningWorkspace) => saved.intent.protectedPlayerIds.filter(id => !id.startsWith("rso:")).sort();
/** Storage as it really is, whatever a test makes the page see. */
const raw = () => { const all = { ...localStorage } as Record<string, string>; return Object.fromEntries(Object.entries(all).filter(([name]) => /workspace:v1|matchup-turn/.test(name))); };
const real = (name: string) => raw()[name] === undefined ? null : JSON.parse(raw()[name]) as PlanningWorkspace;

/** What storage does from now on. `partial` names the write that no longer fits. */
type Fault = "full" | "dropped" | "blocked" | "differs" | { partial: "last-opened" | "undo" | "marker" };
const original = { getItem: Storage.prototype.getItem, setItem: Storage.prototype.setItem };
const heal = () => { Storage.prototype.getItem = original.getItem; Storage.prototype.setItem = original.setItem; };
function fail(fault: Fault) {
  heal(); const quota = () => { throw new DOMException("full", "QuotaExceededError"); };
  if (fault === "full") Storage.prototype.setItem = quota;
  else if (fault === "dropped") Storage.prototype.setItem = () => undefined; // accepted without a word, and gone
  else if (fault === "blocked") { Storage.prototype.setItem = quota; Storage.prototype.getItem = () => { throw new DOMException("blocked", "SecurityError"); }; }
  else if (fault === "differs") {
    // The write is accepted, but its own dates read back something else from then on.
    const wrote = new Set<string>();
    Storage.prototype.setItem = function (name: string, value: string) { if (name.includes(":context:") && !name.endsWith(":undo")) wrote.add(name); original.setItem.call(this, name, value); };
    Storage.prototype.getItem = function (name: string) { const value = original.getItem.call(this, name); return value !== null && wrote.has(name) ? value.replace('"steps":[{', '"steps":[],"x":[{') : value; };
  } else {
    const stops = { "last-opened": (name: string) => name === pointer, undo: (name: string) => name.endsWith(":undo"), marker: (name: string) => name.includes("matchup-turn") }[fault.partial];
    Storage.prototype.setItem = function (name: string, value: string) { if (stops(name)) quota(); original.setItem.call(this, name, value); };
  }
}
const name = (fault: Fault) => typeof fault === "string" ? fault : `only the ${fault.partial} write fails`;
const line = () => screen.queryByRole("group", { name: "Next step" }) ?? document.createElement("div");
// The blocked reader throws SecurityError before a quota-limited write can succeed. Require the exact settings advice.
const blockedWarning = (dates: string) => `Your ${dates} plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing. Your edits are only in this tab. Allow this site to save data in your browser settings, then try saving again. If a reload is required, record your edits first. Reloading will discard unsaved changes.`;
const warned = (dates: string, fault?: Fault) => within(line()).queryByText(fault === "blocked" ? blockedWarning(dates) : new RegExp(`Your ${dates} plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing\\. Unsaved edits are only in this tab, so keep it open\\. Free up browser storage, then press Current week to try again\\.`));
/** The first message over the page. */
const first = () => line().firstElementChild!.textContent;
/** What a provider answers for these dates. */
const answered = (kind: Provider, { startDate, endDate }: typeof last, change: object = {}) => { const base = plan(kind, { startDate, endDate }), asOf = "2026-12-23T16:59:00Z";
  return { id: "s", context: { ...base.context, asOf }, players, roster: base.roster, games: [], forecasts: [], rules: { ...base.rules, periods: [] }, lockedAssignments: [], realized: {}, opponent: null, evidence: { roster: { source: "synthetic", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } }, ...change }; };
const again = async () => { if (screen.queryByRole("button", { name: /^Settings/ })) openSetting("League and team"); const button = screen.queryAllByRole("button", { name: "Refresh provider" })[0]; if (button) fireEvent.click(button); await settle(); };
const FAULTS: Fault[] = ["full", "dropped", { partial: "last-opened" }, { partial: "undo" }, "blocked", "differs"];
const each = (kinds: Provider[]) => kinds.flatMap(kind => FAULTS.map(fault => [kind, name(fault), fault] as const));

beforeEach(() => { answers = []; provided = null; vi.useFakeTimers({ toFake: ["Date"] }); vi.stubGlobal("Worker", undefined); Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true }); });
afterEach(() => { heal(); cleanup(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("\"Current week\" on a page left open past its week, with an edit that isn't saved yet", () => {
  /** Opened on Sunday, one tick changed while nothing could be stored, and left open until Wednesday. */
  async function unsaved(kind: Provider, week = false, change?: (saved: PlanningWorkspace) => void) {
    if (week) writeWorkspace(localStorage, plan(kind, current, item => { item.realized = { GOALS: 2 }; }), [], "owner");
    writeWorkspace(localStorage, plan(kind, last, change), [], "owner"); await open(LIVE); await access(); expect(shown()).toEqual(last);
    const before = raw(), was = tick(0).checked; fail("full"); await flip(0); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before); await later();
    return { before, edited: !was };
  }
  it.each(each(KINDS))("changed: a %s plan stays, warns, keeps the edit and what was stored (%s)", async (kind, _name, fault) => {
    const { before, edited } = await unsaved(kind); fail(fault); await press();
    expect(shown()).toEqual(last); expect(warned("Dec 14–20", fault)).not.toBeNull(); expect(first()).toMatch(/^Your Dec 14–20 plan/); expect(tick(0).checked).toBe(edited); expect(raw()).toEqual(before);
  });
  it.each(each(KINDS))("changed: the same when this week is stored already: a %s plan (%s)", async (kind, _name, fault) => {
    const { before, edited } = await unsaved(kind, true); fail(fault); await press();
    expect(shown()).toEqual(last); expect(warned("Dec 14–20", fault)).not.toBeNull(); expect(tick(0).checked).toBe(edited); expect(raw()).toEqual(before);
  });
  it.each(KINDS.flatMap(kind => [[kind, false], [kind, true]] as const))("changed: a %s plan turns once there is room, with the edit stored under its own dates, and opens again (this week stored: %s)", async (kind, week) => {
    const { edited } = await unsaved(kind, week); await press(); expect(shown()).toEqual(last); heal(); await press();
    expect(shown()).toEqual(current); expect(warned("Dec 14–20")).toBeNull(); const kept = real(key(last, kind))!; expect(marks(kept).includes("1")).toBe(!edited); expect(kept.intent.steps).toHaveLength(1);
    if (week) expect(real(key(current, kind))!.realized).toEqual({ GOALS: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Previous matchup week" })); await settle(); expect(shown()).toEqual(last); expect(tick(0).checked).toBe(edited);
  });
  it.each(KINDS)("changed: the new week of a %s plan has no score, credited starts, moves or locks of the old one, and keeps the roster and goalie minimum", async kind => {
    await unsaved(kind, false, item => { item.realized = { GOALS: 9 }; item.opponent = { roster: [], realized: { GOALS: 7 }, remaining: null }; item.rules.goalieMinimum = { ...item.rules.goalieMinimum, required: 4, credited: 2 }; item.lockedAssignments = [{ date: "2026-12-20", playerId: "1", slotId: "C#1", source: "manager" }]; });
    await press(); expect(shown()).toEqual(last); heal(); await press(); expect(shown()).toEqual(current); const now = real(key(current, kind))!, old = real(key(last, kind))!;
    expect(now).toMatchObject({ realized: {}, opponent: null, lockedAssignments: [], intent: { steps: [] }, rules: { goalieMinimum: { required: 4, credited: null } } }); expect(now.realized).toEqual({}); expect(now.roster).toEqual(old.roster);
    expect(old).toMatchObject({ realized: { GOALS: 9 }, opponent: { realized: { GOALS: 7 } }, rules: { goalieMinimum: { required: 4, credited: 2 } }, lockedAssignments: [{ playerId: "1" }] }); expect(old.intent.steps).toHaveLength(1);
  });
  it("changed: an earlier line about last week doesn't stand beside the warning, and nothing says to reload", async () => {
    writeWorkspace(localStorage, plan("manual", { startDate: "2026-12-07", endDate: "2026-12-13" }), [], "owner"); await open("2026-12-20T17:00:00Z"); await access(); expect(shown()).toEqual(last); expect(screen.queryByText(/stay with that week/)).not.toBeNull();
    fail("full"); await flip(0); await later(); await press(); expect(shown()).toEqual(last); expect(warned("Dec 14–20")).not.toBeNull(); expect(screen.queryByText(/stay with that week|were cleared/)).toBeNull(); expect(screen.queryByText(/then reload/)).toBeNull();
  });
  it("changed: a manual matchup's turn that can't be remembered changes nothing", async () => {
    const { before, edited } = await unsaved("manual", false, item => { item.realized = { GOALS: 9 }; }); fail({ partial: "marker" }); await press();
    expect(shown()).toEqual(last); expect(warned("Dec 14–20")).not.toBeNull(); expect(tick(0).checked).toBe(edited); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("changed: a reload after a failed save brings back the %s plan as it was last stored", async kind => {
    const { before, edited } = await unsaved(kind); await press(); expect(shown()).toEqual(last); expect(new URL(window.location.href).searchParams.get("week")).toBe(last.startDate);
    cleanup(); await open(TODAY); await access(); expect(raw()[key(last, kind)]).toBe(before[key(last, kind)]);
    if (shown().startDate !== last.startDate) { fireEvent.click(screen.getByRole("button", { name: "Previous matchup week" })); await settle(); }
    expect(shown()).toEqual(last); expect(tick(0).checked).toBe(!edited);
  });
  it("a corrected score made after the first attempt is in the copy the next one stores", async () => {
    await unsaved("manual", false, item => { item.realized = { GOALS: 9 }; }); await press(); expect(shown()).toEqual(last);
    fireEvent.change(screen.getByLabelText("Your totals so far GOALS total"), { target: { value: "11" } }); await settle(); heal(); await press();
    expect(shown()).toEqual(current); expect(real(key())!.realized).toEqual({ GOALS: 11 });
  });
});

describe("\"Current week\" from next week, with an edit that isn't saved yet", () => {
  async function unsaved(kind: Provider) {
    writeWorkspace(localStorage, plan(kind, next), [], "owner"); writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access();
    fireEvent.click(screen.getByRole("button", { name: "Next matchup week" })); await settle(); expect(shown()).toEqual(next);
    const before = raw(), was = [tick(0).checked, tick(1).checked]; fail("full"); await flip(0); expect(raw()).toEqual(before); return { before, was };
  }
  it.each(each(KINDS).filter(([, , fault]) => fault !== "differs"))("changed: a %s plan stays, warns, keeps the edit and what was stored (%s)", async (kind, _name, fault) => {
    const { before, was } = await unsaved(kind); fail(fault); await press();
    expect(shown()).toEqual(next); expect(warned("Dec 28–Jan 3", fault)).not.toBeNull(); expect(tick(0).checked).toBe(!was[0]); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("changed: trying again stores the latest %s draft, not the one from the first attempt", async kind => {
    const { was } = await unsaved(kind); await press(); expect(shown()).toEqual(next); await flip(1); heal(); await press();
    expect(shown()).toEqual(current); const kept = marks(real(key(next, kind))!); expect([kept.includes("1"), kept.includes("2")]).toEqual(was);
  });
});

describe("only looking at other weeks, with full storage (V-02)", () => {
  const step = async (label: "Next" | "Previous") => { fireEvent.click(screen.getByRole("button", { name: `${label} matchup week` })); await settle(); }, quiet = () => screen.queryAllByText(/couldn't be saved on this device/).length === 0;
  async function looking(kind: Provider) { writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); expect(shown()).toEqual(current); fail("full"); return raw(); }
  it.each(KINDS)("\"Current week\" gets back from next week, and nothing is written: a %s plan", async kind => {
    const before = await looking(kind); await step("Next"); expect(shown()).toEqual(next); await press(); expect(shown()).toEqual(current); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("also after several steps, coming and past weeks mixed: a %s plan", async kind => {
    const before = await looking(kind); await step("Next"); await step("Next"); expect(shown()).toEqual(third); await press(); expect(shown()).toEqual(current);
    for (const label of ["Previous", "Next", "Next", "Next", "Previous"] as const) await step(label); expect(shown()).toEqual(next); await press(); expect(shown()).toEqual(current); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("an edit made before stepping, that couldn't be saved, never leaves the page: a %s plan", async kind => {
    const before = await looking(kind), was = tick(0).checked; await flip(0); await step("Next"); await press(); expect(tick(0).checked).toBe(!was); expect(quiet()).toBe(false); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("an edit made on the week looked at holds that week: a %s plan", async kind => {
    const before = await looking(kind); await step("Next"); const was = tick(0).checked; await flip(0); await press(); expect(shown()).toEqual(next); expect(warned("Dec 28–Jan 3")).not.toBeNull(); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before);
  });
  it.each(CONNECTED.flatMap(kind => [[kind, false], [kind, true]] as const))("a refresh while looking isn't the manager's change, an edit after it is: a %s plan (edited: %s)", async (kind, edited) => {
    const before = await looking(kind); await step("Next"); provided = body => answered(kind, body, { roster: [{ playerId: "1", position: "active" }] }); await again(); await settle(); expect(screen.queryAllByRole("checkbox", { name: "Drop Other Center" })).toHaveLength(kind === "yahoo" ? 0 : 1);
    if (edited) await flip(0); await press(); expect(shown()).toEqual(edited ? next : current); expect(quiet()).toBe(!edited); expect(raw()).toEqual(before);
  });
  it.each(KINDS.flatMap(kind => ["Previous", "Current week"].map(way => [kind, way] as const)))("after a reload on next week a %s plan still gets out when nothing was changed: %s", async (kind, way) => {
    const before = await looking(kind); await step("Next"); expect(new URL(window.location.href).searchParams.get("week")).toBe(next.startDate); cleanup(); await open(TODAY); await access(); await settle();
    // A connected plan is still locked when the address is read, so it is on this week already.
    expect(shown()).toEqual(kind === "manual" ? next : current); if (way === "Previous" && kind === "manual") await step("Previous"); else await press(); expect(shown()).toEqual(current); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("the warning leaves once the plan on screen is stored, and not before: a %s plan", async kind => {
    await looking(kind); await step("Next"); await flip(0); await press(); expect(warned("Dec 28–Jan 3")).not.toBeNull(); await flip(1); expect(warned("Dec 28–Jan 3")).not.toBeNull();
    heal(); await flip(1); expect(warned("Dec 28–Jan 3")).toBeNull(); expect(shown()).toEqual(next); const kept = marks(real(key(next, kind))!); expect(kept.includes("1")).toBe(!tick(0).checked);
  });
});

describe("what RSO writes by itself is no change by the manager", () => {
  type Own = [name: string, prepare: (kind: Provider) => void, arrive: (kind: Provider) => Promise<void>, seen: (saved: PlanningWorkspace) => boolean];
  const field = (label: string) => screen.getAllByLabelText(label)[0], from = async (value: string) => { fireEvent.change(field("From"), { target: { value } }); await settle(); }, part = { startDate: "2026-12-24", endDate: current.endDate };
  const quiet = () => screen.queryAllByText(/couldn't be saved on this device/).length === 0, store = (kind: Provider, change?: (saved: PlanningWorkspace) => void) => { for (const dates of [next, current]) writeWorkspace(localStorage, plan(kind, dates, change), [], "owner"); };
  const answers = (record: object) => (kind: Provider) => { store(kind); writeLeagueConfirmations(localStorage, leagueConfirmationsKey("owner", plan(kind).context), { version: 1, confirmedRuleNotes: [], ...record }); };
  const nothing = async () => undefined, refresh = (change: object) => async (kind: Provider) => { provided = body => answered(kind, body, change); await again(); await settle(); };
  const week = { id: "week", start: "2026-12-21T08:00:00Z", end: "2026-12-28T08:00:00Z" };
  const OWN: Own[] = [
    ["league answers carried over", answers({ confirmedRuleNotes: ["League answer from an earlier week"], acquisitionTiming: "next_day" }), nothing, saved => saved.managerRuleOverrides?.acquisitionTiming === "next_day"],
    ["the league's goalie setup carried over", answers({ setup: { goalieCoverage: "cover", goalieWindow: "late", goalieSplit: "mon_thu" } }), nothing, saved => saved.intent.goalieCoverage === "cover" && saved.intent.revision > 0],
    ["a refresh: roster, rules and Drop ticks", store, refresh({ roster: [{ playerId: "1", position: "active" }], rules: { ...plan("yahoo").rules, rosterSlots: { C: 2, BN: 3 }, periods: [] } }), saved => saved.roster.length === 1 && saved.rules.rosterSlots.BN === 3],
    ["week entries Yahoo reports itself now", kind => store(kind, saved => { saved.managerRuleOverrides = { periods: [{ ...week, remaining: 1, source: "manager" }] }; }), refresh({ rules: { ...plan("yahoo").rules, periods: [{ ...week, remaining: 3, source: "provider" }] } }), saved => !saved.managerRuleOverrides?.periods?.length],
  ];
  // Fantrax has no refresh button here, so its answers come from the league record only.
  const CASES = OWN.flatMap(own => (own[2] === nothing ? CONNECTED : ["yahoo"] as Provider[]).map(kind => [own[0], kind, own] as const));
  const begin = async (kind: Provider, own: Own, full: boolean) => { own[1](kind); if (full) fail("full"); const before = raw(); await open(TODAY); await access(); await settle(); await own[2](kind); expect(shown()).toEqual(current); return before; };
  it.each(CASES)("changed: with full storage and nothing pressed every way out stays free, and nothing is written: %s (%s)", async (_name, kind, own) => {
    const before = await begin(kind, own, true); await from(part.startDate); expect(shown()).toEqual(part); expect(quiet()).toBe(true); await press(); expect(shown()).toEqual(current); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  it.each(CASES)("changed: a real edit beside it holds the page, and is stored once there is room: %s (%s)", async (_name, kind, own) => {
    const before = await begin(kind, own, true), was = tick(0).checked; await flip(0); await from(part.startDate); expect(shown()).toEqual(current); expect(quiet()).toBe(false); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before);
    heal(); await from(part.startDate); expect(shown()).toEqual(part); expect(marks(real(key(current, kind))!).includes("1")).toBe(was);
  });
  it.each(CASES)("with storage working it is written as before: %s (%s)", async (_name, kind, own) => { await begin(kind, own, false); expect(own[3](real(key(current, kind))!)).toBe(true); });
  it("changed: past moves RSO drops from a matchup that still runs don't hold it either; an edit does", async () => {
    const matchup = { startDate: "2026-12-14", endDate: "2026-12-27" }; writeWorkspace(localStorage, plan("manual", matchup, item => { item.realized = { GOALS: 9 }; item.intent.steps[0] = { ...item.intent.steps[0], at: "2026-12-16T17:00:00.000Z", effectiveAt: "2026-12-16T17:00:00.000Z" }; item.rules.periods = [{ id: "matchup", start: "2026-12-14T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 2, source: "manager" }]; }), [], "owner");
    fail("full"); const before = raw(); await open(TODAY); await access(); expect(shown()).toEqual(matchup); expect(screen.queryAllByText(/Planned moves from last week were cleared/).length).toBeGreaterThan(0);
    await from("2026-12-21"); expect(shown()).toEqual(current); expect(quiet()).toBe(true); await from(matchup.startDate); expect(shown()).toEqual(matchup); await flip(0); await from("2026-12-21"); expect(shown()).toEqual(matchup); expect(quiet()).toBe(false); expect(raw()).toEqual(before);
  });
});

describe("the whole warning above the week's grid (TJ, point 4)", () => {
  const above = () => document.getElementById("rso-week-kept"), words = (dates: string) => `Your ${dates} plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing. Unsaved edits are only in this tab, so keep it open. Free up browser storage, then press Current week to try again.`;
  it("changed: it stands before \"This week is over\", is announced once, and one Dismiss takes it away", async () => {
    writeWorkspace(localStorage, plan("manual"), [], "owner"); await open(LIVE); await access(); fail("full"); await flip(0); await later(); await press();
    expect(above()).not.toBeNull(); expect(above()!.textContent).toContain(words("Dec 14–20")); expect(above()!.compareDocumentPosition(document.getElementById("rso-week-over")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("alert").filter(item => item.textContent!.includes(words("Dec 14–20")))).toHaveLength(1); expect(above()!.closest("[role=alert]")).not.toBeNull(); // the one copy is the one announced
    fireEvent.click(within(above()!).getByRole("button", { name: "Dismiss" })); expect(above()).toBeNull(); expect(screen.queryByText(new RegExp("couldn't be saved on this device"))).toBeNull(); expect(shown()).toEqual(last);
  });
  it.each(KINDS)("changed: also on a coming week, and gone once the plan is stored: a %s plan", async kind => {
    writeWorkspace(localStorage, plan(kind, next), [], "owner"); writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); fireEvent.click(screen.getByRole("button", { name: "Next matchup week" })); await settle(); fail("full"); await flip(0); await press();
    expect(document.getElementById("rso-week-over")).toBeNull(); expect(above()).not.toBeNull(); expect(above()!.textContent).toContain(words("Dec 28–Jan 3")); heal(); await flip(1); expect(above()).toBeNull();
  });
});

describe("the warning stands once, whole, over everything, and is announced", () => {
  it.each([1440, 390])("changed: one whole copy over the page, a live alert, at %ipx", async width => {
    writeWorkspace(localStorage, plan("manual"), [], "owner"); await open(LIVE); await access(); fail("full"); await flip(0); await later(); Object.defineProperty(window, "innerWidth", { value: width, configurable: true }); act(() => { window.dispatchEvent(new Event("resize")); }); await press();
    const text = /^Your Dec 14–20 plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing\. Unsaved edits are only in this tab, so keep it open\. Free up browser storage, then press Current week to try again\.$/;
    const all = screen.getAllByText(text); expect(all).toHaveLength(1); expect(line().contains(all[0])).toBe(true); expect(all[0].closest("[role=alert]")).not.toBeNull(); expect(all[0].closest("[hidden]")).toBeNull();
  });
});

describe("another tab stored a different plan for the week being left (neither is written over)", () => {
  async function held(kind: Provider) {
    writeWorkspace(localStorage, plan(kind, next), [], "owner"); writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access();
    fireEvent.click(screen.getByRole("button", { name: "Next matchup week" })); await settle();
    const theirs = JSON.stringify(plan(kind, next, item => { item.intent = { ...item.intent, objective: "agp", revision: 7 }; })); localStorage.setItem(key(next, kind), theirs); return theirs;
  }
  it.each(KINDS)("a %s draft waits in this tab, and comes back with the choice", async kind => {
    const theirs = await held(kind), was = tick(0).checked; await flip(0); await press();
    expect(shown()).toEqual(current); expect(raw()[key(next, kind)]).toBe(theirs);
    fireEvent.click(screen.getByRole("button", { name: "Next matchup week" })); await settle(); expect(tick(0).checked).toBe(!was); expect(screen.queryByRole("region", { name: "Newer plan" })).not.toBeNull();
  });
  it.each(KINDS)("changed: a %s draft that this tab can't keep either stays on screen", async kind => {
    const theirs = await held(kind), was = tick(0).checked; fail("full"); await flip(0); await press();
    expect(shown()).toEqual(next); expect(warned("Dec 28–Jan 3")).not.toBeNull(); expect(tick(0).checked).toBe(!was); expect(raw()[key(next, kind)]).toBe(theirs);
  });
});

describe("opening on this week", () => {
  /** An interrupted save: only the last-opened copy holds the later draft, so its own dates have to get it first. */
  function halfSaved(kind: Provider) { const draft = plan(kind, last, item => { item.intent = { ...item.intent, revision: 3, protectedPlayerIds: ["1"] }; }); localStorage.setItem(pointer, JSON.stringify(draft)); return draft; }
  it.each(each(KINDS).filter(([kind,, fault]) => kind !== "manual" || fault !== "blocked"))("changed: a %s plan stays on its week and warns when its own copy can't be made (%s)", async (kind, _name, fault) => {
    halfSaved(kind); const before = raw(); if (fault === "blocked") { await open(TODAY); fail(fault); } else { fail(fault); await open(TODAY); }
    await access(); expect(shown()).toEqual(last); expect(warned("Dec 14–20", fault)).not.toBeNull(); expect(tick(0).checked).toBe(false); expect(raw()[pointer]).toBe(before[pointer]);
    if (fault !== "differs") expect(raw()).toEqual(before);
  });
  it.each(KINDS)("a %s plan turns when it can be stored, and its week holds all of it", async kind => {
    const draft = halfSaved(kind); await open(TODAY); await access(); expect(shown()).toEqual(current); expect(real(key(last, kind))).toMatchObject({ intent: { protectedPlayerIds: ["1"], steps: draft.intent.steps }, roster: draft.roster });
  });
  it.each(KINDS)("a %s plan already stored under its dates turns even without room for more, and stays stored as it was", async kind => {
    writeWorkspace(localStorage, plan(kind), [], "owner"); const before = raw(); fail("full"); await open(TODAY); await access(); expect(shown()).toEqual(current); expect(raw()).toEqual(before);
  });
  it("a plan that can't be read isn't opened, and nothing is written over it", async () => {
    halfSaved("manual"); const before = raw(); fail("blocked"); await open(TODAY); expect(shown()).toEqual(current); await press(); expect(raw()).toEqual(before);
  });
  it("when storage becomes blocked, an empty plan still goes from next week to this one, and its rules come along", async () => {
    await open(TODAY); await access(); fail("blocked"); for (const [label, value] of [["Through", next.endDate], ["From", next.startDate]]) { fireEvent.change(screen.getAllByLabelText(label)[0], { target: { value } }); await settle(); }
    expect(shown()).toEqual(next); await press(); expect(shown()).toEqual(current); expect(warned("Dec 28–Jan 3")).toBeNull();
  });
  it("changed: a manual plan with only a move and a period that can't be stored loses neither", async () => {
    writeWorkspace(localStorage, plan("manual"), [], "owner"); localStorage.removeItem(key()); fail("full"); await open(TODAY);
    expect(shown()).toEqual(last); expect(warned("Dec 14–20")).not.toBeNull(); expect(real(pointer)!.intent.steps).toHaveLength(1);
  });
});

describe("when access arrives late, with a goal chosen meanwhile that isn't saved yet", () => {
  async function unsaved(kind: Provider) {
    writeWorkspace(localStorage, plan(kind, next, item => { item.intent.objective = "outcome"; }), [], "owner"); await open(TODAY); expect(shown()).toEqual(next);
    const before = raw(), goal = within(screen.getByRole("group", { name: "Lineup goal" })).getByRole("button", { name: /Most starts/ }); fail("full"); fireEvent.click(goal); await settle(); expect(raw()).toEqual(before); return before;
  }
  const chosen = () => within(screen.getByRole("group", { name: "Lineup goal" })).getByRole("button", { name: /Most starts/ }).getAttribute("aria-pressed");
  it.each(each(CONNECTED))("changed: a %s plan stays, warns, keeps the goal and what was stored (%s)", async (kind, _name, fault) => {
    const before = await unsaved(kind); fail(fault); await access();
    expect(shown()).toEqual(next); expect(chosen()).toBe("true");
    // Once that save has stored the draft whole, the warning has done its work (V-03).
    const stored = (real(key(next, kind))?.intent.objective === "agp" && fault !== "differs"); expect(warned("Dec 28–Jan 3", fault) === null).toBe(stored); if (typeof fault === "string") expect(stored).toBe(false);
    // Next week isn't over, so the ordinary save goes on trying: its own dates hold the old plan or the whole new draft.
    if (fault === "full" || fault === "blocked" || fault === "dropped") expect(raw()).toEqual(before);
    else { const dated = real(key(next, kind))!, old = JSON.parse(before[key(next, kind)]) as PlanningWorkspace; expect([old, { ...old, intent: { ...old.intent, objective: "agp", revision: dated.intent.revision } }]).toContainEqual(dated); }
    // The turn that failed isn't tried again by itself.
    heal(); await press(); expect(shown()).toEqual(current); expect(real(key(next, kind))!.intent.objective).toBe("agp");
  });
  it.each(CONNECTED)("changed: once the ordinary save has stored a %s draft whole, Current week turns even if its Undo steps still don't fit", async kind => {
    await unsaved(kind); fail({ partial: "undo" }); await access(); expect(shown()).toEqual(next); expect(real(key(next, kind))!.intent.objective).toBe("agp");
    await press(); expect(shown()).toEqual(current); expect(real(key(next, kind))!.intent.objective).toBe("agp");
  });
  it.each(CONNECTED)("changed: a %s plan turns when there is room, with the goal stored under its own dates", async kind => {
    await unsaved(kind); heal(); await access(); expect(shown()).toEqual(current); expect(real(key(next, kind))!.intent.objective).toBe("agp");
  });
});

describe("Yahoo's own matchup dates arrive and are longer than this week", () => {
  const matchup = { startDate: "2026-12-21", endDate: "2027-01-03" }, at = "2026-12-23T16:59:00Z";
  const snapshot = ({ startDate, endDate }: { startDate: string; endDate: string }) => { const base = plan("yahoo", { startDate, endDate }); return { id: "s", context: { ...base.context, asOf: at }, players, roster: base.roster, games: [], forecasts: [], rules: { ...base.rules, periods: [] }, lockedAssignments: [], realized: {}, opponent: null,
    evidence: { roster: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
    acquisitionEvidence: { source: "Yahoo team roster_adds and league current_week", asOf: at, counter: { coverageType: "week", coverageWeek: 12, reportedValue: 1, used: 1 }, limit: { present: true, reportedValue: 4, verified: true }, period: { week: 12, ...matchup, containsHorizon: true }, remaining: 3, limitations: [] } }; };
  /** On this week, with an older plan stored for the matchup's whole dates; the provider answers only when asked by hand. */
  async function waiting() {
    const empty = (dates: typeof last) => plan("yahoo", dates, item => { item.intent.steps = []; });
    writeWorkspace(localStorage, empty(matchup), [], "owner"); writeWorkspace(localStorage, empty(last), [], "owner"); await open(TODAY); await access(); expect(shown()).toEqual(current);
  }
  const refresh = async () => { provided = snapshot; if (screen.queryByRole("button", { name: /^Settings/ })) openSetting("League and team"); fireEvent.click(screen.getAllByRole("button", { name: "Refresh provider" })[0]); await settle(); await settle(); };
  it("goes to the matchup's dates when nothing is unsaved", async () => { await waiting(); await refresh(); expect(shown()).toEqual(matchup); expect(warned("Dec 21–27")).toBeNull(); });
  it("goes to them without room too when only Yahoo's own inputs are new", async () => { await waiting(); fail("full"); await refresh(); expect(shown()).toEqual(matchup); });
  it("changed: stays, warns and keeps an edit that can't be stored", async () => {
    await waiting(); const was = tick(0).checked, before = raw(); fail("full"); await flip(0); await refresh(); expect(shown()).toEqual(current); expect(warned("Dec 21–27")).not.toBeNull(); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before);
    heal(); await press(); expect(shown()).toEqual(matchup); expect(marks(real(key(current, "yahoo"))!).includes("1")).toBe(was);
  });
  it("changed: it warns once, tries again neither by itself nor on Dismiss, and goes there once the plan is stored", async () => {
    await waiting(); const was = tick(0).checked; let tries = 0; fail("full"); await flip(0); await refresh(); expect(warned("Dec 21–27")).not.toBeNull();
    Storage.prototype.setItem = (name: string) => { if (name === key(current, "yahoo")) tries++; throw new DOMException("full", "QuotaExceededError"); };
    await later(TODAY); await later(TODAY); expect(tries).toBe(0); fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]); await settle(); expect(tries).toBe(0); expect(shown()).toEqual(current); expect(warned("Dec 21–27")).toBeNull();
    heal(); await flip(1); await settle(); expect(shown()).toEqual(matchup); expect(marks(real(key(current, "yahoo"))!).includes("1")).toBe(was);
  });
});

describe("the ‹ Prev and Next arrows (section 1b)", () => {
  const ARROWS = [["Previous matchup week", last], ["Next matchup week", next]] as const;
  const step = async (label: string) => { fireEvent.click(screen.getByRole("button", { name: label })); await settle(); };
  const stays = (dates: string, fault?: Fault) => within(line()).queryByText(fault === "blocked" ? blockedWarning(dates) : new RegExp(`Your ${dates} plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing\\. Unsaved edits are only in this tab, so keep it open\\. Free up browser storage, then try again\\.`));
  /** This week on screen, last and next week stored too, and one tick changed that didn't fit. */
  async function unsaved(kind: Provider) {
    for (const dates of [last, next, current]) writeWorkspace(localStorage, plan(kind, dates), [], "owner"); await open(TODAY); await access(); expect(shown()).toEqual(current);
    const before = raw(), was = tick(0).checked; fail("full"); await flip(0); expect(raw()).toEqual(before); return { before, was };
  }
  const STOPS = FAULTS.filter(fault => fault !== "differs");
  it.each(KINDS.flatMap(kind => ARROWS.flatMap(([label]) => STOPS.map(fault => [kind, label, name(fault), fault] as const))))("changed: a %s plan stays, warns, keeps the edit and what was stored: %s (%s)", async (kind, label, _name, fault) => {
    const { before, was } = await unsaved(kind); fail(fault); await step(label);
    expect(shown()).toEqual(current); expect(stays("Dec 21–27", fault)).not.toBeNull(); expect(first()).toMatch(/^Your Dec 21–27 plan/); expect(screen.queryByText(/press Current week to try again/)).toBeNull(); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before);
  });
  it.each(KINDS.flatMap(kind => ARROWS.map(([label, dates]) => [kind, label, dates] as const)))("changed: once there is room a %s plan leaves with its latest edit stored, and opens again: %s", async (kind, label, dates) => {
    const { was } = await unsaved(kind); await step(label); expect(shown()).toEqual(current); await flip(1); heal(); await step(label);
    expect(shown()).toEqual(dates); expect(stays("Dec 21–27")).toBeNull(); expect(marks(real(key(current, kind))!)).toEqual(was ? ["1", "2"] : []);
    await step(label === ARROWS[0][0] ? "Next matchup week" : "Previous matchup week"); expect(shown()).toEqual(current); expect([tick(0).checked, tick(1).checked]).toEqual([!was, !was]);
  });
  it.each(KINDS)("changed: the week list and the phone's stepper do the same for a %s plan", async kind => {
    const { before, was } = await unsaved(kind); fireEvent.change(within(screen.getByRole("group", { name: "Matchup week" })).getByRole("combobox"), { target: { value: "0" } }); await settle();
    expect(shown()).toEqual(current); expect(stays("Dec 21–27")).not.toBeNull(); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before);
    cleanup(); heal(); Object.defineProperty(window, "innerWidth", { value: 390, configurable: true }); await open(TODAY); await access(); fail("full"); await flip(0); await step("Next matchup week"); expect(shown()).toEqual(current); expect(stays("Dec 21–27")).not.toBeNull();
  });
  it.each(KINDS.flatMap(kind => ["full", "blocked"].map(fault => [kind, fault as Fault] as const)))("a finished %s week that is only looked at can be left, with storage %s, and gets no new record", async (kind, fault) => {
    for (const dates of [last, current]) writeWorkspace(localStorage, plan(kind, dates), [], "owner"); await open(TODAY); await access(); await step("Previous matchup week"); expect(shown()).toEqual(last); const before = raw();
    fail(fault as Fault); await step("Next matchup week"); expect(shown()).toEqual(current); expect(screen.queryAllByText(/couldn't be saved/)).toEqual([]); expect(raw()).toEqual(before);
  });
  it.each(KINDS.flatMap(kind => ["full", "blocked"].map(fault => [kind, fault as Fault] as const)))("the same for a finished week with no %s plan of its own (storage %s)", async (kind, fault) => {
    writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); await step("Previous matchup week"); expect(shown()).toEqual(last); expect(real(key(last, kind))).toBeNull(); const before = raw();
    fail(fault as Fault); await step("Next matchup week"); expect(shown()).toEqual(current); expect(screen.queryAllByText(/couldn't be saved/)).toEqual([]); expect(raw()).toEqual(before);
  });
  it.each(KINDS.flatMap(kind => ARROWS.map(([label, dates]) => [kind, label, dates] as const)))("a %s plan that is stored leaves at the press itself, also with full storage: %s", async (kind, label, dates) => {
    for (const other of [last, next, current]) writeWorkspace(localStorage, plan(kind, other), [], "owner"); await open(TODAY); await access(); await flip(0); const before = raw(); fail("full");
    fireEvent.click(screen.getByRole("button", { name: label })); expect(shown()).toEqual(dates); await settle(); expect(shown()).toEqual(dates); expect(screen.queryAllByText(/couldn't be saved/)).toEqual([]); expect(raw()).toEqual(before);
  });
  it("a plan with nothing entered goes from week to week at the press itself", async () => {
    await open(TODAY); await access(); fireEvent.click(screen.getByRole("button", { name: "Next matchup week" })); expect(shown()).toEqual(next); await settle(); fail("full"); fireEvent.click(screen.getByRole("button", { name: "Previous matchup week" })); expect(shown()).toEqual(current);
  });
});

describe("every other way to change the dates (section 1b)", () => {
  const field = (label: string) => screen.getAllByLabelText(label)[0] as HTMLInputElement, set = (label: string) => async (value: string) => { fireEvent.change(field(label), { target: { value } }); await settle(); };
  const list = async (index: string) => { fireEvent.change(within(screen.getByRole("group", { name: "Matchup week" })).getByRole("combobox"), { target: { value: index } }); await settle(); };
  const arrow = async (label: string) => { fireEvent.click(screen.getByRole("button", { name: `${label} matchup week` })); await settle(); }, zone = set("League time zone");
  const stays = (dates: string, fault?: Fault) => screen.queryAllByText(fault === "blocked" ? blockedWarning(dates) : new RegExp(`Your ${dates} plan couldn't be saved on this device.*then try again\\.`)).length > 0, quiet = () => screen.queryAllByText(/couldn't be saved on this device/).length === 0;
  const AWAY: Array<[string, () => Promise<void>]> = [["From", () => set("From")("2026-12-24")], ["Through", () => set("Through")("2027-01-03")], ["the time zone", () => zone("America/Chicago")], ["the week list", () => list("0")]];
  async function unsaved(kind: Provider) { writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); const before = raw(), was = tick(0).checked; fail("full"); await flip(0); expect(raw()).toEqual(before); return { before, was }; }
  it.each(KINDS.flatMap(kind => AWAY.flatMap(([label, go]) => (["full", "dropped", "blocked"] as const).map(fault => [kind, label, fault, go] as const))))("changed: a %s plan stays, warns and keeps the edit: %s (%s), and the control goes back", async (kind, _label, fault, go) => {
    const { before, was } = await unsaved(kind); fail(fault); await go();
    expect(shown()).toEqual(current); expect(field("League time zone").value).toBe("America/New_York"); expect(stays("Dec 21–27", fault)).toBe(true); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before);
    heal(); await go(); expect(quiet()).toBe(true); expect(marks(real(key(current, kind))!).includes("1")).toBe(was);
  });
  it.each(KINDS)("changed: \"Full week\" from part of a week: a %s plan", async kind => {
    const part = { startDate: "2026-12-24", endDate: "2026-12-27" }; writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); await set("From")(part.startDate); expect(shown()).toEqual(part); const before = raw(), was = tick(0).checked;
    const full = () => screen.getAllByRole("button", { name: /^(Plan the )?[Ff]ull week$/ })[0]; fail("full"); await flip(0); fireEvent.click(full()); await settle(); expect(shown()).toEqual(part); expect(stays("Dec 24–27")).toBe(true); expect(tick(0).checked).toBe(!was); expect(raw()).toEqual(before);
    heal(); fireEvent.click(full()); await settle(); expect(shown()).toEqual(current); expect(marks(real(key(part, kind))!).includes("1")).toBe(was);
  });
  const BACK: Array<[string, () => Promise<void>]> = [["‹ Prev", () => arrow("Previous")], ["the week list", () => list("1")], ["From and Through", async () => { await set("From")(current.startDate); await set("Through")(current.endDate); }], ["Current week", press], ["the time zone and back, then ‹ Prev", async () => { await zone("America/Chicago"); expect(shown()).toEqual(next); await zone("America/New_York"); await arrow("Previous"); }]];
  it.each(KINDS.flatMap(kind => BACK.map(([label, go]) => [kind, label, go] as const)))("a coming week a %s plan only looked at lets go with full storage, and nothing is written: %s", async (kind, _label, go) => {
    writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); fail("full"); const before = raw(); await arrow("Next"); await go(); expect(shown()).toEqual(current); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  it.each(KINDS.flatMap(kind => ([["Next", () => arrow("Next")], ["the week list", () => list("1")], ["Through and From", async () => { await set("Through")(current.endDate); await set("From")(current.startDate); }], ["Current week", press]] as Array<[string, () => Promise<void>]>).map(([label, go]) => [kind, label, go] as const)))("a finished week a %s plan only looked at lets go too: %s", async (kind, _label, go) => {
    writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); fail("full"); const before = raw(); await arrow("Previous"); expect(shown()).toEqual(last); await go(); expect(shown()).toEqual(current); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  it("a typed date counts on Enter or on leaving the field; its half-typed steps and a half date change nothing", async () => {
    const stored = () => Object.keys(raw()).sort(); writeWorkspace(localStorage, plan("manual", current), [], "owner"); await open(TODAY); await access(); const before = stored(), type = async (value: string) => { fireEvent.keyDown(field("From"), { key: "2" }); await set("From")(value); };
    for (const step of ["2026-01-24", "2026-12-02", "0002-12-24", "2026-12-24"]) { await type(step); expect(field("From").value).toBe(step); expect(stored()).toEqual(before); }
    fireEvent.keyDown(field("From"), { key: "Enter" }); await settle(); expect(shown()).toEqual({ startDate: "2026-12-24", endDate: current.endDate }); expect(stored()).not.toEqual(before);
    await type("2026-12-23"); fireEvent.blur(field("From")); await settle(); expect(shown().startDate).toBe("2026-12-23"); await type("0002-12-23"); fireEvent.blur(field("From")); await settle(); expect(shown().startDate).toBe("2026-12-23");
  });
  it("changed: such an edit never goes into the record of a week that is over; it waits in this tab", async () => {
    for (const dates of [last, current]) writeWorkspace(localStorage, plan("manual", dates), [], "owner"); await open(TODAY); await access(); await arrow("Previous"); const over = raw()[key(last)], was = tick(0).checked;
    await set("Through")("2028-06-01"); expect(tick(0).closest("[inert]")).toBeNull(); await flip(0); expect(tick(0).checked).toBe(!was); await press(); expect(shown()).toEqual(current); expect(raw()[key(last)]).toBe(over);
    await arrow("Previous"); expect(shown()).toEqual(last); expect(tick(0).checked).toBe(!was); expect(raw()[key(last)]).toBe(over);
  });
  it.each(KINDS)("changed: an edit made while the typed dates name no range is stored with the week they were typed over: a %s plan", async kind => {
    writeWorkspace(localStorage, plan(kind, current), [], "owner"); await open(TODAY); await access(); const was = tick(0).checked; await set("From")("2026-12-30"); expect(shown()).toEqual({ startDate: "2026-12-30", endDate: current.endDate }); expect(screen.getAllByText("Start date must be on or before end date.").length).toBeGreaterThan(0);
    expect(tick(0).closest("[inert]")).toBeNull(); await flip(0); expect(tick(0).checked).toBe(!was); fail("full"); const before = raw()[key(current, kind)]; await press(); expect(tick(0).checked).toBe(!was); expect(raw()[key(current, kind)]).toBe(before); expect(quiet()).toBe(false);
    heal(); await press(); expect(shown()).toEqual(current); expect(tick(0).checked).toBe(!was); expect(marks(real(key(current, kind))!).includes("1")).toBe(was);
  });
});

describe("a week in the address (section 2)", () => {
  const address = () => new URL(window.location.href).searchParams.get("week"), quiet = () => screen.queryAllByText(/couldn't be saved on this device/).length === 0;
  const visit = async (week: string, instant = TODAY) => { window.history.replaceState(null, "", `/?week=${week}`); await open(instant); await access(); await settle(); }, prev = async () => { fireEvent.click(screen.getByRole("button", { name: "Previous matchup week" })); await settle(); };
  const draft = (kind: Provider) => plan(kind, last, item => { item.intent = { ...item.intent, revision: 3, protectedPlayerIds: ["1"] }; });
  it.each(KINDS)("changed: a week that is over goes to this week, its %s plan stays stored and one ‹ Prev away, and the address follows", async kind => {
    writeWorkspace(localStorage, draft(kind), [], "owner"); const before = raw()[key(last, kind)]; await visit(last.startDate);
    expect(shown()).toEqual(current); expect(address()).toBe(current.startDate); expect(quiet()).toBe(true); expect(raw()[key(last, kind)]).toBe(before); await prev(); expect(shown()).toEqual(last); expect(tick(0).checked).toBe(false); expect(raw()[key(last, kind)]).toBe(before);
  });
  it.each(KINDS)("changed: an old link does the same when this week's %s plan was the last one opened, and makes no record", async kind => {
    writeWorkspace(localStorage, plan(kind, current), [], "owner"); const before = raw(); await visit(last.startDate); expect(shown()).toEqual(current); expect(address()).toBe(current.startDate); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("changed: a half-finished earlier save is completed first: a %s plan", async kind => {
    localStorage.setItem(pointer, JSON.stringify(draft(kind))); await visit(last.startDate); expect(shown()).toEqual(current); expect(address()).toBe(current.startDate); expect(real(key(last, kind))).toMatchObject({ intent: { protectedPlayerIds: ["1"], revision: 3 } });
  });
  /** From the first write of the turn on, storage can neither be written nor read. */
  const blockedInTheTurn = () => { heal(); Storage.prototype.setItem = function (name: string, value: string) { if (!name.includes(":context:")) return original.setItem.call(this, name, value); fail("blocked"); throw new DOMException("blocked", "SecurityError"); }; };
  it.each(KINDS.flatMap(kind => (["full", "dropped", "blocked", "differs"] as const).map(fault => [kind, fault] as const)))("when that can't be stored the page stays there and warns, and gets away once it can: a %s plan (%s)", async (kind, fault) => {
    localStorage.setItem(pointer, JSON.stringify(draft(kind))); const before = raw(); if (fault === "blocked") blockedInTheTurn(); else fail(fault); await visit(last.startDate);
    expect(shown()).toEqual(last); expect(warned("Dec 14–20", fault)).not.toBeNull(); expect(tick(0).checked).toBe(false); expect(address()).toBe(last.startDate); expect(raw()[pointer]).toBe(before[pointer]); if (fault !== "differs") expect(raw()).toEqual(before);
    heal(); await press(); expect(shown()).toEqual(current); expect(real(key(last, kind))).toMatchObject({ intent: { protectedPlayerIds: ["1"] } });
  });
  it.each(KINDS.flatMap(kind => [[kind, false], [kind, true]] as const))("changed: a reload while looking at last week goes to this week, without a warning or a write: a %s plan (full storage: %s)", async (kind, full) => {
    for (const dates of [last, current]) writeWorkspace(localStorage, plan(kind, dates), [], "owner"); await open(TODAY); await access(); if (full) fail("full"); await prev(); expect(shown()).toEqual(last); expect(address()).toBe(last.startDate); const before = raw();
    cleanup(); await open(TODAY); await access(); await settle(); expect(shown()).toEqual(current); expect(address()).toBe(current.startDate); expect(quiet()).toBe(true); expect(raw()).toEqual(before);
  });
  const matchup = { startDate: last.startDate, endDate: current.endDate }, period = { id: "matchup", start: "2026-12-14T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 2, source: "manager" as const };
  it("a listed week that is over but belongs to a matchup still running isn't over: a manual plan, known by its period", async () => {
    writeWorkspace(localStorage, plan("manual", last, item => { item.rules.periods = [period]; item.realized = { GOALS: 9 }; }), [], "owner"); await visit(last.startDate); expect(shown()).toEqual(matchup); expect(address()).toBe(last.startDate);
  });
  it("nor is the middle week of a three-week one: the address still opens it", async () => {
    writeWorkspace(localStorage, plan("manual", { startDate: "2026-12-07", endDate: current.endDate }, item => { item.rules.periods = [{ ...period, start: "2026-12-07T08:00:00Z" }]; item.realized = { GOALS: 9 }; }), [], "owner"); await visit(last.startDate); expect(shown()).toEqual(last); expect(address()).toBe(last.startDate);
  });
  it.each(CONNECTED)("the same for a %s matchup, known by the plan's own dates", async kind => {
    writeWorkspace(localStorage, plan(kind, matchup), [], "owner"); await visit(last.startDate); expect(shown()).toEqual(matchup); expect(address()).toBe(last.startDate); expect(quiet()).toBe(true);
  });
  it.each(KINDS.flatMap(kind => [[kind, "2026-12-21T07:59:59Z", last], [kind, "2026-12-21T08:00:00Z", current]] as const))("a week is over at 3:00 a.m. in New York: a %s plan at %s", async (kind, instant, dates) => { writeWorkspace(localStorage, plan(kind), [], "owner"); await visit(last.startDate, instant); expect(shown()).toEqual(dates); expect(address()).toBe(dates.startDate); });
  it.each(CONNECTED)("changed: a %s plan waits on its week until access arrives, also on a later check", async kind => {
    writeWorkspace(localStorage, plan(kind), [], "owner"); window.history.replaceState(null, "", `/?week=${last.startDate}`); await open(TODAY); expect(shown()).toEqual(last); await access(false); expect(shown()).toEqual(last); expect(quiet()).toBe(true);
    await later(TODAY); await access(); await settle(); expect(shown()).toEqual(current); expect(address()).toBe(current.startDate);
  });
  it.each(KINDS)("two stored copies with different scores: the choice comes first: a %s plan", async kind => {
    writeWorkspace(localStorage, plan(kind, last, item => { item.realized = { GOALS: 9 }; }), [], "owner"); localStorage.setItem(pointer, JSON.stringify(plan(kind, last, item => { item.realized = { GOALS: 12 }; }))); const before = raw();
    await visit(last.startDate); expect(screen.queryByRole("region", { name: "Newer plan" })).not.toBeNull(); expect(shown()).toEqual(last); expect(raw()).toEqual(before);
  });
  it.each(KINDS)("a draft kept in this tab because another tab stored its own: the choice comes first: a %s plan", async kind => {
    writeWorkspace(localStorage, plan(kind, last, item => { item.realized = { GOALS: 12 }; }), [], "owner"); parkPlan(sessionStorage, draft(kind), [], "owner"); const before = raw(); await visit(last.startDate);
    expect(screen.queryByRole("region", { name: "Newer plan" })).not.toBeNull(); expect(shown()).toEqual(last); expect(tick(0).checked).toBe(false); expect(raw()).toEqual(before);
  });
  it.each(KINDS.flatMap(kind => ([[current.startDate, current], [next.startDate, kind === "manual" ? next : current], ["2026-12-16", current], ["2025-01-06", current], ["banana", current]] as const).map(([week, dates]) => [kind, week, dates] as const)))("unchanged: a %s plan with week=%s", async (kind, week, dates) => { writeWorkspace(localStorage, plan(kind, current), [], "owner"); const before = raw(); await visit(week); expect(shown()).toEqual(dates); expect(raw()[key(current, kind)]).toBe(before[key(current, kind)]); });
});

describe("a finished connected week keeps the inputs saved with it (TJ #497)", () => {
  it.each(CONNECTED)("changed: only the manager's unsaved change is added to a %s week, never the roster or rules on screen", async kind => {
    writeWorkspace(localStorage, plan(kind), [], "owner"); await open(LIVE); await access(); fail("full"); await flip(0); await later(); heal(); const before = real(key(last, kind))!; await press();
    const kept = real(key(last, kind))!; expect(shown()).toEqual(current); expect(kept.roster).toEqual(before.roster); expect(kept.rules).toEqual(before.rules); expect(kept.context).toEqual(before.context); expect(marks(kept)).not.toEqual(marks(before));
  });
});
