import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, isLoading: false }) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }) } } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { ANONYMOUS_WORKSPACE_KEY, defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { shownLineupsKey } from "lib/rosterScheduleOptimizer/shownLineups";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningData, PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

// A manual daily league on Tuesday, Dec 22: New Jersey at 7:00 p.m. ET, Los Angeles at 10:30 p.m. ET, everyone again Thursday.
const people = [["1", "Early Center", "NJD"], ["2", "Second Center", "NJD"], ["3", "Late Center", "LAK"]] as const;
const players = people.map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team, eligiblePositions: ["C"],
  eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const starts = { NJD: "2026-12-23T00:00:00Z", LAK: "2026-12-23T03:30:00Z" } as Record<string, string>;
const games = ["NJD", "LAK"].flatMap(team => [{ id: `${team}22`, date: "2026-12-22", startsAt: starts[team] }, { id: `${team}24`, date: "2026-12-24", startsAt: "2026-12-25T00:00:00Z" }]
  .map(game => ({ ...game, teamAbbreviation: team, opponent: "NYR", home: true, status: "scheduled" as const, scheduleRevision: `s-${game.id}` })));
let clock = "2026-12-22T17:00:00.000Z", saved: PlanningWorkspace;
function mount() {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(clock));
  const data: PlanningData = { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: {} };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/access")) return { ok: true, json: async () => ({ data: { eligible: false, capabilities: [] } }) } as Response;
    if (!url.includes("/data?")) return { ok: true, json: async () => ({ data: null }) } as Response;
    const at = new Date().toISOString(), query = new URL(url, "http://localhost").searchParams;
    // As the server does: only the asked dates. A plan narrowed to tomorrow gets no games for tonight.
    const asked = games.filter(game => game.date >= query.get("startDate")! && game.date <= query.get("endDate")!);
    return { ok: true, json: async () => ({ success: true, data: { ...structuredClone(data), games: asked, evidence: { schedule: { source: "synthetic", asOf: at, seasonId: 20262027, completeness: "complete", limitations: [] } },
      forecastManifest: { version: "planning-forecasts-v1", id: "m", seasonId: 20262027, asOf: at, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [], baselineChecksum: null, requiredOpportunities: 0, forecastedOpportunities: 0, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [] } } },
      read: { nonce: (init?.headers as Record<string, string>)?.["X-RSO-Read-Nonce"], evaluatedAt: at } }) } as Response;
  }));
  return render(<RosterScheduleOptimizer />);
}
const stored = () => JSON.parse(localStorage.getItem(ANONYMOUS_WORKSPACE_KEY)!) as PlanningWorkspace;
const lineups = () => JSON.parse(localStorage.getItem(shownLineupsKey(null, saved.context)) ?? "null");
const card = () => screen.queryByRole("region", { name: "Lineup for games already started" });
const reads = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter(url => url.includes("/data?")).map(url => new URL(url, "http://localhost").searchParams.get("startDate"));
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
beforeEach(() => {
  vi.stubGlobal("Worker", undefined); clock = "2026-12-22T17:00:00.000Z";
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(clock));
  saved = defaultWorkspace(new Date(clock));
  saved.context = { ...saved.context, leagueId: "my-league", teamId: "my-team", startDate: "2026-12-21", endDate: "2026-12-27", timeZone: "America/New_York", asOf: clock };
  saved.roster = players.map((player, index) => ({ playerId: player.id, position: index === 1 ? "bench" : "active" })); saved.manualPlayers = players;
  saved.rules = { ...saved.rules, lineupMode: "daily", rosterSlots: { C: 2, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "week", start: "2026-12-21T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 2, source: "manager" }] };
  saved.realized = { GOALS: 4 };
  writeWorkspace(localStorage, saved);
});
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a manual league after puck drop (TJ #312)", () => {
  it("records the lineup it shows, then assumes it after the lock, plans from tomorrow, and confirms with one tap that Undo reverses", async () => {
    const first = mount();
    await waitFor(() => expect(lineups()?.days["2026-12-22"]).toHaveLength(3));
    const shown = lineups().days["2026-12-22"].filter((row: { gameId: string }) => row.gameId === "NJD22").map((row: { playerId: string; slotId: string | null }) => [row.playerId, row.slotId]);
    expect(card()).toBeNull();
    first.unmount();
    clock = "2026-12-23T01:00:00.000Z"; mount(); // 8:00 p.m. ET: New Jersey has started, Los Angeles has not
    await waitFor(() => expect(card()).toBeTruthy());
    expect(card()!.textContent).toMatch(/RSO is assuming the lineup it showed at .*Until you answer, moves are planned from Wed, Dec 23\. Assumed spots don't count toward your points or goalie starts\./);
    expect(within(card()!).getAllByRole("listitem").map(item => item.getAttribute("data-state"))).toEqual(["assumed", "assumed"]);
    await settle();
    expect(stored().lockedAssignments).toEqual([]);
    expect(stored().realized).toEqual({ GOALS: 4 });
    fireEvent.click(within(card()!).getByRole("button", { name: "Yes, that's my lineup" }));
    await waitFor(() => expect(card()).toBeNull());
    await waitFor(() => expect(stored().lockedAssignments).toEqual(expect.arrayContaining(shown.map(([playerId, slotId]: [string, string | null]) => ({ date: "2026-12-22", playerId, slotId, source: "manager" })))));
    expect(stored().lockedAssignments).toHaveLength(2);
    expect(stored().realized, "still only what the manager entered").toEqual({ GOALS: 4 });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(stored().lockedAssignments).toEqual([]));
    expect(card()).toBeTruthy();
  });
  it("invents nothing when no lineup was shown before the lock, and takes 'he sat' as an answer", async () => {
    clock = "2026-12-23T01:00:00.000Z"; mount();
    await waitFor(() => expect(card()).toBeTruthy());
    expect(card()!.textContent).toContain("RSO didn't show a lineup before they locked. Who did you play?");
    expect(within(card()!).queryByRole("button", { name: "Yes, that's my lineup" })).toBeNull();
    // "Sat" alone reads as Saturday beside the week's day names.
    const menu = within(card()!).getByLabelText("Where Early Center played");
    expect(within(menu).getAllByRole("option").map(option => option.textContent)).toEqual(expect.arrayContaining(["C", "Sat out"]));
    expect(within(menu).queryByRole("option", { name: "Sat" })).toBeNull();
    fireEvent.change(menu, { target: { value: "sat" } });
    await waitFor(() => expect(stored().lockedAssignments).toEqual([{ date: "2026-12-22", playerId: "1", slotId: null, source: "manager" }]));
    expect(within(card()!).getAllByRole("listitem").map(item => item.getAttribute("data-state"))).toEqual(["confirmed", "unknown"]);
    fireEvent.change(within(card()!).getByLabelText("Where Second Center played"), { target: { value: "C#1" } });
    await waitFor(() => expect(card()).toBeNull());
  });
  it("suggests no move for tonight while tonight's lineup is unsettled", async () => {
    clock = "2026-12-23T01:00:00.000Z"; mount();
    await waitFor(() => expect(card()).toBeTruthy()); await settle();
    // One read finds tonight's started games, one plans from tomorrow, and then it rests.
    for (let i = 0; i < 6; i++) await settle();
    expect(reads()).toEqual(["2026-12-21", "2026-12-23"]);
    expect(document.body.textContent).not.toContain("Loading schedule and projections");
    const slider = screen.getAllByText(/Plan from Wed, Dec 23/);
    expect(slider.length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Full week" }), "nothing offers to plan tonight again").toBeNull();
    // The new plan starts tomorrow, so it says nothing about tonight's late game.
    expect(lineups()?.days["2026-12-22"]).toBeUndefined();
  });
});
