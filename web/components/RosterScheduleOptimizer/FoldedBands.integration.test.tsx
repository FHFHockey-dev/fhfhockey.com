import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: null, isLoading: false }) }));
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: { session: null } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ complete: true, error: null, teams: [{ id: 1, name: "One", abbreviation: "NJD", logo: "" }, { id: 2, name: "Two", abbreviation: "LAK", logo: "" }],
    games: [{ id: 1, season: 20262027, gameType: 2, gameDate: "2026-12-23", startTimeUTC: "2026-12-24T00:00:00Z", gameState: "FUT", homeTeam: { id: 1 }, awayTeam: { id: 2 } }] }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";
import { contextStorageKey, defaultWorkspace, writeWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import { currentRsoUsePolicy } from "lib/player-forecasts/rsoUsePolicy";
import type { PlanningWorkspace } from "lib/rosterScheduleOptimizer/planningTypes";
import { closeSettings, openSetting } from "./openSetting.fixture";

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
}
const now = plan("2026-12-21", "2026-12-27", 2);
// The page keeps its week in the address, so each test starts from a clean one.
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

// The Planner Setup half of this file went with the tabs: the settings are a panel over the page now (TJ, December 28, 2026, layout A).
describe("the Top 5 rests as a title-bar button on desktop (TJ #522), and Settings opens over the page", () => {
  const settings = () => screen.getByRole("button", { name: /^Settings/ }), topFive = () => screen.getByRole("button", { name: /^Top 5 team schedules/ }), panel = () => screen.queryByRole("dialog", { name: "Settings" });
  const start = async () => { writeWorkspace(localStorage, now, [], null); await open(); };
  it("starts folded, opens on one click and stays open until it is folded, whatever else is opened", async () => {
    await start(); expect(topFive().getAttribute("aria-expanded")).toBe("false"); expect(panel()).toBeNull();
    fireEvent.click(topFive()); expect(topFive().getAttribute("aria-expanded")).toBe("true"); openSetting("Time zone"); expect(panel()).not.toBeNull(); closeSettings(); expect(panel()).toBeNull();
    const views = within(screen.getByRole("group", { name: "Schedule view" })); for (const view of [/^Plan/, /position/i]) fireEvent.click(views.getByRole("button", { name: view }));
    expect(topFive().getAttribute("aria-expanded")).toBe("true"); fireEvent.click(topFive()); expect(topFive().getAttribute("aria-expanded")).toBe("false");
  });
  it("hands the keyboard focus from the button pressed to the one that takes its place, and gives it back after the settings", async () => {
    Element.prototype.scrollIntoView ??= vi.fn(); await start(); const focused = () => document.activeElement as HTMLElement, folded = topFive(); folded.focus(); fireEvent.click(folded);
    expect(focused()).toBe(topFive()); expect(focused()).not.toBe(folded); expect(focused().closest("section")!.contains(document.getElementById("rso-team-schedules"))).toBe(true); fireEvent.click(focused()); expect(focused()).toBe(topFive()); expect(focused().closest("section")).toBeNull();
    settings().focus(); openSetting("Time zone"); closeSettings(); expect(focused()).toBe(settings());
  });
  it("marks the button while something needs an answer, and the row that holds it", async () => { await start(); expect(settings().textContent).toMatch(/needs an answer.*!/); fireEvent.click(settings()); expect(within(panel()!).getAllByText("Needs an answer").length).toBeGreaterThan(0); });
  it("keeps one week control, in the title bar, with the settings open or closed", async () => { await start(); const week = () => screen.getAllByRole("group", { name: "Matchup week" }); expect(week()).toHaveLength(1); openSetting("Week and dates"); expect(week()).toHaveLength(1); expect(panel()!.contains(week()[0])).toBe(false); });
});
