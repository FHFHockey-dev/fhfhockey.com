import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { PlayerMatrixMetricCell, PlayerMatrixRankScope, PlayerMatrixResponse } from "lib/rankings/playerMatrix";

import PlayerSnapshotPanel from "./PlayerSnapshotPanel";
import { getDefaultMatrixMetricColumns } from "lib/rankings/matrixMetricRegistry";

afterEach(() => {
  cleanup();
});

const payload: PlayerMatrixResponse = {
  success: true,
  request: {
    entity: "skaters",
    season: 20252026,
    asOfDate: null,
    window: "last20",
    position: "F",
    deployment: "L1",
    strength: "5v5",
    minGp: 1,
    minToiSeconds: 300,
    teamId: null,
    search: null,
    peerGroupType: "deployment",
    sortMetric: "goals_per_60",
    sortDirection: "desc",
    sampleConfidence: "all",
    page: 1,
    pageSize: 10,
    selectedPlayerId: 1,
    rankingSourcePreference: "fallback",
  },
  selectedPlayerId: 1,
  rows: [
    {
      entity: {
        id: 1,
        name: "Nikita Kucherov",
        position: "RW",
        positionGroup: "forward",
        imageUrl: "https://assets.nhle.com/mugs/nhl/20252026/TBL/8476453.png",
      },
      team: {
        id: 14,
        abbreviation: "TBL",
        name: "Tampa Bay Lightning",
      },
      deployment: {
        ev: "L1",
        pp: "PP1",
        pk: null,
        confidence: "high",
      },
      sample: {
        gamesPlayed: 20,
        toiSeconds: 24000,
        toiPerGameSeconds: 1200,
        confidence: "high",
        minimumSampleMet: true,
      },
      peerGroup: {
        type: "deployment",
        key: "L1",
      },
      tags: ["L1", "PP1"],
      warnings: [],
      sort: {
        metricKey: "goals_per_60",
        rank: 1,
        percentile: 98.2,
      },
      composite: {
        offenseRating: 91.4,
        defenseRating: 72.2,
        mcmScore: 88.6,
        beastTier: "BEAST+",
        shootFirstScore: 79.4,
        passFirstScore: 85.2,
        playDriverScore: 87.1,
        resultsLuckIndex: null,
        resultsLuckUnavailableReason:
          "Results Luck unavailable: season windows do not have a selected-window-excluded baseline.",
        methodologyVersion: "contextual_composites_v1",
        snapshotDate: "2026-04-16",
        updatedAt: "2026-06-08T00:00:00.000Z",
      },
      metrics: {
        goals_per_60: {
          metricKey: "goals_per_60",
          shortLabel: "G/60",
          fullLabel: "Goals/60",
          groupKey: "offense",
          rawValue: 1.5,
          formattedValue: "1.50",
          rank: 1,
          percentile: 98.2,
          qualifiedPeerCount: 30,
          rankScopes: {
            overall: {
              rank: 9,
              percentile: 70.2,
              qualifiedPeerCount: 155,
              peerGroupKey: "all_skaters",
            },
            deployment: {
              rank: 1,
              percentile: 98.2,
              qualifiedPeerCount: 30,
              peerGroupKey: "L1",
            },
          },
          lowerIsBetter: false,
          availabilityState: "available",
          availabilityReason: null,
          sampleConfidence: "high",
          sourceQualityFlags: [],
          denominatorKey: "toi_seconds",
          denominatorDescription: "TOI seconds",
          methodologyVersion: "contextual_rankings_v1",
          snapshotDate: "2026-04-16",
          warnings: [],
        },
        xga_per_60: {
          metricKey: "xga_per_60",
          shortLabel: "xGA/60",
          fullLabel: "xGA/60",
          groupKey: "defense_on_ice",
          rawValue: 1.2,
          formattedValue: "1.20",
          rank: 2,
          percentile: 92.1,
          qualifiedPeerCount: 30,
          rankScopes: {
            overall: {
              rank: 42,
              percentile: 48.5,
              qualifiedPeerCount: 155,
              peerGroupKey: "all_skaters",
            },
            deployment: {
              rank: 2,
              percentile: 92.1,
              qualifiedPeerCount: 30,
              peerGroupKey: "L1",
            },
          },
          lowerIsBetter: true,
          availabilityState: "available",
          availabilityReason: null,
          sampleConfidence: "high",
          sourceQualityFlags: ["context_influenced_unadjusted_on_ice"],
          denominatorKey: "toi_seconds",
          denominatorDescription: "TOI seconds",
          methodologyVersion: "contextual_rankings_v1",
          snapshotDate: "2026-04-16",
          warnings: [],
        },
      },
    },
  ],
  meta: {
    generatedAt: "2026-06-07T12:00:00.000Z",
    rowCount: 1,
    totalRankedRows: 30,
    page: 1,
    pageSize: 10,
    pageCount: 1,
    sortMetric: "goals_per_60",
    sortDirection: "desc",
    metricGroups: [],
    metricColumns: [],
    plannedMetrics: [],
    unavailableMetrics: [],
    colorScaleBands: [],
    activePeerGroupDescription: "L1 deployment",
    snapshotDate: "2026-04-16",
    latestAvailableSnapshotDate: "2026-04-16",
    snapshotUpdatedAt: "2026-04-16T06:00:00.000Z",
    snapshotSelectionReason: "latest_available",
    sourceTable: "rolling_player_game_metrics",
    message: null,
  },
};

