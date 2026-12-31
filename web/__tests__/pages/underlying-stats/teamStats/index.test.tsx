import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import TeamUnderlyingStatsLandingRoute from "../../../../pages/underlying-stats/teamStats/index";
import {
  createDefaultTeamLandingFilterState,
  serializeTeamStatsFilterStateToQuery,
} from "../../../../lib/underlying-stats/teamStatsFilters";
import { buildTeamStatsLandingApiPath } from "../../../../lib/underlying-stats/teamStatsLandingApi";

const routerMock = {
  isReady: true,
  pathname: "/underlying-stats/teamStats",
  query: {} as Record<string, string>,
  replace: vi.fn().mockResolvedValue(true),
};

vi.mock("next/router", () => ({
  useRouter: () => routerMock,
}));

vi.mock("next/head", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

function createCanonicalQuery(overrides: Record<string, string> = {}) {
  return {
    ...serializeTeamStatsFilterStateToQuery(
      createDefaultTeamLandingFilterState({ currentSeasonId: 20252026 })
    ),
    ...overrides,
  };
}

function getLastElement<T>(items: T[]): T {
  const item = items[items.length - 1];

  if (item == null) {
    throw new Error("Expected at least one matching element.");
  }

  return item;
}

function getFetchCalls() {
  return vi.mocked(fetch).mock.calls;
}

function getTeamLandingFetchCalls() {
  return getFetchCalls().filter(([input]) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return url.startsWith("/api/v1/underlying-stats/teams");
  });
}

function createStatusSnapshot() {
  return {
    latestSnapshotDate: "2026-04-07",
    rowCount: 1,
    status: "ready",
  };
}

function expectLastTeamLandingFetch(path: string) {
  const calls = getTeamLandingFetchCalls();
  const lastCall = getLastElement(calls);

  expect(lastCall).toEqual([
    path,
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  ]);
}

