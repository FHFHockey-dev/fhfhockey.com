import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ContextualRankingApiRow,
  ContextualRankingsRequest,
} from "lib/rankings/rankingTypes";

import RankingsTable from "./RankingsTable";

afterEach(() => {
  cleanup();
});

const request: ContextualRankingsRequest = {
  entity: "skaters",
  season: 20252026,
  asOfDate: null,
  window: "last10",
  position: "F",
  deployment: "L3",
  strength: "ev",
  metric: "goals_per_60",
  minGp: 1,
  minToiSeconds: 300,
  teamId: null,
  peerGroupType: "deployment",
  sort: "percentile",
  direction: "desc",
  limit: 100,
  entityIds: null,
};

const row: ContextualRankingApiRow = {
  entity: {
    id: 1,
    name: "Matt Savoie",
    position: "C",
    positionGroup: "forward",
    imageUrl: null,
  },
  team: {
    id: 7,
    abbreviation: "BUF",
    name: "Buffalo Sabres",
  },
  deployment: {
    ev: "L3",
    pp: "PP2",
    pk: null,
    confidence: "medium",
  },
  sample: {
    gamesPlayed: 9,
    toiSeconds: 5400,
    toiPerGameSeconds: 600,
    confidence: "medium",
    minimumSampleMet: true,
  },
  metric: {
    key: "goals_per_60",
    value: 1.44,
    formattedValue: "1.44",
    rawRank: 3,
    percentile: 89.2,
    qualifiedPeerCount: 22,
  },
  peerGroup: {
    type: "deployment",
    key: "L3",
  },
  tags: ["L3", "PP2"],
  warnings: ["small_peer_group"],
  explanationItems: ["Rank 3 of 22 in deployment:L3."],
};

