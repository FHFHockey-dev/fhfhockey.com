import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: { id: "owner" } as { id: string } | null, isLoading: false }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }), getSession: async () => ({ data: { session: auth.user ? { access_token: "made-up", user: { id: auth.user.id } } : null } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { contextStorageKey, defaultWorkspace, workspaceStorageKey } from "lib/rosterScheduleOptimizer/workspace";
import { plansInOtherZones } from "lib/rosterScheduleOptimizer/newerPlan";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

// A plan is stored under its time zone. The league's own zone (Pacific) can become known only after the week has turned.
const DEVICE = "America/New_York", LEAGUE = "America/Los_Angeles", SUNDAY = "2026-12-20T17:00:00Z", MONDAY = "2026-12-21T17:00:00Z";
const LAST = { startDate: "2026-12-14", endDate: "2026-12-20" }, NOW = { startDate: "2026-12-21", endDate: "2026-12-27" }, NEXT = { startDate: "2026-12-28", endDate: "2027-01-03" };
type Dates = typeof LAST; type Provider = "yahoo" | "fantrax" | "manual";
const players = [["1", "Kept Center", "NJD"], ["2", "Streamed Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: index ? "free_agent" as const : "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const matchupWeeks = [LAST, NOW, NEXT].map((dates, index) => ({ gameKey: "nhl", week: 11 + index, ...dates }));
/** A plan with one chosen move on its fifth day, at noon in New York, or with none. */
const plan = (dates: Dates, moves: boolean, timeZone = DEVICE, provider: Provider = "yahoo", league = "league", team = "team"): PlanningWorkspace => {
  const base = defaultWorkspace(new Date("2026-12-16T15:00:00Z")), at = new Date(Date.parse(`${dates.startDate}T17:00:00Z`) + 4 * 86_400_000).toISOString();
  return { ...base, context: { ...base.context, provider, leagueId: league, teamId: team, ...dates, timeZone }, roster: [{ playerId: "1", position: "active" }], manualPlayers: players as PlanningWorkspace["manualPlayers"],
    rules: { ...base.rules, lineupMode: "daily", rosterSlots: { C: 2, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [] }, lockedAssignments: [],
    intent: { ...base.intent, steps: moves ? [{ id: `move-${dates.startDate}`, type: "add", playerId: "2", at, effectiveAt: at, conditional: false, dependsOn: [] }] : [] } };
};
const keyOf = (saved: PlanningWorkspace, person: string | null = "owner") => contextStorageKey(saved.context, person);
const put = (saved: PlanningWorkspace, person: string | null = "owner") => { localStorage.setItem(keyOf(saved, person), JSON.stringify(saved)); return saved; };
const lastOpened = (saved: PlanningWorkspace, person: string | null = "owner") => { put(saved, person); localStorage.setItem(workspaceStorageKey(person), JSON.stringify(saved)); return saved; };
const weeks = () => Object.fromEntries(Object.keys(localStorage).filter(key => key.includes(":context:") && !key.endsWith(":undo")).sort().map(key => [key, localStorage.getItem(key)!]));
/** Every record from before is still there, byte for byte. */
const unchanged = (before: Record<string, string>) => { const after = weeks(); for (const [key, value] of Object.entries(before)) expect(after[key], key).toBe(value); };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 130)); });
/** `zone`: what Yahoo answers with; null while Yahoo is silent. */
let account: (dates: Dates) => unknown = () => null;
async function open(instant: string, zone: string | null) {
  vi.setSystemTime(new Date(instant)); const at = () => new Date().toISOString();
  const data = (seasonId: number) => ({ players, games: [], matchupWeeks, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: { source: "synthetic", asOf: at(), seasonId: 20262027, completeness: "complete", limitations: [] } },
    forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId, asOf: at(), scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body }) as Response, asked = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/access")) return json({ data: { eligible: true, capabilities: ["rso_sync"] } });
    if (url.endsWith("/yahoo-current-data")) return json({ success: true, data: data(asked.seasonId), read: { ...asked, evaluatedAt: at(), expiresAt: null, principalId: "owner" } });
    if (url.endsWith("/provider")) {
      if (!zone) return json({ success: false, error: "Yahoo is silent" }, 503);
      const base = plan({ startDate: asked.startDate, endDate: asked.endDate }, false, zone, asked.provider);
      return json({ success: true, capabilities: { roster: true, availability: true, rules: true, matchup: true, acquisitions: true, limitations: [] }, snapshot: { id: `y:${at()}`, matchupWeeks, context: { ...base.context, asOf: at() }, players, roster: base.roster, games: [], forecasts: [], rules: base.rules,
        lockedAssignments: [], realized: {}, opponent: null, evidence: { roster: { source: "synthetic", asOf: at(), seasonId: 20262027, completeness: "complete", limitations: [] } } } });
    }
    if (url.includes("/data?")) return json({ success: true, data: data(20262027), read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at() } });
    if (url.includes("/workspace?")) { const query = new URL(url, "http://localhost").searchParams; return json({ data: account({ startDate: query.get("startDate")!, endDate: query.get("endDate")! }) }); }
    return json({ data: null });
  }));
  render(<RosterScheduleOptimizer />); await settle(); await settle();
  fireEvent.click(document.querySelector<HTMLButtonElement>('button[aria-controls="rso-setup-body"][aria-expanded="false"]')!); await settle();
}
const again = async (instant: string, zone: string | null) => { cleanup(); window.history.replaceState(null, "", "/"); await open(instant, zone); };
const step = async (name: "Previous matchup week" | "Next matchup week" | "Current week") => { fireEvent.click(screen.getAllByRole("button", { name })[0]); await settle(); await settle(); };
const from = () => (screen.getAllByLabelText("From")[0] as HTMLInputElement).value;
const adds = () => Number(/Planned adds: (\d+)/.exec(screen.getAllByLabelText("Planned adds")[0].textContent!)![1]);
const moveTime = () => (screen.queryAllByLabelText("Action (league time)")[0] as HTMLInputElement | undefined)?.value;
const question = () => screen.queryByRole("region", { name: "Newer plan" }), pick = async (name: string) => { fireEvent.click(within(question()!).getByRole("button", { name })); await settle(); };
const tick = () => screen.getAllByRole("checkbox", { name: "Drop Kept Center" })[0] as HTMLInputElement, edit = async () => { fireEvent.click(tick()); await settle(); };
/** Moves the chosen move by an hour, a change every comparison sees. */
const later = async () => { fireEvent.change(screen.getAllByLabelText("Action (league time)")[0], { target: { value: moveTime()!.replace(/T(\d\d)/, (_, hour) => `T${String(Number(hour) + 1).padStart(2, "0")}`) } }); await settle(); };
const ZONE_LINE = /This plan was saved under Eastern time/;

