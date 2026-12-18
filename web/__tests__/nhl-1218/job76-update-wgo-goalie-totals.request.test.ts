// Dec 18 failure #3 (update-wgo-goalie-totals, cron 76): summary must match get27; bios must match get29.
import { describe, expect, it, vi } from "vitest";
import { ACCEPTED } from "./acceptedProbes";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

function chain(result: unknown): any {
  const q: any = new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") return (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject);
      return () => q;
    },
  });
  return q;
}

vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (h: any) => h }));
vi.mock("lib/cron/nhlOffSeason", () => ({ withNhlOffSeasonSkip: (h: any) => h }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (h: any) => h }));
vi.mock("lib/supabase/server", () => ({ default: { from: () => chain({ data: [{ id: 20262027 }], error: null }) } }));
vi.mock("lib/NHL/server", () => ({ getCurrentSeason: vi.fn(async () => ({ seasonId: 20262027 })) }));

import handler from "../../pages/api/v1/db/update-wgo-goalie-totals";

describe("Dec 18 #3 update-wgo-goalie-totals requests", () => {
  it("asks for goalie summary exactly as get27 and goalie bios exactly as get29", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ data: [], total: 0 }), { status: 200 }));
    const res: any = { statusCode: 200, headersSent: false, status(c: number) { this.statusCode = c; return this; }, json() { this.headersSent = true; return this; }, setHeader() {} };

    await handler({ method: "GET", query: {}, url: "/api/v1/db/update-wgo-goalie-totals" } as any, res);

    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.find((u) => u.includes("/goalie/summary?"))).toBe(ACCEPTED.get27WgoGoalieTotalsSummary);
    expect(urls.find((u) => u.includes("/goalie/bios?"))).toBe(ACCEPTED.get29WgoGoalieTotalsBios);
  });
});