describe("RankingsTable", () => {
  it("renders sortable ranking columns, deployment labels, tags, and explanations", () => {
    const onSort = vi.fn();
    render(
      <RankingsTable
        rows={[row]}
        request={request}
        sort="percentile"
        direction="desc"
        isLoading={false}
        onSort={onSort}
      />,
    );

    expect(screen.getByText("Matt Savoie")).toBeTruthy();
    expect(screen.getByText("L3 / PP2")).toBeTruthy();
    expect(screen.getByText("Meets selected minimums")).toBeTruthy();
    expect(screen.queryByText(/Small peer group:/)).toBeNull(); // 22 qualified peers is not a small group.
    expect(screen.queryByText("Soon")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Trend" })).toBeNull();
    const headers = screen.getAllByRole("columnheader");
    const cells = screen.getAllByRole("cell");
    expect(headers).toHaveLength(12);
    expect(cells).toHaveLength(headers.length);
    expect(cells.slice(2, 10).map((cell) => cell.textContent)).toEqual([
      "BUF", "C", "L3 / PP2", "9", "10:00", "1.44", "3", "89%",
    ]);
    expect(headers[10].textContent).toBe("Tags");
    expect(headers[11].textContent).toBe("Details");
    expect(cells[10].textContent).toContain("Meets selected minimums");
    expect(cells[11].textContent).toContain("Explain");

    fireEvent.click(screen.getByRole("button", { name: /Sort by GP/i }));
    expect(onSort).toHaveBeenCalledWith("gp");

    fireEvent.click(screen.getByText("Explain"));
    expect(
      screen.getByText("Window: last 10 player games at EV strength."),
    ).toBeTruthy();
    expect(screen.getByText("Peer group: third-line skaters.")).toBeTruthy();
  });

  it("renders table-contained loading, unavailable, and empty states", () => {
    const onSort = vi.fn();
    const { rerender } = render(
      <RankingsTable
        rows={[]}
        request={request}
        sort="percentile"
        direction="desc"
        isLoading={true}
        onSort={onSort}
      />,
    );

    expect(screen.getByText("Loading rankings...")).toBeTruthy();
    expect(screen.getByRole("cell")).toHaveProperty("colSpan", 12);

    rerender(
      <RankingsTable
        rows={[]}
        request={request}
        sort="percentile"
        direction="desc"
        isLoading={false}
        unavailableMessage="Requested metric is not available."
        onSort={onSort}
      />,
    );
    expect(screen.getByText("Requested metric is not available.")).toBeTruthy();
    expect(screen.getByRole("cell")).toHaveProperty("colSpan", 12);

    rerender(
      <RankingsTable
        rows={[]}
        request={request}
        sort="percentile"
        direction="desc"
        isLoading={false}
        onSort={onSort}
      />,
    );
    expect(
      within(screen.getByRole("table")).getByText("No skaters matched these filters."),
    ).toBeTruthy();
    expect(screen.getByRole("cell")).toHaveProperty("colSpan", 12);

    rerender(
      <RankingsTable rows={[]} request={request} sort="percentile" direction="desc"
        isLoading={false} errorMessage="Invented fetch error." onSort={onSort} />,
    );
    expect(screen.getByText("Invented fetch error.")).toBeTruthy();
    expect(screen.getByRole("cell")).toHaveProperty("colSpan", 12);
  });

  it("shows low-sample warnings without hiding the row", () => {
    render(
      <RankingsTable
        rows={[
          {
            ...row,
            sample: {
              ...row.sample,
              gamesPlayed: 1,
              confidence: "low",
              minimumSampleMet: false,
            },
            metric: {
              ...row.metric,
              rawRank: null,
              percentile: null,
            },
            tags: ["low-sample", "L3"],
            warnings: ["sample_below_minimum"],
          },
        ]}
        request={request}
        sort="percentile"
        direction="desc"
        isLoading={false}
        onSort={vi.fn()}
      />,
    );

    expect(screen.getByText("Matt Savoie")).toBeTruthy();
    expect(screen.getByText("Below selected minimums")).toBeTruthy();
    expect(screen.getByText("low-sample")).toBeTruthy();

    fireEvent.click(screen.getByText("Explain"));
    expect(
      screen.getByText("Sample caveat: minimum GP or TOI was not met before ranking."),
    ).toBeTruthy();
  });

  it("toggles comparison selection when comparison controls are enabled", () => {
    const onToggleComparison = vi.fn();
    render(
      <RankingsTable
        rows={[row]}
        request={request}
        sort="percentile"
        direction="desc"
        isLoading={false}
        onSort={vi.fn()}
        selectedEntityIds={[row.entity.id]}
        onToggleComparison={onToggleComparison}
      />,
    );

    const checkbox = screen.getByRole("checkbox", {
      name: /Compare Matt Savoie/i,
    });
    expect(checkbox).toHaveProperty("checked", true);

    fireEvent.click(checkbox);
    expect(onToggleComparison).toHaveBeenCalledWith(row.entity.id);
  });
});


describe("visitor percentile and sample clarity", () => {
  it.each([[4, "N/A", "Very small peer group: 4 qualified peers"], [5, "99%", "Small peer group: 5 qualified peers"], [9, "99%", "Small peer group: 9 qualified peers"], [10, "99%", null]] as const)("shows the honest percentile and peer count (%i)", (count, label, caveat) => {
    const invented = {...row, warnings: [], explanationItems: [], metric: {...row.metric, rawRank: 1, percentile: 99.6, qualifiedPeerCount: count}};
    const before = JSON.stringify(invented);
    render(<RankingsTable rows={[invented]} request={request} sort="percentile" direction="desc" isLoading={false} onSort={vi.fn()} />);
    const cells = screen.getAllByRole("cell");
    expect(cells.some(cell => cell.textContent === label)).toBe(true);
    if(caveat) expect(screen.getByText(caveat)).toBeTruthy();
    expect(JSON.stringify(invented)).toBe(before);
  });
  it("displays the actual selected-window sample on the low sample badge itself", () => {
    const invented = {...row, sample: {...row.sample, gamesPlayed: 1, toiSeconds: 239, minimumSampleMet:false}};
    render(<RankingsTable rows={[invented]} request={request} sort="percentile" direction="desc" isLoading={false} onSort={vi.fn()} />);
    const badge = screen.getByText("Below selected minimums");
    expect(badge.textContent).toContain("Below selected minimums");
    expect(badge.closest("span")?.parentElement?.textContent).toContain("1 GP · 3:59 TOI");
  });
});
