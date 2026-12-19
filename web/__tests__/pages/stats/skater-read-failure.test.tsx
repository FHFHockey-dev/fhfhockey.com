import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Offline fixture: the skater totals read fails; goalie totals, players and
// standings succeed. No database or provider is reached.
const database = vi.hoisted(() => ({
  failingTables: new Set<string>(),
  tables: {} as Record<string, Array<Record<string, any>>>
}));

vi.mock("lib/supabase", () => {
  class Query {
    private filters: Array<{ op: string; column: string; value: any }> = [];
    private orders: Array<{ column: string; ascending: boolean }> = [];
    private rowLimit: number | null = null;
    private rowRange: [number, number] | null = null;
    constructor(private readonly table: string) {}
    select() {
      return this;
    }
    eq(column: string, value: any) {
      this.filters.push({ op: "eq", column, value });
      return this;
    }
    lte(column: string, value: any) {
      this.filters.push({ op: "lte", column, value });
      return this;
    }
    in(column: string, value: any[]) {
      this.filters.push({ op: "in", column, value });
      return this;
    }
    order(column: string, options?: { ascending?: boolean }) {
      this.orders.push({ column, ascending: options?.ascending !== false });
      return this;
    }
    limit(value: number) {
      this.rowLimit = value;
      return this;
    }
    range(from: number, to: number) {
      this.rowRange = [from, to];
      return this;
    }
    then(onfulfilled?: (value: any) => any, onrejected?: (reason: any) => any) {
      if (database.failingTables.has(this.table)) {
        return Promise.resolve({
          data: null,
          error: { message: `canceling statement due to statement timeout (${this.table})` }
        }).then(onfulfilled, onrejected);
      }
      let rows = [...(database.tables[this.table] ?? [])];
      for (const filter of this.filters) {
        rows = rows.filter((row) =>
          filter.op === "eq"
            ? row[filter.column] === filter.value
            : filter.op === "lte"
              ? row[filter.column] <= filter.value
              : filter.value.includes(row[filter.column])
        );
      }
      for (const order of [...this.orders].reverse()) {
        rows.sort((left, right) => {
          const comparison =
            left[order.column] < right[order.column]
              ? -1
              : left[order.column] > right[order.column]
                ? 1
                : 0;
          return order.ascending ? comparison : -comparison;
        });
      }
      if (this.rowLimit != null) rows = rows.slice(0, this.rowLimit);
      if (this.rowRange) rows = rows.slice(this.rowRange[0], this.rowRange[1] + 1);
      return Promise.resolve({ data: rows, error: null }).then(onfulfilled, onrejected);
    }
  }
  return { default: { from: (table: string) => new Query(table) } };
});

vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: vi.fn(async () => ({ seasonId: 20262027 })),
  getTeams: vi.fn(async () => [])
}));
vi.mock("lib/NHL/client", () => ({ getCurrentSeason: vi.fn() }));

vi.mock("next/image", () => ({
  default: ({
    priority: _priority,
    fill: _fill,
    alt = "",
    ...props
  }: React.ImgHTMLAttributes<HTMLImageElement> & {
    fill?: boolean;
    priority?: boolean;
  }) => React.createElement("img", { ...props, alt })
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  )
}));
vi.mock("components/StatsPage/MobileTeamList", () => ({ default: () => null }));
vi.mock("components/StatsPage/PlayerSearchBar", () => ({ default: () => null }));
vi.mock("components/GoalieShareChart", () => ({ default: () => null }));

import StatsPage, { getServerSideProps } from "pages/stats";

const goalieRow = (goalie_id: number, wins: number, save_pct: number) => ({
  goalie_id,
  goalie_name: `Goalie ${goalie_id}`,
  team_abbrevs: "BOS",
  season_id: 20262027,
  wins,
  save_pct,
  goals_against_avg: 2 + goalie_id / 100,
  quality_starts_pct: 0.5,
  games_played: 10
});

beforeEach(() => {
  database.failingTables = new Set(["wgo_skater_stats_totals"]);
  database.tables = {
    wgo_goalie_stats_totals: [
      goalieRow(31, 9, 0.921),
      goalieRow(32, 7, 0.915),
      goalieRow(33, 5, 0.902)
    ],
    players: [31, 32, 33].map((id) => ({ id, image_url: "", sweater_number: id })),
    nhl_standings_details: Array.from({ length: 32 }, (_, index) => ({
      season_id: 20262027,
      date: "2026-12-18",
      team_abbrev: `T${String(index).padStart(2, "0")}`,
      games_played: 20
    }))
  };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const loadProps = async () => {
  const result = (await getServerSideProps()) as { props: any };
  return result.props;
};

describe("Stats page: a failed skater read keeps healthy goalie boards", () => {
  it("returns every goalie board from its own successful read", async () => {
    const props = await loadProps();

    expect(props.pointsLeaders).toEqual([]);
    expect(props.skaterLeadersByPosition).toEqual({});
    expect(props.goalieLeadersWins.map((goalie: any) => goalie.goalie_id)).toEqual([
      31, 32, 33
    ]);
    expect(props.goalieLeadersSavePct.map((goalie: any) => goalie.goalie_id)).toEqual([
      31, 32, 33
    ]);
    expect(props.goalieLeadersGAA).toHaveLength(3);
    expect(props.goalieLeadersQS).toHaveLength(3);
    expect(props.goalieQualifier).toEqual({
      status: "known",
      seasonId: 20262027,
      minGames: 5,
      meanTeamGames: 20
    });
    expect(props.goalieSeasonLabel).toBe("2026-27");
  });

  it("renders the goalie leaders on the page", async () => {
    const props = await loadProps();
    render(<StatsPage {...props} />);

    const goalieSection = screen.getByRole("complementary", {
      name: /Goaltender Statistics/i
    });
    expect(within(goalieSection).getAllByText("Goalie 31").length).toBeGreaterThan(0);
    expect(within(goalieSection).queryByText("No goalie data available.")).toBeNull();
  });

  it("still uses the fallback goalie season and its own qualifier", async () => {
    database.tables.wgo_goalie_stats_totals = database.tables.wgo_goalie_stats_totals.map(
      (row) => ({ ...row, season_id: 20252026 })
    );
    database.tables.nhl_standings_details = database.tables.nhl_standings_details.map(
      (row) => ({ ...row, season_id: 20252026, games_played: 82 })
    );
    const props = await loadProps();

    expect(props.goalieSeasonLabel).toBe("2025-26");
    expect(props.goalieQualifier).toMatchObject({ status: "known", seasonId: 20252026, minGames: 20 });
    expect(props.goalieLeadersWins).toHaveLength(0); // 10 GP < 20 GP qualifier
  });

  it("keeps empty goalie boards when the goalie read also fails", async () => {
    database.failingTables.add("wgo_goalie_stats_totals");
    const props = await loadProps();

    expect(props.goalieLeadersWins).toEqual([]);
    expect(props.goalieLeadersSavePct).toEqual([]);
  });
});
