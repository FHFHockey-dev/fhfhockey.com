import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  season: 20262027,
  router: { pathname: "/wigoCharts", query: {} as Record<string, string | number>, replace: vi.fn() },
  identity: vi.fn(), totals: vi.fn(), logs: vi.fn(), aggregate: vi.fn(),
  ratings: vi.fn(), positions: vi.fn(), rates: vi.fn(), statLog: vi.fn(), rpc: vi.fn(), network: vi.fn(), schedule: vi.fn(),
}));
vi.mock("next/router", () => ({ useRouter: () => state.router }));
// Only the season transport boundary is substituted; the dashboard hook and all
// player/season query key selection, real page/sections and shared query hooks remain actual.
vi.mock("hooks/useCurrentSeason", () => ({
  default: () => ({ seasonId: state.season, numberOfGames: 84, lastSeasonId: 20252026, lastNumberOfGames: 82 }),
  useSeasonPendingMessage: () => "Season pending",
}));
vi.mock("lib/supabase", () => ({ default: { from: (table: string) => {
  if (table !== "players") throw Error(`Unexpected mock table ${table}`);
  return { select: () => ({ eq: (key: string, id: number) => ({ single: () => state.identity(key, id) }) }) };
} } }));
vi.mock("lib/supabase/client", () => ({ default: { rpc: (...args: unknown[]) => {
  state.rpc(...args); return { order: async () => ({ data: [], error: null }) };
} } }));
vi.mock("utils/fetchWigoPlayerStats", () => ({
  fetchPlayerPerGameTotals: state.totals,
  fetchPlayerGameLogConsistencyData: state.logs,
  fetchPlayerAggregateSources: state.aggregate,
  // The aggregate fixture is already normalized. No aggregate math is under test.
  buildWigoAggregatedStatsResult: (result: unknown) => result,
  fetchPlayerGameLogForStat: state.statLog,
}));
vi.mock("utils/fetchWigoRatingStats", () => ({ fetchRawStatsForAllStrengths: state.ratings, fetchSkaterPositionGroups: state.positions }));
vi.mock("utils/fetchWigoPercentiles", () => ({ fetchPercentileCohortForPlayer: state.rates }));
vi.mock("lib/cors-fetch", () => ({ default: state.schedule }));
// Unrelated legacy radar transport is stubbed, not the actual panel or rate/ratings query.
vi.mock("hooks/usePercentileRank", () => ({ default: () => ({ data: null, loading: false, error: null, sample: null }) }));
vi.mock("next/image", () => ({ default: ({ alt, src }: { alt: string; src: string }) => <img alt={alt} src={src} /> }));
vi.mock("chartjs-plugin-zoom", () => ({ default: {} }));
vi.mock("react-chartjs-2", async () => {
  const R = await import("react");
  const Canvas = R.forwardRef(function Canvas(props: {data?: unknown}, ref) { R.useImperativeHandle(ref, () => ({ resetZoom() {} })); return <div data-testid="canvas-boundary" data-chart={JSON.stringify(props.data ?? null)} />; });
  return { Chart: Canvas, Bar: Canvas, Line: Canvas, Radar: Canvas, Doughnut: Canvas, Pie: Canvas, Scatter: Canvas };
});
import WigoCharts from "pages/wigoCharts";
import OpponentGamelog from "components/WiGO/OpponentGamelog";

const dateNow = new Date("2026-03-01T00:00:00Z");
const first = { id: 101, firstName: "Invented", lastName: "One", fullName: "Invented One", birthDate: "2000-02-29", heightInCentimeters: 183, weightInKilograms: 83, position: "C", sweater_number: 12, team_id: null, image_url: "/fictional.png" };
const second = { ...first, id: 102, lastName: "Two", fullName: "Invented Two", birthDate: "2000-02-30", heightInCentimeters: null, weightInKilograms: -1, position: null, sweater_number: null };
let client: QueryClient;
const resize = (width: number) => { Object.defineProperty(window,"innerWidth",{configurable:true,value:width}); Object.defineProperty(window,"innerHeight",{configurable:true,value:900}); window.dispatchEvent(new Event("resize")); };
const mount = () => render(<QueryClientProvider client={client}><WigoCharts /></QueryClientProvider>);
const view = () => <QueryClientProvider client={client}><WigoCharts /></QueryClientProvider>;
const coverage = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-coverage]")].flatMap(n => n.dataset.coverage!.split(" "));
const scope = (container: HTMLElement, code: string) => within(container.querySelector<HTMLElement>(`[data-coverage~="${code}"]`)!);
const expectOnce = (mock: typeof state.totals, args: unknown[]) => expect(mock.mock.calls.filter(call => JSON.stringify(call) === JSON.stringify(args))).toHaveLength(1);
const counts = () => [state.identity.mock.calls.length,state.totals.mock.calls.length,state.logs.mock.calls.length,state.ratings.mock.calls.length,state.positions.mock.calls.length];

