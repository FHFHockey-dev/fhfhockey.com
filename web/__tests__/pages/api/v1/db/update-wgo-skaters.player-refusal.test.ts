import { describe, expect, it, vi } from "vitest";

const { fetchMock, fromMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  fromMock: vi.fn(),
}));

vi.mock("../../../../../lib/supabase/server", () => ({
  default: { from: fromMock },
}));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("lib/NHL/server", () => ({
  getCurrentSeason: vi.fn(async () => ({
    regularSeasonStartDate: "2026-10-06",
    lastRegularSeasonStartDate: "2025-10-07",
  })),
}));

import { fetchDataForPlayer } from "../../../../../pages/api/v1/db/update-wgo-skaters";

describe("update-wgo-skaters playerId path", () => {
  it("fails with NHL's reason when the player summary read is refused, writing nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ message: "Invalid cayenneExp: CANONICAL_ORDER" }), {
        status: 400,
      }),
    );

    await expect(fetchDataForPlayer("8478402", "Connor McDavid")).rejects.toThrow(
      /skater summary 8478402 type 2.*HTTP 400.*CANONICAL_ORDER/,
    );
    expect(fromMock).not.toHaveBeenCalled();
  });
});
