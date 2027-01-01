import React from "react";
import { addDays, format, parseISO } from "date-fns";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The real GameGrid page with the real useTeamSummary; the NHL's team summary is the made-up answer below.
const { table, router, nhl, opponentData } = vi.hoisted(() => ({
  table: { props: null as any }, router: { query: { startDate: "2026-11-16", endDate: "2026-11-22" }, isReady: true, pathname: "/game-grid/[mode]", replace: vi.fn() },
  nhl: { answer: null as unknown, schedule: "complete" },
  opponentData: { statsByAbbreviation: {}, entries: [], metricsByTeamId: {}, coverageByTeamId: {}, leagueAverages: {}, leagueCoverage: {}, metricColumns: [], statsLoading: false, statsError: null, sourceLabel: "" } }));
const teamList = [1, 2].map((id) => ({ id, name: `Team ${id}`, abbreviation: `T${id}`, logo: id === 1 ? "/teamLogos/BOS.png" : "/teamLogos/MTL.png" }));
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
  return <>{props.partialSchedule}{nhl.schedule === "complete" ? null : props.renderTeamDetails?.(1)}</>;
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
  if (["incomplete", "incomplete bye"].includes(nhl.schedule) && start === "2026-11-23") delete row.TUE;
  const coverage = Object.values(row).map(game => game.gameDate);
  if (nhl.schedule === "incomplete game" && start === "2026-11-23") {
    // Visible recorded game exists despite unknown coverage and without exact start time.
    coverage.splice(coverage.indexOf(row.TUE.gameDate), 1);
    Object.assign(row.TUE,{startTimeUTC:undefined});
  }
  const noGames = nhl.schedule === "incomplete bye" || nhl.schedule === "zero";
  return { data: noGames ? {} : { 1: row },
    numGamesPerDay: Array.from({length:7},(_,i)=>noGames || (nhl.schedule==="contradictory zero" && start==="2026-11-16" && i===1) ? 0 : 1), coveredDates: coverage,
    retrievedAt: "2026-11-01T00:00:00Z" };
} }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T17:00:00Z"));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  nhl.schedule = "complete";
  delete (router.query as {view?:string}).view;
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

