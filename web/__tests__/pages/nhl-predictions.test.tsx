import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PublicGamePredictionsPayload } from "lib/game-predictions/publicPredictions";
import NhlPredictionsPage from "../../pages/nhl-predictions";

const populatedPayload: PublicGamePredictionsPayload = {
  generatedAt: "2026-04-27T12:00:00.000Z",
  count: 1,
  predictions: [
    {
      gameId: 1,
      snapshotDate: "2026-04-28",
      startTime: "19:00:00",
      homeTeam: { id: 10, abbreviation: "BOS", name: "Boston Bruins" },
      awayTeam: { id: 20, abbreviation: "MTL", name: "Montreal Canadiens" },
      homeWinProbability: 0.61,
      awayWinProbability: 0.39,
      predictedWinnerTeamId: 10,
      confidenceLabel: "medium",
      computedAt: "2026-04-27T10:00:00.000Z",
      modelName: "nhl_game_baseline_logistic",
      modelVersion: "v1",
      featureSetVersion: "game_features_v1",
      freshness: {
        hasStaleSource: false,
        warnings: [],
        staleSources: [],
      },
      market: null,
      factors: [
        {
          featureKey: "homeMinusAwayOffRating",
          label: "Offense rating edge",
          value: 0.4,
          contribution: 0.12,
          direction: "home",
        },
      ],
      matchup: {
        homeOffRating: 0.7,
        awayOffRating: 0.2,
        homeDefRating: 0.3,
        awayDefRating: 0.4,
        homeGoalieRating: 0.1,
        awayGoalieRating: 0.5,
        homeSpecialRating: 0.2,
        awaySpecialRating: 0.1,
        homeRestDays: 2,
        awayRestDays: 1,
        homeGoalieGsaaPer60: 0.14,
        awayGoalieGsaaPer60: -0.04,
        homeGoalieConfirmed: true,
        awayGoalieConfirmed: false,
        homeGoalieSource: "lines_ccc",
        awayGoalieSource: "recent_usage",
        homeGoalieName: "Home Starter",
        awayGoalieName: null,
      homeGoalieId: 35,
      awayGoalieId: 40,
      homeProjectedGoals: null,
      awayProjectedGoals: null,
      homeProjectedShots: null,
      awayProjectedShots: null,
      optionalPlayerImpactAvailable: false,
      },
    },
  ],
  performance: {
    modelName: "nhl_game_baseline_logistic",
    modelVersion: "v1",
    featureSetVersion: "game_features_v1",
    evaluatedGames: 100,
    evaluationStartDate: "2025-10-01",
    evaluationEndDate: "2026-04-20",
    accuracy: 0.58,
    logLoss: 0.67,
    brierScore: 0.23,
    calibrationSummary: "1 populated calibration bins",
    computedAt: "2026-04-27T09:00:00.000Z",
  },
};