describe("PlayerSnapshotPanel", () => {
  it("renders selected player context, live strengths, caveats, metric bars, and secondary composites", () => {
    render(<PlayerSnapshotPanel payload={payload} selectedPlayerId={1} />);

    expect(screen.getByText("Nikita Kucherov")).toBeTruthy();
    expect(screen.getByAltText("Nikita Kucherov headshot").getAttribute("src")).toBe(
      "https://assets.nhle.com/mugs/nhl/20252026/TBL/8476453.png",
    );
    expect(screen.getByAltText("Tampa Bay Lightning logo").getAttribute("src")).toBe(
      "/teamLogos/TBL.png",
    );
    expect(screen.getByText("L1 / PP1")).toBeTruthy();
    expect(screen.getByText("Profile Read")).toBeTruthy();
    expect(
      screen.getByText(/Best live signal is Goals\/60 \(70% overall\)/),
    ).toBeTruthy();
    expect(screen.getByText("Live Strengths")).toBeTruthy();
    expect(
      screen.getByText(
        /Goals\/60: 70% overall percentile, rank 9 of 155 · peer group all_skaters/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Weak Spots")).toBeTruthy();
    expect(screen.getByText("Sample & Source Notes")).toBeTruthy();
    expect(screen.getByText("xGA/60: source caveat applies.")).toBeTruthy();
    expect(screen.getByText("Key Metric Percentiles")).toBeTruthy();
    expect(screen.getByText("Composite Status")).toBeTruthy();
    expect(screen.getByText("Offense Rating")).toBeTruthy();
    expect(screen.getByText("91.4")).toBeTruthy();
    expect(
      screen.getByText(/Offense Rating: 0–100 score based on percentiles compared with an unverified comparison group \(not a percentile itself\), from FHFH composite ratings/),
    ).toBeTruthy();
    expect(
      screen.getByText(/Defensive Impact in Context: context-influenced 0–100 defensive score \(not a percentile\) from FHFH composite ratings/),
    ).toBeTruthy();
    expect(screen.getByText("BEAST+ · 88.6")).toBeTruthy();
    expect(
      screen.getByText(
        /MCM Score: fantasy multi-category composite from FHFH composite ratings.*At 5-on-5, power-play points don't count/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Results Luck Index")).toBeTruthy();
    expect(
      screen.getByText(
        "Results Luck unavailable: season windows do not have a selected-window-excluded baseline.",
      ),
    ).toBeTruthy();
  });

  it.each([
    { gp: 1, toi: 600, met: true, label: "Meets selected minimums" },
    { gp: 1, toi: 599, met: false, label: "Below selected minimums" },
    { gp: null, toi: 600, met: false, label: "Sample unavailable" },
    { gp: 1, toi: null, met: false, label: "Sample unavailable" },
  ])("discloses sample minimum status in the player snapshot: %j", ({ gp, toi, met, label }) => {
    render(<PlayerSnapshotPanel payload={{ ...payload, rows: [{
      ...payload.rows[0], sample: { ...payload.rows[0].sample, gamesPlayed: gp, toiSeconds: toi, minimumSampleMet: met },
    }] }} selectedPlayerId={1} />);
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByText("high")).toBeNull();
  });

  it("switches snapshot explanations to deployment rank scope", () => {
    render(
      <PlayerSnapshotPanel
        payload={payload}
        selectedPlayerId={1}
        rankMode="deployment"
      />,
    );

    expect(
      screen.getByText(/Best live signal is Goals\/60 \(98% deployment\)/),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Goals\/60: 98% deployment percentile, rank 1 of 30 · peer group L1/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /xGA\/60: 92% deployment percentile, rank 2 of 30 · peer group L1/,
      ),
    ).toBeTruthy();
  });

  it("falls back to known local player and team images", () => {
    render(
      <PlayerSnapshotPanel
        payload={{
          ...payload,
          rows: [
            {
              ...payload.rows[0],
              entity: {
                ...payload.rows[0].entity,
                imageUrl: null,
              },
              team: {
                id: null,
                abbreviation: null,
                name: null,
              },
            },
          ],
        }}
        selectedPlayerId={1}
      />,
    );

    expect(screen.getByAltText("Nikita Kucherov headshot").getAttribute("src")).toBe(
      "/pictures/player-placeholder.jpg",
    );
    expect(screen.getByAltText("Team logo").getAttribute("src")).toBe(
      "/teamLogos/FHFH.png",
    );
  });

  it("renders an empty selected-row state", () => {
    render(<PlayerSnapshotPanel payload={null} selectedPlayerId={null} />);

    expect(screen.getByText("Player Snapshot")).toBeTruthy();
    expect(screen.getByText("Select a row to inspect player context.")).toBeTruthy();
  });
});

// Entirely invented profiles for CW2956 and CW2957; no ranking read.
const inventedScope = (percentile: number | null, key: string | null = "L1", rank: number | null = 2, qualifiedPeerCount = 12): PlayerMatrixRankScope => ({
  rank, percentile, qualifiedPeerCount, peerGroupKey: key,
});
function inventedCell(
  key: PlayerMatrixMetricCell["metricKey"],
  label: string,
  rawPercentile: number,
  deployment: PlayerMatrixRankScope | null,
  overall: PlayerMatrixRankScope | null = inventedScope(60, "all", 40, 100),
): PlayerMatrixMetricCell {
  return {
    ...payload.rows[0].metrics.goals_per_60,
    metricKey: key, shortLabel: label, fullLabel: label,
    rank: rawPercentile === 0 ? 100 : 1, percentile: rawPercentile, qualifiedPeerCount: 100,
    rankScopes: { overall, deployment },
  };
}
function inventedProfile(metrics: Record<string, PlayerMatrixMetricCell>): PlayerMatrixResponse {
  const next = structuredClone(payload);
  next.request = { ...next.request, deployment: "all", position: "all", peerGroupType: "all_skaters" };
  const row = next.rows[0];
  row.entity = { ...row.entity, name: "Ivo Alder", imageUrl: null, position: "RW", positionGroup: "forward" };
  row.team = { id: 8100, name: "Harbor Lanterns", abbreviation: null };
  row.peerGroup = { type: "all_skaters", key: "all" };
  row.metrics = metrics;
  row.sort.metricKey = "goals_per_60";
  return next;
}
const section = (title: string) => within(screen.getByRole("heading", { name: title }).closest("section")!);
const bar = (label: string) => {
  const region = within(screen.getByRole("region", { name: "Key advanced metrics" }));
  return region.getByText(label, { exact: true }).parentElement!;
};

describe("snapshot scope integrity (invented CW2956 and CW2957)", () => {
  it("does not label an unscoped composite 97th percentile as Deployment or its best signal", () => {
    const data = inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Goals/60", 85, inventedScope(80)),
      offense_rating: { ...inventedCell("offense_rating", "Offense Rating", 97, null), rawValue: 91.4, formattedValue: "91.4", rankScopes: { overall: null, deployment: null } },
    });
    const frozen = JSON.stringify(data);
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="deployment" />);
    expect(section("Profile Read").getByText(/Best live signal is Goals\/60 \(80% deployment\)/)).toBeTruthy();
    expect(section("Live Strengths").queryByText(/Offense Rating:/)).toBeNull();
    const cards = section("Composite Status");
    expect(cards.getByText("91.4")).toBeTruthy();
    expect(within(cards.getByText("Offense Rating").closest("article")!).getByText("97% among all skaters · no Deployment value")).toBeTruthy();
    expect(JSON.stringify(data)).toBe(frozen);
  });

  it("excludes missing raw highs and lows from both lists while keeping genuine scoped signals", () => {
    const data = inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Raw High", 99, null),
      xga_per_60: inventedCell("xga_per_60", "Raw Low", 8, inventedScope(null)),
      points_per_60: inventedCell("points_per_60", "Genuine Strength", 40, inventedScope(81)),
      hits_per_60: inventedCell("hits_per_60", "Genuine Weakness", 90, inventedScope(30, "L1", 9)),
    });
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="deployment" />);
    const strong = section("Live Strengths"), weak = section("Weak Spots");
    expect(strong.getByText(/Genuine Strength: 81% deployment percentile, rank 2 of 12 · peer group L1/)).toBeTruthy();
    expect(weak.getByText(/Genuine Weakness: 30% deployment percentile, rank 9 of 12 · peer group L1/)).toBeTruthy();
    for (const name of ["Raw High", "Raw Low"]) {
      expect(strong.queryByText(new RegExp(name))).toBeNull();
      expect(weak.queryByText(new RegExp(name))).toBeNull();
      expect(within(bar(name)).getByText(/^No Deployment value(?: · .+)?$/)).toBeTruthy();
      expect(within(bar(name)).getByText("–", { exact: true })).toBeTruthy();
      expect(bar(name).querySelector("i")?.style.width).toBe("0%");
      expect(bar(name).querySelectorAll("small")).toHaveLength(1);
    }
    expect(within(bar("Raw High")).getByText("No Deployment value · 99% among all skaters")).toBeTruthy();
    expect(within(bar("Raw Low")).getByText("No Deployment value · 8% among all skaters")).toBeTruthy();
    expect(screen.queryByText(/Selected scope:|Peer groups \(including separately labelled cohort values\)/)).toBeNull();
  });

  it("keeps actual 0 and never borrows a rank or peer count from the current cohort", () => {
    const data = inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Genuine zero", 99, inventedScope(0, "L1", 12)),
      points_per_60: inventedCell("points_per_60", "Rank missing", 97, inventedScope(99, "L1", null)),
      hits_per_60: inventedCell("hits_per_60", "Peers missing", 98, inventedScope(100, "L1", 1, 0)),
    });
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="deployment" />);
    expect(section("Weak Spots").getByText(/Genuine zero: 0% deployment percentile, rank 12 of 12 · peer group L1/)).toBeTruthy();
    expect(within(bar("Genuine zero")).getByText("0%")).toBeTruthy();
    expect(bar("Genuine zero").querySelector("i")?.style.width).toBe("0%");
    for (const name of ["Rank missing", "Peers missing"]) {
      expect(section("Live Strengths").queryByText(new RegExp(name))).toBeNull();
      expect(within(bar(name)).getByText(/^No Deployment value(?: · .+)?$/)).toBeTruthy();
      expect(within(bar(name)).getByText("–", { exact: true })).toBeTruthy();
    }
  });

  it("withholds broad, conflicting, unnamed and older deployment groups", () => {
    const data = inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Good", 60, inventedScope(88)),
      points_per_60: inventedCell("points_per_60", "Broad", 90, inventedScope(100, "all")),
      ixg_per_60: inventedCell("ixg_per_60", "Conflicting role", 88, inventedScope(90, "L2")),
      sog_per_60: inventedCell("sog_per_60", "Unnamed", 80, inventedScope(98, null)),
      hits_per_60: { ...inventedCell("hits_per_60", "Older edition", 91, inventedScope(98)), snapshotDate: "2026-04-12" },
    });
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="deployment" />);
    expect(section("Live Strengths").getByText(/Good: 88% deployment percentile/)).toBeTruthy();
    for (const name of ["Broad", "Conflicting role", "Unnamed", "Older edition"]) {
      expect(section("Live Strengths").queryByText(new RegExp(name))).toBeNull();
      expect(within(bar(name)).getByText(/^No Deployment value(?: · .+)?$/)).toBeTruthy();
      expect(within(bar(name)).getByText("–", { exact: true })).toBeTruthy();
    }
  });

  it("does not infer no weaknesses when some or all Deployment evidence is unavailable", () => {
    const mixed = inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Good", 85, inventedScope(85)),
      points_per_60: inventedCell("points_per_60", "Missing", 90, null),
    });
    const { rerender } = render(<PlayerSnapshotPanel payload={mixed} selectedPlayerId={1} rankMode="deployment" />);
    expect(section("Weak Spots").getByText("No sub-40th percentile weak spot among the stats with a value. No Deployment value: Missing. Weak spots cannot be ruled out.")).toBeTruthy();
    expect(section("Profile Read").getByText(/No Deployment value: Missing\. Weak spots cannot be ruled out\./)).toBeTruthy();
    expect(screen.queryByText(/no major weak spot|No sub-40th percentile weak spot appears in the visible metric set/)).toBeNull();
    rerender(<PlayerSnapshotPanel payload={inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Missing", 90, null),
    })} selectedPlayerId={1} rankMode="deployment" />);
    expect(section("Profile Read").getByText("No Deployment value: Missing. Weak spots cannot be ruled out.")).toBeTruthy();
    expect(section("Weak Spots").getByText("No Deployment value: Missing. Weak spots cannot be ruled out.")).toBeTruthy();
    expect(section("Weak Spots").queryByText(/among the stats with a value/)).toBeNull();
    expect(section("Live Strengths").queryByText(/Missing:/)).toBeNull();
    expect(screen.queryByText(/no major weak spot|No sub-40th percentile weak spot appears in the visible metric set/)).toBeNull();
  });

  it("switches scopes without substituting the other cohort or modifying input ranks", () => {
    const data = inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Only Deployment", 99, inventedScope(90), null),
      points_per_60: inventedCell("points_per_60", "Only Overall", 99, null, inventedScope(20, "all", 80, 100)),
    });
    const frozen = JSON.stringify(data);
    const { rerender } = render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="deployment" />);
    expect(section("Live Strengths").getByText(/Only Deployment: 90% deployment percentile/)).toBeTruthy();
    expect(section("Live Strengths").queryByText(/Only Overall:/)).toBeNull();
    rerender(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="overall" />);
    expect(section("Weak Spots").getByText(/Only Overall: 20% overall percentile, rank 80 of 100/)).toBeTruthy();
    expect(section("Live Strengths").queryByText(/Only Deployment:/)).toBeNull();
    expect(within(bar("Only Deployment")).getByText("No Overall value · 99% among all skaters")).toBeTruthy();
    expect(JSON.stringify(data)).toBe(frozen);
  });

  it("labels rather than promotes an indistinguishable selected-team current-cohort fallback", () => {
    const raw = inventedCell("goals_per_60", "Only current team line", 97, null, inventedScope(97, "8100", 1, 100));
    const data = inventedProfile({ goals_per_60: raw });
    data.rows[0].peerGroup = { type: "team", key: "8100" };
    data.request = { ...data.request, teamId: 8100, deployment: "L1", peerGroupType: "team" };
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="overall" />);
    expect(section("Live Strengths").queryByText(/Only current team line:/)).toBeNull();
    expect(within(bar("Only current team line")).getByText("No Overall value · 97% among his team's first line")).toBeTruthy();
  });
});

