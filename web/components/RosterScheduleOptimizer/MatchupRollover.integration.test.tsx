import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, isLoading: false }) }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { ANONYMOUS_WORKSPACE_KEY, defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";

// A manual two-week matchup, Dec 14 to 27, saved while the page showed week one. "Former Center" was locked on Sunday and has left the roster.
const players = [["1", "Kept Center", "NJD"], ["2", "Other Center", "LAK"]].map(([id, name, team], index) => ({ id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r${id}`, name, teamAbbreviation: team,
  eligiblePositions: ["C"], eligibilityVerified: true, playerClass: "skater" as const, availability: "rostered" as const, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
const games = ["NJD", "LAK"].map(team => ({ id: `${team}23`, date: "2026-12-23", startsAt: "2026-12-24T00:00:00Z", teamAbbreviation: team, opponent: "NYR", home: true, status: "scheduled" as const, scheduleRevision: `s-${team}` }));
const stored = () => JSON.parse(localStorage.getItem(ANONYMOUS_WORKSPACE_KEY)!) as PlanningWorkspace;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
function save() {
  const saved = defaultWorkspace(new Date("2026-12-16T15:00:00Z"));
  saved.context = { ...saved.context, leagueId: "league", teamId: "team", startDate: "2026-12-14", endDate: "2026-12-20", timeZone: "America/New_York" };
  saved.roster = players.map(player => ({ playerId: player.id, position: "active" })); saved.manualPlayers = players;
  saved.rules = { ...saved.rules, lineupMode: "daily", rosterSlots: { C: 1, BN: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1,
    periods: [{ id: "matchup", start: "2026-12-14T08:00:00Z", end: "2026-12-28T08:00:00Z", remaining: 2, source: "manager" }] };
  saved.realized = { GOALS: 9 }; saved.opponent = { roster: [], realized: { GOALS: 7 }, remaining: null };
  saved.lockedAssignments = [{ date: "2026-12-20", playerId: "former", slotId: "C#1", source: "manager" }];
  writeWorkspace(localStorage, saved); return saved;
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
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a manual two-week matchup through the second Monday (TJ #333)", () => {
  it("keeps its score, opponent, add limit and Sunday's lock on the page at 3:00 a.m., and that lock no longer limits the plan", async () => {
    const saved = save();
    for (const instant of ["2026-12-21T07:59:59Z", "2026-12-21T08:00:00Z", "2026-12-23T17:00:00Z"]) {
      open(instant); await settle();
      expect(stored(), instant).toMatchObject({ context: { startDate: "2026-12-14", endDate: "2026-12-27", leagueId: "league", teamId: "team" }, realized: saved.realized, opponent: saved.opponent,
        lockedAssignments: saved.lockedAssignments, rules: { periods: [{ id: "matchup", remaining: 2 }] } });
      expect(screen.queryByText(/were cleared|was cleared/)).toBeNull();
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
