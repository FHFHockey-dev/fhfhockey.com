import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const routerFixture = vi.hoisted(() => ({
  query: { date: "2026-04-08" } as Record<string, string | string[]>,
  push: vi.fn(async (..._args: unknown[]) => true),
  replace: vi.fn(async (..._args: unknown[]) => true),
  isReady: true,
}));
const loadView = vi.hoisted(() => vi.fn());
const searchFixture = vi.hoisted(() => ({
  players: [] as Array<Record<string, unknown>>,
  calls: [] as Array<unknown[]>,
  reply: null as null | ((limit: number) => Promise<{data: Array<Record<string, unknown>>; error: null}>)
}));

const teamTrendsFixture = vi.hoisted(() => ({
  value: { generatedAt: "", categories: {} } as any
}));

const dashboardStateFixture = vi.hoisted(() => ({
  sectionErrors: {} as Record<string, string>,
  noData: false,
  loadingSections: [] as string[],
  sectionUpdatedAt: {} as Record<string, string>,
  sectionResolvedFor: {} as Record<string, string>,
  recency: {
    status: "aligned",
    gapDays: 0,
    sourceDates: {},
    warning: null
  } as any,
  retrySection: vi.fn()
}));

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock("next/head", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>
}));

vi.mock("next/router", () => ({
  useRouter: () => routerFixture
}));

vi.mock("next/image", () => ({
  default: ({ alt }: { alt: string }) => <img alt={alt} />
}));

vi.mock("next/link", () => ({
  default: ({ href, className, children }: any) => (
    <a href={href} className={className}>
      {children}
    </a>
  )
}));

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  LineChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  Legend: () => null,
  CartesianGrid: () => null
}));

vi.mock("components/SurfaceWorkflowLinks", () => ({
  default: () => <div>workflow links</div>
}));

vi.mock("components/GoalieShareChart", () => ({
  default: () => <div>goalie share chart</div>
}));

vi.mock("hooks/useDashboardData", () => ({
  useDashboardData: (params: unknown) => (loadView(params), {
    isLoading: false,
    error: null,
    loadingSections: dashboardStateFixture.loadingSections,
    sectionErrors: dashboardStateFixture.sectionErrors,
    retrySection: dashboardStateFixture.retrySection,
    data: dashboardStateFixture.noData ? null : {
      teamRatings: [],
      teamCtpi: { teams: [] },
      teamSos: { teams: [] },
      teamTrends: teamTrendsFixture.value,
      forgePlayers: { data: [] },
      forgeGoalies: { data: [] },
      startChart: { players: [], games: [] },
      goalieTrends: {
        playerMetadata: {
          "30": {
            id: 30,
            fullName: "Stable Goalie",
            position: "G",
            teamAbbrev: "CAR",
            imageUrl: null
          }
        },
        categories: {
          savePct: {
            rankings: [
              {
                playerId: 30,
                percentile: 91.2,
                gp: 10,
                rank: 1,
                previousRank: 2,
                delta: 1,
                latestValue: 0.921,
                sampleSize: 10,
                confidence: "high",
                volatility: 5.7
              }
            ],
            series: {
              "30": [
                { gp: 9, percentile: 85.5 },
                { gp: 10, percentile: 91.2 }
              ]
            }
          }
        }
      },
      sectionUpdatedAt: dashboardStateFixture.sectionUpdatedAt,
      sectionResolvedFor: dashboardStateFixture.sectionResolvedFor,
      recency: dashboardStateFixture.recency,
      teamMeta: {},
      skaterTrends: {
        windowSize: 5,
        playerMetadata: {
          "88": {
            id: 88,
            fullName: "Usage Driver",
            position: "C",
            teamAbbrev: "NJD",
            imageUrl: null
          },
          "91": {
            id: 91,
            fullName: "Shot Driver",
            position: "RW",
            teamAbbrev: "CAR",
            imageUrl: null
          },
          "92": {
            id: 92,
            fullName: "PP Quarterback",
            position: "D",
            teamAbbrev: "EDM",
            imageUrl: null
          },
          "93": {
            id: 93,
            fullName: "Chance Creator",
            position: "LW",
            teamAbbrev: "VAN",
            imageUrl: null
          }
        },
        categories: {
          timeOnIce: {
            rankings: [
              { playerId: 88, percentile: 94.1, delta: 4, latestValue: 21.4 }
            ]
          },
          shotsPer60: {
            rankings: [
              { playerId: 91, percentile: 93.2, gp: 3, rank: 1, delta: 3, latestValue: 11.2, windowGames: 3 },
              { playerId: 93, percentile: 80.1, gp: 9, rank: 2, delta: 0, latestValue: 8.4, windowGames: 5 }
            ],
            series: {
              "91": [{ gp: 2, percentile: 90 }, { gp: 3, percentile: 93.2 }],
              "93": [{ gp: 8, percentile: 81 }, { gp: 9, percentile: 80.1 }]
            }
          },
          powerPlayTime: {
            rankings: [
              { playerId: 92, percentile: 91.4, delta: 2, latestValue: 3.7 }
            ]
          },
          ixgPer60: {
            rankings: [
              { playerId: 93, percentile: 89.7, delta: 1, latestValue: 1.5 }
            ]
          }
        }
      },
      sustainability: {
        hot: { rows: [] },
        cold: { rows: [] }
      }
    }
  })
}));

vi.mock("lib/teamRatingsService", () => ({
  fetchTeamRatings: vi.fn(async () => [])
}));

vi.mock("lib/dashboard/teamContext", () => ({
  computeTeamPowerScore: vi.fn(() => 0)
}));