beforeEach(() => {
  vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(dateNow);
  state.season=20262027; state.router.query={playerId:"101",tab:"overview"};
  for (const mock of [state.identity,state.totals,state.logs,state.aggregate,state.ratings,state.positions,state.rates,state.statLog,state.rpc,state.network,state.schedule,state.router.replace]) mock.mockReset();
  state.router.replace.mockImplementation(async (next: {query: Record<string, string | number>}) => {state.router.query=next.query;return true;});
  state.identity.mockImplementation(async (_key:string,id:number)=>({data:id===101?first:second,error:null}));
  state.totals.mockImplementation(async (id:number,season:number)=>({player_id:id,season:String(season),games_played:20,goals:7,assists:11,points:18,shots:41,hits:0,blocked_shots:null,pp_points:4,penalty_minutes:3,toi_per_game:1000,pp_toi_pct_per_game:0.4}));
  state.logs.mockResolvedValue([]);state.aggregate.mockResolvedValue({rows:[],freshness:null});state.ratings.mockResolvedValue({});state.positions.mockResolvedValue(new Map());state.rates.mockImplementation(async (_strength:string,season:number)=>({stats:[],requestedSeasonId:season,appliedSeasonId:season,fallbackReason:null,canonicalPlayerGp:null,qualificationReason:null}));state.statLog.mockResolvedValue([]);
  state.network.mockRejectedValue(new Error("No external fetch allowed"));vi.stubGlobal("fetch",state.network);
  client=new QueryClient({defaultOptions:{queries:{retry:false}}});resize(1440);
});
afterEach(()=>{cleanup();client.clear();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});

