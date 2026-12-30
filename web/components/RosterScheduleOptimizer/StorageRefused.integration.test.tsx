import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: { id: "owner" } as { id: string } | null, isLoading: false }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => auth }));
vi.mock("lib/supabase/client", () => {
  const rows: Record<string, unknown> = { external_teams: ["yahoo", "fantrax"].map(provider => ({ id: `${provider}-team`, external_league_id: `${provider}-league`, team_name: `Own ${provider}`, provider, team_metadata: { is_owned: true }, external_leagues: null })) };
  const answer = (data: unknown): unknown => new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data, error: null }) : () => answer(data) });
  return { default: { from: (table: string) => answer(rows[table] ?? null), auth: { getSession: async () => ({ data: { session: { access_token: "token-owner", user: { id: "owner" } } } }) } } };
});
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { contextStorageKey, defaultWorkspace, workspaceStorageKey, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

/** A browser may refuse storage before the page loads (cookies blocked for the site). Then merely touching
 * `window.localStorage` throws. The planner opens and works without stored plans, and never says that one is saved. */
type Provider = "yahoo" | "fantrax";
const CONNECTED: Provider[] = ["yahoo", "fantrax"];
const current = { startDate: "2026-12-21", endDate: "2026-12-27" }, next = { startDate: "2026-12-28", endDate: "2027-01-03" }, last = { startDate: "2026-12-14", endDate: "2026-12-20" };
const matchupWeeks = [last, current, next].map((dates, index) => ({ ...dates, week: 11 + index, gameKey: "g" }));
const TODAY = "2026-12-23T17:00:00Z", EDIT = "Goalie games needed";
const players = [["1", "Kept Center", "NJD"], ["2", "Other Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 90)); });

/** How a browser refuses, and what gives it back. */
const own = { local: Object.getOwnPropertyDescriptor(window, "localStorage")!, session: Object.getOwnPropertyDescriptor(window, "sessionStorage")! }, methods = { getItem: Storage.prototype.getItem, setItem: Storage.prototype.setItem };
const blocked = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
const touch = (get: () => Storage, which: Array<"localStorage" | "sessionStorage"> = ["localStorage", "sessionStorage"]) => { for (const name of which) Object.defineProperty(window, name, { configurable: true, get }); };
const heal = () => { Object.defineProperty(window, "localStorage", own.local); Object.defineProperty(window, "sessionStorage", own.session); Object.assign(Storage.prototype, methods); Reflect.deleteProperty(navigator, "locks"); };
const REFUSALS: Array<[string, () => void]> = [["touching it throws", () => touch(blocked)], ["as Chromium does it, the save lock too", () => { touch(blocked); Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async () => { throw new DOMException("The request was denied.", "SecurityError"); } } }); }], ["there is none", () => touch(() => null as unknown as Storage)], ["every read and write throws", () => { Object.assign(Storage.prototype, { getItem: blocked, setItem: blocked }); }]];

async function open() {
  vi.setSystemTime(new Date(TODAY));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response, at = new Date().toISOString();
    if (url.endsWith("/access")) return reply({ data: { eligible: true, capabilities: ["rso_sync"] } });
    if (url.endsWith("/provider")) { const asked = JSON.parse(String(init?.body)), base = defaultWorkspace(new Date(at)); return reply({ success: true, capabilities: { roster: true, availability: true, rules: true, matchup: true, acquisitions: true, limitations: [] },
      snapshot: { id: "s", context: { ...base.context, ...asked, leagueId: "yahoo-league", asOf: at }, players, roster: players.map(player => ({ playerId: player.id, position: "active" })), games: [], forecasts: [], rules: { ...base.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, periods: [] },
        lockedAssignments: [], realized: {}, opponent: null, evidence: { roster: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } } } }); }
    if (!url.includes("/data?")) return reply({ data: null });
    return reply({ success: true, data: { players, games: [], matchupWeeks, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: at, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } },
      read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at } });
  }));
  render(<RosterScheduleOptimizer />); await settle(); await settle();
}
const field = (label: string) => screen.getAllByLabelText(label)[0] as HTMLInputElement, change = async (label: string, value: string) => { fireEvent.change(field(label), { target: { value } }); await settle(); };
const shown = () => ({ startDate: field("From").value, endDate: field("Through").value });
const step = async (label: "Next" | "Previous") => { fireEvent.click(screen.getByRole("button", { name: `${label} matchup week` })); await settle(); };
const stays = (dates: string) => screen.queryAllByText(new RegExp(`Your ${dates} plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing\\. (Unsaved|Your) edits are only in this tab`)).length > 0;
const tick = () => screen.getAllByRole("checkbox", { name: "Drop Kept Center" })[0] as HTMLInputElement;
/** The first thing entered on an empty plan. */
const opponent = async () => { fireEvent.click(screen.getByText("Add opponent totals")); await settle(); };
const pick = async (provider: Provider) => { await change("Source", provider); if (field("My team").value !== `${provider}-team`) await change("My team", `${provider}-team`); await settle(); };