describe("TeamUnderlyingStatsLandingRoute", () => {
  let teamCoverage: { completedGames: number; summarizedGames: number } | null = null;
  let returnNoRows = false;
  let failLanding = false;

  beforeEach(() => {
    teamCoverage = null;
    returnNoRows = false;
    failLanding = false;
    routerMock.isReady = true;
    routerMock.pathname = "/underlying-stats/teamStats";
    routerMock.query = {};
    routerMock.replace.mockClear();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: string | URL | Request) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;

        if (url.startsWith("/api/v1/underlying-stats/route-status")) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              status: {
                teamRatings: createStatusSnapshot(),
                skaterOffenseRatings: createStatusSnapshot(),
                skaterDefenseRatings: createStatusSnapshot(),
                goalieRatings: createStatusSnapshot(),
                gamePredictions: createStatusSnapshot(),
                playerPredictions: createStatusSnapshot(),
                modelMarketFlags: createStatusSnapshot(),
              },
            }),
          };
        }

        if (failLanding) {
          return {
            ok: false,
            status: 500,
            json: async () => ({ success: false, error: "Team landing unavailable." }),
          };
        }

        const params = new URL(url, "http://localhost").searchParams;
        const displayMode = params.get("displayMode") ?? "counts";
        const family = displayMode === "rates" ? "rates" : "counts";

        return {
          ok: true,
          json: async () => ({
            family,
            coverage: teamCoverage,
            rows: returnNoRows ? [] : [
              {
                rowKey: `landing:team:${family}:1`,
                rank: 1,
                teamId: 1,
                teamLabel: "FLA",
                gamesPlayed: 10,
                points: 12,
                xgfPct: 0.554,
                pdo: 101.2,
                xgfPer60: 2.45,
              },
            ],
            sort:
              family === "rates"
                ? { sortKey: "cfPct", direction: "desc" }
                : { sortKey: "cfPct", direction: "desc" },
            pagination: { page: 1, pageSize: 50, totalRows: 1, totalPages: 1 },
            placeholder: false,
            generatedAt: "2026-04-07T12:00:00.000Z",
          }),
        };
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("canonicalizes the team landing route before rendering the live page", async () => {
    render(<TeamUnderlyingStatsLandingRoute />);

    expect(screen.getByText("Loading team underlying stats...")).toBeTruthy();

    await waitFor(() => {
      expect(routerMock.replace).toHaveBeenCalledWith(
        {
          pathname: "/underlying-stats/teamStats",
          query: expect.objectContaining({
            fromSeasonId: "20262027",
            throughSeasonId: "20262027",
            seasonType: "regularSeason",
            strength: "fiveOnFive",
            scoreState: "allScores",
            displayMode: "counts",
            venue: "all",
            scope: "none",
            sortKey: "cfPct",
            sortDirection: "desc",
            page: "1",
            pageSize: "50",
          }),
        },
        undefined,
        { shallow: true }
      );
    });

    expect(getTeamLandingFetchCalls()).toHaveLength(0);
  });

  it("labels partial and missing season coverage instead of reporting no matches", async () => {
    routerMock.query = createCanonicalQuery();
    teamCoverage = { completedGames: 120, summarizedGames: 65 };
    const { unmount } = render(<TeamUnderlyingStatsLandingRoute />);

    const partialNotice = await screen.findByText(/team data covers approximately 65 of\s+120 final games, so totals/);
    // Messages on the dark panel use readable token classes, not inline dark colors.
    expect(partialNotice.style.color).toBe("");
    unmount();

    teamCoverage = { completedGames: 120, summarizedGames: 0 };
    returnNoRows = true;
    const second = render(<TeamUnderlyingStatsLandingRoute />);

    expect(
      await screen.findByText(/0 of 120 final games have been processed/)
    ).toBeTruthy();
    expect(screen.queryByText("No team results matched the current team filters.")).toBeNull();
    second.unmount();
  });

  it("loads the default team landing API and renders returned rows", async () => {
    const defaultState = createDefaultTeamLandingFilterState({ currentSeasonId: 20252026 });
    routerMock.query = createCanonicalQuery();

    render(<TeamUnderlyingStatsLandingRoute />);

    await waitFor(() => {
      expectLastTeamLandingFetch(buildTeamStatsLandingApiPath(defaultState));
    });

    expect(
      screen.getByRole("heading", { name: "Team Table Explorer" })
    ).toBeTruthy();
    expect(screen.getByText("FLA")).toBeTruthy();
    expect(screen.getByText("Showing 1 of 1 teams.").style.color).toBe("");
    // Decision 92: record columns are hidden under the default 5v5 split.
    expect(screen.queryByText("Points")).toBeNull();
    expect(screen.getByText(/Records \(W, L, OTL, points\) show only/)).toBeTruthy();
    expect(routerMock.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["fiveOnFive", "allScores", "5v5", "All Scores"],
    ["fiveOnFourPP", "withinOne", "5 on 4 PP", "Within 1"],
  ])("CW12368 shows readable team chips for %s/%s without changing request keys", async (strength, scoreState, strengthLabel, scoreLabel) => {
    cleanup();
    routerMock.query = createCanonicalQuery({ strength, scoreState });
    render(<TeamUnderlyingStatsLandingRoute />);

    await waitFor(() => {
      const calls = getTeamLandingFetchCalls();
      const [url] = getLastElement(calls);
      const params = new URL(String(url), "http://localhost").searchParams;
      expect(params.get("strength")).toBe(strength);
      expect(params.get("scoreState")).toBe(scoreState);
    });
    expect(screen.getByText(`Strength: ${strengthLabel}`)).toBeTruthy();
    expect(screen.getByText(`Score: ${scoreLabel}`)).toBeTruthy();
    expect(screen.queryByText(`Strength: ${strength}`)).toBeNull();
    expect(screen.queryByText(`Score: ${scoreState}`)).toBeNull();
    expect(routerMock.replace).not.toHaveBeenCalled();
  });

  it.each([
    [{ scope: "dateRange", startDate: "2025-11-01" }, "Choose an end date.", "dateRangeMissingEnd"],
    [{ scope: "dateRange" }, "Choose a start date. Choose an end date.", "dateRangeMissingStart"],
    [{ scope: "dateRange", startDate: "2025-12-01", endDate: "2025-11-01" }, "The end date must be on or after the start date.", "dateRangeOrder"],
  ] as Array<[Record<string, string>, string, string]>)("CW12368 shows readable team date validation for %j", async (scopeQuery, expectedMessage, internalCode) => {
    cleanup();
    routerMock.query = createCanonicalQuery(scopeQuery);
    render(<TeamUnderlyingStatsLandingRoute />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(expectedMessage);
    expect(alert.textContent).not.toContain(internalCode);
    expect(getTeamLandingFetchCalls().every(([url]) => {
      const params = new URL(String(url), "http://localhost").searchParams;
      return params.get("scope") !== "dateRange";
    })).toBe(true);
    cleanup();
  });

  it("announces a failed team load as a readable alert", async () => {
    routerMock.query = createCanonicalQuery();
    failLanding = true;

    render(<TeamUnderlyingStatsLandingRoute />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBeTruthy();
    expect(alert.style.color).toBe("");
  });

  it("switches to rates mode, rewrites the canonical query, and refetches from the rates API path", async () => {
    routerMock.query = createCanonicalQuery();

    render(<TeamUnderlyingStatsLandingRoute />);

    await waitFor(() => {
      expect(getTeamLandingFetchCalls()).toHaveLength(1);
    });

    fireEvent.change(screen.getAllByLabelText("Display mode")[0], {
      target: { value: "rates" },
    });

    await waitFor(() => {
      expect(routerMock.replace).toHaveBeenCalledWith(
        {
          pathname: "/underlying-stats/teamStats",
          query: expect.objectContaining({
            displayMode: "rates",
            sortKey: "cfPct",
            sortDirection: "desc",
            page: "1",
          }),
        },
        undefined,
        { shallow: true }
      );
    });

    const ratesState = createDefaultTeamLandingFilterState({ currentSeasonId: 20252026 });
    ratesState.primary.displayMode = "rates";
    ratesState.view.sort = { sortKey: "cfPct", direction: "desc" };

    await waitFor(() => {
      expectLastTeamLandingFetch(buildTeamStatsLandingApiPath(ratesState));
    });

    // Bucket xG is hidden (decision 12); records hide under the 5v5 split (decision 92).
    expect(screen.queryByText("xGF/60")).toBeNull();
    expect(screen.getByRole("button", { name: "Sort by TOI/GP" })).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: "Sort by Points" })).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "Sort by PDO" }).length).toBeGreaterThan(0);
  });

  it("shows team-specific advanced filters and hides player-only controls", async () => {
    routerMock.query = createCanonicalQuery();

    render(<TeamUnderlyingStatsLandingRoute />);

    await waitFor(() => {
      expect(getTeamLandingFetchCalls()).toHaveLength(1);
    });

    fireEvent.click(
      getLastElement(screen.getAllByRole("button", { name: "Show advanced filters" }))
    );

    expect(screen.getByLabelText("Team")).toBeTruthy();
    expect(screen.getByLabelText("Opponent")).toBeTruthy();
    expect(screen.getByLabelText("Home or Away")).toBeTruthy();
    expect(screen.getByLabelText("Minimum TOI")).toBeTruthy();
    expect(screen.queryByLabelText("Position Group")).toBeNull();
  });

  it("renders the full team table surface and updates sort state from table headers", async () => {
    routerMock.query = createCanonicalQuery();

    render(<TeamUnderlyingStatsLandingRoute />);

    await waitFor(() => {
      expect(getTeamLandingFetchCalls()).toHaveLength(1);
    });

    expect(getLastElement(screen.getAllByRole("button", { name: "Sort by Team" }))).toBeTruthy();
    expect(getLastElement(screen.getAllByRole("button", { name: "Sort by GP" }))).toBeTruthy();
    expect(getLastElement(screen.getAllByRole("button", { name: "Sort by TOI" }))).toBeTruthy();
    // Decision 92: no record columns under the default 5v5 split.
    expect(screen.queryAllByRole("button", { name: "Sort by Points" })).toHaveLength(0);
    expect(getLastElement(screen.getAllByRole("button", { name: "Sort by PDO" }))).toBeTruthy();

    fireEvent.click(
      getLastElement(screen.getAllByRole("button", { name: "Sort by Team" }))
    );

    await waitFor(() => {
      expect(routerMock.replace).toHaveBeenCalledWith(
        {
          pathname: "/underlying-stats/teamStats",
          query: expect.objectContaining({
            sortKey: "teamLabel",
            sortDirection: "desc",
            page: "1",
          }),
        },
        undefined,
        { shallow: true }
      );
    });

  });
});
