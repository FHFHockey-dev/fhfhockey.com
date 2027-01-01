import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RateStatPercentiles from "./RateStatPercentiles";

const mockFetchPercentileCohortForPlayer = vi.hoisted(() => vi.fn());
const mockUseCurrentSeason = vi.hoisted(() => vi.fn());
const mockFetchSkaterPositionGroups = vi.hoisted(() => vi.fn());

vi.mock("utils/fetchWigoRatingStats", () => ({
  fetchSkaterPositionGroups: mockFetchSkaterPositionGroups
}));

vi.mock("hooks/useCurrentSeason", () => ({
  default: mockUseCurrentSeason,
  useSeasonPendingMessage: () => "Loading season info..."
}));

vi.mock("utils/fetchWigoPercentiles", () => ({
  fetchPercentileCohortForPlayer: mockFetchPercentileCohortForPlayer
}));

vi.mock("react-chartjs-2", () => ({
  Bar: ({ data }: { data: unknown }) => (
    <div data-testid="percentile-chart" data-chart={JSON.stringify(data)} />
  )
}));

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false
      }
    }
  });

  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
  });
}

describe("RateStatPercentiles", () => {
  afterEach(cleanup);
  beforeEach(() => {
    mockFetchPercentileCohortForPlayer.mockReset();
    mockUseCurrentSeason.mockReset();
    mockUseCurrentSeason.mockReturnValue({
      seasonId: 20262027,
      numberOfGames: 84,
      lastSeasonId: 20252026,
      lastNumberOfGames: 82
    });
  });

  it("shows the reason and only ranks finite values for each metric in the current season", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        {player_id:1,gp:72,toi:1800,goals_per_60:null,shots_per_60:0,cf_pct:0.5},
        {player_id:2,gp:72,toi:1900,goals_per_60:null,shots_per_60:3,cf_pct:null},
        {player_id:3,gp:75,toi:2100,goals_per_60:null,shots_per_60:null,cf_pct:0.6},
        {player_id:4,gp:77,toi:2100,goals_per_60:null,shots_per_60:"9",cf_pct:0.4}
      ],
      requestedSeasonId:20252026,appliedSeasonId:20252026,fallbackReason:null,canonicalPlayerGp:72,
      qualificationReason:"1 player excluded because duplicate season rows conflict. 1 rate metric is unavailable for all players in this cohort."
    });
    renderWithClient(<RateStatPercentiles playerId={1} seasonId={20252026} minGp={10} onMinGpChange={vi.fn()} desktop />);
    await screen.findByText("Rate stat percentiles");
    const tile=(label:string)=>screen.getAllByText(label).map(el=>el.closest("div")!).find(div=>div.querySelector("meter"))!;
    expect(tile("G/60").querySelector("strong")?.textContent).toBe("—");
    expect(tile("SOG/60").querySelector("small")?.textContent).toContain("/2");
    expect(tile("CF%").querySelector("small")?.textContent).toContain("/3");
    expect(screen.getByTitle(/duplicate season rows conflict/)).toBeTruthy();
    expect(screen.queryByText(/values and cohort, not/)).toBeNull();
  });

  describe("minimum-GP slider range without games played", () => {
    async function renderZeroGpCohort(seasonId: number) {
      mockFetchPercentileCohortForPlayer.mockResolvedValue({
        stats: [{ player_id: 1, gp: 0, toi: 0, goals_per_60: null }],
        requestedSeasonId: seasonId,
        appliedSeasonId: seasonId,
        canonicalPlayerGp: 0,
        fallbackReason: null
      });
      const { container } = renderWithClient(
        <RateStatPercentiles
          playerId={1}
          seasonId={seasonId}
          minGp={0}
          onMinGpChange={vi.fn()}
        />
      );
      await waitFor(() =>
        expect(screen.getByText("Rate stat percentiles")).toBeTruthy()
      );
      return container.querySelector("#gpSlider")?.getAttribute("max");
    }

    it("uses the 84-game length of the 2026-27 season", async () => {
      expect(await renderZeroGpCohort(20262027)).toBe("84");
    });

    it("keeps 82 for an 82-game season", async () => {
      expect(await renderZeroGpCohort(20252026)).toBe("82");
    });

    it("does not assume 82 games when the season length is unknown", async () => {
      mockUseCurrentSeason.mockReturnValue(undefined);
      expect(await renderZeroGpCohort(20252026)).toBe("1");
    });
  });

  it("keeps a low-gp scoring forward in the percentile cohort and warns about the threshold", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        {
          player_id: 91,
          gp: 7,
          toi: 140,
          goals_per_60: 2.4,
          total_assists_per_60: 1.6,
          total_points_per_60: 4,
          shots_per_60: 8,
          iscfs_per_60: 12,
          i_hdcf_per_60: 5,
          ixg_per_60: 1.2,
          icf_per_60: 18,
          scf_per_60: 30,
          oi_hdcf_per_60: 14,
          cf_pct: 0.57,
          sf_pct: 0.56,
          gf_pct: 0.61,
          scf_pct: 0.58,
          hdcf_pct: 0.6
        },
        {
          player_id: 55,
          gp: 22,
          toi: 330,
          goals_per_60: 1.2,
          total_assists_per_60: 1.1,
          total_points_per_60: 2.3,
          shots_per_60: 6,
          iscfs_per_60: 9,
          i_hdcf_per_60: 3,
          ixg_per_60: 0.7,
          icf_per_60: 14,
          scf_per_60: 24,
          oi_hdcf_per_60: 10,
          cf_pct: 0.52,
          sf_pct: 0.51,
          gf_pct: 0.53,
          scf_pct: 0.5,
          hdcf_pct: 0.49
        },
        {
          player_id: 27,
          gp: 25,
          toi: 300,
          goals_per_60: 0.8,
          total_assists_per_60: 0.9,
          total_points_per_60: 1.7,
          shots_per_60: 4,
          iscfs_per_60: 7,
          i_hdcf_per_60: 2,
          ixg_per_60: 0.5,
          icf_per_60: 11,
          scf_per_60: 19,
          oi_hdcf_per_60: 8,
          cf_pct: 0.49,
          sf_pct: 0.48,
          gf_pct: 0.47,
          scf_pct: 0.46,
          hdcf_pct: 0.45
        }
      ],
      requestedSeasonId: 20242025,
      appliedSeasonId: 20242025,
      fallbackReason: null,
      canonicalPlayerGp: 7
    });

    renderWithClient(
      <RateStatPercentiles
        playerId={91}
        seasonId={20242025}
        minGp={10}
        onMinGpChange={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          "Selected Player GP (7) below threshold (10). Comparing against 10+ GP players."
        )
      ).toBeTruthy();
    });

    const chartPayload = JSON.parse(
      screen.getByTestId("percentile-chart").getAttribute("data-chart") ?? "{}"
    );

    expect(chartPayload.labels[0]).toBe("TOI/GP");
    expect(chartPayload.datasets[0].data[0]).toBeGreaterThan(50);
    expect(chartPayload.datasets[0].data[1]).toBeGreaterThan(50);
  });

  it("still renders the chart when defense-style percentage inputs are missing", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        {
          player_id: 77,
          gp: 18,
          toi: 360,
          goals_per_60: 0.4,
          total_assists_per_60: 1.4,
          total_points_per_60: 1.8,
          shots_per_60: 3.5,
          iscfs_per_60: 5,
          i_hdcf_per_60: 1.8,
          ixg_per_60: 0.3,
          icf_per_60: 9,
          scf_per_60: 16,
          oi_hdcf_per_60: 7,
          cf_pct: 0.54,
          sf_pct: 0.55,
          gf_pct: null,
          scf_pct: 0.57,
          hdcf_pct: null
        },
        {
          player_id: 14,
          gp: 20,
          toi: 320,
          goals_per_60: 0.7,
          total_assists_per_60: 1.1,
          total_points_per_60: 1.8,
          shots_per_60: 4.2,
          iscfs_per_60: 7,
          i_hdcf_per_60: 2.1,
          ixg_per_60: 0.5,
          icf_per_60: 12,
          scf_per_60: 18,
          oi_hdcf_per_60: 8,
          cf_pct: 0.5,
          sf_pct: 0.51,
          gf_pct: 0.52,
          scf_pct: 0.53,
          hdcf_pct: 0.54
        }
      ],
      requestedSeasonId: 20242025,
      appliedSeasonId: 20242025,
      fallbackReason: null,
      canonicalPlayerGp: 18
    });

    renderWithClient(
      <RateStatPercentiles
        playerId={77}
        seasonId={20242025}
        minGp={5}
        onMinGpChange={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Rate stat percentiles")).toBeTruthy();
    });

    const chartPayload = JSON.parse(
      screen.getByTestId("percentile-chart").getAttribute("data-chart") ?? "{}"
    );

    expect(chartPayload.labels).toContain("GF%");
    expect(chartPayload.labels).toContain("HDCF%");
    expect(chartPayload.datasets[0].data).toHaveLength(
      chartPayload.labels.length
    );
  });

  it("shows applied-season GP and a low-GP warning even for fallback player values", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        {
          player_id: 8476453,
          gp: 78,
          toi: 7000,
          goals_per_60: 1.8,
          total_assists_per_60: 2.8,
          total_points_per_60: 4.6,
          shots_per_60: 8.5,
          iscfs_per_60: 11,
          i_hdcf_per_60: 4.5,
          ixg_per_60: 1.1,
          icf_per_60: 17,
          scf_per_60: 29,
          oi_hdcf_per_60: 13,
          cf_pct: 0.56,
          sf_pct: 0.57,
          gf_pct: 0.58,
          scf_pct: 0.59,
          hdcf_pct: 0.6
        }
      ],
      requestedSeasonId: 20252026,
      appliedSeasonId: 20242025,
      fallbackReason:
        "Current-season AS percentiles are incomplete. Showing 2024–25 player values and league cohort, not 2025–26.",
      canonicalPlayerGp: 72
    });

    renderWithClient(
      <RateStatPercentiles
        playerId={8476453}
        seasonId={20252026}
        minGp={80}
        onMinGpChange={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          /Showing 2024–25 player values and league cohort/
        )
      ).toBeTruthy();
    });

    expect(screen.getByText(/Player GP: 78 · 2024–25 values, not 2025–26/)).toBeTruthy();
    expect(screen.getByText(/Selected Player GP \(78\) below threshold \(80\)/)).toBeTruthy();
  });

  it("excludes nonfinite metric values from both rank and percentile populations", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        { player_id: 1, gp: 20, toi: 1200, goals_per_60: 1 },
        { player_id: 2, gp: 20, toi: Infinity, goals_per_60: Infinity },
        { player_id: 3, gp: 20, toi: 1200, goals_per_60: 1 }
      ],
      requestedSeasonId: 20252026,
      appliedSeasonId: 20252026,
      canonicalPlayerGp: 20,
      fallbackReason: null
    });
    renderWithClient(
      <RateStatPercentiles playerId={1} seasonId={20252026} minGp={10} onMinGpChange={vi.fn()} desktop />
    );
    await waitFor(() => expect(screen.getAllByText("50%")).toHaveLength(2));
    // The tile shows "1st/2" (rank and the stat's finite cohort size) with a
    // visually hidden suffix for screen readers.
    expect(screen.getAllByText((_, element) => element?.tagName === "SMALL" && element.textContent === "1st/2 rank of 2 with this stat")).toHaveLength(2);
  });

  it("recalculates the minimum-GP population without refetching", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        { player_id: 1, gp: 7, toi: 420, goals_per_60: 1 },
        { player_id: 2, gp: 5, toi: 300, goals_per_60: 0 },
        { player_id: 3, gp: 20, toi: 1200, goals_per_60: 2 }
      ],
      requestedSeasonId: 20252026,
      appliedSeasonId: 20252026,
      canonicalPlayerGp: 7,
      fallbackReason: null
    });
    const props = { playerId: 1, seasonId: 20252026, onMinGpChange: vi.fn() };
    const { rerender } = renderWithClient(<RateStatPercentiles {...props} minGp={0} />);
    const goalsPercentile = () => JSON.parse(
      screen.getByTestId("percentile-chart").getAttribute("data-chart") ?? "{}"
    ).datasets[0].data[1];
    await waitFor(() => expect(goalsPercentile()).toBe(50));
    rerender(<RateStatPercentiles {...props} minGp={10} />);
    await waitFor(() => expect(goalsPercentile()).toBe(25));
    expect(mockFetchPercentileCohortForPlayer).toHaveBeenCalledTimes(1);
  });

  it("shows no 50% wall when the selected player is the whole cohort, and keeps the slider max at or above min", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        { player_id: 1, gp: 3, toi: 4000, goals_per_60: 2, total_points_per_60: 4 },
        { player_id: 2, gp: 5, toi: 5000, goals_per_60: 1, total_points_per_60: 2 }
      ],
      requestedSeasonId: 20262027,
      appliedSeasonId: 20262027,
      canonicalPlayerGp: 3,
      fallbackReason: null
    });
    const { container } = renderWithClient(
      <RateStatPercentiles playerId={1} seasonId={20262027} minGp={10} onMinGpChange={vi.fn()} desktop />
    );
    await waitFor(() => expect(screen.getByText("No others at 10+ GP")).toBeTruthy());
    expect(screen.queryByText("50%")).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(16);
    expect(Number(container.querySelector("#gpSlider")?.getAttribute("max"))).toBeGreaterThanOrEqual(10);
  });

  it("says plainly when a strength has no data yet", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [],
      requestedSeasonId: 20262027,
      appliedSeasonId: 20262027,
      canonicalPlayerGp: 14,
      fallbackReason: "Current-season percentile data appears incomplete and no usable fallback cohort was available."
    });
    renderWithClient(
      <RateStatPercentiles playerId={1} seasonId={20262027} minGp={10} onMinGpChange={vi.fn()} desktop />
    );
    await waitFor(() => expect(screen.getByText("No AS data yet")).toBeTruthy());
    expect(screen.queryByText(/values and cohort, not/)).toBeNull();
  });

  it("does not expose dependency details when percentile loading fails", async () => {
    mockFetchPercentileCohortForPlayer.mockRejectedValue(
      new Error("statement timeout on private_percentiles")
    );

    renderWithClient(
      <RateStatPercentiles
        playerId={8476453}
        seasonId={20252026}
        minGp={10}
        onMinGpChange={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText("Unable to load percentile data right now.")
      ).toBeTruthy();
    });
    expect(screen.queryByText(/private_percentiles/)).toBeNull();
  });

  it("leaves a stat unranked when no peer has a finite value for it, instead of a lone 1st at 50% (A3)", async () => {
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats: [
        { player_id: 1, gp: 20, toi: 12000, goals_per_60: 1, ixg_per_60: 0.9 },
        { player_id: 2, gp: 20, toi: 12000, goals_per_60: 2, ixg_per_60: null },
        { player_id: 3, gp: 20, toi: 12000, goals_per_60: 0.5, ixg_per_60: null }
      ],
      requestedSeasonId: 20252026,
      appliedSeasonId: 20252026,
      canonicalPlayerGp: 20,
      fallbackReason: null
    });
    renderWithClient(
      <RateStatPercentiles playerId={1} seasonId={20252026} minGp={10} onMinGpChange={vi.fn()} desktop />
    );
    const tile = (label: string) =>
      screen.getAllByText(label).map((el) => el.closest("div")!).find((div) => div.querySelector("meter"))!;
    await waitFor(() => expect(tile("G/60").querySelector("strong")?.textContent).toBe("50%"));
    expect(tile("G/60").querySelector("small")?.textContent).toContain("2nd/3");
    // ixG/60: the player alone among finite values. Before the fix: "50%" and 1st.
    expect(tile("ixG/60").querySelector("strong")?.textContent).toBe("—");
  });

  describe("PP/PK cohorts (decisions 81, 140)", () => {
    // Default floors (decision 140): PP 60 min, PK 120 min. The old tests passed a
    // provisional 30-min floor explicitly; these use the shipped defaults.
    const cohort = (minutes: number[]) => ({
      stats: [
        // toi in seconds at the selected strength
        { player_id: 1, gp: 40, toi: minutes[0] * 60, goals_per_60: 5 },
        { player_id: 2, gp: 40, toi: minutes[1] * 60, goals_per_60: 4 },
        { player_id: 3, gp: 40, toi: minutes[2] * 60, goals_per_60: 9 }, // D just under the floor
        { player_id: 4, gp: 40, toi: 300 * 60, goals_per_60: 9 }, // forwards rank apart
        { player_id: 5, gp: 40, toi: 300 * 60, goals_per_60: 8 }
      ],
      requestedSeasonId: 20252026,
      appliedSeasonId: 20252026,
      canonicalPlayerGp: 40,
      fallbackReason: null
    });
    const groups = new Map([[1, "D"], [2, "D"], [3, "D"], [4, "F"], [5, "F"]]);

    beforeEach(() => {
      mockFetchPercentileCohortForPlayer.mockResolvedValue(cohort([70, 70, 59]));
      mockFetchSkaterPositionGroups.mockReset();
      mockFetchSkaterPositionGroups.mockResolvedValue(groups);
    });

    const goalsTile = () =>
      screen.getAllByText("G/60").map((el) => el.closest("div")!).find((div) => div.querySelector("meter"))!;

    it("ranks defensemen against defensemen above the default 60-min PP floor, not games", async () => {
      const onSt = vi.fn();
      const { container } = renderWithClient(
        <RateStatPercentiles playerId={1} seasonId={20252026} minGp={10} onMinGpChange={vi.fn()}
          onStMinMinutesChange={onSt} desktop />
      );
      await waitFor(() => expect(screen.getByText("Rate stat percentiles")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "PP" }));
      // D over 60 PP min: players 1 and 2 → (1 + 0.5) / 2 = 75%. Pooled by GP it was 30%.
      await waitFor(() => expect(goalsTile().querySelector("strong")?.textContent).toBe("75%"));
      expect(goalsTile().querySelector("small")?.textContent).toContain("1st/2");
      expect(screen.getByText(/defensemen · 60 PP min\+/)).toBeTruthy();
      expect(screen.getByText(/60-min default comes from 2025-26 split-half reliability \(decision 140\)/)).toBeTruthy();
      expect(container.querySelector("label[for=gpSlider]")?.textContent).toContain("Min PP min:60");
      fireEvent.change(container.querySelector("#gpSlider")!, { target: { value: "59" } });
      expect(onSt).toHaveBeenCalledWith("pp", 59);
    });

    it("excludes a player at 59 PP minutes by default as an insufficient sample", async () => {
      renderWithClient(
        <RateStatPercentiles playerId={3} seasonId={20252026} minGp={10} onMinGpChange={vi.fn()} desktop />
      );
      await waitFor(() => expect(screen.getByText("Rate stat percentiles")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "PP" }));
      await waitFor(() => expect(screen.getByText("Insufficient sample")).toBeTruthy());
      expect(goalsTile().querySelector("strong")?.textContent).toBe("—");
    });

    it("includes the 59-minute player when the user lowers the PP floor to 59", async () => {
      renderWithClient(
        <RateStatPercentiles playerId={3} seasonId={20252026} minGp={10} onMinGpChange={vi.fn()}
          stMinMinutes={{ pp: 59, pk: 120 }} desktop />
      );
      await waitFor(() => expect(screen.getByText("Rate stat percentiles")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "PP" }));
      // D over 59 min: 1, 2, 3 → player 3 tops: (2 + 0.5) / 3 = 83%.
      await waitFor(() => expect(goalsTile().querySelector("strong")?.textContent).toBe("83%"));
      expect(screen.queryByText("Insufficient sample")).toBeNull();
    });

    it("uses a 120-min PK floor and labels PK low reliability", async () => {
      mockFetchPercentileCohortForPlayer.mockResolvedValue(cohort([130, 130, 119]));
      renderWithClient(
        <RateStatPercentiles playerId={1} seasonId={20252026} minGp={10} onMinGpChange={vi.fn()} desktop />
      );
      await waitFor(() => expect(screen.getByText("Rate stat percentiles")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "PK" }));
      await waitFor(() => expect(screen.getByText(/defensemen · 120 PK min\+ · low reliability/)).toBeTruthy());
      expect(screen.getByText(/Low reliability: PK percentiles stay only weakly stable/)).toBeTruthy();
      // Player 3 at 119 PK min is outside the D cohort.
      expect(goalsTile().querySelector("small")?.textContent).toContain("1st/2");
    });
  });
});

