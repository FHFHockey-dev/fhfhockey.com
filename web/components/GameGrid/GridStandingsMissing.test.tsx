import React from "react";
import { addDays, format, parseISO } from "date-fns";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The real GameGrid page with the real useTeamSummary; the NHL's team summary is the made-up answer below.
const { table, router, nhl, opponentData } = vi.hoisted(() => ({
  table: { props: null as any }, router: { query: { startDate: "2026-11-16", endDate: "2026-11-22" }, isReady: true, pathname: "/game-grid/[mode]", replace: vi.fn() },
  nhl: { answer: null as unknown },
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
vi.mock("./DesktopMasterTable", () => ({ default: (props: any) => { table.props = props; return null; } }));
vi.mock("components/PlayerPickupTable/PlayerPickupTable", () => ({ default: () => null }));
vi.mock("./utils/FourWeekGrid", () => ({ default: () => null }));
vi.mock("./utils/useTeamForecasts", () => ({ default: () => ({}) }));
vi.mock("./utils/useGoalieGameView", () => ({ default: () => ({ snapshot: null, status: "unavailable" }) }));
vi.mock("./utils/useOpponentMetricsData", async (original) => ({ ...(await original<object>()), default: () => opponentData }));
vi.mock("./utils/useFourWeekSchedule", () => ({ default: () => fourWeekResult }));
vi.mock("hooks/useTeams", () => ({ useTeamsMap: () => Object.fromEntries(teamList.map((t) => [t.id, t])) }));
vi.mock("hooks/useCurrentSeason", () => ({ useCurrentSeasonQuery: () => ({ data: { seasonId: 20262027 }, isPending: false, isError: false }) }));
vi.mock("hooks/useYahooCurrentMatchupWeek", () => ({ default: () => ({ weekNumber: 1 }) }));
vi.mock("lib/NHL/client", () => ({ getTeams: async () => teamList, getSchedule: async (start: string) =>
  ({ data: { 1: week(start) }, numGamesPerDay: Array(7).fill(1), coveredDates: Object.values(week(start)).map((game) => game.gameDate), retrievedAt: "2026-11-01T00:00:00Z" }) }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T17:00:00Z"));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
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
