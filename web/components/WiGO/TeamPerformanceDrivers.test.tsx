import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TeamPerformanceDrivers from "./TeamPerformanceDrivers";
import type { TeamPerformanceDriverResult } from "./teamPerformanceDriverModel";

const { build } = vi.hoisted(() => ({ build: vi.fn() }));
vi.mock("./fetchTeamDriverSnapshots", () => ({
  fetchTeamDriverSnapshots: vi.fn().mockResolvedValue({ fiveOnFiveRows: [], specialTeamsRows: [] })
}));
vi.mock("./teamPerformanceDriverModel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./teamPerformanceDriverModel")>()),
  buildTeamPerformanceDrivers: build
}));
afterEach(cleanup);

const result = (coverage: Partial<TeamPerformanceDriverResult>): TeamPerformanceDriverResult => ({
  drivers: [{ key: "generation", label: "Chance Generation", valueLabel: "2.40 xGF/GP", percentile: 70, status: "strength", explanation: "x" }],
  fiveOnFiveCoverage: null,
  specialTeamsCoverage: null,
  fiveOnFiveDate: "2026-04-04",
  fiveOnFiveOldestDate: "2026-04-04",
  specialTeamsDate: "2026-04-03",
  specialTeamsOldestDate: "2026-04-03",
  leagueSample: 32,
  ...coverage
});

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TeamPerformanceDrivers teamId={23} teamAbbreviation="VAN" seasonId={20252026} />
  </QueryClientProvider>
);

describe("TeamPerformanceDrivers coverage label", () => {
  it("labels partial coverage with N of M games and says rates use covered games only", async () => {
    build.mockReturnValue(result({ fiveOnFiveCoverage: { coveredGames: 74, expectedGames: 78 }, specialTeamsCoverage: { coveredGames: 77, expectedGames: 78 } }));
    mount();
    expect(await screen.findByText(/5v5: 74 of 78 games to Apr 4/)).toBeTruthy();
    expect(screen.getByText(/Special teams: 77 of 78 games to Apr 3/)).toBeTruthy();
    expect(screen.getByText("Partial: covered games only")).toBeTruthy();
  });

  it("keeps the complete display with no coverage label at 100%", async () => {
    build.mockReturnValue(result({}));
    mount();
    expect(await screen.findByText(/Regular season · 5v5: Apr 4/)).toBeTruthy();
    expect(screen.getByText(/Special teams through: Apr 3/)).toBeTruthy();
    expect(screen.queryByText(/games to/)).toBeNull();
    expect(screen.queryByText(/Partial coverage/)).toBeNull();
  });

  it("says the player has no current team, and names a failed season lookup", async () => {
    const view = (client: QueryClient, props: Partial<React.ComponentProps<typeof TeamPerformanceDrivers>>) =>
      <QueryClientProvider client={client}>
        <TeamPerformanceDrivers teamId={null} teamAbbreviation={null} seasonId={20262027} hasPlayer {...props} />
      </QueryClientProvider>;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(view(client, {}));
    expect(screen.getByText("No current team, so no team drivers.")).toBeTruthy();
    expect(screen.queryByText("Select a player")).toBeNull();
    await client.prefetchQuery({ queryKey: ["currentSeason"], queryFn: () => Promise.reject(new Error("season down")) });
    rerender(view(client, { teamId: 23, teamAbbreviation: "VAN", seasonId: null }));
    expect(screen.getByText("Unable to load season info right now.")).toBeTruthy();
  });
});

describe("TeamPerformanceDrivers special-teams percentile (D4)", () => {
  it("renders the true 32-team percentile of the PP+PK standing", async () => {
    const actual = await vi.importActual<typeof import("./teamPerformanceDriverModel")>("./teamPerformanceDriverModel");
    const { thirtyTwoTeamDriverFixture, thirtyTwoTeamExpectedSpecialTeamsPercentile } =
      await import("./teamPerformanceDrivers.fixture");
    const { fiveOnFive, specialTeams } = thirtyTwoTeamDriverFixture();
    const snapshots = await import("./fetchTeamDriverSnapshots");
    vi.mocked(snapshots.fetchTeamDriverSnapshots).mockResolvedValueOnce({
      fiveOnFiveRows: fiveOnFive, specialTeamsRows: specialTeams
    } as any);
    build.mockImplementation(actual.buildTeamPerformanceDrivers);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TeamPerformanceDrivers teamId={1} teamAbbreviation="T0" seasonId={20252026} />
      </QueryClientProvider>
    );
    const { truePercentile, meanOfPercentiles } = thirtyTwoTeamExpectedSpecialTeamsPercentile();
    const card = (await screen.findByText("Special Teams")).closest("article")!;
    expect(card.textContent).toContain(`${actual.formatPercentileOrdinal(truePercentile)} pct`);
    expect(card.textContent).not.toContain(`${actual.formatPercentileOrdinal(meanOfPercentiles)} pct`);
    build.mockReset();
  });
});

