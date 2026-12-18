// Dec 18 failure #4 (update-goalie-projections-v2, cron 364 and the rolling pipeline's in-process call).
import { describe, expect, it, vi } from "vitest";
import { ACCEPTED } from "./acceptedProbes";

const { primeLeagueSavePctMock, leagueSavePctMock, fetchMock, gamesGteMock, gamesLteMock, deleteMock, deleteEqMock, rosterState, storedGameDate, upsertMock } = vi.hoisted(() => ({
  primeLeagueSavePctMock: vi.fn(),
  leagueSavePctMock: vi.fn(),
  fetchMock: vi.fn(),
  deleteMock: vi.fn(async () => ({ error: null, count: 0 })),
  deleteEqMock: vi.fn(),
  gamesGteMock: vi.fn(),
  gamesLteMock: vi.fn(),
  rosterState: { rows: [{ playerId: 8470000, teamId: 1 }, { playerId: 8470001, teamId: 2 }], error: null as null | { message: string }, count: undefined as number | undefined },
  storedGameDate: { value: "2026-12-18" },
  upsertMock: vi.fn(async () => ({ error: null }))
}));

vi.mock("lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: any) => handler
}));
vi.mock("lib/cron/nhlOffSeason", () => ({
  withNhlOffSeasonSkip: (handler: any) => handler
}));
vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => handler
}));
vi.mock("lib/projections/goalie/leagueSavePct", () => ({ getSeasonLeagueSavePct: leagueSavePctMock, primeSeasonLeagueSavePctCache: primeLeagueSavePctMock, MAX_LEAGUE_SAVE_PCT_DATES: 30 }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("lib/supabase/server", () => ({
  default: {
    from: (table: string) => {
      if (table === "rosters") {
        const query: any = {
          select: () => query, eq: () => query, in: () => query,
          limit: async () => ({ data: rosterState.rows, error: rosterState.error, count: rosterState.count ?? rosterState.rows.length })
        };
        return query;
      }
      if (table === "games") {
        return {
          select: () => ({
            gte: (column: string, value: string) => {
              gamesGteMock(column, value);
              return {
              lte: (column: string, value: string) => {
                gamesLteMock(column, value);
                return {
                  order: async () => ({
                    data: [
                      { id: 1, homeTeamId: 1, awayTeamId: 2, date: "2026-12-18" }
                    ],
                    error: null
                  })
                };
              }
              };
            }
          })
        };
      }
      return {
        select: () => ({
          order: () => ({
            limit: () => ({
              single: async () => ({ data: { game_date: storedGameDate.value }, error: null })
            })
          })
        }),
        upsert: upsertMock,
        delete: () => {
          const query: any = { eq: (key: string, value: number) => { deleteEqMock(key, value); return query; },
            then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => deleteMock().then(resolve, reject) };
          return query;
        }
      };
    }
  }
}));

import handler from "pages/api/v1/db/update-goalie-projections-v2";

describe("Dec 18 #4 update-goalie-projections-v2 team-log requests", () => {
  it("asks for each team's goalie logs exactly as get11 (franchise, one game type, season range)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T09:30:00.000Z"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    leagueSavePctMock.mockResolvedValue({ savePct: 0.9, source: "observed", warning: null });
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.includes("/season?")
          ? { data: [{ id: 20262027, startDate: "2026-10-07T00:00:00", endDate: "2027-06-10T00:00:00", regularSeasonEndDate: "2027-04-15T00:00:00" }] }
          : { data: [] },
    }));
    const res: any = { statusCode: 200, setHeader: vi.fn(), status(c: number) { this.statusCode = c; return this; }, json() { return this; } };

    await handler({ method: "POST", query: {} } as any, res);
    vi.useRealTimers();

    const logUrls = fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes("/goalie/summary?"));
    expect(logUrls.length).toBeGreaterThan(0);
    for (const url of logUrls) {
      const franchiseId = /franchiseId(?:%3D|=)(\d+)/.exec(url)?.[1];
      expect(url).toBe(ACCEPTED.get11GoalieTeamLog.replace("franchiseId%3D1%20", `franchiseId%3D${franchiseId}%20`));
    }
  });
});
