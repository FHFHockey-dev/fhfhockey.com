import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningPlayer } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";

vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, teams: [] }) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const now = "2026-10-19T12:00:00.000Z", days = [19, 20, 21, 22, 23, 24, 25].map(day => `2026-10-${day}`), revision = "forge-daily-bridge-v1:drop-fixture";
/** name, on the roster, game days, points a game (null: no projection), ownership. Every game starts at 7 p.m. ET. */
type Row = [name: string, own: boolean, on: number[], goals: number | null, share?: number];
// Weakest over the week: Weak Holder, 4 points. The best plan lets Early Star play Monday, then drops that player: no game is lost.
const CLASH: Row[] = [["Weak Holder", true, [3, 4], 2], ["Early Star", true, [0], 6], ["Useful Pickup", false, [1, 2, 5], 3]];

function mount(rows: Row[], { adds = 1, slots = 1, objective = "outcome" as "outcome" | "agp" } = {}) {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now)); vi.stubGlobal("Worker", undefined);
  const players = rows.map(([name, own, , , share = 5], i): PlanningPlayer => ({ id: String(i + 1), nhlId: 70 + i, nhlTeamId: i + 1, rosterRevision: "r", name, teamAbbreviation: ["MIN", "BOS", "TOR", "MTL", "NYR"][i],
    eligiblePositions: ["C"], playerClass: "skater", eligibilityVerified: true, availability: own ? "rostered" : "free_agent", ownership: share, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const games = rows.flatMap(([, , on], i) => on.map(day => ({ id: `${i + 1}${day}`, date: days[day], startsAt: `${days[day]}T23:00:00Z`, teamAbbreviation: players[i].teamAbbreviation!, opponent: "SEA", home: true, status: "scheduled" as const, scheduleRevision: "s" })));
  const wire = { version: "forge-daily-bridge-wire-v1", seasonId: 20262027, limitations: [], runs: [[revision, revision, "forge-daily-bridge-v1:fixture", now, now]],
    rows: rows.flatMap(([, , on, goals], i) => goals === null ? [] : on.map(day => [String(i + 1), `${i + 1}${day}`, 0, `${days[day]}T23:00:00Z`, { GOALS: goals }, null, false, null])) };
  const evidence = { source: "synthetic", asOf: now, seasonId: 20262027, completeness: "complete", limitations: [] };
  const data = { players, games, forecasts: [], baselineSources: [], participationSources: [], evidence: { schedule: evidence, forecasts: evidence },
    forecastManifest: { version: "planning-forecasts-v1", id: "read", seasonId: 20262027, asOf: now, scheduleRevision: "s", rosterRevision: "r", issuedRevisionIds: [revision], baselineChecksum: null,
      requiredOpportunities: games.length, forecastedOpportunities: wire.rows.length, exclusionCounts: {}, rsoUsePolicy: { version: "rso-target-use-v1", revision: currentRsoUsePolicy().revision, bridgeRevisionIds: [revision] } } };
  const workspace = defaultWorkspace(new Date(now)), roster = players.filter(player => player.availability === "rostered");
  workspace.context = { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: days[0], endDate: days[6], timeZone: "America/New_York", asOf: now };
  workspace.roster = roster.map(player => ({ playerId: player.id, position: "active" })); workspace.manualPlayers = roster;
  workspace.intent = { ...workspace.intent, objective };
  workspace.rules = { ...workspace.rules, lineupMode: "daily", rosterSlots: { C: slots, BN: roster.length - slots }, acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "p", start: "2026-10-19T07:00:00Z", end: "2026-10-26T07:00:00Z", remaining: adds, source: "manager" }], scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] } };
  writeWorkspace(localStorage, workspace);
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => ({ ok: true, json: async () => url.endsWith("/access") ? { data: { eligible: false, capabilities: [] } } : !url.includes("/data?") ? { data: null }
    : { success: true, data: structuredClone(data), bridgeForecasts: structuredClone(wire), read: { nonce: (init?.headers as Record<string, string>)["X-RSO-Read-Nonce"], evaluatedAt: now } } }) as Response);
  vi.stubGlobal("fetch", fetcher); render(<RosterScheduleOptimizer />);
  fireEvent.click(screen.getAllByRole("button", { name: "Plan" })[0]);
  return fetcher;
}
const plan = () => screen.getByRole("region", { name: "Suggested plan" });
const roster = () => within(screen.getByRole("region", { name: "Roster and setup" }));
const line = () => screen.queryByText(/^(Selected|Suggested) drop$/)?.closest("p")?.textContent ?? null;
const metric = () => within(screen.getAllByRole("region", { name: "Plan summary" })[0]).getByText("Drop candidate").closest("article")!.querySelector("strong")!.textContent;
const tagged = () => roster().queryAllByText("DROP").map(tag => tag.closest("button")!.title);
const plans = (text: string) => waitFor(() => expect(plan().textContent).toContain(text), { timeout: 5000 });
const tick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Drop ${name}` }));

describe("the suggested drop is the suggested plan's drop", () => {
  it("names the plan's first drop, not the weakest player, in the line, the tag and Drop candidate, from one read", async () => {
    const fetcher = mount(CLASH);
    await plans("DROP Early Star");
    expect([line(), tagged(), metric()]).toEqual(["Suggested drop Early Star", ["Early Star"], "Early Star"]);
    expect(roster().getByText("DROP").title).not.toContain("Weakest");
    expect(fetcher.mock.calls.filter(([url]) => url.includes("/data?"))).toHaveLength(1);
  });
  it("lets the manager's own pick win, and names the one the plan uses when two are ticked", async () => {
    mount(CLASH); await plans("DROP Early Star");
    tick("Weak Holder"); await plans("DROP Weak Holder");
    expect([line(), tagged(), metric()]).toEqual(["Selected drop Weak Holder", ["Weak Holder"], "Weak Holder"]);
    tick("Early Star"); await plans("DROP Early Star");
    expect([line(), tagged(), metric()]).toEqual(["Selected drop Early Star", ["Early Star"], "Early Star"]);
  });
  it("shows the Yahoo share of the player it now names, from 50%", async () => {
    mount([CLASH[0], ["Early Star", true, [0], 6, 62], CLASH[2]]); await plans("DROP Weak Holder");
    expect(line()).toBe("Suggested drop Weak Holder");
    tick("Early Star"); await plans("DROP Early Star");
    expect(line()).toBe("Selected drop Early Star 62% rostered on Yahoo");
  });
  it("keeps the weakest droppable player when there is no plan", async () => {
    mount(CLASH.slice(0, 2)); await waitFor(() => expect(line()).toBe("Suggested drop Weak Holder"));
    expect([tagged(), metric()]).toEqual([["Weak Holder"], "Weak Holder"]);
    expect(roster().getByText("DROP").title).toContain("Weakest droppable player this week");
  });
  it("names both players a two-spot plan drops on its first move day, joined as the plan's own buttons join them", async () => {
    mount([["First Out", true, [0], 6], ["Second Out", true, [0], 5], ["Pickup One", false, [1, 2, 5], 3], ["Pickup Two", false, [1, 2, 5], 3]], { adds: 2, slots: 2 });
    await waitFor(() => expect(plan().textContent).toMatch(/DROP First Out.*DROP Second Out|DROP Second Out.*DROP First Out/), { timeout: 5000 });
    expect(line()).toMatch(/^Suggested drop (First Out \+ Second Out|Second Out \+ First Out)$/);
    expect(tagged().sort()).toEqual(["First Out", "Second Out"]);
  });
  it("does not say 'No drop suggested' beside a plan that drops a player with no games left", async () => {
    // The weakest-player pick skips anyone with no games left, and the other player is too widely rostered to suggest.
    mount([["Wide Star", true, [3, 4], 6, 80], ["Idle Holder", true, [], 0], CLASH[2]]);
    await plans("DROP Idle Holder");
    expect([line(), tagged(), metric()]).toEqual(["Suggested drop Idle Holder", ["Idle Holder"], "Idle Holder"]);
    expect(screen.queryByText("No drop suggested")).toBeNull();
  });
  it("stays with the suggested plan while the manager looks at an alternative", async () => {
    mount(CLASH); await plans("DROP Early Star");
    fireEvent.click(within(plan()).getByRole("button", { name: /drop Weak Holder/ }));
    expect(plan().textContent).toContain("not the suggested plan");
    expect(line()).toBe("Suggested drop Early Star");
  });
});
