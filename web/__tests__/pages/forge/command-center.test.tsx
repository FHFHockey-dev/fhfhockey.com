import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { clearClientFetchCache } from "lib/dashboard/clientFetchCache";
import type { CommandCenterData } from "lib/dashboard/commandCenterData";

const routerState = vi.hoisted(() => ({
  query: {
    date: "2026-03-14",
    team: "CAR",
    position: "f",
    slate: "main",
    mode: "week"
  } as Record<string, string>,
  asPath:
    "/forge/command-center?date=2026-03-14&mode=week&slate=main&team=CAR&position=f",
  isReady: true,
  replace: vi.fn(async (href: string) => {
    routerState.asPath = href;
    return true;
  })
}));

const loadCommandCenterDataMock = vi.hoisted(() => vi.fn());
const loadThisWeekAddsMock = vi.hoisted(() => vi.fn());
vi.mock("lib/dashboard/thisWeekAdds", () => ({ loadThisWeekAdds: loadThisWeekAddsMock }));

vi.mock("next/head", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>
}));

vi.mock("next/router", () => ({
  useRouter: () => routerState
}));

vi.mock("lib/dashboard/commandCenterData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lib/dashboard/commandCenterData")>();
  return {
    ...actual,
    loadCommandCenterData: loadCommandCenterDataMock
  };
});

import ForgeCommandCenterPage from "../../../pages/forge/command-center";

const contract = (id: string, label: string) => ({
  id,
  label,
  sourceApis: [],
  sourceTables: [],
  freshnessExpectation: "",
  fallbackStrategy: "",
  emptyStateRule: `${label} is empty.`,
  clickDestination: "/"
});

function moduleState<T>(id: string, label: string, data: T, resolvedDate = "2026-03-14") {
  return {
    status: "ready" as const,
    data,
    requestedDate: "2026-03-14",
    resolvedDate,
    fallbackApplied: resolvedDate !== "2026-03-14",
    message: resolvedDate !== "2026-03-14" ? `${label} using ${resolvedDate}` : null,
    error: null,
    contract: contract(id, label) as never
  };
}

