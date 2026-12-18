import { describe, expect, it, vi } from "vitest";

const { fetchMock, auditMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  auditMock: vi.fn(async () => undefined),
}));

vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (h: any) => h }));
vi.mock("lib/cron/nhlOffSeason", () => ({ withNhlOffSeasonSkip: (h: any) => h }));
vi.mock("lib/cron/manualCronAudit", () => ({
  persistManualCronAudit: auditMock,
  withManualCronAuditResponse: (h: any) => h,
}));
vi.mock("lib/supabase/server", () => ({ default: { from: vi.fn() } }));
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: vi.fn(async () => ({ seasonId: 20262027 })),
}));

import handler from "../../../../../pages/api/v1/db/update-wgo-totals";

function createRes() {
  return {
    statusCode: 200,
    headersSent: false,
    body: null as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      this.headersSent = true;
      return this;
    },
  } as any;
}

describe("update-wgo-totals failure detail (2026-12-18 07:40Z 'Unknown error')", () => {
  it("records NHL's refusal in the response and audit row instead of 'Unknown error'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ message: "Unsupported request (SEASON)" }), {
        status: 400,
        statusText: "Bad Request",
      }),
    );
    const res = createRes();

    await handler({ method: "GET", query: {}, url: "/api/v1/db/update-wgo-totals" } as any, res);

    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toMatch(/wgo_skater_stats_totals: .*400/);
    expect(res.body.error).toMatch(/wgo_skater_stats_totals_playoffs: .*400/);
    const auditRow = (auditMock.mock.calls[0] as any)[1][0];
    expect(auditRow.status).toBe("error");
    expect(auditRow.details.error).not.toBe("Unknown error");
    expect(auditRow.details.error).toMatch(/NHL stats request failed for skater totals .*400/);
  });

  it("asks every skater totals report (penalties and faceoff wins included) in the canonical season form", async () => {
    fetchMock.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ message: "Unsupported request (SEASON)" }), { status: 400 }),
    );

    await handler({ method: "GET", query: {}, url: "/api/v1/db/update-wgo-totals" } as any, createRes());

    const urls = fetchMock.mock.calls.map((call: any[]) => String(call[0]));
    const reports = new Set(urls.map((url) => new URL(url).pathname.split("/").pop()));
    expect(reports).toEqual(new Set([
      "summary", "bios", "realtime", "faceoffpercentages", "faceoffwins", "goalsForAgainst",
      "penalties", "penaltykill", "powerplay", "puckPossessions", "summaryshooting",
      "percentages", "scoringRates", "scoringpergame", "shottype", "timeonice",
    ]));
    for (const url of urls) {
      const cayenne = new URL(url).searchParams.get("cayenneExp");
      expect(cayenne).toMatch(/^gameTypeId=[23] and seasonId<=20262027 and seasonId>=20262027$/);
    }
  });
});