it.each(["incomplete", "incomplete game", "incomplete bye"])("retains only known schedule rows without grade or rank when %s",async state=>{
  nhl.schedule=state;
  nhl.answer={data:[],total:0};
  const {default:GameGrid}=await import("./GameGrid");
  render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()}/>);
  await act(async()=>{});
  const grid=within(screen.getByRole("region",{name:"Known schedule games"}));
  expect(grid.getByText(/Week Score and rankings are unavailable/)).toBeTruthy();
  expect(grid.queryByRole("columnheader",{name:/Score|Rank|Total GP|Off Nights/})).toBeNull();
  expect(table.props.scheduleReady).toBe(false);
  expect(table.props.scheduleRows).toEqual([]);
  if(state==="incomplete bye"){
    expect(grid.getByText(/No games were returned/)).toBeTruthy();
  }else{
    expect(grid.getByRole("rowheader",{name:"Team 1"}).textContent).toBe("T1");
    expect(grid.getByRole("rowheader",{name:"Team 2"}).textContent).toBe("T2");
    expect(grid.getByRole("rowheader",{name:"Team 1"}).querySelector("img")).toBeTruthy();
    expect(grid.getAllByText("vs T2").length).toBeGreaterThan(0);
    if(state==="incomplete game") expect(grid.getAllByLabelText(/Nov 24.*Recorded game.*coverage unknown/).length).toBeGreaterThan(0);
    else expect(grid.getAllByLabelText(/Nov 24.*Schedule coverage unknown/).length).toBeGreaterThan(0);
  }
});
it("keeps the complete zero-slate state distinct from unknown coverage",async()=>{
  nhl.schedule="zero"; nhl.answer={data:[],total:0};
  const {default:GameGrid}=await import("./GameGrid");
  render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()}/>);
  await act(async()=>{});
  expect(table.props.scheduleReady).toBe(true);
  expect(table.props.scheduleRows.every((row:{totalGamesPlayed:number})=>row.totalGamesPlayed===0)).toBe(true);
  expect(screen.queryByRole("region",{name:"Known schedule games"})).toBeNull();
});
it("renders the recorded rows through the actual desktop and transposed incomplete table branches",async()=>{
  nhl.schedule="incomplete"; nhl.answer={data:[],total:0};
  const {default:GameGrid}=await import("./GameGrid");
  render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()}/>);
  await act(async()=>{});
  const props=table.props;
  expect(props.partialSchedule).toBeTruthy();
  cleanup();
  const {default:Master}=await vi.importActual<typeof import("./DesktopMasterTable")>("./DesktopMasterTable");
  render(<Master {...props}/>);
  expect(within(screen.getByRole("region",{name:"Known schedule games"})).getAllByText("vs T2").length).toBeGreaterThan(0);
  expect(screen.getByRole("region",{name:"Known schedule games"}).closest("table")).toBeNull();
  cleanup();
  const {default:Transposed}=await import("./TransposedGrid");
  render(<Transposed partialSchedule={props.partialSchedule} scheduleReady={false} scheduleLoading={false} sortedTeams={[]}
    games={[]} excludedDays={[]} setExcludedDays={vi.fn()} extended start="2026-11-16" mode="10-Day-Forecast"/>);
  expect(within(screen.getByRole("region",{name:"Known schedule games"})).getAllByText("vs T2").length).toBeGreaterThan(0);
  expect(screen.getByRole("region",{name:"Known schedule games"}).closest("table")).toBeNull();
});
it("keeps the existing goalie-view incomplete state unchanged",async()=>{
  nhl.schedule="incomplete"; nhl.answer={data:[],total:0};
  (router.query as {view?:string}).view="goalies";
  const {default:GameGrid}=await import("./GameGrid");
  render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()}/>);
  await act(async()=>{});
  expect(table.props.scheduleReady).toBe(false);
  expect(table.props.partialSchedule).toBeNull();
  expect(screen.queryByRole("region",{name:"Known schedule games"})).toBeNull();
});

it("renders one standalone partial table with one date header row at phone width",async()=>{
  window.innerWidth=390;
  vi.stubGlobal("matchMedia",(query:string)=>({matches:false,media:query,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}}));
  nhl.schedule="incomplete"; nhl.answer={data:[],total:0};
  const {default:GameGrid}=await import("./GameGrid");
  render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()}/>);
  await act(async()=>{});
  const region=screen.getByRole("region",{name:"Known schedule games"});
  expect(region.closest("table")).toBeNull();
  expect(region.querySelectorAll("table thead tr")).toHaveLength(1);
  const table=within(region).getByRole("table",{name:"Recorded matchups"});
  expect(table.style.getPropertyValue("--known-schedule-width")).toBe("800px");
  expect(table.querySelector("colgroup col")?.getAttribute("style")).toContain("80px");
  expect(within(region).getByRole("rowheader",{name:"Team 1"}).textContent).toBe("T1");
  expect(within(region).getByText(/Known games only.*rankings are unavailable/)).toBeTruthy();
  expect(within(region).getAllByText("vs T2").length).toBeGreaterThan(0);
});

it("retains a known future game when a covered slate reports zero; grade and rank unavailable",async()=>{
  nhl.schedule="contradictory zero";nhl.answer={data:[],total:0};
  const {default:GameGrid}=await import("./GameGrid");
  render(<GameGrid mode="10-Day-Forecast" setMode={vi.fn()}/>);
  await act(async()=>{});
  expect(screen.getByText(/Selected schedule incomplete: 9\/10/)).toBeTruthy();
  const grid=within(screen.getByRole("region",{name:"Known schedule games"}));
  expect(grid.getByText(/Week Score and rankings are unavailable/)).toBeTruthy();
  expect(grid.getAllByLabelText(/Nov 17.*Recorded game.*coverage unknown/).length).toBeGreaterThan(0);
  expect(grid.queryByRole("columnheader",{name:/Score|Rank|Total GP|Off Nights/})).toBeNull();
  expect(table.props.scheduleReady).toBe(false);
  expect(table.props.scheduleRows).toEqual([]);
});