beforeEach(() => { auth.user = { id: "owner" }; vi.useFakeTimers({ toFake: ["Date"] }); vi.stubGlobal("Worker", undefined); Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true }); });
afterEach(() => { cleanup(); account = () => null; vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a plan stored before the league's time zone was known (R-TZ)", () => {
  it("is shown after ‹ when the zone is learned after the week turned: same instant, in league time, and nothing is stored by looking", async () => {
    lastOpened(plan(LAST, true)); await open(MONDAY, LEAGUE); expect(from()).toBe(NOW.startDate); expect(adds()).toBe(0);
    const before = weeks(); await step("Previous matchup week");
    expect(from()).toBe(LAST.startDate); expect(adds()).toBe(1); expect(moveTime()).toBe("2026-12-18T09:00"); // noon in New York
    expect(document.body.textContent).toMatch(ZONE_LINE); expect(question()).toBeNull(); expect(weeks()).toEqual(before);
    await step("Next matchup week"); expect(from()).toBe(NOW.startDate); expect(adds()).toBe(0); expect(document.body.textContent).not.toMatch(ZONE_LINE); unchanged(before);
    await again(MONDAY, LEAGUE); await step("Previous matchup week"); expect(adds()).toBe(1); unchanged(before);
  });
  it("shows a coming week planned ahead, stores nothing by looking, and a change goes under the league's zone beside the old record", async () => {
    lastOpened(plan(LAST, false)); const ahead = put(plan(NEXT, true)); await open(MONDAY, LEAGUE);
    const before = weeks(); await step("Next matchup week");
    expect(from()).toBe(NEXT.startDate); expect(adds()).toBe(1); expect(moveTime()).toBe("2027-01-01T09:00"); expect(weeks()).toEqual(before);
    await later(); const stored = JSON.parse(localStorage.getItem(keyOf(plan(NEXT, true, LEAGUE)))!) as PlanningWorkspace;
    expect(stored.intent.steps[0].id).toBe(ahead.intent.steps[0].id); expect(stored.intent.steps[0].at).toBe("2027-01-01T18:00:00.000Z"); expect(stored.context.timeZone).toBe(LEAGUE); unchanged(before);
    // The old record is where this one came from, so nobody is asked to choose between them.
    await again(MONDAY, LEAGUE); await step("Next matchup week"); expect(adds()).toBe(1); expect(question()).toBeNull(); unchanged(before);
  });
  it("offers the plan with a move when an empty one stands under the league's zone; the empty one stays one Undo away", async () => {
    lastOpened(plan(LAST, false)); put(plan(NEXT, true)); put(plan(NEXT, false, LEAGUE)); const before = weeks(); await open(MONDAY, LEAGUE); await step("Next matchup week");
    expect(adds()).toBe(0); expect(question()!.textContent).toMatch(/saved under Eastern time.*chosen moves/); unchanged(before);
    await pick("Load the other"); expect(adds()).toBe(1); expect(localStorage.getItem(keyOf(plan(NEXT, true)))).toBe(before[keyOf(plan(NEXT, true))]);
    fireEvent.click(screen.getAllByRole("button", { name: /^Undo/ })[0]); await settle(); expect(adds()).toBe(0); expect(localStorage.getItem(keyOf(plan(NEXT, true)))).toBe(before[keyOf(plan(NEXT, true))]);
  });
  it("Keep this one is remembered, and neither record changes its moves", async () => {
    lastOpened(plan(LAST, false)); put(plan(NEXT, true)); put(plan(NEXT, false, LEAGUE)); const before = weeks(); await open(MONDAY, LEAGUE); await step("Next matchup week");
    await pick("Keep this one"); expect(adds()).toBe(0); await again(MONDAY, LEAGUE); await step("Next matchup week"); expect(question()).toBeNull(); expect(adds()).toBe(0);
    expect(localStorage.getItem(keyOf(plan(NEXT, true)))).toBe(before[keyOf(plan(NEXT, true))]); expect(JSON.parse(localStorage.getItem(keyOf(plan(NEXT, false, LEAGUE)))!).intent.steps).toEqual([]);
  });
  it("offers it for a finished week too", async () => {
    lastOpened(plan(LAST, true)); put(plan(LAST, false, LEAGUE)); const old = localStorage.getItem(keyOf(plan(LAST, true))); await open(MONDAY, LEAGUE); await step("Previous matchup week");
    expect(adds()).toBe(0); await pick("Load the other"); expect(adds()).toBe(1); await again(MONDAY, LEAGUE); await step("Previous matchup week"); expect(adds()).toBe(1); expect(question()).toBeNull();
    expect(localStorage.getItem(keyOf(plan(LAST, true)))).toBe(old);
  });
  it("asks when two different plans stand under two other zones, and not when they are alike or hold nothing", async () => {
    const central = { ...plan(NEXT, true, "America/Chicago"), intent: { ...plan(NEXT, true).intent, steps: [{ ...plan(NEXT, true).intent.steps[0], id: "other", at: "2026-12-30T18:00:00.000Z", effectiveAt: "2026-12-30T18:00:00.000Z" }] } };
    lastOpened(plan(LAST, false)); put(plan(NEXT, true)); put(central); await open(MONDAY, LEAGUE); let before = weeks(); await step("Next matchup week"); expect(adds()).toBe(1); expect(question()).not.toBeNull(); expect(weeks()).toEqual(before);
    localStorage.clear(); sessionStorage.clear(); lastOpened(plan(LAST, false)); put(plan(NEXT, true)); put(plan(NEXT, true, "America/Chicago")); await again(MONDAY, LEAGUE); before = weeks(); await step("Next matchup week"); expect(adds()).toBe(1); expect(question()).toBeNull(); expect(weeks()).toEqual(before);
    localStorage.clear(); sessionStorage.clear(); lastOpened(plan(LAST, false)); put(plan(NEXT, true, LEAGUE)); put(plan(NEXT, false)); await again(MONDAY, LEAGUE); await step("Next matchup week"); expect(adds()).toBe(1); expect(question()).toBeNull();
  });
  it("stores a change under neither of two different plans until the manager has picked one", async () => {
    const central = { ...plan(NEXT, true, "America/Chicago") }; central.intent = { ...central.intent, steps: [{ ...central.intent.steps[0], id: "other", at: "2026-12-30T18:00:00.000Z", effectiveAt: "2026-12-30T18:00:00.000Z" }] };
    lastOpened(plan(LAST, false)); put(plan(NEXT, true)); put(central); await open(MONDAY, LEAGUE); const before = weeks(); await step("Next matchup week"); expect(question()).not.toBeNull();
    await later(); expect(question()!.textContent).toContain("Your changes here aren't saved yet"); expect(weeks()).toEqual(before);
    await pick("Keep this one"); const own = JSON.parse(localStorage.getItem(keyOf(plan(NEXT, true, LEAGUE)))!) as PlanningWorkspace; expect(own.intent.steps).toHaveLength(1); unchanged(before);
  });
  it.each([
    ["a Drop box", (saved: PlanningWorkspace) => { saved.intent.protectedPlayerIds = ["1"]; }], ["a goal", (saved: PlanningWorkspace) => { saved.intent.objective = "agp"; }],
    ["an add limit", (saved: PlanningWorkspace) => { saved.rules.periods = [{ id: "Period 1", start: "2026-12-28T08:00:00.000Z", end: "2027-01-04T08:00:00.000Z", remaining: 2, source: "manager" }]; }],
    ["a score", (saved: PlanningWorkspace) => { saved.realized = { GOALS: 9 }; }], ["a lock", (saved: PlanningWorkspace) => { saved.lockedAssignments = [{ date: "2026-12-29", playerId: "1", slotId: "C#1", source: "manager" }]; }],
  ] as Array<[string, (saved: PlanningWorkspace) => void]>)("asks about a plan without moves that holds %s", async (_, enter) => {
    const old = structuredClone(plan(NEXT, false, DEVICE, "manual")); enter(old); lastOpened(plan(NOW, false, LEAGUE, "manual")); put(old); put(plan(NEXT, false, LEAGUE, "manual"));
    const before = localStorage.getItem(keyOf(old)); await open(MONDAY, null); await step("Next matchup week"); expect(question()).not.toBeNull(); expect(localStorage.getItem(keyOf(old))).toBe(before);
  });
  it("never shows another person's, league's, team's or source's plan, and skips a damaged record", async () => {
    lastOpened(plan(LAST, false)); put(plan(NEXT, true), "somebody else"); put(plan(NEXT, true), null); put(plan(NEXT, true, DEVICE, "yahoo", "other league")); put(plan(NEXT, true, DEVICE, "yahoo", "league", "other team")); put(plan(NEXT, true, DEVICE, "fantrax"));
    localStorage.setItem(keyOf(plan(NEXT, true, "America/Chicago")), "{ damaged"); localStorage.setItem(`${workspaceStorageKey("owner")}:context:%E0%A4%A`, "x"); const before = weeks();
    await open(MONDAY, LEAGUE); await step("Next matchup week"); expect(from()).toBe(NEXT.startDate); expect(adds()).toBe(0); expect(question()).toBeNull(); expect(document.body.textContent).not.toMatch(ZONE_LINE); unchanged(before);
  });
  it("finds nothing, and doesn't fail, where storage refuses to be listed or read", () => {
    const refuse = (): never => { throw new DOMException("denied", "SecurityError"); }, context = plan(NEXT, true, LEAGUE).context, key = keyOf(plan(NEXT, true));
    expect(plansInOtherZones({ getItem: refuse, key: refuse, get length() { return refuse(); } }, context, "owner")).toEqual([]);
    expect(plansInOtherZones({ getItem: refuse, key: () => key, length: 1 }, context, "owner")).toEqual([]);
    expect(plansInOtherZones({ getItem: () => JSON.stringify(plan(NEXT, true)), key: () => key, length: 1 }, context, "owner")).toHaveLength(1);
  });
  it("leaves the plan on screen alone when only the zone is changed by hand", async () => {
    const other = { ...plan(NOW, true, "America/Chicago"), intent: { ...plan(NOW, true).intent, steps: [] } }; other.context = { ...other.context, asOf: "2026-12-21T16:00:00.000Z" }; lastOpened(plan(NOW, true)); put(other); const before = weeks(); await open(MONDAY, null);
    fireEvent.change(document.querySelector<HTMLSelectElement>("#rso-time-zone")!, { target: { value: "America/Denver" } }); await settle(); expect(adds()).toBe(1); unchanged(before);
  });
  it("asks nothing about the plan a zone changed by hand came from", async () => {
    lastOpened(plan(NOW, true, DEVICE, "manual")); await open(MONDAY, null); fireEvent.change(document.querySelector<HTMLSelectElement>("#rso-time-zone")!, { target: { value: LEAGUE } }); await settle(); await later();
    const before = weeks(); await step("Previous matchup week"); await step("Next matchup week"); expect(moveTime()).toBe("2026-12-25T10:00"); expect(question()).toBeNull(); unchanged(before);
  });
  it("asks nothing after Yahoo's zone arrived on the open week and the plan was changed since", async () => {
    lastOpened(plan(NOW, true)); await open(MONDAY, LEAGUE); expect(adds()).toBe(1); await later(); const old = localStorage.getItem(keyOf(plan(NOW, true)));
    await again("2026-12-22T17:00:00Z", LEAGUE); expect(adds()).toBe(1); expect(question()).toBeNull(); await step("Previous matchup week"); await step("Next matchup week"); expect(adds()).toBe(1); expect(question()).toBeNull(); expect(localStorage.getItem(keyOf(plan(NOW, true)))).toBe(old);
  });
  it("finds a Fantrax and a manual plan the same way", async () => {
    for (const provider of ["fantrax", "manual"] as const) {
      localStorage.clear(); sessionStorage.clear(); lastOpened(plan(NOW, false, LEAGUE, provider)); put(plan(LAST, true, DEVICE, provider)); const before = weeks(); await again(MONDAY, null); await step("Previous matchup week"); expect(adds(), provider).toBe(1); unchanged(before);
    }
  });
});

