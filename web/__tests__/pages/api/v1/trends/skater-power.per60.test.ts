import { beforeEach, describe, expect, it, vi } from "vitest";

const { rowsByMetric, requests } = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  return {
    rowsByMetric: {} as Record<string, Array<Record<string, any>>>,
    requests: [] as Array<{ metric: string; columns: string }>,
  };
});

vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("../../../../../utils/fetchCurrentSeason", () => ({
  fetchCurrentSeason: async () => ({ id: 20262027, startDate: "2026-09-29" }),
}));
vi.mock("../../../../../lib/NHL/server", () => ({
  getSeasonById: async () => ({ numberOfGames: 84 }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from(table: string) {
      const asked = { metric: "", columns: "", through: "9999", from: 0, to: 0 };
      const query: any = {
        select: (columns: string) => ((asked.columns = columns), query),
        eq: (column: string, value: string) => {
          if (column === "metric_key") asked.metric = value;
          return query;
        },
        gte: () => query,
        order: () => query,
        lte: (_: string, date: string) => ((asked.through = date), query),
        in: () =>
          table === "players" ? Promise.resolve({ data: [], error: null }) : query,
        range: (from: number, to: number) => (
          (asked.from = from), (asked.to = to), query
        ),
        then: (resolve: (value: unknown) => unknown) => {
          requests.push({ metric: asked.metric, columns: asked.columns });
          const data = (rowsByMetric[asked.metric] ?? [])
            .filter((row) => row.game_date <= asked.through)
            .sort(
              (a, b) =>
                b.game_date.localeCompare(a.game_date) || a.player_id - b.player_id,
            )
            .slice(asked.from, asked.to + 1);
          return Promise.resolve(resolve({ data, error: null }));
        },
      };
      return query;
    },
  }),
}));

import handler from "../../../../../pages/api/v1/trends/skater-power";
import { formatWindowGames } from "../../../../../lib/trends/trendsSurface";

/** One made-up game: counts are what happened, `clock` is the stored ice time. */
type Game = {
  shots?: number | null;
  ixg?: number | null;
  toi: number;
  clock?: number | null;
  noClockRow?: boolean;
};

const dateOf = (index: number) =>
  new Date(Date.UTC(2026, 9, index + 1)).toISOString().slice(0, 10);
const rate = (count: number | null | undefined, toi: number) =>
  count == null ? null : (count * 3600) / toi;

function store(players: Record<number, Game[]>) {
  const rows: Record<string, Array<Record<string, any>>> = {
    shots_per_60: [],
    ixg_per_60: [],
    toi: [],
    pp_toi: [],
  };
  for (const [id, games] of Object.entries(players)) {
    games.forEach((game, index) => {
      const add = (metric: string, raw_value: number | null) =>
        rows[metric].push({
          player_id: Number(id),
          game_date: dateOf(index),
          raw_value,
          // A stored average that would be noticed at once if it were used.
          ...(metric.endsWith("per_60") && {
            rolling_avg_3: 99,
            rolling_avg_5: 99,
            rolling_avg_10: 99,
          }),
        });
      add("shots_per_60", rate(game.shots, game.toi));
      add("ixg_per_60", rate(game.ixg, game.toi));
      if (!game.noClockRow) {
        add("toi", game.clock === undefined ? game.toi : game.clock);
      }
      add("pp_toi", 60 + index);
    });
  }
  Object.assign(rowsByMetric, rows);
}

