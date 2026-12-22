import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fromMock, headerHookMock, shotHookMock, tabPropsMock, routerQuery } =
  vi.hoisted(() => ({
    fromMock: vi.fn(),
    headerHookMock: vi.fn(),
    shotHookMock: vi.fn(),
    tabPropsMock: vi.fn(),
    routerQuery: { current: {} as Record<string, string> },
  }));

vi.mock("next/router", () => ({
  useRouter: () => ({ query: routerQuery.current }),
}));

vi.mock("lib/supabase", () => ({ default: { from: fromMock } }));
vi.mock("hooks/useTeamStatsHeaderData", () => ({
  useTeamStatsHeaderData: headerHookMock,
}));
vi.mock("hooks/useShotData", () => ({ useShotData: shotHookMock }));
vi.mock("components/TeamTabNavigation/TeamTabNavigation", () => ({
  TeamTabNavigation: (props: unknown) => {
    tabPropsMock(props);
    return <div>Team tabs</div>;
  },
}));
vi.mock("components/LineCombinations/LineCombinationsGrid", () => ({
  LineCombinationsGrid: () => null,
}));
vi.mock("components/TeamDropdown", () => ({ default: () => null }));
vi.mock("components/SurfaceWorkflowLinks", () => ({ default: () => null }));
const { getTeamsMock } = vi.hoisted(() => ({ getTeamsMock: vi.fn() }));
vi.mock("lib/NHL/server", () => ({ getTeams: getTeamsMock }));

import TeamStatsPage, {
  formatOrdinal,
  getServerSideProps,
} from "../../../../pages/stats/team/[teamAbbreviation]";