function buildCommandData() {
  return {
    routeState: {
      date: "2026-03-14",
      resolvedDate: null,
      team: "CAR",
      position: "f",
      slateMode: "main",
      addMode: "week"
    },
    mixedState: {
      requestedDate: "2026-03-14",
      resolvedDates: ["2026-03-13", "2026-03-14"],
      hasMixedDates: true,
      fallbackModuleIds: ["focused_slate"],
      message: "Some sections use another date. Dates shown: 2026-03-13, 2026-03-14."
    },
    modules: {
      teamPower: moduleState("team_power", "Team Power Terminal", {
        ratings: [
          {
            teamAbbr: "CAR",
            date: "2026-03-14",
            offRating: 82,
            defRating: 75,
            paceRating: 73,
            ppTier: 1,
            pkTier: 2,
            trend10: 3.2,
            finishingRating: 68,
            goalieRating: 62,
            dangerRating: null,
            specialRating: null,
            disciplineRating: null,
            varianceFlag: 44
          },
          {
            teamAbbr: "NJD",
            date: "2026-03-14",
            offRating: 72,
            defRating: 68,
            paceRating: 69,
            ppTier: 2,
            pkTier: 2,
            trend10: -1.1,
            finishingRating: 51,
            goalieRating: 58,
            dangerRating: null,
            specialRating: null,
            disciplineRating: null,
            varianceFlag: 55
          }
        ],
        ctpi: {
          generatedAt: "2026-03-14T12:00:00.000Z",
          teams: [
            {
              team: "CAR",
              ctpi_0_to_100: 78,
              offense: 80,
              defense: 75,
              luck: 49,
              sparkSeries: [
                { date: "2026-03-12", value: 70 },
                { date: "2026-03-14", value: 78 }
              ]
            }
          ]
        }
      }),
      focusedSlate: moduleState(
        "focused_slate",
        "Focused Slate + Goalie Context",
        {
          dateUsed: "2026-03-13",
          requestedDate: "2026-03-14",
          fallbackApplied: true,
          serving: null,
          games: [
            {
              id: 1,
              date: "2026-03-13",
              homeTeamId: 12,
              awayTeamId: 1,
              homeGoalies: [
                {
                  player_id: 30,
                  name: "Frederik Andersen",
                  start_probability: 0.72,
                  projected_gsaa_per_60: 0.2,
                  confirmed_status: false,
                  percent_ownership: 42
                }
              ],
              awayGoalies: [],
              homeRating: {
                offRating: 82,
                defRating: 75,
                paceRating: 73,
                trend10: 3.2,
                ppTier: 1,
                pkTier: 2
              },
              awayRating: {
                offRating: 72,
                defRating: 68,
                paceRating: 69,
                trend10: -1.1,
                ppTier: 2,
                pkTier: 2
              }
            }
          ]
        },
        "2026-03-13"
      ),
      topAdds: moduleState("top_adds", "Top Adds Watchlist", {
        forgePlayers: {
          asOfDate: "2026-03-14",
          data: [
            {
              player_id: 101,
              player_name: "Liam Marchenko",
              team_name: "Carolina Hurricanes",
              position: "RW",
              pts: 2.9,
              ppp: 0.4,
              sog: 3.1,
              hit: 0.8,
              blk: 0.2
            }
          ]
        },
        ownershipTrends: {
          selectedPlayers: [
            {
              playerId: 101,
              name: "Liam Marchenko",
              latest: 34,
              delta: 2.6,
              teamAbbrev: "CAR",
              sparkline: [
                { date: "2026-03-10", value: 28 },
                { date: "2026-03-14", value: 34 }
              ]
            }
          ]
        },
        ownershipSnapshots: null
      }),
      playerInsight: moduleState("player_insight", "Player Insight Core", {
        sustainable: {
          requested_snapshot_date: "2026-03-14",
          snapshot_date: "2026-03-14",
          serving: null,
          rows: [
            {
              player_id: 201,
              player_name: "William Nylander",
              position_group: "F",
              position_code: "RW",
              window_code: "l10",
              s_100: 84,
              luck_pressure: 0.4,
              z_shp: 0.2,
              z_oishp: 0.1,
              z_ipp: 0.3,
              z_ppshp: 0.2,
              guardrail_state: null,
              guardrail_warnings: []
            }
          ]
        },
        unsustainable: {
          requested_snapshot_date: "2026-03-14",
          snapshot_date: "2026-03-14",
          serving: null,
          rows: []
        },
        skaterTrends: {
          generatedAt: "2026-03-14T12:00:00.000Z",
          requestedDate: "2026-03-14",
          dateUsed: "2026-03-14",
          fallbackApplied: false,
          serving: null,
          categories: {
            shotsPer60: {
              rankings: [
                {
                  playerId: 201,
                  percentile: 82,
                  gp: 5,
                  rank: 1,
                  previousRank: 5,
                  delta: 2.2,
                  latestValue: 1
                }
              ],
              series: {
                "201": [
                  { gp: 1, percentile: 72 },
                  { gp: 5, percentile: 82 }
                ]
              }
            }
          },
          playerMetadata: {
            "201": {
              id: 201,
              fullName: "William Nylander",
              position: "RW",
              teamAbbrev: "TOR",
              imageUrl: null
            }
          }
        },
        ownershipTrends: {
          selectedPlayers: [{ playerId: 201, name: "William Nylander", latest: 41, delta: 2 }]
        }
      }),
      goalieContext: moduleState("goalie_context", "Goalie Context", {
        asOfDate: "2026-03-14",
        requestedDate: "2026-03-14",
        fallbackApplied: false,
        serving: null,
        data: [
          {
            goalie_id: 301,
            goalie_name: "Frederik Andersen",
            team_abbreviation: "CAR",
            team_name: "Carolina Hurricanes",
            opponent_team_abbreviation: "NJD",
            opponent_team_name: "New Jersey Devils",
            starter_probability: 0.72,
            proj_shots_against: 29.5,
            proj_saves: 26.8,
            proj_goals_allowed: 2.7,
            proj_win_prob: 0.58,
            proj_shutout_prob: 0.04,
            modeled_save_pct: 0.908,
            volatility_index: 1.05,
            blowup_risk: 0.22,
            confidence_tier: "HIGH",
            quality_tier: "A",
            reliability_tier: "B",
            recommendation: "Start",
            starter_selection: null
          }
        ]
      }),
      runStatus: moduleState("run_status", "Run Status", null)
    }
  };
}