describe("rate percentile displayed contract (CW13263/CW13264)", () => {
  afterEach(cleanup);
  beforeEach(() => {
    mockFetchPercentileCohortForPlayer.mockReset();
    mockFetchSkaterPositionGroups.mockReset();
    mockUseCurrentSeason.mockReturnValue({
      seasonId: 20262027, numberOfGames: 84, lastSeasonId: 20252026, lastNumberOfGames: 82
    });
    mockFetchSkaterPositionGroups.mockResolvedValue(new Map([[1,"D"],[2,"D"],[3,"D"],[4,"F"]]));
  });
  // Four independent expected rank patterns. Values use invented rate fields;
  // share fields are fractions, TOI in seconds; the target always has 10 GP.
  const metrics = [
    ["G/60","goals_per_60", [2,1,3], "50%", "2nd/3"],
    ["A/60","total_assists_per_60", [3,1,2], "83%", "1st/3"],
    ["Pts/60","total_points_per_60", [1,2,3], "17%", "3rd/3"],
    ["SOG/60","shots_per_60", [2,2,1], "67%", "1st/3"],
    ["iSCF/60","iscfs_per_60", [3,2,1], "83%", "1st/3"],
    ["iHDCF/60","i_hdcf_per_60", [1,2,1], "33%", "2nd/3"],
    ["ixG/60","ixg_per_60", [2,3,1], "50%", "2nd/3"],
    ["iCF/60","icf_per_60", [1,3,2], "17%", "3rd/3"],
    ["SCF/60","scf_per_60", [3,1,3], "67%", "1st/3"],
    ["HDCF/60","oi_hdcf_per_60", [2,1,2], "67%", "1st/3"],
    ["CF%","cf_pct", [.5,.4,.6], "50%", "2nd/3"],
    ["SF%","sf_pct", [.6,.4,.5], "83%", "1st/3"],
    ["GF%","gf_pct", [.4,.5,.6], "17%", "3rd/3"],
    ["SCF%","scf_pct", [.5,.5,.4], "67%", "1st/3"],
    ["HDCF%","hdcf_pct", [.4,.5,.4], "33%", "2nd/3"]
  ] as const;
  const cohort = (strength: string) => ({
    stats: Array.from({ length: strength === "pp" || strength === "pk" ? 4 : 3 }, (_, i) => ({
      player_id: i+1, gp: 10, toi: [7800, 9000, 7500, 10000][i],
      ...Object.fromEntries(metrics.map(([, key, values]) => [key, i === 3 ? 99 : values[i]]))
    })),
    requestedSeasonId: 20252026, appliedSeasonId: 20252026,
    canonicalPlayerGp: 10, fallbackReason: null
  });
  const tile = (label: string) => screen.getByLabelText(`${label} percentile`).parentElement!;
  const check = (label: string, percent: string, rank: string) => {
    expect(tile(label).querySelector("strong")?.textContent).toBe(percent);
    expect(tile(label).querySelector("small")?.textContent).toContain(rank);
  };

  it("distinguishes every metric's source key and TOI per game, with a unique expected rank for all sixteen", async () => {
    // A separate 17-player cohort gives every label a distinct rank. This catches
    // swapped labels/keys even when the fields use the same unit. The raw target
    // TOI ranks FIRST by total (60,000s), but 16th by seconds per game (1,000).
    // The five percentage fields use source fractions, not percentage points.
    const distinct = [
      ["G/60","goals_per_60",1.7,.02,1,97],
      ["A/60","total_assists_per_60",2.6,.03,2,91],
      ["Pts/60","total_points_per_60",4.3,.04,3,85],
      ["SOG/60","shots_per_60",7.8,.08,4,79],
      ["iSCF/60","iscfs_per_60",9.2,.09,5,74],
      ["iHDCF/60","i_hdcf_per_60",3.1,.025,6,68],
      ["ixG/60","ixg_per_60",.81,.02,7,62],
      ["iCF/60","icf_per_60",16.4,.11,8,56],
      ["SCF/60","scf_per_60",24.7,.15,9,50],
      ["HDCF/60","oi_hdcf_per_60",11.9,.13,10,44],
      ["CF%","cf_pct",.51,.009,11,38],
      ["SF%","sf_pct",.53,.008,12,32],
      ["GF%","gf_pct",.55,.007,13,26],
      ["SCF%","scf_pct",.57,.006,14,21],
      ["HDCF%","hdcf_pct",.59,.005,15,15]
    ] as const;
    const stats = Array.from({ length: 17 }, (_, i) => {
      const gp = i === 0 ? 60 : i + 4; // separate GP and TOI ordering
      const secondsPerGame = i === 0 ? 1000 : i === 16 ? 900 : 1000 + i*10;
      return {
        player_id:i+1, gp, toi:gp*secondsPerGame,
        ...Object.fromEntries(distinct.map(([, key, target, step, rank]) => [
          key, i === 0 ? target : i < rank ? target + step*i : target - step*(i-rank+1)
        ]))
      };
    });
    expect(stats[0]).toMatchObject({ gp:60, toi:60000 });
    expect(stats.slice(1).every(row => row.toi < 60000)).toBe(true);
    mockFetchPercentileCohortForPlayer.mockResolvedValue({
      stats, requestedSeasonId:20252026, appliedSeasonId:20252026,
      canonicalPlayerGp:60, fallbackReason:null
    });
    const { container } = renderWithClient(<RateStatPercentiles playerId={1} seasonId={20252026} minGp={1} onMinGpChange={vi.fn()} desktop />);
    await screen.findByText("Rate stat percentiles");
    expect(container.querySelectorAll("meter")).toHaveLength(16);
    check("TOI/GP","9%","16th/17");
    expect(Number(screen.getByLabelText("TOI/GP percentile").getAttribute("value"))).toBeCloseTo(100*1.5/17,10);
    const ordinals = ["1st","2nd","3rd","4th","5th","6th","7th","8th","9th","10th","11th","12th","13th","14th","15th"];
    for (const [label, , , , rank, percent] of distinct) {
      check(label,`${percent}%`,`${ordinals[rank-1]}/17`);
      // One tied subject (self) and 17-rank strictly worse peers; verify
      // untouched meter precision as well as rounded visible text.
      expect(Number(screen.getByLabelText(`${label} percentile`).getAttribute("value"))).toBeCloseTo(100*(17-rank+.5)/17,10);
    }
  });

  it("loads each strength once, retains cached data on return, and does not query when local thresholds change", async () => {
    mockFetchPercentileCohortForPlayer.mockImplementation(async (strength: string) => cohort(strength));
    const props = { playerId:1, seasonId:20252026, minGp:1, onMinGpChange:vi.fn(), desktop:true };
    const { rerender } = renderWithClient(<RateStatPercentiles {...props} />);
    await screen.findByText("Rate stat percentiles");
    // Target's G/60 is 2 and D/forward exclusion on PP/PK keeps rank 2/3.
    for (const strength of ["ES","PP","PK","AS","ES","PP","PK"]) {
      fireEvent.click(screen.getByRole("button", { name: strength }));
      await waitFor(() => {
        expect(screen.getByRole("button",{ name: strength }).getAttribute("aria-pressed")).toBe("true");
        if (strength === "PP" || strength === "PK") {
          expect(screen.getByText(new RegExp(`defensemen · ${strength === "PP" ? 60 : 120} ${strength} min\\+`))).toBeTruthy();
        }
        check("G/60","50%","2nd/3");
      });
    }
    rerender(<RateStatPercentiles {...props} stMinMinutes={{ pp:60, pk:131 }} />);
    await waitFor(() => check("G/60","—","Rank unavailable"));
    rerender(<RateStatPercentiles {...props} stMinMinutes={{ pp:60, pk:120 }} />);
    await waitFor(() => check("G/60","50%","2nd/3"));
    expect(mockFetchPercentileCohortForPlayer.mock.calls.map(call => call[0])).toEqual(["as","es","pp","pk"]);
    expect(mockFetchSkaterPositionGroups).toHaveBeenCalledTimes(1);
  });
});
