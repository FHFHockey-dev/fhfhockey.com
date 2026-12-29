import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { router, fetchMock, boxscoreMock, landingMock } = vi.hoisted(() => ({
  router: { query: { gameId: "2026020001" } },
  fetchMock: vi.fn(),
  boxscoreMock: vi.fn(),
  landingMock: vi.fn(),
}));

vi.mock("next/router", () => ({ useRouter: () => router }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("next/image", () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));
vi.mock("components/PoissonDistributionChart", () => ({ default: () => null }));
vi.mock("components/GamePreview/GamePreview", () => ({
  default: ({ gameId, gameContext }: { gameId: string; gameContext: { homeTeam: { abbrev: string } } }) => (
    <div data-testid="game-preview">{gameId}: {gameContext.homeTeam.abbrev}</div>
  ),
}));

import GamePage from "pages/game/[gameId]";

function response(payload: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 503,
    json: vi.fn().mockResolvedValue(payload),
  } as unknown as Response;
}

function boxscore(homeName = "Rangers", homeAbbrev = "NYR") {
  return {
    id: Number(router.query.gameId),
    season: 20262027,
    gameDate: "2026-10-15",
    homeTeam: { abbrev: homeAbbrev, commonName: { default: homeName }, logo: "/home.svg", score: 2, sog: 20 },
    awayTeam: { abbrev: "BOS", commonName: { default: "Bruins" }, logo: "/away.svg", score: 1, sog: 18 },
  };
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Response>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("game page request states", () => {
  beforeEach(() => {
    router.query.gameId = "2026020001";
    boxscoreMock.mockReset().mockResolvedValue(response(boxscore()));
    landingMock.mockReset().mockResolvedValue(response({ gameState: "FUT" }));
    fetchMock.mockReset().mockImplementation((url: string) => {
      if (url.endsWith("/boxscore")) return boxscoreMock(url);
      if (url.endsWith("/landing")) return landingMock(url);
      if (url.startsWith("https://api.nhle.com/stats/rest/en/team/")) {
        return Promise.resolve(response({ data: [{}] }));
      }
      throw new Error(`Unexpected fixture request: ${url}`);
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Real network requests are forbidden")));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(["FUT", "PRE", "OFF", "OVER", "FINAL"])(
    "replaces settled loading with a retryable boxscore error for %s games",
    async (gameState) => {
      boxscoreMock.mockRejectedValue(new Error("Boxscore unavailable"));
      landingMock.mockResolvedValue(response({ gameState }));

      render(<GamePage />);

      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.queryByText("Loading game details...")).toBeNull();
      expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
      expect(boxscoreMock).toHaveBeenCalledTimes(1);
      expect(landingMock).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves the available boxscore when the landing request fails", async () => {
    landingMock.mockRejectedValue(new Error("Landing unavailable"));

    render(<GamePage />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Rangers")).toBeTruthy();
    expect(screen.queryByText("Loading game details...")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("ends loading and offers recovery when both requests fail", async () => {
    boxscoreMock.mockRejectedValue(new Error("Boxscore unavailable"));
    landingMock.mockRejectedValue(new Error("Landing unavailable"));

    render(<GamePage />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Loading game details...")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not claim to be retrying while the initial landing request is pending", async () => {
    const landing = deferredResponse();
    boxscoreMock.mockRejectedValue(new Error("Boxscore unavailable"));
    landingMock.mockReturnValue(landing.promise);

    render(<GamePage />);
    await screen.findByRole("alert");

    expect(screen.getByText("Loading game details...")).toBeTruthy();
    const retryButton = screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement;
    expect(retryButton.disabled).toBe(true);
    fireEvent.click(retryButton);
    expect(boxscoreMock).toHaveBeenCalledTimes(1);
    expect(landingMock).toHaveBeenCalledTimes(1);

    await act(async () => landing.resolve(response({ gameState: "FUT" })));

    expect(screen.queryByText("Loading game details...")).toBeNull();
    expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([null, {}])("shows unavailable data instead of loading for an empty successful response: %j", async (payload) => {
    boxscoreMock.mockResolvedValue(response(payload));
    landingMock.mockResolvedValue(response(payload));

    render(<GamePage />);

    await waitFor(() => expect(screen.queryByText("Loading game details...")).toBeNull());
    expect(screen.getByText("Game details are not available.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("treats non-success HTTP responses as failures even if they contain game data", async () => {
    boxscoreMock.mockResolvedValue(response(boxscore(), false));
    landingMock.mockResolvedValue(response({ gameState: "FINAL" }, false));

    render(<GamePage />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Rangers")).toBeNull();
    expect(screen.queryByText("Loading game details...")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects another game's boxscore before showing it or asking for team stats", async () => {
    boxscoreMock.mockResolvedValue(response({ ...boxscore("Other team", "TOR"), id: 2026020002 }));
    render(<GamePage />);
    await waitFor(() => expect(screen.queryByText("Loading game details...")).toBeNull());

    expect(screen.queryByText("Other team")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("rejects another game's landing answer while keeping the right boxscore", async () => {
    landingMock.mockResolvedValue(response({ id: "2026020002", gameState: "FINAL" }));
    render(<GamePage />);
    await screen.findByText("Rangers");

    expect(screen.queryByText("Three Stars of the Game")).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it.each(["boxscore", "landing"])("keeps valid data when a retry returns another game's %s", async (source) => {
    if (source === "boxscore") landingMock.mockRejectedValueOnce(new Error("Landing unavailable"));
    else boxscoreMock.mockRejectedValueOnce(new Error("Boxscore unavailable"));
    render(<GamePage />);
    await screen.findByRole("alert");

    if (source === "boxscore") {
      boxscoreMock.mockResolvedValueOnce(response({ ...boxscore("Other team", "TOR"), id: "2026020002" }));
    } else {
      landingMock.mockResolvedValueOnce(response({ id: 2026020002, gameState: "FINAL" }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Loading game details...")).toBeNull());

    expect(screen.getByTestId("game-preview").textContent).toBe("2026020001: NYR");
    expect(screen.getByText("Rangers")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(8); // Two pairs of requests, team stats only for the good boxscore.
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it.each([[router.query.gameId, 2026020001], [undefined, undefined]])(
    "accepts matching or absent IDs (boxscore %s, landing %s)", async (boxId, landingId) => {
      boxscoreMock.mockResolvedValue(response({ ...boxscore(), id: boxId }));
      landingMock.mockResolvedValue(response({ id: landingId, gameState: "PRE" }));
      render(<GamePage />);
      expect(await screen.findByTestId("game-preview")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("allows one pending retry and clears its failure after successful recovery", async () => {
    boxscoreMock.mockRejectedValueOnce(new Error("Boxscore unavailable"));

    render(<GamePage />);
    await screen.findByRole("alert");

    const retry = deferredResponse();
    boxscoreMock.mockReturnValueOnce(retry.promise);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Loading game details...")).toBeTruthy();
    const retryButton = screen.getByRole("button", { name: "Retrying..." }) as HTMLButtonElement;
    expect(retryButton.disabled).toBe(true);
    fireEvent.click(retryButton);
    expect(boxscoreMock).toHaveBeenCalledTimes(2);
    expect(landingMock).toHaveBeenCalledTimes(2);

    await act(async () => retry.resolve(response(boxscore())));

    expect(screen.getByTestId("game-preview").textContent).toBe("2026020001: NYR");
    expect(screen.queryByText("Loading game details...")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  it("keeps the last valid boxscore through pending, failed, and empty retries", async () => {
    landingMock.mockRejectedValueOnce(new Error("Landing unavailable"));

    render(<GamePage />);
    await screen.findByRole("alert");
    expect(screen.getByText("Rangers")).toBeTruthy();

    const retry = deferredResponse();
    boxscoreMock.mockReturnValueOnce(retry.promise);
    landingMock.mockRejectedValueOnce(new Error("Landing still unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("Rangers")).toBeTruthy();

    await act(async () => retry.reject(new Error("Boxscore unavailable")));
    expect(screen.getByText("Rangers")).toBeTruthy();
    expect(screen.queryByText("Loading game details...")).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();

    boxscoreMock.mockResolvedValueOnce(response(null));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Loading game details...")).toBeNull());

    expect(screen.getByText("Rangers")).toBeTruthy();
    expect(screen.getByText("Some game details are not available. Showing available details.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("game-preview").textContent).toBe("2026020001: NYR");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it.each(["failure", "empty"])("retains the last valid landing data after a retry returns %s", async (outcome) => {
    boxscoreMock.mockRejectedValueOnce(new Error("Boxscore unavailable"));
    render(<GamePage />);
    await screen.findByRole("alert");

    if (outcome === "failure") {
      landingMock.mockRejectedValueOnce(new Error("Landing unavailable"));
    } else {
      landingMock.mockResolvedValueOnce(response(null));
    }
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.queryByText("Loading game details...")).toBeNull());
    expect(screen.getByTestId("game-preview").textContent).toBe("2026020001: NYR");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("alert") !== null).toBe(outcome === "failure");
  });

  const started = (gameState: string) => ({
    ...boxscore(), gameState,
    homeTeam: { ...boxscore().homeTeam, score: 3 },
    awayTeam: { ...boxscore().awayTeam, score: 0 },
  });

  it.each(["FUT", "PRE"].flatMap((state) => ["LIVE", "CRIT", "FINAL", "OFF"].map((phase) => [state, phase])))(
    "drops a retained %s preview when the retry boxscore says %s", async (gameState, phase) => {
      boxscoreMock.mockRejectedValueOnce(new Error("Boxscore unavailable"));
      landingMock.mockResolvedValueOnce(response({ gameState, summary: { gameStatus: { detailedState: "Scheduled" } } }));
      render(<GamePage />);
      await screen.findByRole("alert");

      boxscoreMock.mockResolvedValueOnce(response(started(phase)));
      landingMock.mockRejectedValueOnce(new Error("Landing unavailable"));
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByText("3");

      expect(screen.getByText("0")).toBeTruthy();
      expect(screen.queryByTestId("game-preview")).toBeNull();
      expect(screen.queryAllByText("Scheduled")).toHaveLength(0);
      expect(screen.getAllByText(["LIVE", "CRIT"].includes(phase) ? "In Progress" : "Final").length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    },
  );

  it("uses the phase even when the future landing arrives last, then clears Retry on agreement", async () => {
    const landing = deferredResponse();
    boxscoreMock.mockResolvedValue(response(started("LIVE")));
    landingMock.mockReturnValueOnce(landing.promise);
    render(<GamePage />);
    await screen.findByText("3");
    await act(async () => landing.resolve(response({ gameState: "FUT" })));

    expect(screen.queryAllByText("Scheduled")).toHaveLength(0);
    expect(screen.queryByTestId("game-preview")).toBeNull();
    expect(screen.getByRole("region", { name: "Team comparison" })).toBeTruthy();

    landingMock.mockResolvedValueOnce(response({ gameState: "LIVE" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Loading game details...")).toBeNull());
    expect(screen.getByRole("region", { name: "Team comparison" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it.each([
    ["boxscore", "PPD", "Postponed"], ["landing", "PPD", "Postponed"],
    ["boxscore", "SUSP", "Suspended"], ["landing", "SUSP", "Suspended"],
  ])("honors the %s note %s even if the other answer suggests play", async (source, gameScheduleState, label) => {
    const note = { gameScheduleState };
    boxscoreMock.mockResolvedValue(response({ ...started("LIVE"), ...(source === "boxscore" && note) }));
    landingMock.mockResolvedValue(response({ gameState: "PRE", ...(source === "landing" && note) }));
    render(<GamePage />);
    await screen.findByText("3");
    expect(screen.queryByRole("region", { name: "Team comparison" })).toBeNull();
    expect(screen.queryAllByText(/in progress/i)).toHaveLength(0);
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("keeps a real pregame preview when only the boxscore refresh succeeds", async () => {
    boxscoreMock.mockRejectedValueOnce(new Error("Boxscore unavailable"));
    render(<GamePage />);
    await screen.findByRole("alert");
    boxscoreMock.mockResolvedValueOnce(response({ ...boxscore(), gameState: "PRE" }));
    landingMock.mockRejectedValueOnce(new Error("Landing unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("game-preview")).toBeTruthy();
    expect(screen.getAllByText("Scheduled").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("clears the prior game's data while a different game is pending", async () => {
    const { rerender } = render(<GamePage />);
    await screen.findByTestId("game-preview");

    const nextBoxscore = deferredResponse();
    const nextLanding = deferredResponse();
    boxscoreMock.mockReturnValueOnce(nextBoxscore.promise);
    landingMock.mockReturnValueOnce(nextLanding.promise);
    router.query.gameId = "2026020002";
    rerender(<GamePage />);

    expect(screen.queryByText("Rangers")).toBeNull();
    expect(screen.queryByTestId("game-preview")).toBeNull();
    expect(screen.getByText("Loading game details...")).toBeTruthy();

    await act(async () => {
      nextBoxscore.resolve(response(boxscore("Maple Leafs", "TOR")));
      nextLanding.resolve(response({ gameState: "FUT" }));
    });
    expect(screen.getByTestId("game-preview").textContent).toBe("2026020002: TOR");
  });

  it.each(["success", "failure"])("ignores a previous game's late %s after switching IDs", async (outcome) => {
    const oldBoxscore = deferredResponse();
    const oldLanding = deferredResponse();
    const previousBoxscore = boxscore("Old Rangers");
    boxscoreMock.mockReturnValueOnce(oldBoxscore.promise);
    landingMock.mockReturnValueOnce(oldLanding.promise);
    const { rerender } = render(<GamePage />);

    router.query.gameId = "2026020002";
    boxscoreMock.mockResolvedValueOnce(response(boxscore("Maple Leafs", "TOR")));
    rerender(<GamePage />);
    await screen.findByTestId("game-preview");
    const requestCount = fetchMock.mock.calls.length;

    await act(async () => {
      if (outcome === "success") {
        oldBoxscore.resolve(response(previousBoxscore));
        oldLanding.resolve(response({ gameState: "FINAL" }));
      } else {
        oldBoxscore.reject(new Error("Old boxscore failure"));
        oldLanding.reject(new Error("Old landing failure"));
      }
    });

    expect(screen.getByTestId("game-preview").textContent).toBe("2026020002: TOR");
    expect(screen.queryByText("Old Rangers")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(requestCount);
  });
});
