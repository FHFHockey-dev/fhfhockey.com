// Dec 18 failure #5 (run-fetch-wgo-data, cron 44 → lib/supabase/Upserts/fetchWGOdata.js).
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ACCEPTED } from "./acceptedProbes";


const mocks = vi.hoisted(() => {
  const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  return {
    fetch: vi.fn(),
    expectedTeamId: 0,
    latestProcessedDate: null as string | null,
    originalServiceRoleKey,
    originalSupabaseUrl,
    upsertedRows: [] as Array<Record<string, unknown>>,
  };
});

vi.mock("node-fetch", () => ({ default: mocks.fetch }));
vi.mock("progress", () => ({
  default: class ProgressBarMock {
    tick() {}
  },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from(table: string) {
      if (table === "games") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          range: async () => ({
            data: [
              {
                id: 9001,
                homeTeamId: mocks.expectedTeamId,
                awayTeamId: 6,
              },
            ],
            error: null,
          }),
        };
        return builder;
      }

      if (table === "wgo_team_stats") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: () => builder,
          limit: async () => ({
            data: mocks.latestProcessedDate
              ? [{ date: mocks.latestProcessedDate }]
              : [],
            error: null,
          }),
          upsert: async (
            rows: Record<string, unknown> | Array<Record<string, unknown>>,
          ) => {
            mocks.upsertedRows.push(...(Array.isArray(rows) ? rows : [rows]));
            return { error: null };
          },
        };
        return builder;
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

vi.mock("utils/adminOnlyMiddleware", () => ({ default: (h: unknown) => h }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (h: unknown) => h }));
vi.mock("lib/cron/nhlOffSeason", () => ({ withNhlOffSeasonSkip: (h: unknown) => h }));

import handler from "../../pages/api/v1/db/run-fetch-wgo-data";

function jsonResponse(payload: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => payload,
  };
}

describe("Dec 18 #5 run-fetch-wgo-data team request for 2026-12-16", () => {
  afterAll(() => {
    if (mocks.originalSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = mocks.originalSupabaseUrl;
    if (mocks.originalServiceRoleKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = mocks.originalServiceRoleKey;
  });
  beforeEach(() => {
    for (const k of ["log", "warn", "error", "time", "timeEnd"] as const) vi.spyOn(console, k).mockImplementation(() => undefined);
    mocks.fetch.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  const seasonId = 20262027;
  function installNhl() {
    mocks.expectedTeamId = 68;
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.includes("/season?")) {
        return jsonResponse({ data: [{ id: seasonId, formattedSeasonId: "2026-27", startDate: "2026-10-07T00:00:00Z", regularSeasonEndDate: "2027-04-15T00:00:00Z", endDate: "2027-06-20T00:00:00Z" }] });
      }
      if (url.includes("/franchise-team-totals")) {
        return jsonResponse({ data: [{ firstSeasonId: seasonId, franchiseId: 40, gameTypeId: 2, lastSeasonId: seasonId, teamId: 68, teamName: "Utah Mammoth", triCode: "UTA" }] });
      }
      return jsonResponse({ data: [] });
    });
  }
  const teamUrls = () =>
    mocks.fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith("https://api.nhle.com/stats/rest/en/team/"));
  const res = () => ({ statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } }) as any;
  const DAY_FILTER = "cayenneExp=gameDate%3C%3D%222026-12-16%2023%3A59%3A59%22%20and%20gameDate%3E%3D%222026-12-16%22%20and%20gameTypeId%3D2";

  it("cron path (no query → recent, last stored 2026-12-16): the route's first team request is exactly get13", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T09:35:00.000Z"));
    mocks.latestProcessedDate = "2026-12-16";
    installNhl();

    await handler({ method: "GET", query: {} } as any, res());
    vi.useRealTimers();

    expect(teamUrls()[0]).toBe(ACCEPTED.get13WgoTeamDate);
    for (const url of teamUrls().slice(0, 11)) expect(url.endsWith(DAY_FILTER)).toBe(true);
  });

  it("?date=2026-12-16: all 11 team reports use the canonical day filter and one game type", async () => {
    mocks.latestProcessedDate = null;
    installNhl();

    await handler({ method: "GET", query: { date: "2026-12-16", allSeasons: "true" } } as any, res());

    expect(teamUrls()[0]).toBe(ACCEPTED.get13WgoTeamDate);
    expect(teamUrls()).toHaveLength(11);
    for (const url of teamUrls()) expect(url.endsWith(DAY_FILTER)).toBe(true);
  });
});
