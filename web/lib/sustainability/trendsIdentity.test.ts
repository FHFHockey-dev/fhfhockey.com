import { describe, expect, it } from "vitest";

import {
  fetchSustainabilityTrendIdentity,
  fetchSustainabilityTrendHistory,
  fetchSustainabilityTrendScores,
  type SustainabilityTrendScoreRow,
} from "./trendsIdentity";

function score(playerId: number): SustainabilityTrendScoreRow {
  return {
    player_id: playerId,
    season_id: 20252026,
    snapshot_date: "2026-03-07",
    position_group: "F",
    window_code: "l10",
    s_raw: 0,
    s_100: 50,
    components: {},
  };
}

function createIdentityClient() {
  const identityChunks: Array<{ table: string; ids: number[] }> = [];
  const rowsByTable: Record<string, any[]> = {
    player_baselines: [
      { player_id: 1, player_name: null, position_code: "F" },
      { player_id: 2, player_name: "Baseline Two", position_code: "D" },
    ],
    players: [
      { id: 1, fullName: "Canonical One", position: "C" },
      { id: 2, fullName: "Canonical Two", position: "D" },
    ],
  };

  const client = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const builder: any = {
        select() {
          return builder;
        },
        eq(column: string, value: unknown) {
          filters[column] = value;
          return builder;
        },
        in(column: string, ids: number[]) {
          identityChunks.push({ table, ids: [...ids] });
          const idColumn = table === "players" ? "id" : "player_id";
          return Promise.resolve({
            data: rowsByTable[table].filter((row) =>
              ids.includes(Number(row[idColumn])),
            ),
            error: null,
          });
        },
      };
      return builder;
    },
  };

  return { client, identityChunks };
}