describe("CW13204 / CW13209 / CW13214 / CW13219 mounted actual team model", () => {
  it("displays independent ranks, units, statuses, coverage and team scope through one shared snapshot read", async () => {
    const actual = await vi.importActual<typeof import("./teamPerformanceDriverModel")>("./teamPerformanceDriverModel");
    const snapshots = await import("./fetchTeamDriverSnapshots");
    const fetchSnapshots = vi.mocked(snapshots.fetchTeamDriverSnapshots);
    fetchSnapshots.mockClear();
    const fiveOnFiveRows = Array.from({ length: 24 }, (_, i) => {
      const group = Math.floor(i / 8);
      const gp = i === 0 ? 9 : 10;
      const xgf = gp * (group + 1) * 2;
      return { team_abbreviation: "X"+i, date: "2026-04-04", gp, xgf, xga: gp * group,
        gf: xgf * [0.8, 1, 1.2][group], ...(i === 0 ? { coveredGames: 9, expectedGames: 10 } : {}) };
    });
    const specialTeamsRows = Array.from({ length: 24 }, (_, i) => {
      const group = Math.floor(i / 4);
      return { team_id: i + 1, date: "2026-04-04", power_play_pct: [0.2,0.2,20,20,30,30][group],
        penalty_kill_pct: [90,80,70,90,70,80][group] };
    });
    fetchSnapshots.mockResolvedValueOnce({ fiveOnFiveRows, specialTeamsRows });
    build.mockImplementation(actual.buildTeamPerformanceDrivers);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (i: number) => <QueryClientProvider client={client}>
      <TeamPerformanceDrivers teamId={i+1} teamAbbreviation={"X"+i} seasonId={20252026} />
    </QueryClientProvider>;
    const mounted = render(view(0));
    const card = (label: string) => screen.getByText(label, { selector: "article span" }).closest("article")!;
    expect(await screen.findByText("2.00 xGF/GP")).toBeTruthy();
    expect(screen.getByText("X0 performance drivers")).toBeTruthy();
    expect(card("Chance Generation").textContent).toContain("concern · 17th pct");
    expect(card("Chance Suppression").textContent).toContain("0.00 xGA/GP");
    expect(card("Chance Suppression").textContent).toContain("strength · 83rd pct");
    expect(card("Finishing").textContent).toContain("80.0% GF/xGF");
    expect(card("Finishing").textContent).toContain("concern · 17th pct");
    expect(await screen.findByText(/5v5: 9 of 10 games to Apr 4/)).toBeTruthy();
    expect(screen.getByText("Partial: covered games only")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Team driver definitions and source context" })).toBeTruthy();
    expect(screen.getByText(/not a permanent talent claim/).textContent).toContain("Actual goals divided by expected goals");
    mounted.rerender(view(8));
    expect(await screen.findByText("100.0% GF/xGF")).toBeTruthy();
    expect(card("Finishing").textContent).toContain("neutral · 50th pct");
    expect(card("Special Teams").textContent).toContain("PP 20.0% · PK 70.0%");
    expect(card("Special Teams").textContent).toContain("concern · 17th pct");
    mounted.rerender(view(16));
    expect(await screen.findByText("120.0% GF/xGF")).toBeTruthy();
    expect(card("Finishing").textContent).toContain("strength · 83rd pct");
    expect(card("Chance Suppression").textContent).toContain("concern · 17th pct");
    expect(fetchSnapshots).toHaveBeenCalledTimes(1);
    expect(fetchSnapshots).toHaveBeenCalledWith(20252026);
    build.mockReset();
  });

  it("shows unavailable cards, rather than invented percentages or ranks, when actual inputs fail coverage", async () => {
    const actual = await vi.importActual<typeof import("./teamPerformanceDriverModel")>("./teamPerformanceDriverModel");
    const snapshots = await import("./fetchTeamDriverSnapshots");
    const fiveOnFiveRows = Array.from({ length: 24 }, (_, i) => ({
      team_abbreviation: "X"+i, date: "2026-04-04", gp: 10, xgf: i === 0 ? 0 : 20, xga: 10, gf: 20
    }));
    const specialTeamsRows = Array.from({ length: 24 }, (_, i) => ({
      team_id: i+1, date: "2026-04-04", power_play_pct: 20, penalty_kill_pct: 80
    }));
    vi.mocked(snapshots.fetchTeamDriverSnapshots).mockResolvedValueOnce({ fiveOnFiveRows, specialTeamsRows });
    build.mockImplementation(actual.buildTeamPerformanceDrivers);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TeamPerformanceDrivers teamId={1} teamAbbreviation="X0" seasonId={20252026} />
    </QueryClientProvider>);
    expect(await screen.findByText("Incomplete regular-season coverage; ratings unavailable.")).toBeTruthy();
    expect(screen.getAllByText("—", { selector: "article span" })).toHaveLength(4);
    expect(screen.queryByText("0.0% GF/xGF")).toBeNull();
    build.mockReset();
  });
});