describe("snapshot explicit context controls", () => {
  it("does not mistake a forwards current-cohort percentile for the requested all-skater Overall scope", () => {
    const data = inventedProfile({
      goals_per_60: inventedCell("goals_per_60", "Narrow cohort", 96, null, inventedScope(96, "forward", 1, 100)),
    });
    data.rows[0].peerGroup = { type: "position", key: "forward" };
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="overall" />);
    expect(section("Live Strengths").queryByText(/Narrow cohort:/)).toBeNull();
    expect(within(bar("Narrow cohort")).getByText("No Overall value · 96% among forwards")).toBeTruthy();
  });

});

// AVC V018: use the actual default page columns, including producer-shaped
// unscoped composite midranks, unrankable tier and unavailable season luck.
const defaultCompositeKeys = new Set(["offense_rating", "defense_rating", "mcm_score", "beast_tier", "results_luck_index"]);
function defaultProfile() {
  const columns = getDefaultMatrixMetricColumns({ strength: "5v5" });
  expect(columns).toHaveLength(21);
  const cells = Object.fromEntries(columns.map(column => {
    const key = column.metricKey;
    const composite = defaultCompositeKeys.has(key);
    const unranked = key === "beast_tier" || key === "results_luck_index";
    const cell = { ...inventedCell(key, column.fullLabel, composite ? 97 : 60,
      composite ? null : inventedScope(60), composite ? null : inventedScope(60, "all", 40, 100)),
      shortLabel: column.shortLabel, rank: composite ? 3 : 40 };
    if (unranked) { Object.assign(cell, { rank: null, percentile: null }); }
    if (key === "results_luck_index") Object.assign(cell, {availabilityState: "unavailable", availabilityReason: "Season luck unavailable"});
    return [key, cell];
  }));
  return inventedProfile(cells);
}

