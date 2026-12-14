import { emptyWorkspace } from "lib/rosterAutopsy/manual";
import type { OfficePlayer } from "../types";
import { emptyOfficeData } from "../workspace";
import {
  adaptYahooPlanningRead, evaluateTradeValuation, normalizeManualLeague,
  type ManualSnapshot, type TradeRequest, type YahooPlanningRead, type YahooPlanningReview,
} from ".";
import { yahooPlanningFixture } from "./yahooPlanningRead.fixture";

export type DeskSource = "manual" | "yahoo";
export type DeskEvidence = "complete" | "partial" | "stale";

const day = "2026-12-12", from = "2026-12-14", through = "2026-12-15";
const scope = { leagueId: "league-a", seasonId: 20262027 };
const asOf = day + "T12:00:00Z";

// The daily rates and decision time are fixed inputs to both examples, independent of Yahoo.
function tradeRequest(): TradeRequest {
  return {
    peerTeamId: "away", giveId: "11", takeId: "21",
    policy: { decisionAt: day + "T12:05:00Z", maxAgeMs: 3_600_000, marketMaxAgeMs: 86_400_000 },
    scenario: { ...scope, from, through, asOf, source: "Synthetic per-start projections", perStart: {
      "11": { G: 1, BLK: 0 }, "12": { G: 1, BLK: 1 }, "13": { G: 0, BLK: 6 },
      "21": { G: 0, BLK: 4 }, "22": { G: 1, BLK: 1 },
      "31": { G: 0, BLK: 4 }, "32": { G: 0, BLK: 0 },
      "33": { G: 20, BLK: 20 }, "34": { G: 10, BLK: 10 },
    } },
  };
}

// Create a separate manual entry. Never read or write the manager's saved workspace.
function manualExample(rosterDay: string, wireComplete: boolean): ManualSnapshot {
  const player = (id: string, name: string, team: string, eligibility: string, status: OfficePlayer["status"] = "active") =>
    ({ id, name, team, eligibility, status });
  return {
    ...scope, asOf, availability: { "31": "available", "32": "available", "33": "available", "34": "claim" },
    office: {
      ...emptyOfficeData(), principalId: null, slots: { ...emptyWorkspace().slots, LW: "1", D: "1" }, slotsReviewed: true,
      league: { name: "Example", teamName: "Home", teamCount: 2, capacity: 3, timeZone: "America/New_York",
        scoring: "points", lineupMode: "daily", metrics: [
          { key: "G", weight: 3, direction: "higher" }, { key: "BLK", weight: 1, direction: "higher" },
        ] },
      rosterAsOf: rosterDay, own: { id: "team-a", name: "Home", reviewed: true, asOf: rosterDay, players: [
        player("11", "Wing", "NYR", "LW"), player("12", "Flex", "BOS", "LW/D"), player("13", "Anchor", "DAL", "D", "bench"),
      ] },
      peers: [{ id: "away", name: "Away", reviewed: true, asOf: day, players: [
        player("21", "Defender", "BOS", "D"), player("22", "Peer Flex", "BOS", "LW/D"),
      ] }],
      wireAsOf: day, wireComplete, wire: [
        player("31", "Wire D", "BOS", "D", "bench"), player("32", "Wire LW", "NYR", "LW", "bench"),
        player("33", "Wire C", "BOS", "C", "bench"), player("34", "Pending claim", "BOS", "D", "bench"),
      ],
      schedule: { from, through, asOf: day, teams: ["NYR", "BOS", "DAL"], games: [
        { team: "NYR", date: from }, { team: "BOS", date: from }, { team: "BOS", date: through }, { team: "DAL", date: through },
      ] },
    },
  };
}

// The saved read alone does not verify scoring, the peer's eligibility or a complete scan.
export function yahooTradeExample() {
  const read: YahooPlanningRead = structuredClone(yahooPlanningFixture);
  const review: YahooPlanningReview = {
    ...scope, snapshotId: "yahoo:team-a:2026-12-12T12:00:00.000Z", teamId: "team-a",
    confirmedSettingsAsOf: "2026-12-12T11:30:00.000Z", teamCount: 2,
    opponent: { teamId: "away", asOf: "2026-12-12T11:58:00.000Z", roster: [
      { playerId: "21", position: "active", eligiblePositions: ["D"] },
      { playerId: "22", position: "active", eligiblePositions: ["LW", "D"] },
    ] },
    scan: { asOf: "2026-12-12T11:50:00.000Z", providerIds: ["453.p.131", "453.p.132", "453.p.133", "453.p.134"] },
  };
  return { read, review, trade: tradeRequest() };
}

export function tradeDeskExample(source: DeskSource, evidence: DeskEvidence) {
  const rosterDay = evidence === "stale" ? "2026-12-11" : day;
  if (source === "manual") {
    const league = normalizeManualLeague(manualExample(rosterDay, evidence !== "partial"));
    const trade = tradeRequest();
    return { league, trade, rosterDay, report: evaluateTradeValuation(league, trade) };
  }
  const { read, review, trade } = yahooTradeExample();
  if (evidence === "partial") read.snapshot.evidence.availability.completeness = "partial";
  if (evidence === "stale") read.snapshot.evidence.roster.asOf = rosterDay + "T11:59:00.000Z";
  const { league } = adaptYahooPlanningRead(read, review);
  return { league, trade, rosterDay, report: evaluateTradeValuation(league, trade) };
}
