import { describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));

import { fetchAllWgoStatsPages } from "./wgoIngestion";

describe("fetchAllWgoStatsPages refusals", () => {
  it("carries NHL's refusal body into the error (2026-12-17 canonical-filter 400s)", async () => {
    fetchMock.mockResolvedValue({
      ok: false, status: 400, statusText: "Bad Request",
      headers: { get: () => "application/json" },
      text: async () => '{"message":"Unsupported request (SEASON)"}',
    });
    await expect(fetchAllWgoStatsPages({ buildUrl: start => `https://api.nhle.com/x?start=${start}`, concurrency: 1, label: "totals", pageSize: 100 }))
      .rejects.toThrow('NHL stats request failed for totals: 400 Bad Request. {"message":"Unsupported request (SEASON)"}');
  });
});
