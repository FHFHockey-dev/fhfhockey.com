import React from "react";
import { addDays, format, parseISO } from "date-fns";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The real GameGrid page with the real useTeamSummary; the NHL's team summary is the made-up answer below.
const { table, router, nhl, opponentData } = vi.hoisted(() => ({
  table: { props: null as any }, router: { query: { startDate: "2026-11-16", endDate: "2026-11-22" }, isReady: true, pathname: "/game-grid/[mode]", replace: vi.fn() },
  nhl: { answer: null as unknown, schedule: "complete" },
  opponentData: { statsByAbbreviation: {}, entries: [], metricsByTeamId: {}, coverageByTeamId: {}, leagueAverages: {}, leagueCoverage: {}, metricColumns: [], statsLoading: false, statsError: null, sourceLabel: "" } }));
const teamList = [1, 2].map((id) => ({ id, name: `Team ${id}`, abbreviation: `T${id}`, logo: "" }));
/** Team 1 hosts Team 2 on each of the seven dates from `start`. */
const week = (start: string) => Object.fromEntries(Array.from({ length: 7 }, (_, i) => {
  const date = format(addDays(parseISO(start), i), "yyyy-MM-dd");
  return [format(parseISO(date), "EEE").toUpperCase(), { id: Number(date.replaceAll("-", "")), season: 20262027, gameType: 2,
    gameDate: date, gameState: "FUT", gameScheduleState: "OK", startTimeUTC: `${date}T23:00:00Z`, homeTeam: { id: 1, score: 0 }, awayTeam: { id: 2, score: 0 } }];
}));
const fourWeeks = ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"].map((start, i) =>
  ({ teamId: 1, weekNumber: i + 1, scheduleCoverage: { known: 7, expected: 7 }, ...week(start) }));
