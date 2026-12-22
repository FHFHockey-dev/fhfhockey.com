import React from "react";
import { addDays, format, parseISO } from "date-fns";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real GameGrid page and useSchedule; only its data sources and the drawn tables are replaced.
const { table, router, opponentData } = vi.hoisted(() => ({ opponentData: { statsByAbbreviation: {}, entries: [], metricsByTeamId: {}, coverageByTeamId: {}, leagueAverages: {}, leagueCoverage: {}, metricColumns: [], statsLoading: false, statsError: null, sourceLabel: "" },
  table: { props: null as any }, router: { query: {} as Record<string, string>, isReady: true, pathname: "/game-grid/[mode]", replace: vi.fn() } }));
const teamList = Array.from({ length: 4 }, (_, i) => ({ id: i + 1, name: `Team ${i + 1}`, abbreviation: `T${i + 1}`, logo: "" }));
vi.mock("next/router", () => ({ useRouter: () => router }));
vi.mock("./DesktopMasterTable", () => ({ default: (props: any) => { table.props = props; return null; } }));
vi.mock("components/PlayerPickupTable/PlayerPickupTable", () => ({ default: () => null }));
vi.mock("./utils/FourWeekGrid", () => ({ default: () => null }));
vi.mock("./utils/useTeamForecasts", () => ({ default: () => ({}) }));
vi.mock("./utils/useGoalieGameView", () => ({ default: () => ({ snapshot: null, status: "unavailable" }) }));
vi.mock("./utils/useOpponentMetricsData", async (original) => ({ ...(await original<object>()), default: () => opponentData }));
vi.mock("./utils/useFourWeekSchedule", () => ({ default: () => [[], [], false, { error: null, coveredDates: [], coverage: { known: 0, expected: 28 }, retrievedAtByDate: {} }] }));
vi.mock("hooks/useTeams", () => ({ useTeamsMap: () => Object.fromEntries(teamList.map((t) => [t.id, t])) }));
vi.mock("hooks/useCurrentSeason", () => ({ useCurrentSeasonQuery: () => ({ data: { seasonId: 20262027 }, isPending: false, isError: false }) }));
vi.mock("hooks/useTeamSummary", () => ({ default: () => ({ teamSummaries: [], loading: false, error: null }) }));
vi.mock("hooks/useYahooCurrentMatchupWeek", () => ({ default: () => ({ weekNumber: 1 }) }));
vi.mock("lib/NHL/client", () => ({ getTeams: async () => teamList, getSchedule: async (start: string) => {
  // Seven dates from the requested one. Team 1 plays on every date.
  const dates = Array.from({ length: 7 }, (_, i) => format(addDays(parseISO(start), i), "yyyy-MM-dd"));
  const row = Object.fromEntries(dates.map((date) => [format(parseISO(date), "EEE").toUpperCase(), { id: Number(`2026${date.slice(5).replace("-", "")}`), season: 20262027, gameType: 2,
    gameDate: date, gameState: "FUT", gameScheduleState: "OK", startTimeUTC: `${date}T23:00:00Z`, homeTeam: { id: 1, score: 0 }, awayTeam: { id: 2, score: 0 } }]));
  return { data: { 1: row }, numGamesPerDay: Array(7).fill(1), coveredDates: dates, retrievedAt: "2026-11-01T00:00:00Z" };
} }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  window.innerWidth = 1440; table.props = null;
});
const machineZone = process.env.TZ;
afterEach(() => { cleanup(); if (machineZone === undefined) delete process.env.TZ; else process.env.TZ = machineZone; vi.useRealTimers(); vi.unstubAllGlobals(); });

const STARTS = Array.from({ length: 7 }, (_, i) => format(addDays(parseISO("2026-11-16"), i), "yyyy-MM-dd"));
async function gamesCounted(start: string | null, today: Date) {
  vi.setSystemTime(today);
  router.query = !start ? {} : { startDate: start, endDate: format(addDays(parseISO(start), 6), "yyyy-MM-dd") };
  const { default: GameGrid } = await import("./GameGrid");
  render(<GameGrid mode="7-Day-Forecast" setMode={vi.fn()} />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
  return table.props.scheduleRows.find((row: { teamId: number }) => row.teamId === 1)?.totalGamesPlayed;
}

it.each(STARTS)("counts all seven dates when the grid is opened on its own first day (%s)", async (start) => {
  expect(await gamesCounted(start, new Date(`${start}T17:00:00Z`))).toBe(7);
});
it.each(STARTS)("leaves out only the two days already past (%s)", async (start) => {
  expect(await gamesCounted(start, addDays(new Date(`${start}T17:00:00Z`), 2))).toBe(5);
});

// Noon on the machine's clock is not the same NHL date everywhere, so "today" is the Eastern date.
describe.each([["America/New_York", 300], ["America/Los_Angeles", 480], ["Asia/Tokyo", -540]])("for a visitor in %s", (zone, offset) => {
  beforeEach(() => { process.env.TZ = zone; expect(new Date("2026-11-18T17:00:00Z").getTimezoneOffset()).toBe(offset); });
  it.each([
    ["11:30 p.m. Eastern Wednesday, still Wednesday", "2026-11-19T04:30:00Z", 5],
    ["12:30 a.m. Eastern Thursday, now Thursday", "2026-11-19T05:30:00Z", 4],
    ["10 a.m. Eastern Wednesday, already Thursday in Tokyo", "2026-11-18T15:00:00Z", 5],
  ])("drops only the Eastern dates already past: %s", async (_label, now, games) => {
    expect(await gamesCounted("2026-11-16", new Date(now))).toBe(games);
  });
  it.each([
    ["Sunday night Eastern keeps the ending week", "2026-11-23T04:30:00Z", "2026-11-16"],
    ["just after midnight Eastern opens the new week", "2026-11-23T05:30:00Z", "2026-11-23"],
  ])("opens on the Eastern week: %s", async (_label, now, monday) => {
    expect(await gamesCounted(null, new Date(now))).toBe(monday === "2026-11-16" ? 1 : 7);
    expect(format(parseISO(table.props.start), "yyyy-MM-dd")).toBe(monday);
  });
});