describe("sustainability trend identity", () => {
  it("uses canonical player names ahead of nullable or stale snapshot baselines", async () => {
    const { client } = createIdentityClient();
    const identity = await fetchSustainabilityTrendIdentity(
      client as any,
      [score(1), score(2)],
      "2026-03-07",
    );

    expect(identity.get(1)).toEqual({
      playerId: 1,
      playerName: "Canonical One",
      positionCode: "C",
    });
    expect(identity.get(2)).toEqual({
      playerId: 2,
      playerName: "Canonical Two",
      positionCode: "D",
    });
  });

  it("chunks every identity lookup to a bounded 200-player request", async () => {
    const { client, identityChunks } = createIdentityClient();
    await fetchSustainabilityTrendIdentity(
      client as any,
      Array.from({ length: 401 }, (_, index) => score(index + 1)),
      "2026-03-07",
    );

    expect(identityChunks).toHaveLength(6);
    expect(identityChunks.every((entry) => entry.ids.length <= 200)).toBe(true);
    expect(
      identityChunks
        .filter((entry) => entry.table === "players")
        .map((entry) => entry.ids.length),
    ).toEqual([200, 200, 1]);
  });

  it("pages score rows until Supabase returns a short page", async () => {
    const pages = [
      Array.from({ length: 1000 }, (_, index) => score(index + 1)),
      [score(1001)],
    ];
    const ranges: Array<[number, number]> = [];
    const client = {
      from() {
        const builder: any = {
          select() {
            return builder;
          },
          eq() {
            return builder;
          },
          order() {
            return builder;
          },
          range(from: number, to: number) {
            ranges.push([from, to]);
            return Promise.resolve({ data: pages.shift() ?? [], error: null });
          },
        };
        return builder;
      },
    };

    const rows = await fetchSustainabilityTrendScores(client as any, {
      snapshotDate: "2026-03-07",
      windowCode: "l10",
    });

    expect(rows).toHaveLength(1001);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  describe("score history", () => {
    type Row = { player_id: number; snapshot_date: string; s_100: number };
    const day = (back: number) =>
      new Date(Date.UTC(2026, 11, 23) - back * 86_400_000).toISOString().slice(0, 10);

    /** Applies the filters, order and 1,000-row cap a real request would get. */
    function historyClient(table: Row[]) {
      const requests: Array<{ ids: number[]; from: string; to: string; rows: number }> = [];
      const client = {
        from() {
          const asked = { ids: [] as number[], from: "", to: "" };
          const builder: any = {
            select: () => builder,
            eq: () => builder,
            order: () => builder,
            in: (_: string, ids: number[]) => ((asked.ids = ids), builder),
            gte: (_: string, date: string) => ((asked.from = date), builder),
            lte: (_: string, date: string) => ((asked.to = date), builder),
            range: (from: number, to: number) => {
              const all = table
                .filter((row) => asked.ids.includes(row.player_id) && row.snapshot_date >= asked.from && row.snapshot_date <= asked.to)
                .sort((a, b) => a.player_id - b.player_id || a.snapshot_date.localeCompare(b.snapshot_date));
              const data = all.slice(from, Math.min(to + 1, from + 1000));
              requests.push({ ...asked, rows: data.length });
              expect(all.length).toBeLessThan(1000);
              return Promise.resolve({ data, error: null });
            },
          };
          return builder;
        },
      };
      return { client: client as any, requests };
    }
    const lastPoints = (table: Row[], id: number, points: number) => {
      const rows = table
        .filter((row) => row.player_id === id && row.snapshot_date >= day(90) && row.snapshot_date <= day(0))
        .sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date))
        .slice(-points)
        .map(({ snapshot_date, s_100 }) => ({ snapshot_date, s_100 }));
      return rows.length ? rows : undefined;
    };

    it("reads only recent days when every player has enough points there", async () => {
      const ids = Array.from({ length: 200 }, (_, index) => index + 1);
      const table = ids.flatMap((player_id) => Array.from({ length: 95 }, (_, back) => ({ player_id, snapshot_date: day(back), s_100: (player_id * 7 + back) % 100 })));
      const { client, requests } = historyClient(table);
      const history = await fetchSustainabilityTrendHistory(client, { playerIds: ids, windowCode: "l10", endDate: day(0), points: 10 });
      for (const id of ids) expect(history.get(id)).toEqual(lastPoints(table, id, 10));
      expect(requests.every((request) => request.from === day(13))).toBe(true);
      expect(requests).toHaveLength(3);
    });

    it("goes back 90 days only for players with too few recent points, and never further", async () => {
      const table: Row[] = [];
      const add = (player_id: number, backs: number[]) => backs.forEach((back) => table.push({ player_id, snapshot_date: day(back), s_100: back }));
      add(1, Array.from({ length: 60 }, (_, back) => back));
      add(2, [0, 1, 2]);
      add(3, [0, 5, 13, 14, 40, 41, 42, 43, 60, 70, 80, 90, 91, 92]);
      add(4, [30, 31]);
      add(5, [91, 100]);
      const { client, requests } = historyClient(table);
      const history = await fetchSustainabilityTrendHistory(client, { playerIds: [1, 2, 3, 4, 5], windowCode: "l10", endDate: day(0), points: 10 });
      for (const id of [1, 2, 3, 4, 5]) expect(history.get(id)).toEqual(lastPoints(table, id, 10));
      expect(requests.map(({ ids, from, to }) => ({ ids, from, to }))).toEqual([
        { ids: [1, 2, 3, 4, 5], from: day(13), to: day(0) },
        { ids: [2, 3, 4, 5], from: day(90), to: day(14) },
      ]);
    });
  });

  it("returns a bounded recent score history for each requested player", async () => {
    const ranges: Array<[number, number]> = [];
    const client = {
      from() {
        const builder: any = {
          select() { return builder; },
          in() { return builder; },
          eq() { return builder; },
          gte() { return builder; },
          lte() { return builder; },
          order() { return builder; },
          range(from: number, to: number) {
            ranges.push([from, to]);
            return Promise.resolve({
              data: [
                { player_id: 1, snapshot_date: "2026-03-19", s_100: 40 },
                { player_id: 1, snapshot_date: "2026-03-20", s_100: 50 },
                { player_id: 1, snapshot_date: "2026-03-21", s_100: 60 },
              ],
              error: null,
            });
          },
        };
        return builder;
      },
    };

    const history = await fetchSustainabilityTrendHistory(client as any, {
      playerIds: [1],
      windowCode: "l10",
      endDate: "2026-03-21",
      points: 2,
    });

    expect(history.get(1)).toEqual([
      { snapshot_date: "2026-03-20", s_100: 50 },
      { snapshot_date: "2026-03-21", s_100: 60 },
    ]);
    expect(ranges).toEqual([[0, 999]]);
  });
});
