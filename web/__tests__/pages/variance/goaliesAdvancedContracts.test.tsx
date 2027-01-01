import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GoalieVariancePage from "pages/variance/goalies";

const transport = vi.hoisted(() => ({from:vi.fn(), fetch:vi.fn()}));
vi.mock("lib/supabase", () => ({default: {from: transport.from}}));
vi.mock("lib/cors-fetch", () => ({default: transport.fetch}));
const line = { playerId: 90101, goalieFullName:"Invented Goalie", teamAbbrev:"BOS", gamesPlayed:1, gamesStarted:1, wins:1, losses:0, otLosses:0, saves:28, shotsAgainst:30, goalsAgainst:2, timeOnIce:3600, savePct:28/30, goalsAgainstAverage:2, shutouts:0, goals:0, assists:0 };
const row = {player_id:90101, player_name:"Invented Goalie", date:"2026-10-06", games_played:1, games_started:1, quality_start:true,
  nst_all_counts_toi:45, nst_all_counts_xg_against:3, nst_all_counts_shots_against:30, nst_all_counts_goals_against:2,
  nst_5v5_counts_toi:30, nst_5v5_counts_xg_against:1, nst_5v5_counts_shots_against:15, nst_5v5_counts_goals_against:1};

afterEach(() => {cleanup(); vi.resetAllMocks();});
describe("CW12674/CW12694 actual goalie advanced reader and mounted workload", () => {
  it("reads the existing unified source and renders xGA/explanation and xGA per60 separately from shots", async () => {
    transport.fetch.mockImplementation(async (url:string) => {
      if (url.includes("/season?")) return {json: async () => ({data:[{id:20262027,startDate:"2026-10-05T12:00:00",regularSeasonEndDate:"2026-10-11T00:00:00"}]})};
      if (url.includes("/goalie/summary")) return {json:async () => ({data:[{...line,gameDate:"2026-10-06"}]})};
      throw new Error(`unexpected synthetic URL: ${url}`);
    });
    const queryLog: Array<[string,...unknown[]]> = [];
    transport.from.mockImplementation((table:string) => {
      queryLog.push(["from",table]);
      if (table !== "goalie_stats_unified") throw new Error(`unexpected shared source: ${table}`);
      let selected:string[] = [];
      const query = {
        select(fields:string) {selected = fields.split(","); queryLog.push(["select",...selected]); return this;},
        eq(...args:unknown[]) {queryLog.push(["eq",...args]); return this;},
        gte(...args:unknown[]) {queryLog.push(["gte",...args]); return this;},
        lte(...args:unknown[]) {queryLog.push(["lte",...args]); return this;},
        order(...args:unknown[]) {queryLog.push(["order",...args]); return this;},
        range(...args:unknown[]) {queryLog.push(["range",...args]); return Promise.resolve({data:[Object.fromEntries(Object.entries(row).filter(([k]) => selected.includes(k)))],error:null});}
      };
      return query;
    });
    render(<GoalieVariancePage/>);
    await waitFor(() => expect(screen.getByRole("row", {name:/Invented Goalie/})).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", {name:"Metrics"}));
    fireEvent.click(await screen.findByRole("button", {name:"Advanced Analytics"}));
    await screen.findByRole("heading", {name:"Advanced Goalie Metrics"});
    const table = within(screen.getByRole("table"));
    const columns = table.getAllByRole("columnheader");
    const xga = table.getByRole("columnheader", {name:/^xGA[^/]*$/});
    const rate = table.getByRole("columnheader", {name:/^xGA\/60/});
    const shots = table.getByRole("columnheader", {name:/^SA\/60/});
    expect(within(xga).getByTitle("Expected goals against. This is workload/context, not a direct quality grade.")).toBeTruthy();
    expect(within(rate).getByTitle("Expected goals against per 60 minutes.")).toBeTruthy();
    const cells = () => within(table.getByRole("row", {name:/Invented Goalie/})).getAllByRole("cell");
    expect(cells()[columns.indexOf(xga)].textContent).toBe("3.00");
    expect(cells()[columns.indexOf(rate)].textContent).toBe("4.00");
    expect(cells()[columns.indexOf(shots)].textContent).toBe("40.00");
    fireEvent.click(screen.getByRole("button", {name:"5v5"}));
    expect(cells()[columns.indexOf(xga)].textContent).toBe("1.00");
    expect(cells()[columns.indexOf(rate)].textContent).toBe("2.00");
    expect(cells()[columns.indexOf(shots)].textContent).toBe("30.00");
    expect(transport.from.mock.calls).toEqual([["goalie_stats_unified"]]);
    expect(queryLog).toContainEqual(["eq","season_id",20262027]);
    expect(queryLog).toContainEqual(["range",0,999]);
    expect(queryLog.find(([method])=>method==="select")).toEqual(expect.arrayContaining(["nst_all_counts_xg_against","nst_all_counts_toi","nst_5v5_counts_xg_against","nst_5v5_counts_toi"]));
  });
});