describe("V018 default-column missing signals and exact Overall ratings", () => {
  it.each(["overall", "deployment"] as const)("does not announce missing values for complete ordinary stats in %s", mode => {
    const data = defaultProfile();
    const frozen = JSON.stringify(data);
    const { rerender } = render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode={mode}/>);
    expect(section("Profile Read").queryByText(/Some stats have no|No (Overall|Deployment) value:|cannot be ruled out/)).toBeNull();
    expect(section("Weak Spots").getByText("No sub-40th percentile weak spot appears in the visible metric set.")).toBeTruthy();
    const offense = within(section("Composite Status").getByText("Offense Rating").closest("article")!);
    if (mode === "overall") {
      expect(section("Live Strengths").getByText(/Offense Rating: 97% overall percentile, rank 3 of 100/)).toBeTruthy();
      expect(offense.getByText("97% among all skaters")).toBeTruthy();
      expect(offense.queryByText(/no Overall value/)).toBeNull();
    } else {
      expect(section("Live Strengths").queryByText(/Offense Rating:/)).toBeNull();
      expect(offense.getByText("97% among all skaters · no Deployment value")).toBeTruthy();
    }
    expect(JSON.stringify(data)).toBe(frozen);
    const missing = structuredClone(data);
    missing.rows[0].metrics.goals_per_60.rankScopes![mode] = null;
    rerender(<PlayerSnapshotPanel payload={missing} selectedPlayerId={1} rankMode={mode}/>);
    const label = mode === "overall" ? "Overall" : "Deployment";
    expect(section("Profile Read").getByText(new RegExp(`No ${label} value: G/60\\. Weak spots cannot be ruled out\\.`))).toBeTruthy();
    expect(section("Weak Spots").getByText(`No sub-40th percentile weak spot among the stats with a value. No ${label} value: G/60. Weak spots cannot be ruled out.`)).toBeTruthy();
    expect(section("Weak Spots").queryByText(/in the visible metric set/)).toBeNull();
  });

  it.each([
    [{position:"F", deployment:"all", teamId:null}, "forwards", true],
    [{position:"all", deployment:"all", teamId:8100}, "his teammates", true],
    [{position:"F", deployment:"all", teamId:8100}, "his team's forwards", true],
    [{position:"all", deployment:"L1", teamId:null}, "first lines across the league", false],
    [{position:"all", deployment:"L1", teamId:8100}, "his team's first line", false],
    [{position:"all", deployment:"PP1", teamId:null}, "his power-play unit", false],
  ] as const)("restores only the exact Overall rating group %j", (filter, group, overall) => {
    const data = defaultProfile();
    Object.assign(data.request, filter);
    const row = data.rows[0];
    row.peerGroup = { type: "all_skaters", key: filter.teamId ? String(filter.teamId) : filter.deployment !== "all" ? filter.deployment : filter.position === "F" ? "F" : "all" };
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="overall"/>);
    const offense = within(section("Composite Status").getByText("Offense Rating").closest("article")!);
    expect(offense.getByText(`97% among ${group}${overall ? "" : " · no Overall value"}`)).toBeTruthy();
    expect(!!section("Live Strengths").queryByText(/Offense Rating: 97% overall percentile/)).toBe(overall);
  });

  it("keeps a real zero Overall composite percentile distinct from missing", () => {
    const data = defaultProfile();
    Object.assign(data.rows[0].metrics.offense_rating, {rank: 100, percentile: 0});
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="overall"/>);
    expect(section("Weak Spots").getByText(/Offense Rating: 0% overall percentile, rank 100 of 100/)).toBeTruthy();
    expect(within(section("Composite Status").getByText("Offense Rating").closest("article")!).getByText("0% among all skaters")).toBeTruthy();
  });
});

