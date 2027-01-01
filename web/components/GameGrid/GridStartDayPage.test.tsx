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

// The grid's day turns at 3:00 a.m. New York time, like Rosters & Schedule: until then last night is still today.
describe.each([["America/New_York", 300], ["America/Los_Angeles", 480], ["Asia/Tokyo", -540]])("for a visitor in %s", (zone, offset) => {
  beforeEach(() => { process.env.TZ = zone; expect(new Date("2026-11-18T17:00:00Z").getTimezoneOffset()).toBe(offset); });
  it.each([
    ["11:59 p.m. Wednesday", "2026-11-19T04:59:00Z", 5],
    ["midnight, still Wednesday", "2026-11-19T05:00:00Z", 5],
    ["2:59 a.m., still Wednesday", "2026-11-19T07:59:00Z", 5],
    ["3:00 a.m., now Thursday", "2026-11-19T08:00:00Z", 4],
    ["10 a.m. Wednesday, already Thursday in Tokyo", "2026-11-18T15:00:00Z", 5],
  ])("drops only the days that have turned in New York: %s", async (_label, now, games) => {
    expect(await gamesCounted("2026-11-16", new Date(now))).toBe(games);
    expect(table.props.currentDayIndex).toBe(7 - games);
  });
  it.each([
    ["Sunday 11:59 p.m. keeps the ending week", "2026-11-23T04:59:00Z", "2026-11-16", 1],
    ["Monday midnight keeps it", "2026-11-23T05:00:00Z", "2026-11-16", 1],
    ["Monday 2:59 a.m. keeps it", "2026-11-23T07:59:00Z", "2026-11-16", 1],
    ["Monday 3:00 a.m. opens the new week", "2026-11-23T08:00:00Z", "2026-11-23", 7],
  ])("opens on the week that holds New York's day: %s", async (_label, now, monday, games) => {
    expect(await gamesCounted(null, new Date(now))).toBe(games);
    expect(format(parseISO(table.props.start), "yyyy-MM-dd")).toBe(monday);
  });
  it.each([
    // Clocks go back on Sunday, Nov 1, 2026 (3:00 a.m. is 08:00Z) and forward on Sunday, Mar 14, 2027 (3:00 a.m. is 07:00Z, right after 1:59).
    ["back, 11:59 p.m. Saturday", "2026-10-26", "2026-11-01T03:59:00Z", 2],
    ["back, midnight", "2026-10-26", "2026-11-01T04:00:00Z", 2],
    ["back, 2:59 a.m.", "2026-10-26", "2026-11-01T07:59:00Z", 2],
    ["back, 3:00 a.m.", "2026-10-26", "2026-11-01T08:00:00Z", 1],
    ["forward, 11:59 p.m. Saturday", "2027-03-08", "2027-03-14T04:59:00Z", 2],
    ["forward, midnight", "2027-03-08", "2027-03-14T05:00:00Z", 2],
    ["forward, 1:59 a.m., the last minute before 3:00", "2027-03-08", "2027-03-14T06:59:00Z", 2],
    ["forward, 3:00 a.m.", "2027-03-08", "2027-03-14T07:00:00Z", 1],
  ])("turns at 3:00 a.m. when the clocks go %s", async (_label, monday, now, games) => {
    expect(await gamesCounted(monday, new Date(now))).toBe(games);
    expect(table.props.currentDayIndex).toBe(7 - games);
  });
});

describe("a page left open", () => {
  /** The visitor comes back to the tab at `now`. */
  const backAt = async (now: string) => {
    vi.setSystemTime(new Date(now));
    await act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((resolve) => setTimeout(resolve, 30)); });
  };
  const team = () => table.props.scheduleRows.find((row: { teamId: number }) => row.teamId === 1);
  const start = () => format(parseISO(table.props.start), "yyyy-MM-dd");
  it("switches off only the day that ended and keeps the visitor's own choices", async () => {
    expect(await gamesCounted("2026-11-16", new Date("2026-11-19T04:00:00Z"))).toBe(5);
    // Monday back on, Saturday off.
    await act(async () => table.props.setExcludedDays(["TUE", "SAT"]));
    await backAt("2026-11-19T07:59:00Z");
    expect(table.props.excludedDays).toEqual(["TUE", "SAT"]);
    expect(table.props.currentDayIndex).toBe(2);
    await backAt("2026-11-19T08:00:00Z");
    expect(table.props.excludedDays).toEqual(["TUE", "SAT", "WED"]);
    expect(table.props.currentDayIndex).toBe(3);
    // Away until Friday afternoon: Thursday ended too.
    await backAt("2026-11-20T20:00:00Z");
    expect(table.props.excludedDays).toEqual(["TUE", "SAT", "WED", "THU"]);
    expect(team().totalGamesPlayed).toBe(3);
  });
  it.each([["next week", "2026-11-23", ["SAT", "SUN"]], ["a finished week", "2026-11-09", ["MON"]]])(
    "keeps the visitor's own days when another week is shown: %s", async (_label, monday, days) => {
      await gamesCounted(monday, new Date("2026-11-18T04:00:00Z"));
      await act(async () => table.props.setExcludedDays(days));
      await backAt("2026-11-18T08:00:00Z");
      expect(table.props.excludedDays).toEqual(days);
      expect(table.props.currentDayIndex).toBe(-1);
    });
  it("opens the new week on Monday at 3:00 a.m. when the address names no dates", async () => {
    expect(await gamesCounted(null, new Date("2026-11-23T04:00:00Z"))).toBe(1);
    await backAt("2026-11-23T07:59:00Z");
    expect([start(), team().totalGamesPlayed]).toEqual(["2026-11-16", 1]);
    await backAt("2026-11-23T08:00:00Z");
    expect([start(), team().totalGamesPlayed, table.props.excludedDays]).toEqual(["2026-11-23", 7, []]);
  });
  it("keeps the dates in the address, and shows a finished week whole as a fresh visit does", async () => {
    expect(await gamesCounted("2026-11-16", new Date("2026-11-23T04:00:00Z"))).toBe(1);
    await backAt("2026-11-23T08:00:00Z");
    expect([start(), team().totalGamesPlayed]).toEqual(["2026-11-16", 7]);
  });
});

