import { afterEach, expect, it, vi } from "vitest";
import handler from "pages/api/v1/db/update-player-statuses";

vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (fn: unknown) => fn }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (fn: unknown) => fn }));
vi.mock("lib/sources/injuryStatusIngestion", async importOriginal => ({
  ...await importOriginal<typeof import("lib/sources/injuryStatusIngestion")>(),
  fetchBellMediaInjuries: async () => [],
  fetchCurrentPlayerStatusRows: async () => [],
  normalizeBellMediaInjuryRows: () => [{ capture_key: "injury", team_id: 52, player_id: 1, status: "Out" }],
  normalizeGameDayTweetsNewsStatusRows: () => [{ capture_key: "update", team_id: 52, player_id: 2, status: "Day to day" }],
  toInjurySourceProvenanceRows: () => [],
}));
afterEach(() => vi.unstubAllGlobals());

it("the separate status job writes the same rows from its own sources", async () => {
  vi.stubGlobal("fetch", async () => ({ ok: true, text: async () => "<html></html>" }));
  const upsert = vi.fn(async () => ({ error: null }));
  const supabase = { from: (table: string) => {
    if (table === "players") return { select: () => ({ not: () => ({ data: [] }) }) };
    if (table === "games") {
      const results = { gte: () => results, order: () => results, limit: () => ({ data: [{ id: 7, homeTeamId: 52, awayTeamId: 15 }] }) };
      return { select: () => results };
    }
    if (table === "player_status_history") return { upsert };
    throw Error(table);
  } };
  await handler({ query: { date: "2027-01-01" }, supabase } as never, { json: vi.fn() } as never);
  expect(upsert).toHaveBeenCalledExactlyOnceWith([
    { capture_key: "injury", team_id: 52, player_id: 1, status: "Out" },
    { capture_key: "update", team_id: 52, player_id: 2, status: "Day to day" },
  ], { onConflict: "capture_key" });
});
