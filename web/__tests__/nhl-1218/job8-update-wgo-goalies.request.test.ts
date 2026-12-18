// Dec 18 failure #1 (update-wgo-goalies, cron 8): the Dec 16 page-0 request must be the one NHL accepted (get12).
import { describe, expect, it, vi } from "vitest";
import { ACCEPTED } from "./acceptedProbes";

const { fetchMock, fromMock } = vi.hoisted(() => ({ fetchMock: vi.fn(), fromMock: vi.fn() }));

vi.mock("lib/cron/nhlOffSeason", () => ({ withNhlOffSeasonSkip: (h: unknown) => h }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (h: unknown) => h }));
vi.mock("lib/supabase/server", () => ({ default: { from: fromMock } }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("lib/NHL/server", () => ({ getCurrentSeason: vi.fn() }));
vi.mock("lib/supabase/utils/updateAllGoalies", () => ({ updateAllGoaliesStats: vi.fn() }));

import handler from "../../pages/api/v1/db/update-wgo-goalies";

function chain(result: unknown): any {
  const q: any = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") return (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject);
        return () => q;
      },
    },
  );
  return q;
}

describe("Dec 18 #1 update-wgo-goalies date request", () => {
  it("asks NHL for 2026-12-16 page 0 exactly as get12 (one game type, canonical day filter)", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    fromMock.mockImplementation((table: string) =>
      table === "seasons"
        ? chain({
            data: { id: 20262027, startDate: "2026-10-07", endDate: "2027-06-30", regularSeasonEndDate: "2027-04-15" },
            error: null,
          })
        : chain({ data: [], error: null }),
    );
    fetchMock.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }));

    const res: any = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
    await handler({ method: "GET", query: { date: "2026-12-16" }, url: "/api/v1/db/update-wgo-goalies" } as any, res);

    const summary = fetchMock.mock.calls.map(([u]) => String(u)).find((u) => u.includes("/goalie/summary?") && u.includes("start=0"));
    expect(summary).toBe(ACCEPTED.get12WgoGoaliesDate);
  });

  it("takes the same request on the Dec 18 cron path (action=all, resuming from the last stored date 2026-12-16)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T07:35:00.000Z"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockReset();
    fromMock.mockImplementation((table: string) =>
      table === "seasons"
        ? chain({
            data: { id: 20262027, startDate: "2026-10-07", endDate: "2027-06-30", regularSeasonEndDate: "2027-04-15" },
            error: null,
          })
        : table === "wgo_goalie_stats"
          ? chain({ data: { date: "2026-12-16" }, error: null })
          : chain({ data: [], error: null }),
    );
    fetchMock.mockImplementation(async () => ({ ok: false, status: 400, text: async () => '{"message":"Unsupported request"}', json: async () => ({ message: "Unsupported request" }) }));

    const res: any = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
    await handler({ method: "GET", query: { action: "all" }, url: "/api/v1/db/update-wgo-goalies" } as any, res);
    vi.useRealTimers();

    const first = String(fetchMock.mock.calls[0]?.[0]);
    expect(first).toBe(ACCEPTED.get12WgoGoaliesDate);
  });
});