describe("Forge command center page", () => {
  beforeEach(() => {
    clearClientFetchCache();
    routerState.query = {
      date: "2026-03-14",
      team: "CAR",
      position: "f",
      slate: "main",
      mode: "week"
    };
    routerState.asPath =
      "/forge/command-center?date=2026-03-14&mode=week&slate=main&team=CAR&position=f";
    routerState.isReady = true;
    routerState.replace.mockClear();
    loadCommandCenterDataMock.mockResolvedValue(buildCommandData());
    loadThisWeekAddsMock.mockResolvedValue({rows:[{playerId:101,name:"Liam Marchenko",team:"CAR",position:"RW",ownership:34,total:16,games:2,forecastGames:2,untimed:0,unclear:false,conditional:false}],failures:[],tooMany:false});
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders loaded module states, mixed-date warning, and context-preserving links", async () => {
    render(<ForgeCommandCenterPage />);

    expect(await screen.findByText("Power + CTPI")).toBeTruthy();
    expect(screen.getByText("Some sections use another date. Dates shown: 2026-03-13, 2026-03-14.")).toBeTruthy();
    expect(screen.getByText("1 section on another date")).toBeTruthy();
    expect(screen.getByText("Carolina Hurricanes")).toBeTruthy();
    // Week intentionally no longer consumes the selected-date Tonight rows.
    expect(screen.queryByText("Liam Marchenko")).toBeNull();
    expect(loadThisWeekAddsMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Load This Week"}));
    expect(await screen.findByText("Liam Marchenko")).toBeTruthy();
    expect(loadThisWeekAddsMock).toHaveBeenCalledWith("2026-03-14",expect.any(Number),expect.any(Function));
    expect(screen.getByText("Own 25-75%")).toBeTruthy();
    expect(screen.getAllByText("Own 25-50%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("William Nylander").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Frederik Andersen").length).toBeGreaterThan(0);
    expect(screen.getByText("Top Trust / Sustainable Plays")).toBeTruthy();
    expect(screen.getByText("Regression Risk / Fade Candidates")).toBeTruthy();
    expect(
      screen.getByText("No regression risks to show right now.")
    ).toBeTruthy();

    const startChartLink = screen.getByRole("link", { name: "Start Chart" });
    expect(startChartLink.getAttribute("href")).toContain("/start-chart?date=2026-03-14");
    expect(startChartLink.getAttribute("href")).toContain("team=CAR");

    const playerLink = screen.getByRole("link", { name: /Liam Marchenko/ });
    expect(playerLink.getAttribute("href")).toContain("/forge/player/101");
    expect(playerLink.getAttribute("href")).toContain("mode=week");
    // The FORGE player page knows skaters only, so goalies carry no link.
    for (const goalie of screen.getAllByText("Frederik Andersen")) expect(goalie.closest("a")).toBeNull();
  });

  it("has no slate menu, still accepts old links with slate=, and shows no builder text", async () => {
    routerState.query = { ...routerState.query, slate: "all" };
    routerState.asPath = routerState.asPath.replace("slate=main", "slate=all");
    const { container } = render(<ForgeCommandCenterPage />);

    expect(await screen.findByText("Power + CTPI")).toBeTruthy();
    expect(screen.queryByLabelText("Slate")).toBeNull();
    expect((screen.getByLabelText("Team") as HTMLSelectElement).value).toBe("CAR");
    expect(container.textContent).not.toMatch(
      /canonical|rebuild|route boundary|build surface|active context|default filters|\/forge\/command-center|command-center module|fallback|mixed data|data state/i,
    );
    expect(screen.getByText("Team strength, matchups, top adds, player trends and goalie risk in one place.")).toBeTruthy();
    const more = screen.getByRole("heading", { name: "More tools" }).closest("section")!;
    expect(Array.from(more.querySelectorAll("a")).map((link) => link.textContent)).toEqual(["Start Chart", "Trends", "Team Detail"]);
  });

  it.each([
    ["teamPower", "team_power", "No team ratings are available for this date."],
    ["focusedSlate", "focused_slate", "No games were found for this date."],
    ["topAdds", "top_adds", "No skaters match these filters right now."],
    ["playerInsight", "player_insight", "No player trends are available right now."],
    ["goalieContext", "goalie_context", "No goalie projections match this date and team."],
  ] as const)("says in plain words when %s is empty", async (moduleKey, contractId, words) => {
    const { COMMAND_CENTER_MODULE_CONTRACTS } = await vi.importActual<typeof import("lib/dashboard/commandCenterData")>(
      "lib/dashboard/commandCenterData",
    );
    const empty = buildCommandData() as unknown as CommandCenterData;
    const target = empty.modules[moduleKey];
    Object.assign(target, { status: "empty", message: null, contract: COMMAND_CENTER_MODULE_CONTRACTS[contractId] });
    loadCommandCenterDataMock.mockResolvedValue(empty);
    if(moduleKey==="topAdds")loadThisWeekAddsMock.mockResolvedValue({rows:[],failures:[],tooMany:false});
    render(<ForgeCommandCenterPage />);
    if(moduleKey==="topAdds"){
      const load=await screen.findByRole("button",{name:"Load This Week"});
      expect(loadThisWeekAddsMock).not.toHaveBeenCalled();
      fireEvent.click(load);
      expect(screen.queryByText("No players match these filters right now.")).toBeNull();
    }
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it("says in plain words that a section uses another date when its source gives no message", async () => {
    const data = buildCommandData() as unknown as CommandCenterData;
    Object.assign(data.modules.focusedSlate, { status: "stale", message: null });
    loadCommandCenterDataMock.mockResolvedValue(data);
    render(<ForgeCommandCenterPage />);
    expect(await screen.findByText("This section uses data from another date.")).toBeTruthy();
  });

  it("shows plain words, not the raw error, when nothing loads", async () => {
    loadCommandCenterDataMock.mockRejectedValue(new Error("GET /api/x 500"));
    render(<ForgeCommandCenterPage />);
    expect(await screen.findByText("The Command Center didn't load. Refresh the page to try again.")).toBeTruthy();
    expect(screen.queryByText(/500/)).toBeNull();
  });

  it("updates filter state through shallow route replacement", async () => {
    render(<ForgeCommandCenterPage />);

    await screen.findByText("Power + CTPI");
    fireEvent.change(screen.getByLabelText("Position"), {
      target: { value: "d" }
    });

    await waitFor(() => {
      expect(routerState.replace).toHaveBeenCalledWith(
        expect.stringContaining("position=d"),
        undefined,
        { shallow: true, scroll: false }
      );
    });
  });

  it("hydrates URL filters before replacing the route or loading data", async () => {
    routerState.isReady = false;
    const { rerender } = render(<ForgeCommandCenterPage />);

    expect(routerState.replace).not.toHaveBeenCalled();
    expect(loadCommandCenterDataMock).not.toHaveBeenCalled();

    routerState.isReady = true;
    rerender(<ForgeCommandCenterPage />);

    await waitFor(() => {
      expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe(
        "2026-03-14"
      );
      expect((screen.getByLabelText("Team") as HTMLSelectElement).value).toBe("CAR");
    });
    expect(loadCommandCenterDataMock).toHaveBeenCalledWith(
      expect.objectContaining({ date: "2026-03-14", team: "CAR" })
    );
    expect(routerState.replace).not.toHaveBeenCalledWith(
      expect.stringContaining("date=2026-07-12"),
      undefined,
      expect.anything()
    );
  });

  it("T36 publishes focused fallback date once without changing the requested date or reloading", async () => {
    const fallback = buildCommandData() as unknown as CommandCenterData;
    fallback.routeState.resolvedDate = "2026-03-13";
    loadCommandCenterDataMock.mockResolvedValue(fallback);
    render(<ForgeCommandCenterPage />);
    await waitFor(() => expect(routerState.replace).toHaveBeenCalledWith(
      expect.stringContaining("resolvedDate=2026-03-13"), undefined, expect.anything()));
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).toBe("2026-03-14");
    expect(loadCommandCenterDataMock).toHaveBeenCalledTimes(1);
  });

  it("T36 preserves the valid CTPI feed and a plain partial-data note when team ratings fail", async () => {
    const partial = buildCommandData() as unknown as CommandCenterData;
    partial.modules.teamPower = {
      ...partial.modules.teamPower,
      status: "partial",
      error: "Request failed.",
      data: { ...partial.modules.teamPower.data, ratings: [] },
    };
    loadCommandCenterDataMock.mockResolvedValue(partial);
    render(<ForgeCommandCenterPage />);
    expect(await screen.findByText("CTPI only; Power Score unavailable.")).toBeTruthy();
    expect(screen.getByText("CAR: 78")).toBeTruthy();
    expect(screen.getByText(/Some of this data didn't load/)).toBeTruthy();
  });

  it.each(["2026-03-13", null])("T36 R2 CTPI-only page identifies source date or unknown (%s)", async actual => {
    const partial = buildCommandData() as unknown as CommandCenterData;
    partial.modules.teamPower = {
      ...partial.modules.teamPower,
      status: "partial",
      error: "Request failed.",
      resolvedDate: actual,
      data: { ...partial.modules.teamPower.data, ratings: [],
        ctpi: { ...partial.modules.teamPower.data.ctpi, dateUsed: actual } },
    };
    loadCommandCenterDataMock.mockResolvedValue(partial);
    render(<ForgeCommandCenterPage />);
    const panel = (await screen.findByRole("heading", { name: "Power + CTPI" })).closest("section")!;
    expect(await within(panel).findByText(actual ? "CTPI data date: 2026-03-13." : "CTPI data date unknown.")).toBeTruthy();
    expect(within(panel).getByText(actual ?? "Date unknown")).toBeTruthy();
    expect(within(panel).queryByText("2026-03-14", { exact: true })).toBeNull();
    expect(within(panel).getByText("CAR: 78")).toBeTruthy();
  });

  it("offers a retry when player insight fails, in plain words, and loads again", async () => {
    const failed = buildCommandData() as unknown as CommandCenterData;
    failed.modules.playerInsight = {
      ...failed.modules.playerInsight,
      status: "partial",
      error: "Request failed (500) for skater power",
    };
    loadCommandCenterDataMock.mockResolvedValueOnce(failed).mockResolvedValueOnce(buildCommandData());

    render(<ForgeCommandCenterPage />);

    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText(/Some of this data didn't load\./)).toBeTruthy();
    expect(screen.queryByText(/500/)).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(loadCommandCenterDataMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Try again|Retrying/ })).toBeNull());
  });

  it("preserves upstream error states when row-driven modules have no rows", async () => {
    const data = buildCommandData() as unknown as CommandCenterData;
    data.modules.topAdds = {
      ...data.modules.topAdds,
      status: "error",
      error: "Request failed (500) for top adds",
      data: {
        ...data.modules.topAdds.data,
        forgePlayers: { data: [] },
        ownershipTrends: null
      }
    };
    data.modules.playerInsight = {
      ...data.modules.playerInsight,
      status: "error",
      error: "Request failed (500) for skater power",
      data: {
        ...data.modules.playerInsight.data,
        sustainable: { ...data.modules.playerInsight.data.sustainable, rows: [] },
        unsustainable: { ...data.modules.playerInsight.data.unsustainable, rows: [] },
        skaterTrends: {
          ...data.modules.playerInsight.data.skaterTrends,
          categories: {},
          playerMetadata: {}
        }
      }
    };
    data.modules.goalieContext = {
      ...data.modules.goalieContext,
      status: "error",
      error: "Request failed (500) for goalie context",
      data: { ...data.modules.goalieContext.data, data: [] }
    };
    loadCommandCenterDataMock.mockResolvedValue(data);

    render(<ForgeCommandCenterPage />);

    // Week is independent of the Tonight module's upstream error.
    loadThisWeekAddsMock.mockResolvedValue({rows:[],failures:["2026-03-14"],tooMany:false});
    expect((await screen.findAllByText("Error")).length).toBe(2);
    expect(screen.queryByText("Top Adds Watchlist is unavailable right now.")).toBeNull();
    const load=screen.getByRole("button",{name:"Load This Week"});
    expect(loadThisWeekAddsMock).not.toHaveBeenCalled();
    fireEvent.click(load);
    expect(await screen.findByText(/Some forecasts could not be loaded\./)).toBeTruthy();
    expect(screen.getByText("No skaters match these filters right now.")).toBeTruthy();
    expect(screen.getByText("Player Insight Core is unavailable right now.")).toBeTruthy();
    expect(screen.getByText("Goalie Context is unavailable right now.")).toBeTruthy();
    // Raw request details stay out of the rendered page.
    expect(screen.queryByText(/Request failed/)).toBeNull();
    expect(screen.queryByText("Empty")).toBeNull();
  });
});
