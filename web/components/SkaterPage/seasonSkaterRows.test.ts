import { describe, expect, it } from "vitest";

import { fetchSeasonSkaterRowsPage } from "./seasonSkaterRows";

type Call = Array<[string, ...unknown[]]>;

function fakeClient(rows: Array<Record<string, unknown>>, error: unknown = null) {
  const calls: Call[] = [];
  const client = {
    from: (table: string) => {
      const call: Call = [["from", table]];
      calls.push(call);
      const builder: any = {};
      for (const method of ["select", "eq", "gt", "gte", "lte", "or", "order", "limit"]) {
        builder[method] = (...args: unknown[]) => {
          call.push([method, ...args]);
          return builder;
        };
      }
      builder.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: rows, count: rows.length, error }).then(resolve);
      return builder;
    }
  };
  return { client, calls };
}

const row = (date: string, playerId: number) => ({ date, player_id: playerId, season_id: 20262027, games_played: 1 });

describe("fetchSeasonSkaterRowsPage", () => {
  it("bounds the first page to a given date in the season, orders by player_id, never by id", async () => {
    const { client, calls } = fakeClient([row("2026-10-07", 1), row("2026-10-07", 2)]);

    const page = await fetchSeasonSkaterRowsPage(client, 20262027, { date: "2026-10-07", playerId: 0 }, 2);

    const call = calls[0];
    expect(call).toContainEqual(["from", "wgo_skater_stats"]);
    expect(call).toContainEqual(["eq", "season_id", 20262027]);
    expect(call).toContainEqual(["gt", "games_played", 0]);
    expect(call).toContainEqual(["eq", "date", "2026-10-07"]);
    expect(call).toContainEqual(["order", "player_id", { ascending: true }]);
    expect(call.some(([method, column]) => method === "order" && column === "id")).toBe(false);
    expect(call).toContainEqual(["limit", 2]);
    expect(call.some(([method]) => method === "or")).toBe(false);
    expect(page).toMatchObject({
      hasMore: false, count: 2,
      nextCursor: null
    });
  });

  it("starts the next page strictly after the cursor", async () => {
    const { client, calls } = fakeClient([row("2026-10-07", 8478403)]);

    const page = await fetchSeasonSkaterRowsPage(
      client,
      20262027,
      { date: "2026-10-07", playerId: 8478402 },
      900
    );

    expect(calls[0]).toContainEqual(["eq", "date", "2026-10-07"]);
    expect(calls[0]).toContainEqual(["gt", "player_id", 8478402]);
    expect(calls[0].some(([method]) => method === "or")).toBe(false);
    expect(page).toEqual({ rows: [row("2026-10-07", 8478403)], count:1, hasMore: false, nextCursor: null });
  });

  it("throws the API error and skips an invalid season id", async () => {
    const failing = fakeClient([], { message: "timeout" });
    await expect(
      fetchSeasonSkaterRowsPage(failing.client, 20262027, { date: "2026-10-07", playerId: 0 }, 200)
    ).rejects.toEqual({ message: "timeout" });

    const invalid = fakeClient([]);
    await expect(
      fetchSeasonSkaterRowsPage(invalid.client, 2026, null, 200)
    ).resolves.toEqual({ rows: [], count:0, hasMore: false, nextCursor: null });
    expect(invalid.calls).toHaveLength(0);
  });
});