function emptyQuery() {
  const chain: any = {};
  for (const method of ["select", "eq", "order", "limit", "in"]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return chain;
}

describe("TeamStatsPage", () => {
  beforeEach(() => {
    fromMock.mockReset();
    headerHookMock.mockReset();
    shotHookMock.mockReset();
    tabPropsMock.mockReset();
    fromMock.mockImplementation(() => emptyQuery());
    headerHookMock.mockReturnValue({ data: null, loading: false, error: null });
    shotHookMock.mockReturnValue({
      shotData: [],
      opponentShotData: [],
      isLoading: false,
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
    routerQuery.current = {};
  });

  it("rejects inherited route keys before any database query", async () => {
    const result = await getServerSideProps({
      query: { teamAbbreviation: "toString" },
    } as any);

    expect(result).toEqual({ notFound: true });
    expect(fromMock).not.toHaveBeenCalled();
  });

  describe("getServerSideProps", () => {
    const summary = { season_id: 20262027, team_id: 22, team_full_name: "Edmonton Oilers" };
    const load = (teamAbbreviation = "EDM") => getServerSideProps({ query: { teamAbbreviation } } as any) as Promise<any>;
    const answerSummaries = (answer: Promise<unknown>) => {
      const started = vi.fn();
      fromMock.mockImplementation(() => {
        const chain = emptyQuery();
        // Supabase sends a query only when something waits on it.
        chain.then = (resolve: any, reject: any) => { started(); return answer.then(resolve, reject); };
        return chain;
      });
      return started;
    };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    beforeEach(() => {
      getTeamsMock.mockReset().mockResolvedValue([
        { id: 10, name: "Toronto Maple Leafs", abbreviation: "TOR" },
        { id: 22, name: "Edmonton Oilers", abbreviation: " EDM " },
        { id: 6, name: "Boston Bruins", abbreviation: null },
      ]);
    });

    it("starts the season summaries and the team list together", async () => {
      let answer!: (value: unknown) => void;
      const started = answerSummaries(new Promise((resolve) => { answer = resolve; }));
      const result = load();
      await flush();
      expect(started).toHaveBeenCalledTimes(1);
      expect(getTeamsMock).toHaveBeenCalledTimes(1);
      answer({ data: [summary], error: null });
      expect((await result).props.summaries).toEqual([summary]);
    });

    it("returns the same props as before", async () => {
      answerSummaries(Promise.resolve({ data: [summary], error: null }));
      const { props } = await load();
      expect(Object.keys(props)).toEqual(["teamName", "summaries", "teamAbbreviation", "teams", "teamColors"]);
      expect(props).toMatchObject({ teamName: "Edmonton Oilers", teamAbbreviation: "EDM", summaries: [summary] });
      expect(props.teams).toEqual([
        { team_id: 6, name: "Boston Bruins", abbreviation: "BOS" },
        { team_id: 22, name: "Edmonton Oilers", abbreviation: "EDM" },
        { team_id: 10, name: "Toronto Maple Leafs", abbreviation: "TOR" },
      ]);
      expect(props.teamColors).toEqual(expect.objectContaining({ primary: expect.any(String), alt: expect.any(String) }));
    });

    it.each([[[]], [null]])("is a 404 with no summaries (%j), without waiting for the team list", async (data) => {
      answerSummaries(Promise.resolve({ data, error: null }));
      getTeamsMock.mockReturnValue(new Promise(() => {}));
      expect(await load()).toEqual({ notFound: true });
    });

    it("still renders with an empty team list when that read fails", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      answerSummaries(Promise.resolve({ data: [summary], error: null }));
      getTeamsMock.mockRejectedValue(new Error("teams down"));
      expect((await load()).props).toMatchObject({ teamName: "Edmonton Oilers", teams: [] });
      expect(log).toHaveBeenCalled();
      log.mockRestore();
    });

    it("fails as before, with no stray rejection, when both reads fail", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const stray = vi.fn();
      process.on("unhandledRejection", stray);
      answerSummaries(Promise.reject(new Error("summaries down")));
      getTeamsMock.mockRejectedValue(new Error("teams down"));
      await expect(load()).rejects.toThrow("summaries down");
      await flush();
      expect(stray).not.toHaveBeenCalled();
      process.off("unhandledRejection", stray);
      log.mockRestore();
    });

    it("reads nothing for an unknown team", async () => {
      expect(await load("ZZZ")).toEqual({ notFound: true });
      expect(fromMock).not.toHaveBeenCalled();
      expect(getTeamsMock).not.toHaveBeenCalled();
    });
  });

  it("formats ordinary, teen, and unavailable rankings", () => {
    expect(formatOrdinal(1)).toBe("1st");
    expect(formatOrdinal(2)).toBe("2nd");
    expect(formatOrdinal(3)).toBe("3rd");
    expect(formatOrdinal(11)).toBe("11th");
    expect(formatOrdinal(12)).toBe("12th");
    expect(formatOrdinal(13)).toBe("13th");
    expect(formatOrdinal(21)).toBe("21st");
    expect(formatOrdinal(null)).toBe("—");
    expect(formatOrdinal(0)).toBe("—");
  });

  it("uses the newest persisted summary season across page consumers", async () => {
    render(
      <TeamStatsPage
        teamName="Edmonton Oilers"
        teamAbbreviation="EDM"
        teamColors={null}
        teams={[]}
        summaries={[
          {
            season_id: 20242025,
            team_id: 22,
            team_full_name: "Edmonton Oilers",
          } as any,
        ]}
      />,
    );

    expect(screen.getByText("2024-25 Season")).toBeTruthy();
    expect(headerHookMock).toHaveBeenCalledWith(22, "EDM", 20242025);
    // Shot data stays unread until the Shot Map tab is open.
    expect(shotHookMock).toHaveBeenCalledWith(
      22,
      "20242025",
      expect.any(Object),
      false,
    );
    await waitFor(() =>
      expect(tabPropsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          teamId: "22",
          teamAbbrev: "EDM",
          seasonId: "20242025",
          currentSeason: { seasonId: 20242025 },
        }),
      ),
    );
  });

  it("reads shot data only when the Shot Map tab is open", () => {
    routerQuery.current = { tab: "visualization" };
    render(
      <TeamStatsPage
        teamName="Edmonton Oilers"
        teamAbbreviation="EDM"
        teamColors={null}
        teams={[]}
        summaries={[
          {
            season_id: 20242025,
            team_id: 22,
            team_full_name: "Edmonton Oilers",
          } as any,
        ]}
      />,
    );

    expect(shotHookMock).toHaveBeenLastCalledWith(
      22,
      "20242025",
      expect.any(Object),
      true,
    );
  });
});