vi.mock("lib/supabase", () => ({
  default: {
    from: vi.fn((table: string) => ({
      select: vi.fn((fields: string) => ({
        ilike: vi.fn((column: string, pattern: string) => ({
          order: vi.fn((sort: string, options: unknown) => ({
            limit: vi.fn(async (limit: number) => {
              searchFixture.calls.push([table, fields, column, pattern, sort, options, limit]);
              return searchFixture.reply ? searchFixture.reply(limit) : { data: searchFixture.players, error: null };
            })
          }))
        }))
      }))
    }))
  }
}));

import TrendsDashboardPage, {
  getServerSideProps
} from "../../../pages/trends/index";

describe("Trends dashboard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    routerFixture.query = { date: "2026-04-08" };
    routerFixture.push.mockReset();
    routerFixture.push.mockImplementation(async () => true);
    routerFixture.replace.mockClear();
    routerFixture.isReady = true;
    loadView.mockClear();
    searchFixture.players = [];
    searchFixture.calls = [];
    searchFixture.reply = null;
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    teamTrendsFixture.value = { generatedAt: "", categories: {} };
    dashboardStateFixture.sectionErrors = {};
    dashboardStateFixture.noData = false;
    dashboardStateFixture.loadingSections = [];
    dashboardStateFixture.sectionUpdatedAt = {};
    dashboardStateFixture.sectionResolvedFor = {};
    dashboardStateFixture.recency = {
      status: "aligned",
      gapDays: 0,
      sourceDates: {},
      warning: null
    };
    dashboardStateFixture.retrySection.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const pressed = (node: HTMLElement) => expect(node.getAttribute("aria-pressed")).toBe("true");
  const fixtureTeams = () => {
    const category = { rankings: [
      { team: "CAR", percentile: 80, gp: 10, rank: 1 },
      { team: "ANA", percentile: 40, gp: 10, rank: 2 },
    ], series: { CAR: [{ gp: 10, percentile: 80 }], ANA: [{ gp: 10, percentile: 40 }] } };
    teamTrendsFixture.value = { generatedAt: "2026-04-08", categories: { offense: category, defense: category } };
  };
  // T30: the source data is synthetic, and the existing request is recorded verbatim.
  const fixtureNineTeams = () => {
    const names = ["CAR", "ANA", "TOR", "MTL", "BUF", "DET", "OTT", "NJD", "SJS"];
    const category = {
      rankings: names.map((team, i) => ({ team, percentile: 90-i*5, gp: 10, rank: i+1 })),
      series: Object.fromEntries(names.map((team, i) => [team, [{gp: 9, percentile: 89-i*5}, {gp: 10, percentile: 90-i*5}]]))
    };
    teamTrendsFixture.value = {generatedAt: "2026-04-08", categories: {offense: category, defense: category}};
    dashboardStateFixture.sectionUpdatedAt = {team:"2026-04-08T12:00:00Z"};
    dashboardStateFixture.sectionResolvedFor = {team:"2026-04-08"};
    return names;
  };
  const enterSearch = async (name: string) => {
    const field = screen.getByRole("combobox", {name: "Search players and teams"});
    fireEvent.change(field, {target: {value: name}});
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 240)); });
    return field;
  };
  it("T30 lists team and player name collisions in one accessible list, team first; exact player lookup retained", async () => {
    fixtureNineTeams();
    searchFixture.players = [{id: 99801, fullName:"San Jose Sample", position:"C", team_id:null}];
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const field = await enterSearch("san jose");
    const list = screen.getByRole("listbox");
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toMatch(/San Jose Sharks.*Team|Team.*San Jose Sharks/i);
    expect(options[1].textContent).toMatch(/San Jose Sample.*Player|Player.*San Jose Sample/i);
    expect(searchFixture.calls).toEqual([["players", "id, fullName, position, team_id", "fullName", "%San Jose%", "fullName", {ascending:true},8]]);
    fireEvent.keyDown(field, {key: "ArrowDown"});
    expect(field.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field, {key: "ArrowDown"});
    expect(field.getAttribute("aria-activedescendant")).toBe(options[1].id);
    fireEvent.keyDown(field, {key: "Enter"});
    expect(routerFixture.push).toHaveBeenCalledExactlyOnceWith("/trends/player/99801");
  });
  it("T30 selecting a team from a name or abbreviation opens current Teams category once and retains the top eight plus selected ninth", async () => {
    const names = fixtureNineTeams();
    routerFixture.query = {date:"2026-04-08",tab:"teams",category:"defense"};
    const mounted = render(<TrendsDashboardPage initialDate="2026-04-08" />);
    fireEvent.click(screen.getByRole("tab", {name:"Skaters"}));
    routerFixture.query = {date:"2026-04-08",tab:"skaters",category:"shotsPer60",position:"forward",window:"3"};
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    routerFixture.push.mockClear();
    const field = await enterSearch("sjs");
    fireEvent.keyDown(field, {key:"ArrowDown"});
    fireEvent.keyDown(field, {key:"Enter"});
    expect(routerFixture.push).toHaveBeenCalledExactlyOnceWith({pathname:"/trends",query:{date:"2026-04-08",tab:"teams",category:"defense",entity:"SJS"}},undefined,{shallow:true,scroll:false});
    const legend = screen.getByRole("group", {name:"Highlight a line"});
    expect(within(legend).getAllByRole("button").map(node=>node.textContent)).toEqual(names);
    pressed(within(legend).getByRole("button",{name:"SJS"}));
    expect(searchFixture.calls).toHaveLength(1);
  });
  it("T30 reload/shared off-top team retains nine lines and native Back restores existing first eight without navigation", () => {
    const names = fixtureNineTeams();
    routerFixture.query = {date:"2026-04-08",tab:"teams",category:"offense",entity:"SJS"};
    const mounted = render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const getLegend = () => screen.getByRole("group",{name:"Highlight a line"});
    expect(within(getLegend()).getAllByRole("button").map(node=>node.textContent)).toEqual(names);
    pressed(within(getLegend()).getByRole("button",{name:"SJS"}));
    routerFixture.query = {date:"2026-04-08",tab:"teams",category:"offense"};
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(within(getLegend()).getAllByRole("button").map(node=>node.textContent)).toEqual(names.slice(0,8));
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it("T30 known team without category data does not navigate to another team; unknown query does not become a team", async () => {
    fixtureNineTeams();
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    let field = await enterSearch("Boston Bruins");
    fireEvent.keyDown(field,{key:"ArrowDown"});
    fireEvent.keyDown(field,{key:"Enter"});
    expect(screen.getByText("No trend for this team yet.")).toBeTruthy();
    expect(routerFixture.push).not.toHaveBeenCalled();
    field = await enterSearch("qzx unknown");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.submit(field.closest("form")!);
    await act(async () => {});
    expect(routerFixture.push).not.toHaveBeenCalled();
    expect(screen.getByText("No players or teams found. Try another name.")).toBeTruthy();
    expect(searchFixture.calls.at(-1)?.at(-1)).toBe(20);
  });
  it("T30 distinguishes a known shared missing team from T5 unknown fallback, without false highlight or URL rewrite", () => {
    fixtureNineTeams();
    routerFixture.query = {date:"2026-04-08",tab:"teams",category:"offense",entity:"BOS"};
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(screen.getByText("No trend for this team yet.")).toBeTruthy();
    const legend=screen.getByRole("group",{name:"Highlight a line"});
    expect(within(legend).getAllByRole("button").filter(x=>x.getAttribute("aria-pressed")==="true")).toHaveLength(0);
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it("T30 preserves player-only form's single-result navigation and exact limit20 request", async () => {
    fixtureNineTeams();
    searchFixture.players = [{id:99802,fullName:"Synthetic Example",position:"C",team_id:null}];
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const field = await enterSearch("synthetic example");
    fireEvent.submit(field.closest("form")!);
    await act(async () => {});
    expect(routerFixture.push).toHaveBeenCalledExactlyOnceWith("/trends/player/99802");
    expect(searchFixture.calls).toEqual([8,20].map(limit=>["players","id, fullName, position, team_id","fullName","%Synthetic Example%","fullName",{ascending:true},limit]));
  });
  it("T30 Escape closes the unified list; native click selects an explicit team rather than its collision", async () => {
    fixtureNineTeams();
    searchFixture.players = [{id:99801,fullName:"San Jose Sample",position:"C",team_id:null}];
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const field=await enterSearch("san jose");
    fireEvent.keyDown(field,{key:"Escape"});
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.focus(field);
    fireEvent.click(within(screen.getByRole("listbox")).getByRole("option",{name:/San Jose Sharks.*Team/}));
    expect(routerFixture.push).toHaveBeenCalledExactlyOnceWith({pathname:"/trends",query:{date:"2026-04-08",tab:"teams",category:"offense",entity:"SJS"}},undefined,{shallow:true,scroll:false});
  });
  const deferredPlayerReply = () => {
    let resolve!: (data: {data: Array<Record<string, unknown>>; error: null}) => void;
    const promise = new Promise<{data: Array<Record<string, unknown>>; error: null}>(r => {resolve = r;});
    return {promise, resolve};
  };
  const fakePlayer = (id: number, fullName: string) => ({id,fullName,position:"C",team_id:null});
  const startButtonSearch = async (term: string, reply: ReturnType<typeof deferredPlayerReply>) => {
    const field=screen.getByRole("combobox",{name:"Search players and teams"});
    const submit=screen.getByRole("button",{name:"Find player or team"});
    act(()=>field.focus());
    fireEvent.change(field,{target:{value:term}});
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    searchFixture.reply = limit => limit === 20 ? reply.promise : Promise.resolve({data:[],error:null});
    act(()=>submit.focus());
    fireEvent.click(submit);
    expect(searchFixture.calls.map(call=>call[6])).toEqual([8,20]);
    return {field,submit};
  };
  it.each(["fast","late"])("T30 R2 native button interaction keeps %s submitted collision list past former blur window", async timing => {
    vi.useFakeTimers();fixtureNineTeams();
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const reply=deferredPlayerReply();
    const {submit}=await startButtonSearch("san jose",reply);
    if(timing==="late")await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    await act(async()=>{reply.resolve({data:[fakePlayer(99801,"San Jose Sample"),fakePlayer(99802,"San Jose Beta")],error:null});});
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    expect(document.activeElement).toBe(submit);
    const items=within(screen.getByRole("listbox")).getAllByRole("option");
    expect(items.map(x=>x.textContent)).toEqual(["San Jose Sharks · SJS · Team","San Jose Sample · FA · C · Player","San Jose Beta · FA · C · Player"]);
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it.each(["escape-input","escape-button","outside-focus","outside-click"])("T30 R2 %s abandons pending submit and cannot reopen or navigate", async exit => {
    vi.useFakeTimers();fixtureNineTeams();
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const reply=deferredPlayerReply();
    const {field,submit}=await startButtonSearch("synthetic",reply);
    if(exit==="escape-input"){act(()=>field.focus());fireEvent.keyDown(field,{key:"Escape"});}
    else if(exit==="escape-button")fireEvent.keyDown(submit,{key:"Escape"});
    else if(exit==="outside-focus")act(()=>screen.getByRole("tab",{name:"Skaters"}).focus());
    else fireEvent.pointerDown(document.body);
    await act(async()=>{reply.resolve({data:[fakePlayer(99801,"Synthetic One")],error:null});await vi.advanceTimersByTimeAsync(200);});
    expect(routerFixture.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field.getAttribute("aria-expanded")).toBe("false");
  });
  it("T30 R2 abandoned multi-result reply cannot reopen or replace a newer search", async () => {
    vi.useFakeTimers();fixtureNineTeams();
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const reply=deferredPlayerReply();
    const {field,submit}=await startButtonSearch("synthetic",reply);
    fireEvent.keyDown(submit,{key:"Escape"});
    await act(async()=>{reply.resolve({data:[fakePlayer(99801,"Synthetic One"),fakePlayer(99802,"Synthetic Two")],error:null});});
    expect(screen.queryByRole("listbox")).toBeNull();
    act(()=>field.focus());
    fireEvent.change(field,{target:{value:"sjs"}});
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    expect(within(screen.getByRole("listbox")).getAllByRole("option").map(x=>x.textContent)).toEqual(["San Jose Sharks · SJS · Team"]);
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it("T30 R2 late old suggestion reply cannot affect newer team choice after Escape", async () => {
    vi.useFakeTimers();fixtureNineTeams();
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const field=screen.getByRole("combobox",{name:"Search players and teams"});
    const old=deferredPlayerReply();
    searchFixture.reply=()=>old.promise;
    act(()=>field.focus());
    fireEvent.change(field,{target:{value:"synthetic"}});
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    fireEvent.keyDown(field,{key:"Escape"});
    searchFixture.reply=()=>Promise.resolve({data:[],error:null});
    fireEvent.change(field,{target:{value:"sjs"}});
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    const option=screen.getByRole("option",{name:/San Jose Sharks.*Team/});
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    await act(async()=>{old.resolve({data:[fakePlayer(99801,"Synthetic Old")],error:null});});
    expect(routerFixture.push).toHaveBeenCalledExactlyOnceWith({pathname:"/trends",query:{date:"2026-04-08",tab:"teams",category:"offense",entity:"SJS"}},undefined,{shallow:true,scroll:false});
    expect(screen.queryByRole("listbox")).toBeNull();
    pressed(within(screen.getByRole("group",{name:"Highlight a line"})).getByRole("button",{name:"SJS"}));
    expect(searchFixture.calls.map(call=>call[6])).toEqual([8,8]);
  });
  it("T56 return after an abandoned pending suggestion requests players again without stale navigation", async () => {
    vi.useFakeTimers();fixtureNineTeams();
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const field=screen.getByRole("combobox",{name:"Search players and teams"});
    const old=deferredPlayerReply();
    searchFixture.reply=()=>old.promise;
    act(()=>field.focus());
    fireEvent.change(field,{target:{value:"san jose"}});
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    act(()=>screen.getByRole("tab",{name:"Skaters"}).focus());
    await act(async()=>{old.resolve({data:[fakePlayer(99801,"Stale Sample")],error:null});});
    expect(screen.queryByRole("listbox")).toBeNull();
    searchFixture.reply=()=>Promise.resolve({data:[fakePlayer(99802,"San Jose New")],error:null});
    act(()=>field.focus());
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    expect(within(screen.getByRole("listbox")).getAllByRole("option").map(x=>x.textContent)).toEqual(["San Jose Sharks · SJS · Team", "San Jose New · FA · C · Player"]);
    expect(routerFixture.push).not.toHaveBeenCalled();
    expect(searchFixture.calls.map(call=>call[6])).toEqual([8,8]);
  });
  it("T30 R2 late abandoned submit cannot reopen after newer successful team choice", async () => {
    vi.useFakeTimers();fixtureNineTeams();
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const old=deferredPlayerReply();
    const {field,submit}=await startButtonSearch("synthetic",old);
    fireEvent.keyDown(submit,{key:"Escape"});
    act(()=>field.focus());
    fireEvent.change(field,{target:{value:"sjs"}});
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    fireEvent.keyDown(field,{key:"ArrowDown"});fireEvent.keyDown(field,{key:"Enter"});
    await act(async()=>{old.resolve({data:[fakePlayer(99801,"Synthetic One"),fakePlayer(99802,"Synthetic Two")],error:null});});
    expect(routerFixture.push).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("listbox")).toBeNull();
    pressed(within(screen.getByRole("group",{name:"Highlight a line"})).getByRole("button",{name:"SJS"}));
  });
  it("T30 R2 a missing team selected while loading resolves without automatic navigation", async () => {
    fixtureNineTeams();dashboardStateFixture.loadingSections=["team"];
    const mounted=render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const field=await enterSearch("Boston Bruins");
    fireEvent.keyDown(field,{key:"ArrowDown"});fireEvent.keyDown(field,{key:"Enter"});
    expect(screen.getByText("Loading teams...",{exact:true})).toBeTruthy();
    dashboardStateFixture.loadingSections=[];
    teamTrendsFixture.value.categories.offense.series.BOS=[{gp:10,percentile:31}];
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(screen.queryByText("Loading teams...",{exact:true})).toBeNull();
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it.each([["loading","Loading teams..."],["error","Teams couldn't be loaded."],["empty","No trend for this team yet."]])("T30 R2 explicit %s team is honest and does not jump", async (mode,message) => {
    fixtureNineTeams();
    if(mode==="loading")dashboardStateFixture.loadingSections=["team"];
    if(mode==="error")dashboardStateFixture.sectionErrors={team:"offline synthetic"};
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const field=await enterSearch("Boston Bruins");
    fireEvent.keyDown(field,{key:"ArrowDown"});fireEvent.keyDown(field,{key:"Enter"});
    expect(screen.getByText(message,{exact:true})).toBeTruthy();
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it.each([["loading","Loading teams..."],["error","Teams couldn't be loaded."],["empty","No trend for this team yet."]])("T30 R2 shared %s known team has no false highlight", (mode,message) => {
    fixtureNineTeams();
    routerFixture.query={date:"2026-04-08",tab:"teams",category:"offense",entity:"BOS"};
    if(mode==="loading")dashboardStateFixture.loadingSections=["team"];
    if(mode==="error")dashboardStateFixture.sectionErrors={team:"offline synthetic"};
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(screen.getByText(message,{exact:true})).toBeTruthy();
    const legend=screen.getByRole("group",{name:"Highlight a line"});
    expect(within(legend).getAllByRole("button").filter(x=>x.getAttribute("aria-pressed")==="true")).toHaveLength(0);
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it.each(["null","placeholder"])("T30 R2 initial %s team state is loading until actual team-section receipt", (initial) => {
    routerFixture.query={date:"2026-04-08",tab:"teams",category:"offense",entity:"BOS"};
    dashboardStateFixture.noData=initial==="null";
    const mounted=render(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(screen.getByText("Loading teams...",{exact:true})).toBeTruthy();
    expect(screen.queryByText("No trend for this team yet.",{exact:true})).toBeNull();
    expect(screen.queryByText("No team trend history yet.",{exact:true})).toBeNull();
    dashboardStateFixture.noData=false;
    fixtureNineTeams(); // same team lacks data, but the team section now completed this request.
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(screen.getByText("No trend for this team yet.",{exact:true})).toBeTruthy();
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it("restores a shared team metric and highlighted team, including hydration", async () => {
    fixtureTeams();
    routerFixture.query = { date: "2026-04-08", tab: "teams", category: "defense", entity: "ANA" };
    const result = await getServerSideProps({ query: routerFixture.query } as any);
    expect(result).toMatchObject({ props: { initialDate: "2026-04-08", initialView: { tab: "teams", category: "defense", entity: "ANA" } } });
    render(<TrendsDashboardPage {...(result as any).props} />);
    expect(screen.getByRole("tab", { name: "Teams" }).getAttribute("aria-selected")).toBe("true");
    pressed(screen.getByRole("button", { name: "Defense" }));
    pressed(within(screen.getByRole("group", { name: "Highlight a line" })).getByRole("button", { name: "ANA" }));
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it("restores shared skater filters before loading and restores highlight after remount", async () => {
    routerFixture.query = { date: "2026-04-08", tab: "skaters", category: "shotsPer60", position: "defense", window: "10", entity: "93" };
    const result = await getServerSideProps({ query: routerFixture.query } as any);
    const props = (result as any).props;
    const mounted = render(<TrendsDashboardPage {...props} />);
    expect(loadView.mock.calls[0][0]).toMatchObject({ skaterPosition: "defense", skaterWindow: 10 });
    expect(screen.getByRole("tab", { name: "Skaters" }).getAttribute("aria-selected")).toBe("true");
    pressed(screen.getByRole("button", { name: "Defense" }));
    pressed(screen.getByRole("button", { name: "10 GP" }));
    pressed(within(screen.getByRole("group", { name: "Highlight a line" })).getByRole("button", { name: "C. Creator" }));
    mounted.unmount();
    render(<TrendsDashboardPage {...props} />);
    pressed(within(screen.getByRole("group", { name: "Highlight a line" })).getByRole("button", { name: "C. Creator" }));
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it("writes intentional highlight selection, not hover, and restores Back without a new navigation", () => {
    fixtureTeams();
    routerFixture.query = { date: "2026-04-08", keep: "yes", tab: "teams", category: "offense" };
    const mounted = render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const legend = screen.getByRole("group", { name: "Highlight a line" });
    fireEvent.mouseEnter(within(legend).getByRole("button", { name: "ANA" }));
    expect(routerFixture.push).not.toHaveBeenCalled();
    fireEvent.mouseLeave(within(legend).getByRole("button", { name: "ANA" }));
    fireEvent.click(within(legend).getByRole("button", { name: "ANA" }));
    expect(routerFixture.push).toHaveBeenLastCalledWith({ pathname: "/trends", query: { date: "2026-04-08", keep: "yes", tab: "teams", category: "offense", entity: "ANA" } }, undefined, { shallow: true, scroll: false });
    routerFixture.query = { date: "2026-04-08", keep: "yes", tab: "teams", category: "defense", entity: "CAR" };
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    pressed(screen.getByRole("button", { name: "Defense" }));
    pressed(within(screen.getByRole("group", { name: "Highlight a line" })).getByRole("button", { name: "CAR" }));
    expect(routerFixture.push).toHaveBeenCalledTimes(1);
  });
  it("falls back for invalid query values and does not persist goalie categories or entity", () => {
    fixtureTeams();
    routerFixture.query = { date: "2026-04-08", tab: "skaters", category: "not-real", position: "unknown", window: "99", entity: "no-id" };
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(screen.getByRole("tab", { name: "Skaters" }).getAttribute("aria-selected")).toBe("true");
    pressed(screen.getByRole("button", { name: "Shots per 60" }));
    pressed(screen.getByRole("button", { name: "Forwards" }));
    pressed(screen.getByRole("button", { name: "3 GP" }));
    fireEvent.click(screen.getByRole("tab", { name: "Goalies" }));
    expect(routerFixture.push).toHaveBeenLastCalledWith({ pathname: "/trends", query: { date: "2026-04-08", tab: "goalies" } }, undefined, { shallow: true, scroll: false });
    fireEvent.click(screen.getByRole("button", { name: "5 GP" }));
    expect(routerFixture.push).toHaveBeenCalledTimes(1);
  });
  it("serializes category, position and window; shallow acknowledgment and Back do not add data-parameter changes", () => {
    routerFixture.query = { date: "2026-04-08", tab: "skaters", category: "shotsPer60", position: "forward", window: "3" };
    const mounted = render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const update = (expected: Record<string, string>) => {
      expect(routerFixture.push).toHaveBeenLastCalledWith({ pathname: "/trends", query: expected }, undefined, { shallow: true, scroll: false });
      routerFixture.query = expected;
      mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    };
    const base = { date: "2026-04-08", tab: "skaters", category: "shotsPer60", position: "forward", window: "3" };
    fireEvent.click(screen.getByRole("button", { name: "ixG per 60" }));
    update({ ...base, category: "ixgPer60" });
    fireEvent.click(screen.getByRole("button", { name: "Defense" }));
    update({ ...base, category: "ixgPer60", position: "defense" });
    fireEvent.click(screen.getByRole("button", { name: "20 GP" }));
    update({ ...base, category: "ixgPer60", position: "defense", window: "20" });
    const beforeBack = routerFixture.push.mock.calls.length;
    routerFixture.query = base;
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    pressed(screen.getByRole("button", { name: "Shots per 60" }));
    pressed(screen.getByRole("button", { name: "Forwards" }));
    pressed(screen.getByRole("button", { name: "3 GP" }));
    expect(routerFixture.push).toHaveBeenCalledTimes(beforeBack);
    const params = loadView.mock.calls.map(([v]) => JSON.stringify(v));
    expect(params.filter((v, i) => i === 0 || params[i - 1] !== v).map(v => JSON.parse(v)))
      .toEqual([
        { date: "2026-04-08", skaterPosition: "forward", skaterWindow: 3 },
        { date: "2026-04-08", skaterPosition: "defense", skaterWindow: 3 },
        { date: "2026-04-08", skaterPosition: "defense", skaterWindow: 20 },
        { date: "2026-04-08", skaterPosition: "forward", skaterWindow: 3 },
      ]);
  });
  it("keeps the latest team choice across delayed route acknowledgments, including a return to the current URL", async () => {
    fixtureTeams();
    const base = { date: "2026-04-08", tab: "teams", category: "offense" };
    const defense = { ...base, category: "defense" };
    routerFixture.query = base;
    const resolvers: Array<(value: boolean) => void> = [];
    routerFixture.push.mockImplementation(() => new Promise<boolean>(resolve => resolvers.push(resolve)));
    const mounted = render(<TrendsDashboardPage initialDate="2026-04-08" />);
    fireEvent.click(screen.getByRole("button", { name: "Defense" }));
    fireEvent.click(screen.getByRole("button", { name: "Offense" }));
    expect(routerFixture.push).toHaveBeenCalledTimes(2);
    expect(routerFixture.push).toHaveBeenLastCalledWith({ pathname: "/trends", query: base }, undefined, { shallow: true, scroll: false });
    routerFixture.query = defense;
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    pressed(screen.getByRole("button", { name: "Offense" }));
    routerFixture.query = base;
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    await act(async () => { resolvers.forEach(resolve => resolve(true)); });
    pressed(screen.getByRole("button", { name: "Offense" }));
    routerFixture.query = defense;
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    pressed(screen.getByRole("button", { name: "Defense" }));
    expect(routerFixture.push).toHaveBeenCalledTimes(2);
    routerFixture.push.mockImplementation(async () => true);
  });
  it("does not reapply superseded skater position or window acknowledgments as data parameters", async () => {
    const base = { date: "2026-04-08", tab: "skaters", category: "shotsPer60", position: "forward", window: "3" };
    routerFixture.query = base;
    const resolvers: Array<(value: boolean) => void> = [];
    routerFixture.push.mockImplementation(() => new Promise<boolean>(resolve => resolvers.push(resolve)));
    const mounted = render(<TrendsDashboardPage initialDate="2026-04-08" />);
    fireEvent.click(screen.getByRole("button", { name: "Defense" }));
    fireEvent.click(screen.getByRole("button", { name: "Forwards" }));
    fireEvent.click(screen.getByRole("button", { name: "10 GP" }));
    fireEvent.click(screen.getByRole("button", { name: "3 GP" }));
    expect(routerFixture.push).toHaveBeenCalledTimes(4);
    expect(routerFixture.push).toHaveBeenLastCalledWith({ pathname: "/trends", query: base }, undefined, { shallow: true, scroll: false });
    for (const query of [{ ...base, position: "defense" }, { ...base, window: "10" }, base]) {
      routerFixture.query = query;
      mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
      pressed(screen.getByRole("button", { name: "Forwards" }));
      pressed(screen.getByRole("button", { name: "3 GP" }));
    }
    await act(async () => { resolvers.forEach(resolve => resolve(true)); });
    const params = loadView.mock.calls.map(([v]) => JSON.stringify(v));
    expect(params.filter((v, i) => i === 0 || params[i-1] !== v).map(v => JSON.parse(v))).toEqual([
      { date: "2026-04-08", skaterPosition: "forward", skaterWindow: 3 },
      { date: "2026-04-08", skaterPosition: "defense", skaterWindow: 3 },
      { date: "2026-04-08", skaterPosition: "forward", skaterWindow: 3 },
      { date: "2026-04-08", skaterPosition: "forward", skaterWindow: 10 },
      { date: "2026-04-08", skaterPosition: "forward", skaterWindow: 3 },
    ]);
    routerFixture.push.mockImplementation(async () => true);
  });
  it("distinguishes a repeated latest key from an earlier acknowledgment and respects real history during pending clicks", async () => {
    fixtureTeams();
    const base = { date: "2026-04-08", tab: "teams", category: "offense" };
    const defense = { ...base, category: "defense" };
    routerFixture.query = base;
    const resolvers: Array<(value: boolean) => void> = [];
    routerFixture.push.mockImplementation(() => new Promise<boolean>(resolve => resolvers.push(resolve)));
    const mounted = render(<TrendsDashboardPage initialDate="2026-04-08" />);
    fireEvent.click(screen.getByRole("button", { name: "Defense" }));
    fireEvent.click(screen.getByRole("button", { name: "Offense" }));
    fireEvent.click(screen.getByRole("button", { name: "Defense" }));
    routerFixture.query = defense;
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    routerFixture.query = base;
    mounted.rerender(<TrendsDashboardPage initialDate="2026-04-08" />);
    pressed(screen.getByRole("button", { name: "Defense" }));
    // A real history move to the current router key must still take precedence.
    const oldUrl = window.location.href;
    try {
      window.history.replaceState(null, "", "/trends?date=2026-04-08&tab=teams&category=offense");
      act(() => window.dispatchEvent(new PopStateEvent("popstate")));
      pressed(screen.getByRole("button", { name: "Offense" }));
      await act(async () => { resolvers.forEach(resolve => resolve(false)); });
      expect(routerFixture.push).toHaveBeenCalledTimes(3);
    } finally { window.history.replaceState(null, "", oldUrl); }
  });
  it("ignores and removes incoming goalie movement qualifiers without loading any requested lens", async () => {
    routerFixture.query = { date: "2026-04-08", tab: "goalies", category: "some-goalie-filter", entity: "30", window: "20", position: "all", keep: "yes" };
    const result = await getServerSideProps({ query: routerFixture.query } as any);
    expect(result).toMatchObject({ props: { initialView: { tab: "goalies" } } });
    render(<TrendsDashboardPage {...(result as any).props} />);
    expect(screen.getByRole("tab", { name: "Goalies" }).getAttribute("aria-selected")).toBe("true");
    pressed(screen.getByRole("button", { name: "3 GP" }));
    expect(loadView.mock.calls.every(([v]) => JSON.stringify(v) === JSON.stringify({ date: "2026-04-08", skaterPosition: "forward", skaterWindow: 3 }))).toBe(true);
    expect(routerFixture.push).not.toHaveBeenCalled();
    expect(routerFixture.replace).toHaveBeenCalledExactlyOnceWith({ pathname: "/trends", query: { date: "2026-04-08", keep: "yes", tab: "goalies" } }, undefined, { shallow: true, scroll: false });
  });
  it("falls back to an already-loaded first line for a well-formed but unavailable entity", () => {
    fixtureTeams();
    routerFixture.query = { date: "2026-04-08", tab: "teams", category: "offense", entity: "ZZZ" };
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    pressed(within(screen.getByRole("group", { name: "Highlight a line" })).getByRole("button", { name: "CAR" }));
    expect(routerFixture.push).not.toHaveBeenCalled();
  });
  it("renders recent-form summary cards and goalie workload context", () => {
    render(<TrendsDashboardPage initialDate="2026-04-08" />);

    expect(screen.getByText("Recent-Form Scan")).toBeTruthy();
    expect(screen.getByText("Usage Driver")).toBeTruthy();
    expect(screen.getByText("Shot Driver")).toBeTruthy();
    expect(screen.getByText(/Compared with Season, 3-Year, Career,? and Cumulative baselines/i)).toBeTruthy();
    expect(screen.getByText("Goalie Workload Share")).toBeTruthy();
    expect(screen.getByText("goalie share chart")).toBeTruthy();
    expect(screen.getByText("No team trend history yet.")).toBeTruthy();
    expect(screen.getByText("Source update unavailable")).toBeTruthy();
  });

  it("says when a skater's window has fewer games, on the cards and in the ranking list", () => {
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const row = (name: string, scope: HTMLElement) =>
      within(scope).getByText(name).closest("li")!;
    const card = screen.getByText("Shot Pressure").closest("article")!;
    expect(within(row("Shot Driver", card)).getByText("3 of 5 GP").getAttribute("aria-hidden")).toBe("true");
    expect(within(row("Shot Driver", card)).getByText("Only 3 of 5 games")).toBeTruthy();
    expect(within(row("Chance Creator", card)).queryByText(/ of 5 /)).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Skaters" }));
    const list = screen.getByRole("list", { name: "Top percentile skaters" });
    expect(within(row("Shot Driver", list)).getByText("3 of 5 GP")).toBeTruthy();
    expect(within(row("Shot Driver", list)).getByText("Only 3 of 5 games")).toBeTruthy();
    expect(within(row("Chance Creator", list)).queryByText(/ of 5 /)).toBeNull();
  });

  it("says that the player lists hold the top of the league, not risers and fallers", () => {
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    expect(screen.getByText("Team risers and fallers, and the top skaters and goalies by recent form.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Skaters" }));
    expect(screen.getByText("Top skaters by recent form. Arrows show the change in rank since the player's previous game.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Goalies" }));
    expect(screen.getByText("Top goalies by recent form. Arrows show the change in rank since the player's previous game.")).toBeTruthy();
    expect(screen.queryByText(/rising (and|or) falling/i)).toBeNull();
  });

  it("defers the goalie workload chart until its section approaches the viewport", () => {
    let notifyIntersection: IntersectionObserverCallback = () => undefined;
    class IntersectionObserverMock {
      constructor(callback: IntersectionObserverCallback) {
        notifyIntersection = callback;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = "300px 0px";
      thresholds = [0];
    }
    vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);

    render(<TrendsDashboardPage initialDate="2026-04-08" />);

    expect(screen.queryByText("goalie share chart")).toBeNull();
    expect(
      screen.getByText("Goalie workload chart loads when this section enters view.")
    ).toBeTruthy();

    act(() => {
      notifyIntersection(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    });

    expect(screen.getByText("goalie share chart")).toBeTruthy();
  });

  it("uses a valid query date as the server-rendered dashboard date", async () => {
    await expect(
      getServerSideProps({ query: { date: "2026-04-08" } } as any)
    ).resolves.toEqual({ props: { initialDate: "2026-04-08" } });
  });

  it("renders team rankings, movers, deltas, sample context, and source freshness", () => {
    teamTrendsFixture.value = {
      generatedAt: "2026-04-08T15:00:00.000Z",
      categories: {
        offense: {
          rankings: [
            {
              team: "CAR",
              percentile: 88.5,
              gp: 78,
              rank: 1,
              previousRank: 5,
              delta: 4
            },
            {
              team: "ANA",
              percentile: 24.2,
              gp: 78,
              rank: 32,
              previousRank: 29,
              delta: -3
            }
          ],
          series: {
            CAR: [
              { gp: 77, percentile: 84 },
              { gp: 78, percentile: 88.5 }
            ],
            ANA: [
              { gp: 77, percentile: 27.4 },
              { gp: 78, percentile: 24.2 }
            ]
          }
        }
      }
    };

    render(<TrendsDashboardPage initialDate="2026-04-08" />);

    expect(screen.getByText("Risers And Fallers")).toBeTruthy();
    expect(screen.getByText("Most Improved (since the last game)")).toBeTruthy();
    expect(screen.getByText("Most Degraded (since the last game)")).toBeTruthy();
    expect(screen.getAllByText("CAR").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ANA").length).toBeGreaterThan(0);
    expect(screen.getByText("▲4 spots")).toBeTruthy();
    expect(screen.getByText("▼3 spots")).toBeTruthy();
    expect(screen.getByText("Rolling percentile by games played")).toBeTruthy();
    expect(screen.getByText("Source updated 2026-04-08")).toBeTruthy();

    // The movement chart highlights one line; the name buttons move the focus.
    const highlight = screen.getByRole("group", { name: "Highlight a line" });
    const [car, ana] = within(highlight).getAllByRole("button");
    expect(car.textContent).toBe("CAR");
    expect(car.getAttribute("aria-pressed")).toBe("true");
    expect(ana.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(ana);
    expect(ana.getAttribute("aria-pressed")).toBe("true");
    expect(car.getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps stale section data visible with source context and a scoped retry", () => {
    dashboardStateFixture.sectionErrors = {
      team: "team sources are temporarily unavailable"
    };
    dashboardStateFixture.sectionUpdatedAt = {
      team: "2026-04-08T15:30:00.000Z"
    };
    dashboardStateFixture.sectionResolvedFor = { team: "2026-04-08" };

    render(<TrendsDashboardPage initialDate="2026-04-09" />);

    expect(
      screen.getByText(/Showing the last successful data from 2026-04-08 15:30/i)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry Team trends" }));
    expect(dashboardStateFixture.retrySection).toHaveBeenCalledWith("team");
  });

  it("shows goalie confidence and downgrades mixed-date context", () => {
    dashboardStateFixture.recency = {
      status: "mixed",
      gapDays: 19,
      sourceDates: { teamPower: "2026-03-20", startChart: "2026-04-08" },
      warning:
        "Source dates differ by more than three days; projection and start context may be out of date until the feeds converge."
    };

    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    fireEvent.click(screen.getByRole("tab", { name: "Goalies" }));

    expect(screen.getByText(/high confidence · 10 GP/i)).toBeTruthy();
    expect(screen.getByText(/volatility 5.7/i)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Observed source-date gap:\s*19\s*days/i
    );
    expect(screen.getAllByText(/downgraded/i).length).toBeGreaterThan(0);
  });

  it("offers goalies only the windows they are read over, and keeps the skaters' 20 games", () => {
    render(<TrendsDashboardPage initialDate="2026-04-08" />);
    const pressed = (group: string) =>
      within(screen.getByLabelText(group))
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-pressed") === "true")
        .map((button) => button.textContent);
    const goalieView = () => screen.getByLabelText("Goalie categories").parentElement!;

    fireEvent.click(screen.getByRole("tab", { name: "Skaters" }));
    fireEvent.click(within(screen.getByLabelText("Skater window size")).getByRole("button", { name: "20 GP" }));
    expect(pressed("Skater window size")).toEqual(["20 GP"]);

    fireEvent.click(screen.getByRole("tab", { name: "Goalies" }));
    expect(
      within(screen.getByLabelText("Goalie window size")).getAllByRole("button").map((button) => button.textContent)
    ).toEqual(["1 GP", "3 GP", "5 GP", "10 GP"]);
    expect(pressed("Goalie window size")).toEqual(["10 GP"]);
    expect(within(goalieView()).getByText("Window 10 GP")).toBeTruthy();
    expect(within(goalieView()).queryByText(/20 GP/)).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Skaters" }));
    expect(pressed("Skater window size")).toEqual(["20 GP"]);
  });
});
