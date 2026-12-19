import { describe, expect, it } from "vitest";
import {
  forgeRunPublication,
  goaliePriorPublicationHolds,
  parsePublicationHoldParam,
} from "./publicationHolds";

// FORGE 207, 2026-12-19 (forge-gate-fix-20261219).
describe("FORGE publication holds", () => {
  const now = new Date("2026-12-19T10:10:00Z");

  it("finalizes a held run failed with a degraded record, a good run succeeded, and a timed-out run failed without one", () => {
    expect(forgeRunPublication({ timedOut: false, holds: ["goalie_step_failed"], now })).toEqual({
      status: "failed", publication: { status: "degraded", holds: ["goalie_step_failed"], held_at: "2026-12-19T10:10:00.000Z" } });
    expect(forgeRunPublication({ timedOut: false, holds: [], now })).toEqual({ status: "succeeded", publication: null });
    expect(forgeRunPublication({ timedOut: true, holds: ["goalie_step_failed"], now })).toEqual({ status: "failed", publication: null });
  });

  it("reads only known holds from the query, in a fixed order", () => {
    expect(parsePublicationHoldParam("goalie_start_priors_stale, nonsense,goalie_step_failed")).toEqual(
      ["goalie_step_failed", "goalie_start_priors_stale"]);
    expect(parsePublicationHoldParam(null)).toEqual([]);
  });

  it("holds the 12-19 slate on priors last written 12-16 10:11Z, and passes priors written this morning", () => {
    const stale = goaliePriorPublicationHolds({ asOfDate: "2026-12-19", scheduledGameIds: [1, 2], now,
      rows: [{ game_id: 1, updated_at: "2026-12-16T10:11:27Z" }, { game_id: 2, updated_at: "2026-12-16T10:11:27Z" }] });
    expect(stale).toMatchObject({ holds: ["goalie_start_priors_stale"], staleGameIds: [1, 2], oldestLatestAt: "2026-12-16T10:11:27.000Z" });
    const fresh = goaliePriorPublicationHolds({ asOfDate: "2026-12-25", scheduledGameIds: [1], now,
      rows: [{ game_id: 1, updated_at: "2026-12-19T10:05:00Z" }] });
    expect(fresh.holds).toEqual([]);
  });

  it("still checks a slate's priors on an evening rerun after 00:00Z, and skips the age of a past slate's", () => {
    const evening = new Date("2026-12-20T01:30:00Z"); // 20:30 ET on 12-19
    const rows = [{ game_id: 1, updated_at: "2026-12-16T10:11:27Z" }];
    expect(goaliePriorPublicationHolds({ asOfDate: "2026-12-19", scheduledGameIds: [1], rows, now: evening }).holds)
      .toEqual(["goalie_start_priors_stale"]);
    expect(goaliePriorPublicationHolds({ asOfDate: "2026-12-18", scheduledGameIds: [1], rows, now: evening }).holds).toEqual([]);
    // A past slate is never held, missing games included: backfills pass as they did before the gate.
    expect(goaliePriorPublicationHolds({ asOfDate: "2026-12-18", scheduledGameIds: [1, 2], rows, now: evening }).holds).toEqual([]);
  });

  it("needs nothing on a no-games date and leaves all-missing to the blocking gate", () => {
    expect(goaliePriorPublicationHolds({ asOfDate: "2026-12-24", scheduledGameIds: [], rows: [], now }).holds).toEqual([]);
    expect(goaliePriorPublicationHolds({ asOfDate: "2026-12-19", scheduledGameIds: [1], rows: [], now }).holds).toEqual([]);
    expect(goaliePriorPublicationHolds({ asOfDate: "2026-12-19", scheduledGameIds: [1, 2], now,
      rows: [{ game_id: 1, updated_at: "2026-12-19T10:05:00Z" }] })).toMatchObject({
      holds: ["goalie_start_priors_missing_games"], missingGameIds: [2] });
  });
});
