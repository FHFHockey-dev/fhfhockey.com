import { vi } from "vitest";
import type { Handlers } from "./drive";

const current = vi.hoisted(() => ({ db: null as any, captured: [] as any[], remainsOutSince: "2026-12-28T00:00:00.000Z" }));
// The posts are of December 28; the real start lies after them.
vi.mock("lib/sources/remainsOutStart", () => ({ get REMAINS_OUT_SINCE() { return current.remainsOutSince; } }));
vi.mock("lib/NHL/server", async () => { const { SEASON, TEAMS } = await import("./world"); return {
  getCurrentSeason: async () => ({ seasonId: SEASON }), getTeams: async () => TEAMS }; });
vi.mock("lib/supabase/server", () => {
  const client = { from: (table: string) => current.db.from(table), rpc: (name: string, args: any) => current.db.rpc(name, args) };
  return { default: client, getServiceRoleClient: () => client };
});
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: any) => (req: any, res: any) => handler({ ...req, supabase: current.db }, res) }));
// Forecast capture feeds the planner, FORGE and the Game Grid. It isn't run here; what it is handed is kept.
vi.mock("lib/player-forecasts/sourceObservations", () => ({ capturePlayerForecastSourceRows: async ({ rows }: any) => (current.captured.push(...rows), { goalieObservations: 0, lineupSnapshots: 0, lineupAssignments: 0, conflicts: 0, jobsQueued: 0, skippedAfterStart: 0, skippedUnknownStart: 0 }) }));
vi.mock("lib/sources/lineSourceLineCombinations", () => ({ syncLineCombinationSourceWinners: async () => ({ sourceRows: 0, eligibleWinners: 0, written: 0, failures: [] }) }));

export async function handlers(): Promise<Handlers> {
  return { process: (await import("../../../pages/api/v1/db/update-line-sources")).default, news: (await import("../../../pages/api/v1/db/auto-news-feed-items")).default,
    projected: (await import("../../../pages/api/v1/lines/projected")).default, fetchNews: (await import("lib/newsFeed")).fetchNewsFeedItems, use: db => { current.db = db; current.captured = []; }, remainsOutSince: value => { current.remainsOutSince = value; }, captured: () => current.captured };
}