// Actual mounted page, actual query observers; only chart canvas and I/O boundaries are mocks.
describe("CW13164/13165 mounted WiGO cache and responsive URL",()=>{
  it("shares player/season totals/logs and season rating/position cohort through actual responsive remounts, tab URL and player/season changes",async()=>{
    const {container,rerender}=mount();
    await waitFor(()=>{expect(state.rates).toHaveBeenCalled();expect(state.ratings).toHaveBeenCalled();expect(screen.getByRole("heading",{name:"Per-game / 84-game pace"})).toBeTruthy();});
    await waitFor(()=>expect(client.getQueryCache().find({queryKey:["wigoGameLog",101,20262027]})?.getObserversCount()).toBeGreaterThan(2));
    expect(client.getQueryCache().find({queryKey:["wigoPerGameTotals",101,20262027]})?.getObserversCount()).toBeGreaterThan(2);
    for(const m of [state.totals,state.logs,state.ratings,state.positions]) expect(m).toHaveBeenCalledTimes(1);
    const desktop=coverage(container);expect([...desktop].sort()).toEqual(Array.from({length:19},(_,i)=>`C${String(i+1).padStart(2,"0")}`));
    expect(scope(container,"C04").getByText("2026–27")).toBeTruthy();expect(state.rates.mock.calls.map(c=>c.slice(0,3))).toEqual([["as",20262027,101]]);
    const prior=counts();const mobileCodes=new Set<string>();
    act(()=>resize(390));expect(coverage(container)).not.toContain("C17");expect(coverage(container)).toContain("C03");
    for(const [title,code] of [["Trends","C17"],["Percentiles","C19"],["Comparison","C12"],["Overview","C03"]]){
      fireEvent.click(screen.getByRole("button",{name:title}));
      expect(state.router.replace).toHaveBeenLastCalledWith({pathname:"/wigoCharts",query:{playerId:"101",tab:title.toLowerCase()}},undefined,{shallow:true});rerender(view());
      await waitFor(()=>expect(coverage(container)).toContain(code));const panelCodes=coverage(container);panelCodes.forEach(c=>mobileCodes.add(c));expect(new Set(panelCodes).size).toBe(panelCodes.length);
      if(title!=="Trends")expect(coverage(container)).not.toContain("C17");
    }
    expect([...mobileCodes].sort()).toEqual(desktop.filter(c=>c!=="C01").sort());
    act(()=>resize(1440));await waitFor(()=>expect(coverage(container)).toContain("C17"));expect(counts()).toEqual(prior);expect(state.rates.mock.calls.map(c=>c.slice(0,3))).toEqual([["as",20262027,101]]);
    // Router input change: actual player hook selects new identity/key, cohorts not per player.
    state.router.query={playerId:"102",tab:"overview"};rerender(view());await waitFor(()=>expect(scope(container,"C03").getByRole("heading",{name:/Invented\s*Two/})).toBeTruthy());
    await waitFor(()=>expect(state.totals).toHaveBeenCalledWith(102,20262027));expectOnce(state.totals,[102,20262027]);expectOnce(state.logs,[102,"20262027"]);expect(state.ratings).toHaveBeenCalledTimes(1);expect(state.positions).toHaveBeenCalledTimes(1);
    // A season changes the shared season keys, not player identity lookup.
    const identities=state.identity.mock.calls.length;state.season=20252026;rerender(view());await waitFor(()=>expect(state.ratings).toHaveBeenCalledWith(20252026));
    await waitFor(()=>expect(state.totals).toHaveBeenCalledWith(102,20252026));expectOnce(state.logs,[102,"20252026"]);expectOnce(state.totals,[102,20252026]);expectOnce(state.ratings,[20252026]);expectOnce(state.positions,[20252026]);expect(state.identity).toHaveBeenCalledTimes(identities);expect(state.network).not.toHaveBeenCalled();
  });
  it("keeps explicit mounted totals and rating failures distinct from successful identity and private details",async()=>{
    state.totals.mockRejectedValue(new Error("private_fixture_note"));state.ratings.mockRejectedValue(new Error("private_fixture_rating"));
    const {container}=mount();await waitFor(()=>expect(scope(container,"C04").getByText("Unable to load player stats right now.")).toBeTruthy());
    await waitFor(()=>expect(scope(container,"C07").getByText("Unable to calculate ratings right now.")).toBeTruthy());
    expect(scope(container,"C03").getByRole("heading",{name:/Invented\s*One/})).toBeTruthy();expect(screen.queryByText(/private_fixture/)).toBeNull();expect(state.network).not.toHaveBeenCalled();
  });
});

describe("CW13174/13178 actual selected player biography",()=>{
  it("renders exact units and UTC leap birthday; resize does not fetch biography again and invalid second identity shows unknown",async()=>{
    const {container,rerender}=mount();await waitFor(()=>expect(scope(container,"C03").getByRole("heading",{name:/Invented\s*One/})).toBeTruthy());
    const bio=scope(container,"C03");expect(bio.getByRole("heading",{name:/Invented\s*One/}).nextElementSibling?.textContent).toBe("#12 · C");expect(bio.getByText("Age").parentElement?.textContent).toBe("Age26");expect(bio.getByText("Height").parentElement?.textContent).toBe('Height6\' 0"');expect(bio.getByText("Weight").parentElement?.textContent).toBe("Weight183 lbs");expect(state.identity.mock.calls).toEqual([["id",101]]);
    act(()=>resize(390));expect(scope(container,"C03").getByText("Height").parentElement?.textContent).toBe('Height6\' 0"');expect(state.identity.mock.calls).toEqual([["id",101]]);
    state.router.query={playerId:"102",tab:"overview"};rerender(view());await waitFor(()=>expect(scope(container,"C03").getByRole("heading",{name:/Invented\s*Two/})).toBeTruthy());expect(scope(container,"C03").getByRole("heading",{name:/Invented\s*Two/}).nextElementSibling?.textContent).toBe("—");for(const label of ["Age","Height","Weight"])expect(scope(container,"C03").getByText(label).parentElement?.textContent).toBe(`${label}—`);expect(state.identity.mock.calls).toEqual([["id",101],["id",102]]);expect(state.network).not.toHaveBeenCalled();
  });
});