describe("V018 optional luck is not a missing ordinary statistic", () => {
  it.each(["overall","deployment"] as const)("keeps optional unavailable luck out of %s missing signals", mode => {
    const data = defaultProfile();
    data.rows[0].metrics.results_luck_index = {
      ...inventedCell("results_luck_index", "Results Luck Index", 97, null, null),
      availabilityState:"unavailable", availabilityReason:"Season luck unavailable",
      rank:null, percentile:null,
    };
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode={mode}/>);
    expect(section("Profile Read").queryByText(/Some stats have no|No (Overall|Deployment) value:|cannot be ruled out/)).toBeNull();
    expect(section("Weak Spots").getByText("No sub-40th percentile weak spot appears in the visible metric set.")).toBeTruthy();
    expect(within(section("Composite Status").getByText("Results Luck Index").closest("article")!).getByText("No "+(mode==="overall"?"Overall":"Deployment")+" value")).toBeTruthy();
  });
});

// REC 56B: reproduce the observed SAX-only gap with invented default columns.
// Other non-key ordinary metrics let us isolate the half threshold independent
// of the Key Metric Percentiles override; hide one/two key columns to produce
// exact half / strictly more-than-half custom visible sets.
const nonKeyOrdinary = ["assists_per_60", "primary_assists_per_60", "on_ice_gf_percentage",
  "expected_shooting_percentage", "sax_percentage", "goals_above_expected",
  "unrealized_xg", "penalties_taken_per_60"];