describe("V163 actual dual panel reader (CW13203, CW13213, CW13207, CW13208)", () => {
  it("shares one fetched cohort between concurrent separate panels and preserves team, source clocks, units and honest insufficiency", async () => {
    const actual = await vi.importActual<typeof import("./teamPerformanceDriverModel")>("./teamPerformanceDriverModel");
    const snapshots = await import("./fetchTeamDriverSnapshots");
    const fetchSnapshots = vi.mocked(snapshots.fetchTeamDriverSnapshots);
    fetchSnapshots.mockClear();
    const fiveOnFiveRows = Array.from({ length:24 }, (_,i) => ({
      team_abbreviation:"Y"+i, date:i === 1 ? "2026-04-02" : "2026-04-04",
      gp:i === 0 ? 8 : 10, xgf:i === 0 ? 16 : 20,
      xga:i === 0 ? 12 : i === 1 ? 30 : 20, gf:i === 0 ? 16 : 20
    }));
    const specialTeamsRows = Array.from({ length:24 }, (_,i) => ({
      team_id:i+1, date:i === 1 ? "2026-04-01" : "2026-04-03", power_play_pct:20, penalty_kill_pct:80
    }));
    fetchSnapshots.mockResolvedValue({ fiveOnFiveRows,specialTeamsRows });
    build.mockImplementation(actual.buildTeamPerformanceDrivers);
    const client = new QueryClient({ defaultOptions:{ queries:{ retry:false } } });
    const view = (second: number) => <QueryClientProvider client={client}>
      <div data-testid="first-team-panel"><TeamPerformanceDrivers teamId={1} teamAbbreviation="Y0" seasonId={20252026} /></div>
      <div data-testid="second-team-panel"><TeamPerformanceDrivers teamId={second+1} teamAbbreviation={"Y"+second} seasonId={20252026} /></div>
    </QueryClientProvider>;
    try {
      const mounted = render(view(1));
      const first = within(screen.getByTestId("first-team-panel"));
      const second = within(screen.getByTestId("second-team-panel"));
      expect(await first.findByText("1.50 xGA/GP")).toBeTruthy(); // 12/8, rank 98, not total/percentile
      expect(await second.findByText("3.00 xGA/GP")).toBeTruthy(); // 30/10, rank 2
      expect(first.getByRole("heading",{ name:"Y0 performance drivers" })).toBeTruthy();
      expect(second.getByRole("heading",{ name:"Y1 performance drivers" })).toBeTruthy();
      expect(first.getByText(/Regular season · 5v5: Apr 4/)).toBeTruthy();
      expect(second.getByText(/Regular season · 5v5: Apr 2/)).toBeTruthy();
      expect(first.getByText(/Special teams through: Apr 3/)).toBeTruthy();
      expect(second.getByText(/Special teams through: Apr 1/)).toBeTruthy();
      expect(first.getByText(/Five-on-five rows 2026-04-02–2026-04-04; special teams rows 2026-04-01–2026-04-03/)).toBeTruthy();
      expect(second.getByText(/Five-on-five rows 2026-04-02–2026-04-02; special teams rows 2026-04-01–2026-04-01/)).toBeTruthy();
      expect(first.getByText(/Expected goals allowed per game at five-on-five; lower is better/)).toBeTruthy();
      expect(second.getByText(/not a permanent talent claim/).textContent).toContain("Actual goals divided by expected goals");
      expect(first.getByText("strength · 98th pct")).toBeTruthy();
      expect(second.getByText("concern · 2nd pct")).toBeTruthy();
      expect(fetchSnapshots).toHaveBeenCalledTimes(1);
      expect(fetchSnapshots).toHaveBeenCalledWith(20252026);
      mounted.rerender(view(99));
      expect(await second.findByText("Incomplete regular-season coverage; ratings unavailable.")).toBeTruthy();
      expect(first.getByText("1.50 xGA/GP")).toBeTruthy();
      expect(fetchSnapshots).toHaveBeenCalledTimes(1);
    } finally {
      fetchSnapshots.mockResolvedValue({ fiveOnFiveRows:[], specialTeamsRows:[] });
      build.mockReset();
    }
  });
});