let asked = 0;
async function board(window: number) {
  // A new date each time, so no answer comes from the route's own memory.
  asked += 1;
  const date = new Date(Date.UTC(2027, 0, asked)).toISOString().slice(0, 10);
  const res: any = {
    setHeader() {},
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  await handler(
    {
      method: "GET",
      headers: {},
      query: { date, window: String(window), position: "all", limit: "50", seriesGames: "84" },
    } as any,
    res,
  );
  expect(res.statusCode).toBe(200);
  const of = (category: string) => {
    const { rankings, series } = res.body.categories[category];
    return {
      rankings,
      series,
      row: (id: number) => rankings.find((entry: any) => entry.playerId === id),
    };
  };
  return { shots: of("shotsPer60"), ixg: of("ixgPer60"), body: res.body };
}

const MIN = 60;
const EXAMPLE: Game[] = [
  { shots: 1, ixg: 0.1, toi: 5 * MIN },
  { shots: 1, ixg: 0.3, toi: 20 * MIN },
  { shots: 4, ixg: 0.2, toi: 15 * MIN },
];

describe("skater-power: shots and ixG per 60 over several games", () => {
  beforeEach(() => {
    requests.length = 0;
  });

  it("divides all shots by all ice time: 9.0, not the 10.3 of averaged games", async () => {
    store({ 1: EXAMPLE });
    for (const window of [3, 5, 10, 20]) {
      const { shots, ixg } = await board(window);
      expect(shots.row(1).latestValue).toBeCloseTo(9, 5);
      expect(ixg.row(1).latestValue).toBeCloseTo(0.9, 5);
      expect(shots.row(1).windowGames).toBe(3);
    }
    expect(formatWindowGames(3, 5)?.text).toBe("3 of 5 GP");
  });

  it("lets a short game count for little: 2.0, not 6.0", async () => {
    store({ 1: [{ shots: 1, ixg: 0.1, toi: 5 * MIN }, { shots: 0, ixg: 0, toi: 25 * MIN }] });
    const { shots, ixg } = await board(3);
    expect(shots.row(1)).toMatchObject({ latestValue: 2, windowGames: 2 });
    expect(ixg.row(1).latestValue).toBeCloseTo(0.2, 5);
  });

  it("gives the totals' own number for the same games, for every window", async () => {
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const players = Object.fromEntries(
      Array.from({ length: 40 }, (_, player) => [
        player + 1,
        Array.from({ length: 25 }, () => ({
          shots: Math.floor(next() * 7),
          ixg: Math.round(next() * 120) / 100,
          toi: 360 + Math.floor(next() * 1080),
        })),
      ]),
    );
    store(players);
    for (const window of [3, 5, 10, 20]) {
      const answer = await board(window);
      for (const [id, games] of Object.entries(players)) {
        const last = games.slice(-window);
        const seconds = last.reduce((sum, game) => sum + game.toi, 0);
        for (const key of ["shots", "ixg"] as const) {
          const total = last.reduce((sum, game) => sum + game[key], 0);
          const shown = answer[key].row(Number(id)).latestValue;
          expect(Math.abs(shown - (total * 3600) / seconds)).toBeLessThan(0.01);
        }
      }
      expect(answer.shots.rankings.length).toBe(40);
    }
  });

  it("stays inside the agreed tolerance when the two sources' ice times differ", async () => {
    let seed = 11;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const players = Object.fromEntries(
      Array.from({ length: 40 }, (_, player) => [
        player + 1,
        Array.from({ length: 12 }, () => {
          const toi = 360 + Math.floor(next() * 1080);
          return {
            shots: Math.floor(next() * 7),
            toi,
            clock: toi + Math.round((next() - 0.5) * 60),
          };
        }),
      ]),
    );
    store(players);
    for (const window of [3, 5]) {
      const { shots } = await board(window);
      for (const [id, games] of Object.entries(players)) {
        const last = games.slice(-window);
        const truth =
          (last.reduce((sum, game) => sum + game.shots, 0) * 3600) /
          last.reduce((sum, game) => sum + game.toi, 0);
        const gap = Math.max(...last.map((game) => Math.abs(game.clock - game.toi) / game.toi));
        const highest = Math.max(...last.map((game) => rate(game.shots, game.toi)!));
        expect(Math.abs(shots.row(Number(id)).latestValue - truth)).toBeLessThanOrEqual(
          2 * gap * highest + 1e-6,
        );
      }
    }
  });

  it.each([
    ["is missing", { clock: null }],
    ["is 0", { clock: 0 }],
    ["has no row", { noClockRow: true }],
  ])("treats a game as unknown when its ice time %s", async (_, change) => {
    store({ 1: [...EXAMPLE, { shots: 9, ixg: 3, toi: 60, ...change }, EXAMPLE[1]] });
    const { shots, ixg } = await board(5);
    // 7 shots in 60 minutes; the fourth game is neither 0 nor weighted equally.
    expect(shots.row(1)).toMatchObject({ latestValue: 7, windowGames: 4 });
    expect(ixg.row(1).latestValue).toBeCloseTo(0.9, 5);
  });

  it("keeps an unknown game's place, and reaches no game further back", async () => {
    const known: Game = { shots: 2, ixg: 0.2, toi: 20 * MIN };
    const older: Game = { shots: 20, ixg: 2, toi: 20 * MIN };
    const unknown: Game = { shots: null, ixg: null, toi: 20 * MIN };
    store({
      1: [older, known, known, unknown, known, known],
      // The newest game itself is unknown.
      2: [older, known, known, known, known, unknown],
    });
    const { shots, ixg } = await board(5);
    for (const id of [1, 2]) {
      expect(shots.row(id)).toMatchObject({ latestValue: 6, windowGames: 4 });
      expect(ixg.row(id)).toMatchObject({ latestValue: 0.6, windowGames: 4 });
    }
  });

  it("counts a real 0, and lists no number where every game is unknown", async () => {
    store({
      1: [{ shots: 2, ixg: 0, toi: 1200 }, { shots: 0, ixg: 0, toi: 1200 }, { shots: 0, ixg: 0, toi: 1200 }],
      2: [EXAMPLE[2], ...Array(3).fill({ shots: null, ixg: 0.1, toi: 1200 })],
    });
    const { shots, ixg } = await board(3);
    expect(shots.row(1)).toMatchObject({ latestValue: 2, windowGames: 3 });
    expect(ixg.row(1)).toMatchObject({ latestValue: 0, windowGames: 3 });
    expect(shots.row(2)).toBeUndefined();
    expect(ixg.row(2).latestValue).toBeCloseTo(0.3, 5);
  });

  it("moves rank and trend line together with the number, compared before rounding", async () => {
    store({
      // Averaged games would put 1 (10.33) over 2 (9.5); all shots over all ice time put 2 first.
      1: EXAMPLE,
      2: [1.9, 1.9, 1.9].map((share) => ({ shots: share * 2, ixg: 0.1, toi: 24 * MIN })),
      // Both show 9.0 on the page; 4 is a little higher.
      3: [{ shots: 9.041, ixg: 0, toi: 3600 }],
      4: [{ shots: 9.044, ixg: 0, toi: 3600 }],
    });
    const { shots } = await board(3);
    expect(shots.row(2).latestValue).toBeCloseTo(9.5, 5);
    expect(shots.row(4).rank).toBeLessThan(shots.row(3).rank);
    const last = (id: number) => shots.series[id][shots.series[id].length - 1];
    expect(shots.row(2).rank).toBeLessThan(shots.row(1).rank);
    expect(last(2).rawPercentile).toBeGreaterThan(last(1).rawPercentile);
    expect(last(1).rawPercentile).toBe(shots.row(1).rawPercentile);
  });

  it("gives equal numbers equal places in a fixed order, whichever order the games came in", async () => {
    const games: Game[] = [
      { shots: 1, ixg: 0.1, toi: 1111 },
      { shots: 2, ixg: 0.2, toi: 1234 },
      { shots: 3, ixg: 0.7, toi: 977 },
    ];
    const [a, b, c] = games;
    store({ 3: [c, a, b], 1: [a, b, c], 2: [b, c, a] });
    for (const { rankings } of [(await board(3)).shots, (await board(3)).ixg]) {
      expect(rankings.map((entry: any) => entry.playerId)).toEqual([1, 2, 3]);
      expect(new Set(rankings.map((entry: any) => entry.rawPercentile)).size).toBe(1);
    }
  });

  it("does not call ten games a full sample when one of them is unknown", async () => {
    const games: Game[] = Array.from({ length: 10 }, () => ({ shots: 2, ixg: 0.2, toi: 1200 }));
    store({ 1: games, 2: games.map((game, index) => (index === 4 ? { ...game, clock: null } : game)) });
    const { shots } = await board(3);
    expect(shots.row(1)).toMatchObject({ gp: 10, sampleConfidence: "qualified" });
    expect(shots.row(2)).toMatchObject({ gp: 10, sampleConfidence: "low" });
  });

  it("leaves 1 GP as it is", async () => {
    store({ 1: EXAMPLE, 2: [...EXAMPLE, { shots: null, ixg: null, toi: 1200 }] });
    const { shots } = await board(1);
    expect(shots.row(1)).toMatchObject({ gp: 3, windowGames: 1 });
    expect(shots.row(1).latestValue).toBeCloseTo(16, 5);
    expect(shots.row(2)).toMatchObject({ gp: 3, windowGames: 1 });
  });

  it("asks the database no more often, and not for the stored averages of these two", async () => {
    store({ 1: EXAMPLE });
    await board(5);
    expect(requests).toEqual([
      { metric: "shots_per_60", columns: "player_id, game_date, raw_value" },
      { metric: "ixg_per_60", columns: "player_id, game_date, raw_value" },
      { metric: "toi", columns: "player_id, game_date, raw_value, rolling_avg_5" },
      { metric: "pp_toi", columns: "player_id, game_date, raw_value, rolling_avg_5" },
    ]);
  });
});
