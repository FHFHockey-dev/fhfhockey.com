// @vitest-environment node
// TJ #336: a level points total is a tie that starts may settle only when nothing in either total lacks a projection.
import { beforeEach, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { candidatePlanMetrics } from "./candidatePlanMetrics";
import { lineupGapReport } from "./lineupGaps";
import { checkPlanSteps, planRoster } from "./planning";
import type { PlanIntent } from "./planningTypes";
import { policy, week, type Row } from "./syntheticWeek.fixture";
import { todayRankings } from "./todayMoves";
import { defaultIntent } from "./workspace";

beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });
const intent = { ...defaultIntent(), objective: "outcome", goalieCoverage: "accept_risk" } as PlanIntent;
/** The free agent is projected for exactly 0 points in two more starts; `blank` is a rostered starter. */
const data = (unprojected: boolean) => { const rows: Row[] = [{ id: "core", on: [0, 1], value: 3, own: true }, { id: "blank", on: [3], value: 2, own: true, unprojected }, { id: "even", on: [0, 5], value: 0 }];
  return week(rows, { C: 2, G: 0 }, 1, 1); };
it.each([[false, "better"], [true, "unknown"]] as const)("a pickup that adds starts and exactly 0 points, with a missing projection %s", (missing, verdict) => {
  const snapshot = data(missing), result = planRoster(snapshot, intent), metrics = candidatePlanMetrics(snapshot, intent), plan = metrics.candidates[0].plans.find(row => row.steps.length === 1)!;
  expect(plan).toMatchObject({ netAGP: 2, netPoints: 0 });
  expect(Boolean(plan.pointsIncomplete)).toBe(missing);
  const good = verdict === "better";
  expect(lineupGapReport(snapshot, intent, result.baseline, metrics.candidates).adds.map(row => row.playerId)).toEqual(good ? ["even"] : []);
  // Today only lists pickups that add points under this goal, so an even one is never there.
  expect(todayRankings(snapshot, intent, result).today!.matchup).toEqual([]);
  expect(result.streaming!.chains.length > 0).toBe(good);
  expect(Boolean(checkPlanSteps(snapshot, intent, result.baseline, plan.steps).pointsIncomplete)).toBe(missing);
});