function gapProfile(mode: "overall" | "deployment", gaps: readonly string[], omit: readonly string[] = []) {
  const data = defaultProfile();
  const metrics = data.rows[0].metrics;
  for (const key of omit) delete metrics[key];
  for (const key of gaps) {
    // REC's 12:05 live-gap observation: SAX is marked available with no
    // reason, value, or rank; each observed scope exists but is empty.
    // For other gaps, leave the opposite scope intact (no borrowing).
    const m = metrics[key];
    expect(m).toBeDefined();
    m.rankScopes![mode] = null;
    if (key === "sax_percentage") {
      Object.assign(m, { availabilityState:"available", availabilityReason:null, rawValue:null,
        formattedValue:null, rank:null, percentile:null, qualifiedPeerCount:0,
        rankScopes:{overall:inventedScope(null,"all",null,0),deployment:inventedScope(null,"all",null,0)} });
    }
  }
  return data;
}

describe.each(["overall", "deployment"] as const)("56B named missing ordinary values in %s", mode => {
  const label = mode === "overall" ? "Overall" : "Deployment";
  function assertMissing(names: string, warning: boolean) {
    const detail = `No ${label} value: ${names}.`;
    const profile = section("Profile Read").getByText((text) => text.includes(detail));
    expect(profile.textContent).toContain(detail);
    expect(profile.textContent?.includes("Weak spots cannot be ruled out.")).toBe(warning);
    expect(section("Weak Spots").getByText(`No sub-40th percentile weak spot among the stats with a value. ${detail}${warning ? " Weak spots cannot be ruled out." : ""}`)).toBeTruthy();
    expect(profile.textContent).not.toContain("Some stats have no");
    expect(profile.textContent).not.toContain("no major weak spot appears in the visible metric set");
  }

  it("names only SAX% in the 21-column page and never exaggerates uncertainty", () => {
    const data = gapProfile(mode, ["sax_percentage"]);
    // The receipt also reports absent ratings/tier, not ordinary stats.
    // Invented combination only (no claim of actual same-player correlation).
    Object.assign(data.rows[0].metrics.offense_rating, {availabilityState:"unavailable",availabilityReason:"Synthetic missing inputs",rank:null,percentile:null});
    Object.assign(data.rows[0].metrics.beast_tier, {availabilityState:"unavailable",availabilityReason:"Synthetic missing inputs"});
    const frozen = JSON.stringify(data);
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode={mode}/>);
    assertMissing("SAX%", false);
    expect(section("Profile Read").queryByText(/Weak spots cannot be ruled out/)).toBeNull();
    expect(section("Weak Spots").queryByText(/Weak spots cannot be ruled out/)).toBeNull();
    expect(JSON.stringify(data)).toBe(frozen);
  });

  it("warns when G/60, a displayed key metric, is missing even at 1/17", () => {
    render(<PlayerSnapshotPanel payload={gapProfile(mode, ["goals_per_60"])} selectedPlayerId={1} rankMode={mode}/>);
    assertMissing("G/60", true);
  });

  it("lists first three ordered short labels and remainder exactly at 8/17, 8/16 and 8/15", () => {
    const {rerender} = render(<PlayerSnapshotPanel payload={gapProfile(mode, [...nonKeyOrdinary].reverse())} selectedPlayerId={1} rankMode={mode}/>);
    const names = "A1+A2/60, A1/60, oiGF% and 5 more";
    assertMissing(names, false); // 8/17 default
    rerender(<PlayerSnapshotPanel payload={gapProfile(mode, nonKeyOrdinary, ["blocks_per_60"])} selectedPlayerId={1} rankMode={mode}/>);
    assertMissing(names, false); // exactly half: 8 of 16, no missing displayed key
    rerender(<PlayerSnapshotPanel payload={gapProfile(mode, nonKeyOrdinary, ["blocks_per_60", "hits_per_60"])} selectedPlayerId={1} rankMode={mode}/>);
    assertMissing(names, true); // strictly more than half: 8/15, no missing displayed key
  });

  it("names exactly three missing stats in column order with no remainder", () => {
    render(<PlayerSnapshotPanel payload={gapProfile(mode, ["sax_percentage", "on_ice_gf_percentage", "assists_per_60"])} selectedPlayerId={1} rankMode={mode}/>);
    assertMissing("A1+A2/60, oiGF%, SAX%", false);
  });

  it("keeps true zero a weakness, names SAX% in the profile, and doesn't call known weakness absent", () => {
    const data = gapProfile(mode, ["sax_percentage"]);
    const zero = data.rows[0].metrics.blocks_per_60.rankScopes![mode]!;
    Object.assign(zero, {rank:zero.qualifiedPeerCount, percentile:0});
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode={mode}/>);
    expect(section("Profile Read").getByText(/weakest visible area is.*0%/)).toBeTruthy();
    expect(section("Profile Read").getByText(/No (Overall|Deployment) value: SAX%\./)).toBeTruthy();
    expect(section("Weak Spots").getByText(/0% (overall|deployment) percentile/)).toBeTruthy();
    expect(section("Weak Spots").queryByText(/No sub-40th/)).toBeNull();
  });
});

