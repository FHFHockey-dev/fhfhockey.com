import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  FantasyProjectionPlayer,
  FantasyProjectionRelease,
  FantasyProjectionTeam,
} from "lib/fantasy-projections/contracts";
import { FANTASY_PROJECTION_SCORING_V2_KEY } from "lib/fantasy-projections/scoringSettings";
import type { EspnLeagueSettingsV1 } from "lib/integrations/espn/contracts";
import { saveEspnScoringOverride } from "lib/integrations/espn/sessionOverride";

vi.mock("next/head", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("contexts/AuthProviderContext", () => ({
  useAuth: () => ({ user: null, isLoading: false, signOut: vi.fn() }),
}));

import { RELEASE_PARTS, SIMPLE_MIX_PARTS } from "lib/fantasy-projections/pageParts";
import FantasyProjectionsPage from "../../pages/fantasy-projections";

const release: FantasyProjectionRelease = {
  id: "release-1",
  seasonId: 20262027,
  view: "current",
  releaseNumber: 1,
  label: "Test release",
  beta: true,
  issuedAt: "2026-08-14T12:00:00.000Z",
  cutoffAt: "2026-08-14T11:00:00.000Z",
  artifactChecksum: "artifact",
  contractVersion: "contract",
  contractChecksum: "checksum",
  rosterRevisionHash: "roster",
  scheduleRevisionHash: "schedule",
  sourceHighWatermark: "watermark",
  releaseHash: "release",
  active: true,
  metricSetVersion: "core-v3",
  rosterObservedAt: "2026-08-14T11:00:00.000Z",
  transactionCutoffAt: null,
  healthStatus: "healthy",
  healthSummary: {},
};

const espnSettings: EspnLeagueSettingsV1 = {
  version: 1,
  mappingVersion: "espn-fhl-v1",
  externalLeagueKey: "fhl:2026:123456",
  espnLeagueId: "123456",
  leagueName: "Session league",
  seasonKey: "2026",
  leagueType: "points",
  scoringType: "H2H_POINTS",
  teamCount: 2,
  teams: [],
  skaterScoringCategories: { GOALS: 5 },
  goalieScoringCategories: { WINS_GOALIE: 7 },
  categoryWeights: {},
  rosterConfig: { C: 1, G: 1 },
  draftOrderType: "snake",
  draftOrder: ["1", "2"],
  draftType: "SNAKE",
  liveDraftSupported: true,
  sourceHash: "a".repeat(64),
  fetchedAt: "2026-08-14T12:00:00.000Z",
  diagnostics: { status: "supported", warnings: [], unsupported: [] },
};

function player(
  id: string,
  playerName: string,
  population: FantasyProjectionPlayer["population"],
  publishedValues: Record<string, number>,
): FantasyProjectionPlayer {
  return {
    id,
    releaseId: release.id,
    fhfhPlayerId: Number(id.replace(/\D/g, "")),
    teamId: 1,
    teamAbbreviation: "TST",
    playerName,
    position: population === "goalie" ? "G" : "C",
    population,
    poolStatus: "verified_active",
    rosterStatus: "active_nhl",
    rosterConfidence: 0.9,
    sourceFreshAt: "2026-08-14T11:00:00.000Z",
    rookieProfile: {
      rookie: false,
      rosterProbability: null,
      sourceCoverage: [],
      nhleMethod: null,
    },
    expectedGames: 82,
    expectedStarts: population === "goalie" ? 50 : null,
    expectedToi: {},
    ratings: { offense: 80, goaltending: 80 },
    deployment: { confidence: 0.9, mostLikelyRole: { role: "Starter" } },
    modelValues: publishedValues,
    publishedValues,
    p10: publishedValues,
    p50: publishedValues,
    p90: publishedValues,
    adjustmentDelta: {},
    adjusted: false,
    fallbackFlags: [],
    provenance: {},
  };
}

function response(body: unknown) {
  return {
    ok: true,
    json: async () => body,
  } as Response;
}

describe("Fantasy Projections scoring modes", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("loads an exact session-only ESPN override when no browser preset exists", async () => {
    saveEspnScoringOverride(window.sessionStorage, "fantasy-projections", {
      version: 1,
      namespace: "espn:league-row-1",
      externalLeagueId: "league-row-1",
      externalTeamId: null,
      leagueName: "Session league",
      settings: espnSettings,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/releases")) {
          return response({ success: true, releases: [release] });
        }
        if (url.includes("/players")) {
          return response({
            success: true,
            release,
            players: [player("player-1", "ESPN Skater", "forward", { GOALS: 2 })],
          });
        }
        if (url.includes("/teams")) {
          return response({ success: true, release, teams: [] });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);

    const row = await screen.findByRole("row", { name: /ESPN Skater/ });
    await waitFor(() => {
      expect(row.querySelectorAll("td")[2]?.textContent).toBe("10.0");
    });
  });

  it("scores skaters with their own point map and switches to the category-score presentation", async () => {
    window.localStorage.setItem(
      FANTASY_PROJECTION_SCORING_V2_KEY,
      JSON.stringify({
        version: 2,
        leagueType: "points",
        skaterPoints: { GOALS: 2 },
        goaliePoints: { WINS_GOALIE: 10 },
        categoryWeights: { GOALS: 1, WINS_GOALIE: 1 },
      }),
    );
    const players = [
      player("player-1", "Skater One", "forward", { GOALS: 2 }),
      player("player-2", "Goalie One", "goalie", { WINS_GOALIE: 3 }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/releases")) {
          return response({ success: true, releases: [release] });
        }
        if (url.includes("/players")) {
          return response({ success: true, release, players });
        }
        if (url.includes("/teams")) {
          return response({ success: true, release, teams: [] });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);

    await screen.findByText("Skater One");
    await waitFor(() => {
      const skaterRow = screen.getByRole("row", { name: /Skater One/ });
      expect(skaterRow.querySelectorAll("td")[2]?.textContent).toBe("4.0");
    });
    expect(screen.queryByText("Goalie One")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Fantasy total" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByText("Customize fantasy scoring"));
    fireEvent.click(screen.getByRole("button", { name: "Categories" }));

    expect(screen.getByRole("button", { name: "Category score" })).toBeTruthy();
    expect(
      screen.getAllByTitle("FHFH projected category-value composite").length,
    ).toBe(1);
    expect(screen.queryByText(/Goalie points|Population/)).toBeNull();
    expect(screen.queryByLabelText("W")).toBeNull();
  });

  it("shows the advanced skater columns", async () => {
    const advancedRelease = { ...release, metricSetVersion: "advanced-v5" };
    const players = [
      player("player-1", "Advanced Skater", "forward", {
        EXPECTED_GOALS: 37.9,
        EXPECTED_ASSISTS: 82,
        SHOT_ATTEMPTS: 560,
        ON_ICE_XGF_PERCENTAGE: 0.618,
      }),
      player("player-2", "Advanced Goalie", "goalie", {
        EXPECTED_GOALS_AGAINST_GOALIE: 163,
        GOALS_SAVED_ABOVE_EXPECTED: 24.5,
        HIGH_DANGER_SHOTS_AGAINST_GOALIE: 453,
        HIGH_DANGER_SAVE_PERCENTAGE_GOALIE: 0.843,
      }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/releases")) {
          return response({ success: true, releases: [advancedRelease] });
        }
        if (url.includes("/players")) {
          return response({ success: true, release: advancedRelease, players });
        }
        if (url.includes("/teams")) {
          return response({ success: true, release: advancedRelease, teams: [] });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    await screen.findByText("Advanced Skater");
    fireEvent.change(screen.getByLabelText("Columns"), {
      target: { value: "advanced" },
    });

    expect(screen.queryByRole("button", { name: /GSAx|HD SA|HD SV|^xGA$/ })).toBeNull();
    expect(screen.getByRole("row", { name: /Advanced Skater/ }).textContent).toContain("560");
    expect(screen.queryByText("Advanced Goalie")).toBeNull();
  });

  it("shows deployment, adjustment, history, fallback, and provenance details on demand", async () => {
    const summaryPlayer = player("player-1", "Detail Skater", "forward", {
      POINTS: 12,
    });
    const detailPlayer: FantasyProjectionPlayer = {
      ...summaryPlayer,
      expectedToi: {
        total: 1200,
        evenStrength: 900,
        powerPlay: 240,
        penaltyKill: 60,
      },
      deployment: {
        confidence: 0.8,
        mostLikelyRole: { role: "L1 · PP1" },
        roleProbabilities: { forwardLine: { F1: 0.7, F2: 0.3 } },
      },
      modelValues: { POINTS: 10 },
      publishedValues: { POINTS: 12 },
      p10: { POINTS: 8 },
      p50: { POINTS: 12 },
      p90: { POINTS: 16 },
      adjustmentDelta: { POINTS: 2 },
      adjusted: true,
      fallbackFlags: ["advanced_v5_expected_primary_assists_fallback"],
      provenance: {
        artifactVersion: "advanced-v5-empirical-bayes-v1",
        advancedV5: {
          edgeContext: {
            snapshotDate: "2026-04-16",
            sourceUrl: "https://www.nhl.com/edge",
            metrics: { top_shot_speed_mph: 99.5 },
          },
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/players/1?")) {
          return response({
            success: true,
            betaLabel: "beta",
            release: { ...release, metricSetVersion: "advanced-v5" },
            player: detailPlayer,
            releaseHistory: [
              {
                view: "opening",
                releaseNumber: 1,
                issuedAt: release.issuedAt,
                publishedValues: { POINTS: 11 },
                teamAbbreviation: "OLD",
              },
              {
                view: "current",
                releaseNumber: 2,
                issuedAt: "2026-08-15T12:00:00.000Z",
                publishedValues: { POINTS: 12 },
                teamAbbreviation: "TST",
              },
            ],
          });
        }
        if (url.includes("/releases")) {
          return response({ success: true, releases: [release] });
        }
        if (url.includes("/players")) {
          return response({ success: true, release, players: [summaryPlayer] });
        }
        if (url.includes("/teams")) {
          return response({ success: true, release, teams: [] });
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    fireEvent.click(await screen.findByRole("button", { name: "Detail Skater" }));

    const detailDialog = await screen.findByRole("dialog", { name: "Player projection details" });
    expect(detailDialog).toBeTruthy();
    expect(detailDialog.textContent).toContain("20.0");
    expect(detailDialog.textContent).not.toContain("1200");
    expect(screen.getByText("Deployment and opportunity")).toBeTruthy();
    expect(screen.getByText(/F1 70% · F2 30%/)).toBeTruthy();
    expect(screen.getByText("Model and editorial comparison")).toBeTruthy();
    expect(screen.getByText(/Model 10\.0 → published 12\.0 \(\+2\.0\)/)).toBeTruthy();
    expect(screen.getByText(/opening #1/).textContent).toContain("OLD");
    expect(screen.getByText("Sources and model provenance")).toBeTruthy();
    expect(screen.getByText("NHL EDGE context")).toBeTruthy();
    expect(screen.getByText("Top shot speed mph")).toBeTruthy();
    expect(screen.getByText("99.5")).toBeTruthy();
    expect(screen.getByText(/not projected season totals/)).toBeTruthy();
    expect(screen.getByText("advanced_v5_expected_primary_assists_fallback")).toBeTruthy();
  });

  it("renders team advanced totals separately from unblocked totals", async () => {
    const team: FantasyProjectionTeam = {
      id: "team-release-1",
      releaseId: release.id,
      teamId: 1,
      teamName: "Test Club",
      abbreviation: "TST",
      modelRatings: {},
      publishedRatings: {
        overall: 60,
        offense: 61,
        defense: 59,
        goaltending: 58,
        powerPlay: 62,
        penaltyKill: 57,
        pace: 63,
      },
      deployment: {},
      rosterCounts: { forwards: 12, defense: 6, goalies: 2 },
      modelValues: {},
      publishedValues: {
        TEAM_SHOT_ATTEMPTS_FOR: 5701,
        TEAM_UNBLOCKED_ATTEMPTS_FOR: 4141,
        TEAM_EXPECTED_GOALS_FOR: 264,
      },
      p10: { TEAM_SHOT_ATTEMPTS_FOR: 5500 },
      p50: { TEAM_SHOT_ATTEMPTS_FOR: 5701 },
      p90: { TEAM_SHOT_ATTEMPTS_FOR: 5900 },
      adjustmentDelta: {},
      adjusted: false,
      confidence: 0.8,
      provenance: {},
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/releases")) return response({ success: true, releases: [release] });
        if (url.includes("/players")) return response({ success: true, release, players: [] });
        if (url.includes("/teams")) return response({ success: true, release, teams: [team] });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    await screen.findByText("0 players");
    fireEvent.click(screen.getByRole("button", { name: "Team Ratings & Ice Time" }));

    expect(await screen.findByText("Advanced season forecast")).toBeTruthy();
    expect(screen.getByText("CF").nextElementSibling?.textContent).toBe("5701");
    expect(screen.getByText("FF").nextElementSibling?.textContent).toBe("4141");
    expect(screen.queryByText("goaltending")).toBeNull();
    expect(screen.queryByText("overall")).toBeNull();
  });
  it.each(["summary-v2", "full"] as const)("renders an unknown fantasy total as unknown and sorts it last in both directions (%s payload; W3-5 F6, L13)", async (format) => {
    window.localStorage.setItem(
      FANTASY_PROJECTION_SCORING_V2_KEY,
      JSON.stringify({
        version: 2,
        leagueType: "points",
        skaterPoints: { GOALS: 2, TAKEAWAYS: 1 },
        goaliePoints: {},
        categoryWeights: { GOALS: 1, TAKEAWAYS: 1 },
      }),
    );
    const tuple = (id: number, name: string, values: Array<number | null>) => [
      id, 1, "TST", name, "C", "forward", "verified_active", "active_nhl", 0.9, null,
      0, 80, 0.9, [null, null, null, null, null], 0, [], values,
    ];
    const summary = {
      success: true,
      betaLabel: "beta",
      release,
      encoding: "player-summary-v2",
      metricKeys: ["GOALS", "TAKEAWAYS"],
      players: [
        tuple(1, "Unknown Takeaways", [2, null]),
        tuple(2, "Low Total", [1, 1]),
        tuple(3, "High Total", [3, 0]),
      ],
    };
    const full = {
      success: true,
      release,
      players: [
        { ...player("player-1", "Unknown Takeaways", "forward", { GOALS: 2 }),
          publishedValues: { GOALS: 2, TAKEAWAYS: null } },
        player("player-2", "Low Total", "forward", { GOALS: 1, TAKEAWAYS: 1 }),
        player("player-3", "High Total", "forward", { GOALS: 3, TAKEAWAYS: 0 }),
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/releases")) return response({ success: true, releases: [release] });
        if (url.includes("/players")) return response(format === "full" ? full : summary);
        if (url.includes("/teams")) return response({ success: true, release, teams: [] });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    const order = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.querySelector("th button")?.textContent);
    const total = (name: string) =>
      screen.getByRole("row", { name: new RegExp(name) }).querySelectorAll("td")[2]?.textContent;

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    await screen.findByText("Unknown Takeaways");
    await waitFor(() => expect(total("High Total")).toBe("6.0"));
    expect(total("Unknown Takeaways")).toBe("—");
    expect(total("Low Total")).toBe("3.0");
    expect(order()).toEqual(["High Total", "Low Total", "Unknown Takeaways"]);
    fireEvent.click(screen.getByRole("button", { name: "Fantasy total" }));
    await waitFor(() =>
      expect(order()).toEqual(["Low Total", "High Total", "Unknown Takeaways"]),
    );

    // Category mode: an absent category score is unknown, rendered and sorted last.
    fireEvent.click(screen.getByText("Customize fantasy scoring"));
    fireEvent.click(screen.getByRole("button", { name: "Categories" }));
    await waitFor(() => expect(total("Unknown Takeaways")).toBe("—"));
    expect(order()[2]).toBe("Unknown Takeaways");
  });

  it("labels a post-freeze newcomer as a population prior with no role odds (decision 122)", async () => {
    const newcomer: FantasyProjectionPlayer = {
      ...player("player-5", "New Arrival", "forward", { POINTS: 4 }),
      rookieProfile: { rookie: true, rosterProbability: 0.4, sourceCoverage: [], nhleMethod: null },
      deployment: {
        confidence: 0.9,
        mostLikelyRole: { forwardLine: "F2" },
        roleProbabilities: { forwardLine: { F2: 0.6, F3: 0.4 } },
      },
      fallbackFlags: ["population_prior", "prior_based_projection"],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/players/5?")) {
          return response({ success: true, betaLabel: "beta", release, player: newcomer, releaseHistory: [] });
        }
        if (url.includes("/releases")) return response({ success: true, releases: [release] });
        if (url.includes("/players")) return response({ success: true, release, players: [newcomer] });
        if (url.includes("/teams")) return response({ success: true, release, teams: [] });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    const row = (await screen.findByRole("button", { name: "New Arrival" })).closest("tr")!;
    expect(row.textContent).toContain("Population prior");
    expect(row.textContent).toContain("Role unknown");
    expect(row.textContent).not.toContain("F2");
    fireEvent.click(screen.getByRole("button", { name: "New Arrival" }));
    const dialog = await screen.findByRole("dialog", { name: "Player projection details" });
    await waitFor(() => expect(dialog.textContent).toContain("heuristic"));
    expect(dialog.textContent).not.toMatch(/F2 60%/);
    expect(dialog.textContent).not.toContain("Rookie translation");
  });

  it("shows team deployment as projected ice-time order and withholds PP/PK units (decision 123)", async () => {
    const roster = [1, 2, 3, 4].map((id) => player(`player-${id}`, `Skater ${id}`, "forward", { POINTS: 10 }));
    const team: FantasyProjectionTeam = {
      id: "team-release-1",
      releaseId: release.id,
      teamId: 1,
      teamName: "Test Club",
      abbreviation: "TST",
      modelRatings: {},
      publishedRatings: {},
      // An issued release may still carry PP/PK units; they are not shown.
      deployment: {
        forwardLines: [[1, 2, 3]],
        defensePairs: [],
        powerPlayUnits: [[1, 2, 3, 4]],
        penaltyKillUnits: [[2, 3]],
        goalieOrder: [],
      },
      rosterCounts: {},
      modelValues: {},
      publishedValues: {},
      p10: {},
      p50: {},
      p90: {},
      adjustmentDelta: {},
      adjusted: false,
      confidence: 0.8,
      provenance: {},
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/releases")) return response({ success: true, releases: [release] });
        if (url.includes("/players")) return response({ success: true, release, players: roster });
        if (url.includes("/teams")) return response({ success: true, release, teams: [team] });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    await screen.findByText("4 players");
    fireEvent.click(screen.getByRole("button", { name: "Team Ratings & Ice Time" }));
    expect(await screen.findByText("Projected ice-time order")).toBeTruthy();
    expect(screen.getByText("Forwards 1–3").nextElementSibling?.textContent).toBe(
      "Skater 1 · Skater 2 · Skater 3",
    );
    expect(screen.queryByText("Goalie order")).toBeNull();
    expect(screen.queryByText("Line 1")).toBeNull();
    expect(screen.queryByText("PP1")).toBeNull();
    expect(screen.queryByText("PK1")).toBeNull();
    expect(screen.getByText(/units are withheld until strength-specific ice time/)).toBeTruthy();
  });
});

describe("Fantasy Projections with nothing to show", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("says plainly when no release is published for the view", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ success: true, releases: [] })));
    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    expect(await screen.findByText("No projections are published for this view yet.")).toBeTruthy();
    expect(screen.getByText("Nothing published yet")).toBeTruthy();
  });

  it.each([
    ["a database message", { ok: false, json: async () => ({ success: false, message: "column player_forecast_season_releases.metric_set_version does not exist (42703)" }) }],
    ["a reply that isn't JSON", { ok: false, json: async () => JSON.parse("<html>") }],
  ])("never shows %s", async (_name, reply) => {
    vi.stubGlobal("fetch", vi.fn(async () => reply as unknown as Response));
    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    expect(await screen.findByText("Projections can't be loaded right now. Please try again later.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/42703|does not exist|JSON|Unexpected token/);
  });

  it("shows no players and no issue date when only the team request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/releases")) return response({ success: true, releases: [release] });
      if (url.includes("/players")) {
        return response({ success: true, release, players: [player("player-1", "Half Loaded", "forward", { GOALS: 2 })] });
      }
      return { ok: false, json: async () => ({ success: false, message: "boom" }) } as Response;
    }));
    render(<FantasyProjectionsPage parts={RELEASE_PARTS} />);
    expect(await screen.findByText("Projections can't be loaded right now. Please try again later.")).toBeTruthy();
    expect(screen.queryByText("Half Loaded")).toBeNull();
    expect(screen.getByText("Nothing published yet")).toBeTruthy();
  });
});

describe("Fantasy Projections with the simple mix", () => {
  const values = (goals: number, assists: number | null = 10) => ({
    GAMES_PLAYED: 40, TOTAL_TOI: 40000, GOALS: goals, ASSISTS: assists,
    SHOTS_ON_GOAL: 100, HITS: 50, BLOCKED_SHOTS: 20, PP_POINTS: 5,
  });
  const skater = (nhlPlayerId: number, name: string, goals: number, extra = {}) => ({
    nhlPlayerId, name, position: "C", team: "TST", teamGamesPlayed: 40, teamGamesLeft: 44, fewGames: false,
    lastSeason: values(30), thisSeason: values(20), restOfSeason: values(goals), ...extra,
  });
  const mix = {
    success: true, gamesThrough: "2026-12-25", refreshedAt: "2026-12-26T07:40:00.000Z", stale: false, partlyRefreshed: false, withoutTeam: 0,
    players: [skater(1, "First Skater", 12), skater(2, "New Skater", 8, { lastSeason: null, fewGames: true })],
  };
  const serve = (body: unknown = mix, status = 200) => {
    const fetchMock = vi.fn(async () => ({ ok: status === 200, status, json: async () => body }) as Response);
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  afterEach(() => { cleanup(); window.localStorage.clear(); window.sessionStorage.clear(); vi.unstubAllGlobals(); });

  it("opens on the rest of the season, asks its own route once, and hides what the mix has no data for", async () => {
    const fetchMock = serve();
    render(<FantasyProjectionsPage />);
    const row = (await screen.findByRole("button", { name: "First Skater" })).closest("tr")!;
    expect((screen.getByLabelText("Projection view") as HTMLSelectElement).value).toBe("ros");
    expect(row.textContent).toContain("12.0");
    expect(screen.getByText(/Half last season, half this season so far/).textContent).toContain("injuries, line changes, call-ups");
    expect(screen.getByText("Games through Dec 25, 2026")).toBeTruthy();
    for (const label of ["Roster status", "Player type", "Confidence", "Adjustments"]) expect(screen.queryByLabelText(label)).toBeNull();
    for (const name of ["Rating", "Deployment", "Team Ratings & Ice Time"]) expect(screen.queryByRole("button", { name })).toBeNull();
    for (const name of ["Opening", "Advanced", "Fantasy"]) expect(screen.queryByRole("option", { name })).toBeNull();
    expect(document.body.textContent).not.toMatch(/confidence|Role pending|goalie/i);

    fireEvent.change(screen.getByLabelText("Projection view"), { target: { value: "current" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "First Skater" }).closest("tr")!.textContent).toContain("32.0"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/fantasy-projections/simple");
  });

  it("shows where a number comes from, without another request", async () => {
    const fetchMock = serve();
    render(<FantasyProjectionsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "New Skater" }));
    const dialog = await screen.findByRole("dialog", { name: "Player projection details" });
    expect(dialog.textContent).toContain("only this season counts");
    expect(dialog.textContent).toContain("TST has 44 games left");
    expect(dialog.textContent).toContain("Few games");
    // Past seasons are counts; the projection keeps one decimal.
    expect(dialog.textContent).toMatch(/This season so farGP40TOI667G20A10/);
    expect(dialog.textContent).toMatch(/Rest of seasonGP40\.0TOI667G8\.0A10\.0/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("names a scored stat it has no number for and shows the total as unknown", async () => {
    window.localStorage.setItem(FANTASY_PROJECTION_SCORING_V2_KEY, JSON.stringify({
      version: 2, leagueType: "points", skaterPoints: { GOALS: 2, PENALTY_MINUTES: 0.5 }, goaliePoints: {}, categoryWeights: {},
    }));
    serve();
    render(<FantasyProjectionsPage />);
    const note = await screen.findByText(/Your scoring counts stats/);
    expect(note.textContent).toContain("PIM");
    expect(screen.getByRole("button", { name: "First Skater" }).closest("tr")!.querySelectorAll("td")[2]?.textContent).toBe("—");
  });

  it("covers the default points and category scoring", async () => {
    serve();
    render(<FantasyProjectionsPage />);
    const row = (await screen.findByRole("button", { name: "First Skater" })).closest("tr")!;
    // 12×3 + 10×2 + 5×1 + 100×0.2 + 50×0.2 + 20×0.25
    await waitFor(() => expect(row.querySelectorAll("td")[2]?.textContent).toBe("96.0"));
    fireEvent.click(screen.getByText("Customize fantasy scoring"));
    fireEvent.click(screen.getByRole("button", { name: "Categories" }));
    expect(screen.queryByText(/Your scoring counts stats/)).toBeNull();
    expect(screen.getByRole("button", { name: "First Skater" }).closest("tr")!.querySelectorAll("td")[2]?.textContent).not.toBe("—");
  });

  it("says who isn't listed, at the top and when a search finds nobody", async () => {
    serve();
    render(<FantasyProjectionsPage />);
    await screen.findByRole("button", { name: "First Skater" });
    expect(screen.getByText(/Half last season/).textContent).toContain("Missed games count as zero. Only skaters who have played this season are listed.");
    fireEvent.change(screen.getByPlaceholderText("Player name"), { target: { value: "Injured Star" } });
    expect((await screen.findByText(/No players match these filters/)).textContent).toContain("Only skaters who have played this season are listed.");
  });

  const categories = (categoryWeights: Record<string, number>) => {
    window.localStorage.setItem(FANTASY_PROJECTION_SCORING_V2_KEY, JSON.stringify({
      version: 2, leagueType: "categories", skaterPoints: { PENALTY_MINUTES: 1 }, goaliePoints: {}, categoryWeights,
    }));
    serve();
    render(<FantasyProjectionsPage />);
  };
  const total = () => screen.getByRole("button", { name: "First Skater" }).closest("tr")!.querySelectorAll("td")[2]?.textContent;

  it.each([
    ["shooting % and ice time per game, which the score works out", { GOALS: 1, SHOOTING_PERCENTAGE: 1, TIME_ON_ICE_PER_GAME: 1 }],
    ["empty weights, where the default categories count", {}],
  ])("shows a category score and no note for %s", async (_name, weights) => {
    categories(weights as Record<string, number>);
    await screen.findByRole("button", { name: "First Skater" });
    await waitFor(() => expect(total()).toMatch(/\d/));
    expect(screen.queryByText(/Your scoring counts stats/)).toBeNull();
  });

  it("names only the category it can't work out", async () => {
    categories({ GOALS: 1, SHOOTING_PERCENTAGE: 1, PENALTY_MINUTES: 1, WINS_GOALIE: 1 });
    const note = await screen.findByText(/Your scoring counts stats/);
    expect(note.textContent).toMatch(/don't cover: PIM\./);
    expect(total()).toBe("—");
  });

  it("never calls the full season Opening, whatever the switches say", async () => {
    serve();
    render(<FantasyProjectionsPage parts={{ ...SIMPLE_MIX_PARTS, openingView: true, firstView: "opening" }} />);
    await screen.findByRole("button", { name: "First Skater" });
    expect((screen.getByLabelText("Projection view") as HTMLSelectElement).value).toBe("ros");
    expect(screen.queryByRole("option", { name: "Opening" })).toBeNull();
  });

  it("says when only some stats were refreshed", async () => {
    serve({ ...mix, partlyRefreshed: true });
    render(<FantasyProjectionsPage />);
    expect(await screen.findByText("Some of these stats are from an earlier day.")).toBeTruthy();
  });

  it.each([
    ["a phone", true, ["Player", "FP", "Team", "Pos", "GP"], ["96.0", "TST", "C"]],
    ["a computer", false, ["Player", "Team", "Pos", "Fantasy total", "GP"], ["TST", "C", "96.0"]],
  ])("orders the columns for %s", async (_name, matches, heads, cells) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 767px)" && matches, addEventListener: () => undefined, removeEventListener: () => undefined,
    }));
    serve();
    render(<FantasyProjectionsPage />);
    const button = await screen.findByRole("button", { name: "First Skater" });
    expect(Array.from(document.querySelectorAll("thead th")).slice(0, 5).map((head) => head.textContent)).toEqual(heads);
    await waitFor(() => expect(Array.from(button.closest("tr")!.querySelectorAll("td")).slice(0, 3).map((cell) => cell.textContent)).toEqual(cells));
    expect(button.closest("tr")!.querySelectorAll("td")).toHaveLength(11);
    // Read out in full on both, and still the sort button.
    fireEvent.click(screen.getByRole("button", { name: matches ? "FP, fantasy total" : "Fantasy total" }));
    await waitFor(() => expect(document.querySelector("tbody th button")!.textContent).toBe("New Skater"));
  });

  it("brings a hidden part back with one switch, empty instead of zero", async () => {
    serve();
    render(<FantasyProjectionsPage parts={{ ...SIMPLE_MIX_PARTS, rating: true, deployment: true }} />);
    const row = (await screen.findByRole("button", { name: "First Skater" })).closest("tr")!;
    expect(screen.getByRole("button", { name: "Rating" })).toBeTruthy();
    expect([3, 4].map((index) => row.querySelectorAll("td")[index]?.textContent)).toEqual(["—", "—"]);
  });

  it("says when the stats are old, and stays plain when there is nothing or the read fails", async () => {
    serve({ ...mix, stale: true });
    render(<FantasyProjectionsPage />);
    expect(await screen.findByText(/more than three days old/)).toBeTruthy();
    cleanup();
    serve({ success: false, message: "x" }, 404);
    render(<FantasyProjectionsPage />);
    expect(await screen.findByText("No projections are published for this view yet.")).toBeTruthy();
    cleanup();
    serve({ success: false, message: "column 42703" }, 500);
    render(<FantasyProjectionsPage />);
    expect(await screen.findByText("Projections can't be loaded right now. Please try again later.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("42703");
    expect(screen.getByText("Not available right now")).toBeTruthy();
    expect(screen.queryByText("Nothing published yet")).toBeNull();
  });
});