const fourWeekResult = [fourWeeks, [], false, { error: null, coveredDates: [], coverage: { known: 28, expected: 28 }, retrievedAtByDate: {} }];
vi.mock("next/router", () => ({ useRouter: () => router }));
vi.mock("lib/cors-fetch", () => ({ default: async () => ({ ok: true, status: 200, json: async () => nhl.answer }) }));
vi.mock("./DesktopMasterTable", () => ({ default: (props: any) => {
  table.props = props;
  // Exercise the real detail callback even when the table withholds incomplete schedule rows.
  return nhl.schedule === "complete" ? null : props.renderTeamDetails(1);
} }));
vi.mock("components/PlayerPickupTable/PlayerPickupTable", () => ({ default: () => null }));
vi.mock("./utils/FourWeekGrid", () => ({ default: () => null }));
vi.mock("./utils/useGoalieGameView", () => ({ default: () => ({ snapshot: null, status: "unavailable" }) }));
vi.mock("./utils/useOpponentMetricsData", async (original) => ({ ...(await original<object>()), default: () => opponentData }));
vi.mock("./utils/useFourWeekSchedule", () => ({ default: () => fourWeekResult }));
vi.mock("hooks/useTeams", () => ({ useTeamsMap: () => Object.fromEntries(teamList.map((t) => [t.id, t])) }));
vi.mock("hooks/useCurrentSeason", () => ({ useCurrentSeasonQuery: () => ({ data: { seasonId: 20262027 }, isPending: false, isError: false }) }));
vi.mock("hooks/useYahooCurrentMatchupWeek", () => ({ default: () => ({ weekNumber: 1 }) }));
vi.mock("lib/NHL/client", () => ({ getTeams: async () => teamList, getSchedule: async (start: string) => {
  if (nhl.schedule === "failed") throw new Error("Synthetic schedule failure");
  const row = week(start);
  if (nhl.schedule !== "complete" && start === "2026-11-23") delete row.TUE;
  return { data: nhl.schedule === "incomplete bye" ? {} : { 1: row },
    numGamesPerDay: Array(7).fill(nhl.schedule === "incomplete bye" ? 0 : 1), coveredDates: Object.values(row).map(game => game.gameDate),
    retrievedAt: "2026-11-01T00:00:00Z" };
} }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T17:00:00Z"));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  nhl.schedule = "complete";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  window.innerWidth = 1440; table.props = null;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Opens the page and gives back what a visitor gets: Team 1's games, its opponents' points percentage and the status line. */
async function open(answer: unknown) {
  nhl.answer = answer;
  const { default: GameGrid } = await import("./GameGrid");
  const { container } = render(<GameGrid mode="7-Day-Forecast" setMode={vi.fn()} />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  return {
    games: table.props?.scheduleRows.find((row: { teamId: number }) => row.teamId === 1)?.totalGamesPlayed,
    opponentPointPct: table.props?.fourWeekSummaryByTeamId[1]?.avgOpponentPointPct,
    status: container.querySelector("[data-grid-loading-status]")?.textContent
  };
}

it("shows the opponents' points percentage when the team summary has its list", async () => {
  expect(await open({ data: [{ teamId: 2, gamesPlayed: 10, pointPct: 0.6 }], total: 1 }))
    .toEqual({ games: 7, opponentPointPct: expect.closeTo(0.6), status: "Schedule ready." });
});
it.each([
  ["without a list", { total: 0 }],
  ["with null for the list", { data: null, total: 0 }],
  ["with an object for the list", { data: {}, total: 0 }],
])("keeps the games and says the standings are missing when the team summary comes back %s", async (_label, answer) => {
  expect(await open(answer))
    .toEqual({ games: 7, opponentPointPct: null, status: "Standings unavailable. Schedule remains available.Reload to retry" });
});

it.each(["incomplete", "incomplete bye", "failed"])("settles team forecasts and permits Refresh when the schedule is %s", async (state) => {
  nhl.schedule = state;
  nhl.answer = { data: [{ teamId: 2, gamesPlayed: 10, pointPct: 0.6 }], total: 1 };
  const read = vi.mocked(fetch);
  const { default: GameGrid } = await import("./GameGrid");
  const grid = render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()} />);
  expect(read).not.toHaveBeenCalled();
  await act(async () => {});
  expect(table.props.scheduleLoading).toBe(false);
  expect(table.props.scheduleReady).toBe(false);
  if (state !== "failed") {
    expect(screen.getByText(/Selected schedule incomplete: 9\/10/)).toBeTruthy();
    expect(screen.getByText(state === "incomplete" ? "7 games left through Sun, Nov 22" : "0 games left through Sun, Nov 22")).toBeTruthy();
    expect.soft(screen.queryByText("Some schedule dates are missing.")).toBeTruthy();
  } else {
    expect(screen.getByText("Schedule unavailable for this selection. Retry the schedule read.")).toBeTruthy();
  }
  const refresh = screen.getByRole("button", { name: "Refresh team forecasts" });
  expect.soft(screen.queryByText("Loading team forecasts…")).toBeNull();
  expect.soft(screen.queryByText(/Team forecasts are unavailable right now/)).toBeTruthy();
  expect.soft(refresh.getAttribute("aria-disabled")).toBeNull();
  grid.rerender(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()} />);
  expect.soft(read.mock.calls.map(([url]) => url)).toEqual(["/api/v1/forge/team-categories"]);

  read.mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok", games: [], generatedAt: "2026-11-16T17:00:00Z" })));
  await act(async () => { fireEvent.click(refresh); });
  expect(read.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("/api/v1/forge/team-categories"));
  expect(screen.queryByText(/Loading team forecasts|Team forecasts are unavailable/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "About team forecasts" }));
  expect(screen.getByText("Numbers read at Nov 16, 12:00 PM EST.")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  grid.rerender(<GameGrid mode="7-Day-Forecast" setMode={vi.fn()} />);
  await act(async () => {});
  expect(screen.queryByText("Some schedule dates are missing.")).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});