describe.each(["overall","deployment"] as const)("56B R2 all ordinary values blank in %s", mode => {
  it("starts Weak Spots with named gaps, not a claim about nonexistent ordinary values", () => {
    const data = defaultProfile();
    for (const cell of Object.values(data.rows[0].metrics)) {
      if (defaultCompositeKeys.has(cell.metricKey)) continue;
      cell.rankScopes![mode]=null;
    }
    render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode={mode}/>);
    const label = mode==="overall"?"Overall":"Deployment";
    const detail=`No ${label} value: G/60, P/60, ixG/60 and 14 more. Weak spots cannot be ruled out.`;
    expect(section("Weak Spots").getByText(detail)).toBeTruthy();
    expect(section("Weak Spots").queryByText(/No sub-40th percentile/)).toBeNull();
    expect(section("Profile Read").getByText((value)=>value.includes(detail))).toBeTruthy();
  });
});

it("T28 shows the confirmed BEAST rule sentence exactly once for 5v5 only", () => {
  const sentence = /At 5-on-5, power-play points don't count, so a skater needs four of six categories instead of four of seven\./;
  const {rerender} = render(<PlayerSnapshotPanel payload={payload} selectedPlayerId={1} />);
  expect(screen.getAllByText(sentence)).toHaveLength(1);
  rerender(<PlayerSnapshotPanel payload={{...payload,request:{...payload.request,strength:"all"}}} selectedPlayerId={1} />);
  expect(screen.queryByText(sentence)).toBeNull();
});

