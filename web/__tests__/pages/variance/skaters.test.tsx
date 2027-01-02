import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import VarianceSkatersPage from "pages/variance/skaters";

const { from, allRows } = vi.hoisted(() => ({ from: vi.fn(), allRows: vi.fn() }));
vi.mock("lib/supabase", () => ({ default: { from } }));
vi.mock("components/SkaterPage/seasonSkaterRows", () => ({
  fetchSeasonSkaterRows: allRows
}));

const mapView = "yahoo_nhl_player_map_read";
const historyView = "yahoo_players_with_normalized_history";
const key = "999.p.42";
const nhl = 9800001;
const game = (id: number, date = "2026-12-16") => ({
  player_id: id, player_name: `Skater ${id}`, date, games_played: 1, goals: 1
});
const link = (id: number, yahooKey: string | null) => ({
  nhl_player_id: String(id), yahoo_player_id: yahooKey
});
const observed = {
  player_key: key, player_id: "42", season: 2026, percent_ownership: 64,
  normalized_ownership_timeline: [{ date: "2026-12-16", value: 72 }],
  average_draft_pick: 25, percent_drafted: 95
};
const collision = {
  ...observed, player_id: String(nhl), player_key: `999.p.${nhl}`,
  normalized_ownership_timeline: [{ date: "2026-12-16", value: 13 }]
};

type Row = Record<string, unknown>;
type Links = Row[] | ((page: number) => Row[]);
type Fixture = {
  links?: Links;
  reverseLinks?: Links;
  players?: Row[];
  pages?: number[][];
  fault?: { column: string; kind: string; page?: number };
};

async function load({
  links = [link(nhl, key)], reverseLinks = links, players = [observed], pages = [[nhl]], fault
}: Fixture = {}) {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLElement.prototype.scrollTo = vi.fn();
  // Preserve the old physical 200/1000 WGO boundaries in small invented
  // multi-batch fixtures, using distinct irrelevant filler appearances so
  // the unchanged Yahoo identity batching receives its former target groups.
  const fullRows = pages.flatMap((ids,i) => {
    const relevant = ids.flatMap(id => [game(id, "2026-12-09"), game(id)]);
    const target = i===0 ? 200 : 1000;
    const filler = i+1<pages.length ? Array.from({length:Math.max(0,target-relevant.length)},(_,n)=>{
      const d=new Date(Date.UTC(2026,8,1+Math.floor(n/6)));
      return game(9900000+i*10+(n%6),d.toISOString().slice(0,10));
    }) : [];
    return [...filler,...relevant];
  });
  allRows.mockResolvedValue(fullRows);
  let yahooBatch = 0;
  vi.stubEnv("NODE_ENV","development");
  const lookups: Array<[string, string, string[]]> = [];
  from.mockImplementation((table: string) => {
    if (table === "wgo_skater_stats_totals") {
      return {
        select() { return this; }, not() { return this; }, order() { return this; },
        limit() { return this; }, maybeSingle: () => ({ data: { season: 20262027 } })
      };
    }
    if (table === "yahoo_matchup_weeks") {
      return {
        select() { return this; }, eq() { return this; },
        order: () => ({ data: [
          { season: "2026", week: 9, start_date: "2026-12-07", end_date: "2026-12-13" },
          { season: "2026", week: 10, start_date: "2026-12-14", end_date: "2026-12-20" }
        ] })
      };
    }
    if (table !== mapView && table !== historyView) throw new Error(table);
    const forPage = (source: Links) =>
      typeof source === "function" ? source(yahooBatch) : source;
    let rows = table === mapView ? [] : players;
    let fields: string[], filter: string, countRequested: boolean;
    // Honor projection and predicates. Returning canned rows would hide a wrong ID column.
    return {
      select(columns: string, options?: { count: string }) {
        fields = columns.split(",").map(field => field.trim());
        countRequested = options?.count === "exact";
        return this;
      },
      eq(column: string, value: unknown) {
        rows = rows.filter(row => row[column] === value);
        return this;
      },
      in(column: string, ids: string[]) {
        filter = column;
        if (column === "nhl_player_id") { yahooBatch++; rows = forPage(links); }
        if (column === "yahoo_player_id") rows = forPage(reverseLinks);
        lookups.push([table, column, ids]);
        rows = rows.filter(row => ids.includes(String(row[column])));
        return this;
      },
      then(resolve: (value: unknown) => void) {
        const issue = fault?.column === filter && (!fault.page || fault.page === yahooBatch)
          ? fault.kind : undefined;
        const data = rows.map(row => Object.fromEntries(fields.map(field => {
          const [alias, name = alias] = field.split(":");
          return [alias, row[name] ?? null];
        })));
        resolve({
          error: issue === "error" ? new Error("Read failed") : null,
          data: issue === "error" ? null : data,
          count: countRequested && issue !== "missing" ? data.length + Number(issue === "cut") : null
        });
      }
    };
  });
  render(<VarianceSkatersPage />);
  await screen.findByText(`Skater ${pages.at(-1)![0]}`);
  return lookups;
}