// Start Chart and the homepage link to the grid with the calendar date in the address. Between midnight and 3:00 a.m. that
// is one day ahead of the grid's own today.
describe("opened from a link between midnight and 3:00 a.m.", () => {
  const open = () => [format(parseISO(table.props.start), "yyyy-MM-dd"), table.props.scheduleRows.find((row: { teamId: number }) => row.teamId === 1).totalGamesPlayed, table.props.excludedDays];
  it.each([
    ["Start Chart, 12:00 a.m. Thursday", "2026-11-19", "2026-11-19T05:00:00Z", "2026-11-19T08:00:00Z"],
    ["Start Chart, 2:59 a.m. Thursday", "2026-11-19", "2026-11-19T07:59:00Z", "2026-11-19T08:00:00Z"],
    ["the homepage's new week, 12:30 a.m. Monday", "2026-11-23", "2026-11-23T05:30:00Z", "2026-11-23T08:00:00Z"],
    ["Start Chart, 12:30 a.m. as the clocks go back", "2026-11-01", "2026-11-01T04:30:00Z", "2026-11-01T08:00:00Z"],
  ])("counts each of the seven linked dates once, before and after the turn: %s", async (_label, start, now, turn) => {
    expect(await gamesCounted(start, new Date(now))).toBe(7);
    expect(open()).toEqual([start, 7, []]);
    vi.setSystemTime(new Date(turn));
    await act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(open()).toEqual([start, 7, []]);
  });
});

it("names the ten-day score window beside Week Score and preserves the seven-day navigator", async () => {
  vi.setSystemTime(new Date("2026-12-28T17:00:00Z"));
  router.query = { startDate: "2026-12-28", endDate: "2027-01-03" };
  const { default: GameGrid } = await import("./GameGrid");
  const page = render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()} />);
  const windowLabel = await page.findByText("Score window Dec 28 – Jan 6");
  expect(windowLabel.parentElement!.textContent).toContain("Week Score · Schedule guide");
  expect(windowLabel.parentElement!.textContent).not.toContain("v5");
  expect(page.getByLabelText("Selected week range").textContent).toMatch(/Dec 28\s*–\s*Jan 3/);
  page.rerender(<GameGrid mode="7-Day-Forecast" setMode={vi.fn()} />);
  expect(page.queryByText(/Score window/)).toBeNull();
});

it("shows the short Week Score guide before the formula", async () => {
  const { ScoreMethod } = await import("./WeekScore");
  const page = render(<ScoreMethod />);
  expect(page.getByText("Ranks teams by")).toBeTruthy();
  expect(page.getAllByRole("listitem").map(item => item.textContent)).toEqual([
    "most games", "most off-nights (8 or fewer NHL games)", "least busy game nights",
  ]);
  expect(page.getByText("One very busy night can outweigh a quiet one, so a team with a quieter average can still rank lower.")).toBeTruthy();
  expect(page.getByText("This is a schedule guide, not a projection of player starts. Opponents and win odds don't count.")).toBeTruthy();
  const dash = page.getByText("– = no games.");
  expect(dash.getAttribute("aria-hidden")).toBe("true");
  const spoken = page.getByText("A dash means no games.");
  expect(spoken.closest('[aria-hidden="true"]')).toBeNull();
  expect(dash.parentElement).toBe(page.getByText("No rank while the schedule is incomplete."));
  expect(spoken.parentElement).toBe(dash.parentElement);
});

it("keeps the Week Score v5 calculation closed until requested", async () => {
  const { ScoreMethod } = await import("./WeekScore");
  const page = render(<ScoreMethod />);
  const toggle = page.getByText("How it's calculated", { selector: "summary" });
  const formula = toggle.closest("details")!;
  expect(formula.open).toBe(false);
  toggle.click();
  expect(formula.open).toBe(true);
  expect(formula.textContent).toContain("Week Score v5");
  expect(formula.textContent).toContain("six points per game above or below the league average");
  expect(formula.textContent).toContain("divide by 15 and square it");
  expect(formula.textContent).toContain("multiply by five and divide by the team’s games plus one");
  expect(formula.textContent).toContain("Ranks use unrounded scores. Ties share a rank and sort by team name A–Z.");
  expect(formula.textContent).toContain("Montréal (7, 13, 14) ranks ahead of Boston (2, 14, 15)");
  toggle.click();
  expect(formula.open).toBe(false);
});
