// Dec 18 failure #2 (update-wgo-totals, cron 14): every totals report must use the season filter NHL accepted (get14).
import { describe, expect, it, vi } from "vitest";
import { ACCEPTED } from "./acceptedProbes";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (h: any) => h }));
vi.mock("lib/cron/nhlOffSeason", () => ({ withNhlOffSeasonSkip: (h: any) => h }));
vi.mock("lib/cron/manualCronAudit", () => ({
  persistManualCronAudit: vi.fn(async () => undefined),
  withManualCronAuditResponse: (h: any) => h,
}));
vi.mock("lib/supabase/server", () => ({ default: { from: vi.fn() } }));
vi.mock("lib/NHL/server", () => ({ getCurrentSeason: vi.fn(async () => ({ seasonId: 20262027 })) }));

import handler from "../../pages/api/v1/db/update-wgo-totals";

describe("Dec 18 #2 update-wgo-totals requests", () => {
  it("asks for regular-season skater summary exactly as get14, and every report (penalties, faceoff wins…) in the same season filter", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ data: [], total: 0 }), { status: 200 }));
    const res: any = { statusCode: 200, headersSent: false, status(c: number) { this.statusCode = c; return this; }, json() { this.headersSent = true; return this; } };

    await handler({ method: "GET", query: {}, url: "/api/v1/db/update-wgo-totals" } as any, res);

    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    const cayenne = (u: string) => new URL(u).searchParams.get("cayenneExp") ?? "";
    const regular = urls.filter((u) => cayenne(u).startsWith("gameTypeId=2"));
    expect(regular.find((u) => new URL(u).pathname.endsWith("/skater/summary"))).toBe(ACCEPTED.get14WgoSkaterTotals);
    expect(regular).toHaveLength(16);
    for (const url of regular) expect(cayenne(url)).toBe(cayenne(ACCEPTED.get14WgoSkaterTotals));
  });
});