it.each(["BEAST", "BEAST+"])("T28 R2 5v5 %s card never contradicts the approved rule", tier => {
  const row={...payload.rows[0],composite:{...payload.rows[0].composite!,beastTier:tier,mcmScore:88}};
  const fixture={...payload,rows:[row]};
  const sentence=/At 5-on-5, power-play points don't count, so a skater needs four of six categories instead of four of seven\./;
  const contradiction=/PP points included when PP rows are available/;
  const {rerender}=render(<PlayerSnapshotPanel payload={fixture} selectedPlayerId={1}/>);
  expect(screen.getAllByText(sentence)).toHaveLength(1);
  expect(screen.queryByText(contradiction)).toBeNull();
  for(const strength of ["all","pp"] as const) {
    rerender(<PlayerSnapshotPanel payload={{...fixture,request:{...fixture.request,strength}}} selectedPlayerId={1}/>);
    expect(screen.queryByText(sentence)).toBeNull();
    expect(screen.getByText(contradiction)).toBeTruthy();
  }
});

it("keeps hidden tiny-peer scores out of the qualitative read, while retaining the numeric-data object", () => {
  const data = inventedProfile({
    goals_per_60: inventedCell("goals_per_60","Hidden best",99,inventedScope(99,"L1",1,4)),
    points_per_60: inventedCell("points_per_60","Known signal",80,inventedScope(80,"L1",2,5)),
    hits_per_60: inventedCell("hits_per_60","Hidden weak",0,inventedScope(0,"L1",4,4)),
  });
  const frozen=JSON.stringify(data);
  render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="deployment"/>);
  expect(section("Profile Read").getByText(/Best live signal is Known signal/)).toBeTruthy();
  expect(section("Profile Read").getByText(/5 qualified peers/)).toBeTruthy();
  expect(section("Profile Read").queryByText(/Best live signal is Hidden best/)).toBeNull();
  expect(section("Weak Spots").getByText(/Weak spots cannot be ruled out/)).toBeTruthy();
  expect(section("Live Strengths").queryByText(/Hidden best:/)).toBeNull();
  expect(section("Weak Spots").queryByText(/Hidden weak:/)).toBeNull();
  expect(within(bar("Hidden best")).getByText("N/A")).toBeTruthy();
  expect(within(bar("Hidden weak")).getByText("N/A")).toBeTruthy();
  expect(JSON.stringify(data)).toBe(frozen);
});

it("does not claim best or no weakness when every percentile is suppressed", () => {
  const data = inventedProfile({goals_per_60: inventedCell("goals_per_60","Hidden only",99,inventedScope(99,"L1",1,4))});
  render(<PlayerSnapshotPanel payload={data} selectedPlayerId={1} rankMode="deployment"/>);
  expect(section("Profile Read").queryByText(/Best live signal/)).toBeNull();
  expect(section("Weak Spots").getByText(/Weak spots cannot be ruled out/)).toBeTruthy();
  expect(within(bar("Hidden only")).getByText("N/A")).toBeTruthy();
});

it("T68 offense score describes the actual returned cohort, not the display selection", () => {
  for(const [type,key,label] of [["all_skaters","all_skaters","all skaters"],["deployment","L2","skaters with similar on-ice roles"],["position","F","skaters in the same position group"],["team","1","skaters on the same team"],[undefined,undefined,"an unverified comparison group"]] as const){
    const next=structuredClone(payload);
    Object.assign(next.rows[0].composite!,{peerGroupType:type,peerGroupKey:key});
    const view=render(<PlayerSnapshotPanel payload={next} selectedPlayerId={1}/>);
    expect(screen.getByText("91.4")).toBeTruthy();
    expect(screen.getByText(new RegExp("0–100 score based on percentiles compared with "+label+" \\(not a percentile itself\\)"))).toBeTruthy();
    view.unmount();
  }
});

it("H672 visitor composite snapshot does not expose internal source or method identifiers", () => {
  render(<PlayerSnapshotPanel payload={payload} selectedPlayerId={1}/>);
  const panel=screen.getByLabelText("Player snapshot");
  expect(panel.textContent).toContain("FHFH composite ratings");
  expect(panel.textContent).not.toMatch(/skater_composite_ratings|contextual_composites_v1/);
});