// AVC V163: a wrong season in the actual TOI caller must fail even if all
// totals fixtures would otherwise happen to return the same value.
it("CW13182 actual mounted TOI chart uses the selected player's exact season totals, shared with pace",async()=>{
  state.logs.mockResolvedValue([{game_id:901,date:"2026-10-10",points:0,shots:1,hits:0,blocked_shots:1,toi_per_game:900,pp_toi_per_game:120,pp_toi_pct_per_game:0.25}]);
  state.totals.mockImplementation(async (id:number,season:number)=>({player_id:id,season:String(season),games_played:3,goals:1,assists:0,points:1,shots:4,toi_per_game:season===20262027?1200:660,pp_toi_pct_per_game:0.4}));
  const {container,rerender}=mount();
  const average=()=>{
    const canvas=scope(container,"C16").getByTestId("canvas-boundary");
    const chart=JSON.parse(canvas.getAttribute("data-chart")!);
    return chart.datasets.find((d:{label:string})=>d.label==="Season Avg Total TOI").data;
  };
  await waitFor(()=>expect(average()).toEqual([1200]));
  expect(state.totals.mock.calls).toEqual([[101,20262027]]);
  expect(scope(container,"C04").getByText("2026–27")).toBeTruthy();
  state.season=20252026;rerender(view());await waitFor(()=>expect(average()).toEqual([660]));
  expect(state.totals.mock.calls).toEqual([[101,20262027],[101,20252026]]);
  expect(scope(container,"C04").getByText("2025–26")).toBeTruthy();
  expect(state.network).not.toHaveBeenCalled();
});

it("CW13192 two actual mounted opponent panels share season-keyed schedule and the registered live poll refreshes",async()=>{
  vi.setSystemTime(new Date("2026-10-10T18:00:00Z"));
  const intervals=vi.spyOn(globalThis,"setInterval");
  const games=(season:number,live:boolean)=>[{id:season===20262027?90001:90002,season,gameType:2,gameDate:season===20262027?"2026-10-10":"2025-10-10",startTimeUTC:season===20262027?"2026-10-10T16:00:00Z":"2025-10-10T16:00:00Z",gameState:live?"LIVE":"OFF",gameScheduleState:"OK",homeTeam:{id:1,abbrev:"NJD",score:3},awayTeam:{id:2,abbrev:"NYI",score:live?1:2}}];
  const url=(s:number)=>`https://api-web.nhle.com/v1/club-schedule-season/NJD/${s}`;
  state.schedule.mockImplementation(async (u:string)=>({ok:true,json:async()=>({games:games(u.endsWith("20262027")?20262027:20252026,u.endsWith("20262027"))})}));
  const panels=(season:number)=><QueryClientProvider client={client}><OpponentGamelog teamId={1} seasonId={season}/><OpponentGamelog teamId={1} seasonId={season}/></QueryClientProvider>;
  const {rerender}=render(panels(20262027));await waitFor(()=>expect(screen.getAllByText("Live 3-1")).toHaveLength(2));
  expect(state.schedule.mock.calls).toEqual([[url(20262027)]]);
  expect(client.getQueryCache().find({queryKey:["wigoTeamSchedule","NJD",20262027],exact:true})?.getObserversCount()).toBe(2);
  // Trigger only a real timer registered by the mounted query, not its pure interval helper or direct refetch.
  await waitFor(()=>expect(intervals.mock.calls.some(([,delay])=>delay===30_000)).toBe(true));
  const entry=intervals.mock.calls.filter(([,delay])=>delay===30_000).at(-1)!;
  const tick=entry[0];if(typeof tick!=="function")throw new Error("Expected mounted live-poll callback");
  act(()=>{tick();});await waitFor(()=>expect(state.schedule.mock.calls).toEqual([[url(20262027)],[url(20262027)]]));
  rerender(panels(20252026));await waitFor(()=>expect(screen.getAllByText("W 3-2")).toHaveLength(2));
  expect(state.schedule.mock.calls).toEqual([[url(20262027)],[url(20262027)],[url(20252026)]]);
  expect(client.getQueryCache().find({queryKey:["wigoTeamSchedule","NJD",20252026],exact:true})?.getObserversCount()).toBe(2);
  expect(screen.queryByText("Live 3-1")).toBeNull();expect(state.network).not.toHaveBeenCalled();
});