function cells(id = nhl) {
  return Array.from(screen.getByText(`Skater ${id}`).closest("tr")!.cells, cell => cell.textContent);
}

const originalScrollTo = HTMLElement.prototype.scrollTo;
afterEach(() => {
  cleanup();
  HTMLElement.prototype.scrollTo = originalScrollTo;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("Skater Variance Yahoo context", () => {
  it("reverses the exact seasonal key, not the Yahoo ID or a chance NHL-number match", async () => {
    const queries = await load({ players: [collision, observed] });
    expect(cells()[4]).toBe("72.0%");
    expect(cells()).toContain("70-79%");
    expect(queries).toContainEqual([historyView, "player_key", [key]]);
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByText("Relative to ADP"));
    expect(cells()[4]).toBe("25.0");
  });

  it("does not substitute another player's 13% when the expected observation is absent", async () => {
    await load({ players: [collision] });
    expect(cells()).toContain("Ownership unavailable");
    expect(screen.getByText(/Yahoo rows 0/)).toBeTruthy();
  });

  it("ignores the same number in a different season and keeps the latest weekly mean", async () => {
    const old = { ...observed, player_key: "998.p.42", season: 2025 };
    await load({
      links: [link(nhl, old.player_key), link(nhl, key), link(nhl, key)],
      players: [old, { ...observed, player_id: null, normalized_ownership_timeline: [
        { date: "2026-12-09", value: 41 }, { date: "2026-12-15", value: 60 },
        { date: "2026-12-16", value: 84 }
      ] }]
    });
    expect(cells()).toContain("72.0%");
    expect(screen.getByText(/Yahoo rows 1/)).toBeTruthy();
  });

  it("never uses the preceding season alone", async () => {
    await load({ players: [{ ...observed, player_id: key, season: 2025 }] });
    expect(cells()).toContain("Ownership unavailable");
  });

  it("leaves a key with two NHL owners unavailable even across game pages", async () => {
    // Even an ID equal to the key cannot resolve conflicting owners.
    await load({
      links: [link(nhl, key), link(nhl + 1, key)], pages: [[nhl], [nhl + 1]],
      players: [{ ...observed, player_id: key }]
    });
    for (const id of [nhl, nhl + 1]) expect(cells(id)).toContain("Ownership unavailable");
    expect(screen.getByText(/Yahoo rows 0/)).toBeTruthy();
  });

  it("rejects a shared key even if the other owner has no loaded game", async () => {
    await load({
      links: [link(nhl, key), link(nhl + 1, key)],
      players: [{ ...observed, player_id: key }]
    });
    expect(cells()).toContain("Ownership unavailable");
  });

  it("does not pick a winner when a forward conflict disappears on the reverse read", async () => {
    await load({
      links: [link(nhl, key), link(nhl + 1, key)], reverseLinks: [link(nhl, key)],
      pages: [[nhl, nhl + 1]]
    });
    expect(cells()).toContain("Ownership unavailable");
    expect(cells(nhl + 1)).toContain("Ownership unavailable");
  });

  it("rejects two distinct in-season keys for one NHL skater", async () => {
    await load({
      links: [link(nhl, key), link(nhl, "999.p.43")],
      players: [{ ...observed, player_id: key }, { ...observed, player_key: "999.p.43", player_id: "43" }]
    });
    expect(cells()).toContain("Ownership unavailable");
  });

  const secondKey = "999.p.43";
  const zeroKey = "999.p.44";
  const replies = [
    observed,
    { ...observed, player_key: secondKey, player_id: "43", percent_ownership: 18, normalized_ownership_timeline: [] },
    { ...observed, player_key: zeroKey, player_id: "44", percent_ownership: 0, normalized_ownership_timeline: [] }
  ];

  function expectOnlyZeroKept() {
    expect(cells()).toContain("Ownership unavailable");
    expect(cells(nhl + 1)).toContain("Ownership unavailable");
    expect(cells(nhl + 2)[4]).toBe("0.0%");
    expect(screen.getByText(/Yahoo rows 1/)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByText("Relative to ADP"));
    expect(cells()[4]).toBe("N/A");
    expect(cells(nhl + 1)[4]).toBe("N/A");
    expect(cells(nhl + 2)[4]).toBe("25.0");
  }

  it.each([
    { when: "in one batch", pages: [[nhl, nhl + 1, nhl + 2]] },
    { when: "on a later game page", pages: [[nhl, nhl + 2], [nhl + 1]] }
  ])("rejects a second in-season key observed only in reverse $when", async ({ pages }) => {
    await load({
      pages, players: replies,
      links: [link(nhl, key), link(nhl + 1, secondKey), link(nhl + 2, zeroKey)],
      reverseLinks: [link(nhl, key), link(nhl, secondKey), link(nhl + 2, zeroKey)]
    });
    expectOnlyZeroKept();
  });

  it("withdraws a previously matched key when both reads now assign it to another skater", async () => {
    await load({
      pages: [[nhl, nhl + 2], [nhl + 1]],
      links: page => [link(page === 1 ? nhl : nhl + 1, key), link(nhl + 2, zeroKey)],
      players: replies
    });
    expectOnlyZeroKept();
  });

  it("removes the final retained row when a later page disputes its key", async () => {
    await load({
      pages: [[nhl], [nhl + 1]],
      links: page => [link(page === 1 ? nhl : nhl + 1, key)]
    });
    expect(screen.getByText(/Yahoo rows 0/)).toBeTruthy();
    expect(cells()).toContain("Ownership unavailable");
    expect(cells(nhl + 1)).toContain("Ownership unavailable");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not fetch by number when there is no valid key", async () => {
    const queries = await load({ links: [link(nhl, null), link(nhl, "42")], players: [observed, collision] });
    expect(cells()).toContain("Ownership unavailable");
    expect(queries.some(([table]) => table === historyView)).toBe(false);
  });

  it("keeps a genuine 0% snapshot with empty history", async () => {
    await load({ players: [{ ...observed, normalized_ownership_timeline: [], percent_ownership: 0 }] });
    expect(cells()[4]).toBe("0.0%");
    expect(cells()).toContain("0-9%");
  });

  it("preserves the verified first page if a later history read is cut short", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await load({
      links: [link(nhl, key), link(nhl + 1, "999.p.43")],
      players: [observed, { ...observed, player_key: "999.p.43", player_id: "43" }],
      pages: [[nhl], [nhl + 1]], fault: { column: "player_key", kind: "cut", page: 2 }
    });
    expect(cells()[4]).toBe("72.0%");
    expect(cells(nhl + 1)).toContain("Ownership unavailable");
    expect(screen.getByRole("status").textContent).toMatch(/Yahoo.*incomplete/);
  });

  it.each([
    ["nhl_player_id", "error"], ["nhl_player_id", "cut"],
    ["player_key", "error"], ["player_key", "cut"], ["player_key", "missing"],
    ["yahoo_player_id", "error"], ["yahoo_player_id", "cut"]
  ])("discloses the %s read problem (%s) without using partial rows", async (column, kind) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await load({ fault: { column, kind } });
    expect(cells()).toContain("Ownership unavailable");
    expect(screen.getByRole("status").textContent).toMatch(/Yahoo.*incomplete/);
  });
});