beforeEach(() => { auth.user = { id: "owner" }; vi.useFakeTimers({ toFake: ["Date"] }); vi.stubGlobal("Worker", undefined); Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true }); });
afterEach(() => { cleanup(); heal(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, "", "/"); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("what the warning tells the manager to do (TJ, Dec 28, 2026)", () => {
  const ALLOW = "Your edits are only in this tab. Allow this site to save data in your browser settings, then try saving again. If a reload is required, record your edits first. Reloading will discard unsaved changes.", FREE = "Free up browser storage, then ", whole = () => document.getElementById("rso-week-kept")!.textContent!;
  const warned = async (refuse: () => void) => {
    writeWorkspace(localStorage, { ...plan(), context: { ...plan().context, ...last } }, [], "owner");
    const before = { ...localStorage };
    refuse(); await open(); await opponent(); await step("Next");
    expect(shown()).toEqual(current);
    expect(screen.queryByText("Opponent totals so far")).not.toBeNull();
    expect(screen.queryAllByText(/^Saved/)).toEqual([]);
    heal();
    expect({ ...localStorage }).toEqual(before);
  };
  const writeOnly: [string, () => void] = ["only writes are refused", () => { Storage.prototype.setItem = blocked; }];
  it.each([...REFUSALS, writeOnly])("when the browser refuses, to allow saving, never to free up space (%s)", async (_name, refuse) => {
    await warned(refuse); expect(whole()).toContain(`so RSO stayed on that week and cleared nothing. ${ALLOW}`); expect(document.body.textContent).not.toMatch(/Free up browser storage|so keep it open/);
  });
  it("the same for Current week", async () => {
    writeWorkspace(localStorage, { ...plan(), context: { ...plan().context, ...next } }, [], "owner"); await open(); await step("Next"); touch(blocked); await opponent(); fireEvent.click(screen.getAllByText("Current week", { selector: "button" })[0]); await settle();
    expect(shown()).toEqual(next); expect(whole()).toContain(`cleared nothing. ${ALLOW}`);
  });
  it("full storage keeps its text", async () => {
    await warned(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; }); expect(whole()).toContain(`so keep it open. ${FREE}try again.`); expect(document.body.textContent).not.toContain(ALLOW);
  });
});

describe.each(REFUSALS)("storage refused before the page loads: %s", (_name, refuse) => {
  it.each([["signed in", "owner"], ["signed out", null]] as const)("the page opens on this week, takes an edit and says it isn't stored (%s)", async (_who, id) => {
    auth.user = id ? { id } : null; refuse(); await open();
    expect(shown()).toEqual(current); expect(screen.queryAllByText(/preservation session|writers are paused/)).toEqual([]);
    await change(EDIT, "3"); expect(field(EDIT).value).toBe("3");
    expect(screen.queryAllByText(/Your current changes remain available until this tab closes or reloads/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/^Saved|request was denied|operation is insecure/)).toEqual([]);
  });
  it("other weeks open while nothing was changed, both ways, without a warning", async () => {
    refuse(); await open(); await step("Next"); expect(shown()).toEqual(next); await step("Previous"); expect(shown()).toEqual(current); await step("Previous"); expect(shown()).toEqual(last); await step("Next"); expect(shown()).toEqual(current);
    expect(screen.queryAllByText(/so RSO stayed on that week/)).toEqual([]);
  });
  it("an edit keeps the page on its week with the warning, and goes along once storage works", async () => {
    refuse(); await open(); await opponent(); await step("Next"); expect(shown()).toEqual(current); expect(stays("Dec 21–27")).toBe(true); expect(screen.queryByText("Opponent totals so far")).not.toBeNull();
    heal(); await step("Next"); expect(shown()).toEqual(next); expect(stays("Dec 21–27")).toBe(false);
    const kept = JSON.parse(localStorage.getItem(contextStorageKey(defaultWorkspace(new Date(TODAY)).context, "owner"))!) as PlanningWorkspace; expect(kept.opponent).not.toBeNull();
  });
  it.each(CONNECTED)("a %s team can be picked and other dates looked at; an edit stays and warns", async provider => {
    refuse(); await open(); await pick(provider); await change("Through", next.endDate); expect(shown()).toEqual({ ...current, endDate: next.endDate });
    fireEvent.click(screen.getAllByText("Current week", { selector: "button" })[0]); await settle(); expect(shown()).toEqual(current); expect(screen.queryAllByText(/so RSO stayed on that week/)).toEqual([]);
    if (provider !== "yahoo") return; // a Fantrax roster isn't read here, so there is nobody to tick
    const was = tick().checked; fireEvent.click(tick()); await settle(); expect(tick().checked).toBe(!was); await change("Through", next.endDate); expect(shown()).toEqual(current); expect(stays("Dec 21–27")).toBe(true); expect(tick().checked).toBe(!was);
  });
});

function plan() { const saved = defaultWorkspace(new Date(TODAY)); saved.rules.goalieMinimum.required = 4; return saved; }
it("only the tab's own storage is refused: the stored plan opens and the next edit is stored", async () => {
  writeWorkspace(localStorage, plan(), [], "owner"); touch(blocked, ["sessionStorage"]); await open();
  expect(field(EDIT).value).toBe("4"); await change(EDIT, "5"); expect((JSON.parse(localStorage.getItem(workspaceStorageKey("owner"))!) as PlanningWorkspace).rules.goalieMinimum.required).toBe(5);
});
it("storage that starts to refuse while the page is open: the page stays up, keeps the edit and what was stored, and warns", async () => {
  writeWorkspace(localStorage, plan(), [], "owner"); await open(); const before = { ...localStorage }; touch(blocked);
  await opponent(); await change(EDIT, "5"); act(() => { window.dispatchEvent(new Event("focus")); }); await settle(); await step("Next");
  expect(shown()).toEqual(current); expect(stays("Dec 21–27")).toBe(true); expect(field(EDIT).value).toBe("5"); heal(); expect({ ...localStorage }).toEqual(before);
});