describe("what the page says about a week without moves (TJ, December 28, 2026)", () => {
  const NONE = "No plan was saved in this browser for these dates.", UNCHOSEN = "No moves were chosen for these dates. Suggested moves aren't saved until you choose one.", says = (text: string) => document.body.textContent!.includes(text);
  const lastWeek = async (provider: Provider = "yahoo") => { await open(MONDAY, provider === "yahoo" ? LEAGUE : null); await step("Previous matchup week"); expect(from()).toBe(LAST.startDate); };
  it("no plan in this browser: says so, and nothing about choosing", async () => {
    for (const provider of ["yahoo", "fantrax", "manual"] as const) { cleanup(); localStorage.clear(); lastOpened(plan(NOW, true, LEAGUE, provider)); await lastWeek(provider); expect(says(NONE), provider).toBe(true); expect(says(UNCHOSEN), provider).toBe(false); }
  });
  it("a stored plan without chosen moves: says that, never that none was saved", async () => {
    lastOpened(plan(NOW, false, LEAGUE)); put(plan(LAST, false, LEAGUE)); await lastWeek(); expect(adds()).toBe(0); expect(says(UNCHOSEN)).toBe(true); expect(says(NONE)).toBe(false);
  });
  it("a stored plan with a move, also under the old zone: neither", async () => {
    for (const zone of [LEAGUE, DEVICE]) { cleanup(); localStorage.clear(); lastOpened(plan(NOW, false, LEAGUE)); put(plan(LAST, true, zone)); await lastWeek(); expect(adds()).toBe(1); expect(says(NONE) || says(UNCHOSEN), zone).toBe(false); }
  });
  it("a plan with a move waits behind the question: doesn't say none was chosen", async () => {
    lastOpened(plan(NOW, false, LEAGUE)); put(plan(LAST, false, LEAGUE)); put(plan(LAST, true)); await lastWeek(); expect(question()).not.toBeNull(); expect(says(UNCHOSEN) || says(NONE)).toBe(false);
    await pick("Keep this one"); expect(says(UNCHOSEN)).toBe(true);
  });
  it("the account's plan gets its own sentence beside either one", async () => {
    account = dates => dates.startDate === LAST.startDate ? { workspace: plan(LAST, true, LEAGUE), snapshot: null, version: 1, updatedAt: "2026-12-17T17:00:00.000Z", capturedAt: "2026-12-17T17:00:00.000Z" } : null;
    lastOpened(plan(NOW, false, LEAGUE)); await lastWeek(); expect(says(NONE)).toBe(true); expect(says("Your account has a plan for these dates, saved Thu, Dec 17, with 1 chosen move.")).toBe(true); const before = weeks();
    await step("Next matchup week"); expect(says("Your account has a plan")).toBe(false); put(plan(LAST, false, LEAGUE)); await step("Previous matchup week"); expect(says(UNCHOSEN)).toBe(true); expect(says("Your account has a plan for these dates")).toBe(true); unchanged(before);
  });
  it("storage that can't be read, or a damaged record: says neither", async () => {
    lastOpened(plan(NOW, false, LEAGUE)); localStorage.setItem(keyOf(plan(LAST, false, LEAGUE)), "{ damaged"); await lastWeek(); expect(says(NONE) || says(UNCHOSEN)).toBe(false);
    cleanup(); localStorage.clear(); lastOpened(plan(NOW, false, LEAGUE)); await open(MONDAY, LEAGUE); const refuse = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    await step("Previous matchup week"); expect(says(NONE) || says(UNCHOSEN)).toBe(false); refuse.mockRestore();
  });
  it("a running or coming week: only what is true there", async () => {
    lastOpened(plan(NOW, false, LEAGUE)); await open(MONDAY, LEAGUE); expect(says("No moves chosen yet. Suggested moves aren't saved until you choose one.")).toBe(true); expect(says(NONE) || says(UNCHOSEN)).toBe(false);
    await step("Next matchup week"); expect(says(NONE)).toBe(false);
  });
  it("after the week turned: what stays with last week, its real dates, and only what the league's rules say about adds", async () => {
    lastOpened(plan(LAST, true)); await open(MONDAY, null); expect(says("Planned moves for Dec 14–20 stay with that week.")).toBe(true); expect(says("were cleared")).toBe(false); expect(says("adds reset")).toBe(false);
    cleanup(); localStorage.clear(); const limited = plan(LAST, true); limited.rules.periods = [{ id: "yahoo-week-11", start: "2026-12-14T08:00:00.000Z", end: "2026-12-21T08:00:00.000Z", remaining: 2, source: "provider" }]; lastOpened(limited);
    await open(MONDAY, null); expect(says("Planned moves for Dec 14–20 stay with that week; adds reset Monday.")).toBe(true);
  });
});