describe("NhlPredictionsPage", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/v1/game-predictions/espn-odds")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                generatedAt: "2026-04-27T12:00:00.000Z",
                count: 1,
                odds: [
                  {
                    gameId: "espn-1",
                    requestedDate: "2026-04-28",
                    localDate: "2026-04-28",
                    name: "Montreal Canadiens at Boston Bruins",
                    date: "2026-04-28T23:00Z",
                    status: "Scheduled",
                    homeTeam: "BOS",
                    awayTeam: "MTL",
                    provider: "DraftKings",
                    moneyline: { home: "-130", away: "+110" },
                    spread: {
                      home: { line: "-1.5", odds: "+180" },
                      away: { line: "+1.5", odds: "-220" },
                    },
                    total: {
                      over: { line: "o5.5", odds: "-105" },
                      under: { line: "u5.5", odds: "-115" },
                    },
                  },
                ],
              }),
          });
        }

        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              generatedAt: "2026-04-27T12:00:00.000Z",
              modelName: "nhl_game_baseline_logistic",
              modelVersion: "v1",
              featureSetVersion: "game_features_v1",
              summary: {
                evaluatedGames: 0,
                correctGames: 0,
                wrongGames: 0,
                accuracy: null,
                rolling10Accuracy: null,
                rolling25Accuracy: null,
                rolling50Accuracy: null,
                brierScore: null,
                logLoss: null,
              },
              daily: [],
              candles: [],
            }),
        });
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders probability cards, stored factors, performance metrics, and market status", () => {
    render(<NhlPredictionsPage initialPayload={populatedPayload} />);

    expect(
      screen.getByRole("heading", { name: "NHL Game Predictions" }),
    ).toBeTruthy();
    expect(screen.getByText("MTL at BOS")).toBeTruthy();
    expect(screen.getByText("Model winner: BOS")).toBeTruthy();
    expect(screen.getByText("Offense rating edge")).toBeTruthy();
    expect(screen.getByText(/Confirmed via CCC: Home Starter/)).toBeTruthy();
    expect(screen.getByText(/Inferred from recent usage: #40/)).toBeTruthy();
    expect(screen.getByText("Evaluated games")).toBeTruthy();
    expect(screen.getByText("Accountability Index")).toBeTruthy();
    expect(screen.getByText("100")).toBeTruthy();
    expect(screen.getByText("Stored market snapshot unavailable")).toBeTruthy();
  });

  it("renders persisted market snapshots from the public payload", () => {
    render(
      <NhlPredictionsPage
        initialPayload={{
          ...populatedPayload,
          predictions: [
            {
              ...populatedPayload.predictions[0],
              market: {
                source: "feature_snapshot",
                sourceName: "historical_market_odds_import",
                provider: "BetMGM",
                capturedAt: "2026-04-27T14:00:00.000Z",
                sourceUrl: "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard",
                homeMoneyline: -145,
                awayMoneyline: 125,
                homeNoVigProbability: 0.573529,
                awayNoVigProbability: 0.426471,
                overround: 0.036281,
                homeSpreadLine: -1.5,
                homeSpreadOdds: 170,
                awaySpreadLine: 1.5,
                awaySpreadOdds: -205,
                totalLine: 5.5,
                overOdds: -110,
                underOdds: -110,
              },
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Snapshot / BetMGM")).toBeTruthy();
    expect(screen.getByText("-145")).toBeTruthy();
    expect(screen.getByText("+125")).toBeTruthy();
    expect(screen.queryByText("ESPN / DraftKings")).toBeNull();
  });

  it("renders stale-data warnings from the API payload", () => {
    render(
      <NhlPredictionsPage
        initialPayload={{
          ...populatedPayload,
          predictions: [
            {
              ...populatedPayload.predictions[0],
              freshness: {
                ...populatedPayload.predictions[0].freshness,
                hasStaleSource: true,
              },
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Stale source flagged")).toBeTruthy();
  });

  it("renders a loading state while fetching predictions", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    render(<NhlPredictionsPage />);

    expect(screen.getByText("Loading predictions...")).toBeTruthy();
  });

  it("renders an empty prediction state", () => {
    render(
      <NhlPredictionsPage
        initialPayload={{
          generatedAt: "2026-04-27T12:00:00.000Z",
          count: 0,
          predictions: [],
          performance: null,
        }}
      />,
    );

    expect(
      screen.getByText("No model-ready game predictions are available yet."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Completed-game evaluation metrics are not available yet.",
      ),
    ).toBeTruthy();
  });
});

describe("NhlPredictionsPage accountability ties (decision 43)", () => {
  const candle = (gameId: number, homeProbability: number, predictedWinnerTeamId: number | null, predictedWinnerCorrect: boolean | null) => ({
    gameId, snapshotDate: "2026-04-20", startTime: "2026-04-20T23:00:00Z",
    homeTeamId: 10, awayTeamId: 20, homeTeamAbbreviation: "BOS", awayTeamAbbreviation: "MTL",
    openHomeWinProbability: homeProbability, lowHomeWinProbability: homeProbability,
    highHomeWinProbability: homeProbability, finalHomeWinProbability: homeProbability,
    actualHomeWinProbability: 1, probabilitySpread: 0, predictionCount: 1,
    finalPredictionId: `p-${gameId}`, finalPredictionCutoffAt: `2026-04-20T22:0${gameId}:00Z`,
    predictedWinnerTeamId, actualWinnerTeamId: 10, predictedWinnerCorrect, homeScore: 3, awayScore: 1,
  });

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/api/v1/game-predictions/accountability")
        ? {
            success: true, generatedAt: "2026-04-27T12:00:00.000Z",
            modelName: "m", modelVersion: "v1", featureSetVersion: "f",
            summary: {
              evaluatedGames: 2, correctGames: 1, wrongGames: 0, tieGames: 1, accuracy: 1,
              rolling10Accuracy: 1, rolling25Accuracy: 1, rolling50Accuracy: 1,
              brierScore: 0.2, logLoss: 0.6,
            },
            daily: [],
            candles: [candle(1, 0.6, 10, true), candle(2, 0.5, null, null)],
          }
        : { success: true, generatedAt: "2026-04-27T12:00:00.000Z", count: 0, odds: [] };
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows a tie candle as even, not wrong, and counts ties apart", async () => {
    render(<NhlPredictionsPage initialPayload={populatedPayload} />);
    expect(await screen.findByText("Unverified: Even (no pick)")).toBeTruthy();
    expect(screen.queryByText("Unverified: Wrong")).toBeNull();
    expect(screen.getByText(/1 correct \/ 0 wrong \/ 1 even \(no pick\)/)).toBeTruthy();
  });
});

describe("NhlPredictionsPage accuracy labels", () => {
  // The API gives backtest rows a null finalPredictionId; rows from the stored history carry their prediction's id.
  const candle = (gameId: number, correct: boolean | null, finalPredictionId: string | null) => ({
    gameId, snapshotDate: "2026-04-20", startTime: null,
    homeTeamId: 10, awayTeamId: 20, homeTeamAbbreviation: "BOS", awayTeamAbbreviation: "MTL",
    openHomeWinProbability: 0.6, lowHomeWinProbability: 0.6, highHomeWinProbability: 0.6,
    finalHomeWinProbability: 0.6, actualHomeWinProbability: 1, probabilitySpread: 0, predictionCount: 1,
    finalPredictionId, finalPredictionCutoffAt: `2026-04-20T22:0${gameId}:00Z`,
    predictedWinnerTeamId: correct == null ? null : 10, actualWinnerTeamId: 10,
    predictedWinnerCorrect: correct, homeScore: 3, awayScore: 1,
  });
  const backtest = [candle(1, true, null), candle(2, false, null), candle(3, null, null)];
  const stored = [candle(1, true, "p-1"), candle(2, false, "p-2"), candle(3, null, "p-3")];
  const base = "/api/v1/game-predictions/accountability?limit=1000";
  let requests: string[];

  const open = (search: string, answers: Array<Array<ReturnType<typeof candle>>>) => {
    window.history.replaceState(null, "", `/nhl-predictions${search}`);
    requests = [];
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/api/v1/game-predictions/accountability")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, count: 0, odds: [] }) });
      }
      const candles = answers[requests.length] ?? [];
      requests.push(url);
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          success: true, generatedAt: "2026-04-27T12:00:00.000Z",
          modelName: "m", modelVersion: "v1", featureSetVersion: "f",
          summary: {
            evaluatedGames: 3, correctGames: 1, wrongGames: 1, tieGames: 1, accuracy: 0.5,
            rolling10Accuracy: 0.5, rolling25Accuracy: 0.5, rolling50Accuracy: 0.5,
            brierScore: 0.2, logLoss: 0.6,
          },
          daily: [], candles,
        }),
      });
    }));
    render(<NhlPredictionsPage initialPayload={populatedPayload} />);
    return screen.findByText(/1 correct \/ 1 wrong \/ 1 even \(no pick\)/);
  };
  const panel = () => screen.getByRole("heading", { name: "Accountability Index" }).closest("section")!;

  const expectLabel = (summary: string, row: string, absent: RegExp) => {
    const text = panel().textContent!;
    expect(text).toContain(`${summary}: 1 correct / 1 wrong / 1 even (no pick)`);
    expect(within(panel()).getByRole("heading", { name: "Recent games" }).parentElement!.textContent).toBe(`Recent games${summary}`);
    for (const result of ["Correct", "Wrong", "Even (no pick)"]) {
      expect(within(panel()).getByText(`${row}: ${result}`)).toBeTruthy();
      expect(within(panel()).queryByText(result)).toBeNull();
    }
    expect(text).not.toMatch(absent);
  };
  const expectBacktest = () => expectLabel("Historical simulated results", "Simulated", /unverified/i);
  const expectUnverified = () => expectLabel("Source unverified", "Unverified", /Historical simulated results|Simulated:/);

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("calls a known backtest historical simulated results, in the summary and in every row", async () => {
    await open("", [backtest]);
    expectBacktest();
    expect(requests).toEqual([`${base}&latestBacktest=true`]);
  });

  it("calls a named backtest run historical simulated results even when the address asks for live", async () => {
    await open("?accountability=live&backtestRunId=run-1", [backtest]);
    expectBacktest();
    expect(requests).toEqual([`${base}&latestBacktest=true&backtestRunId=run-1`]);
  });

  it("calls stored history source unverified, also when the address asks for live", async () => {
    await open("?accountability=live", [stored]);
    expectUnverified();
    expect(requests).toEqual([base]);
  });

  it("calls stored history source unverified when it stands in for an empty backtest", async () => {
    await open("", [[], stored]);
    expectUnverified();
    expect(requests).toEqual([`${base}&latestBacktest=true`, base]);
  });

  it("judges by the answer, not the request: rows with stored ids are never called simulated", async () => {
    await open("", [[...backtest.slice(0, 2), stored[2]]]);
    expectUnverified();
  });

  it("gives an empty panel no label, because it has no figures", async () => {
    await open("?backtestRunId=run-1", [[]]);
    expect(panel().textContent).not.toMatch(/simulat|unverified/i);
    cleanup();
    render(<NhlPredictionsPage initialPayload={{ ...populatedPayload, performance: null }} />);
    expect(screen.getByRole("heading", { name: "Model Performance" }).closest("section")!.textContent)
      .toBe("Model PerformanceCompleted-game evaluation metrics are not available yet.");
  });

  it("calls Model Performance source unverified, neither live nor simulated", () => {
    render(<NhlPredictionsPage initialPayload={populatedPayload} />);
    const performance = screen.getByRole("heading", { name: "Model Performance" }).closest("section")!;
    expect(performance.textContent).toContain(
      "Source unverified: these figures are neither confirmed live accuracy nor confirmed simulation.",
    );
  });
});
