import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { candidatePlanForSort, candidatePlanMetrics, compareCandidatePlans } from "./candidatePlanMetrics";
import { checkPlanSteps, evaluatePlan, planRoster } from "./planning";
import { againstHold } from "./pointsComparison";
import { byProvenStarts, netStarts } from "./startCounts";
import { todayRankings } from "./todayMoves";
import type { PlanEvaluation, PlanIntent, PlanStep, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

/** TJ #434: a move beats holding only when it still gains with every unknown start chance set against it, comparing the best
 * legal lineups on both sides; what both share cancels. Otherwise the verdict is unknown ("Uncertain") and Hold stays. */
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], ["pts"])); });
const intent: PlanIntent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
const day = (index: number) => `2026-10-0${5 + index}`;
/** `starts` lists one entry per game: [day, start chance, points]; "confirmed" is a confirmed start. */
type Row = { id: string; team?: string; at?: "G" | "C"; owned?: boolean; starts: Array<[number, number | null | "confirmed", number | null]> };
function week(rows: Row[], { slots = { G: 1, C: 1, BN: 3 } as Record<string, number>, locks = [] as Array<[number, string, string | null]>, minimum = {}, weekly = false } = {}): PlanningSnapshot {
  const asOf = "2026-10-04T12:00:00Z", cutoffAt = "2026-10-04T10:00:00Z";
  const players = rows.map((row, index): PlanningPlayer => ({ id: row.id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: "r", name: row.id, teamAbbreviation: row.team ?? row.id.toUpperCase(), eligiblePositions: [row.at ?? "G"],
    playerClass: (row.at ?? "G") === "G" ? "goalie" : "skater", availability: row.owned === false ? "free_agent" : "rostered", eligibilityVerified: true, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const at = (index: number) => `${day(index)}T23:00:00Z`, id = (row: Row, index: number) => `${row.team ?? row.id.toUpperCase()}-${index}`;
  const games = [...new Map(rows.flatMap(row => row.starts.map(([index]) => [id(row, index), { id: id(row, index), scheduleRevision: "s", date: day(index), startsAt: at(index), teamAbbreviation: row.team ?? row.id.toUpperCase(), opponent: "X", home: true, status: "scheduled" as const }] as const))).values()];
  return { id: "s", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: day(0), endDate: day(2), timeZone: "UTC", asOf }, players,
    roster: players.filter(player => player.availability === "rostered").map(player => ({ playerId: player.id, position: "active" })), games,
    forecasts: rows.flatMap((row, order) => row.starts.map(([index, chance, points]) => ({ playerId: row.id, gameId: id(row, index), ...fixtureRsoBound("fixture", cutoffAt, ["pts"]), stats: { pts: points }, conditioning: "unconditional" as const,
      sourceKind: "detailed" as const, sourceWatermark: "f", cutoffAt, issuedAt: cutoffAt, expiresAt: at(index), modelVersion: "fixture", revisionId: "r", issuedContext: { version: "forge-issued-context-v1" as const, playerId: row.id, gameId: id(row, index), nhlPlayerId: order + 1,
        teamId: order + 1, seasonId: 20262027, scheduledAt: at(index), scheduleRevision: "s", rosterRevision: "r", observedAt: cutoffAt, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: chance === "confirmed" ? 1 : chance, confirmedStart: chance === "confirmed", limitations: [] }))),
    rules: { lineupMode: weekly ? "weekly" : "daily", rosterSlots: slots, lineupPeriods: weekly ? [{ id: "w", start: "2026-10-05T04:00:00Z", end: "2026-10-12T04:00:00Z", lockAt: "2026-10-05T04:00:00Z" }] : [], acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "p", start: "2026-10-04T00:00:00Z", end: "2026-10-12T00:00:00Z", remaining: 1, source: "manager" }], scoring: { mode: "points", weights: { pts: 1 }, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none", ...minimum }, unsupported: [] },
    lockedAssignments: locks.map(([index, playerId, slotId]) => ({ date: day(index), playerId, slotId })), realized: { pts: 0 }, opponent: null,
    evidence: { schedule: { source: "s", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } };
}
const most: PlanIntent = { ...intent, objective: "agp" };
const add = (playerId: string, dropPlayerId?: string): PlanStep => ({ id: `add-${playerId}`, type: "add", playerId, ...(dropPlayerId ? { dropPlayerId } : {}), at: "2026-10-05T07:00:00Z", effectiveAt: "2026-10-05T07:00:00Z", conditional: true, dependsOn: [] });
const pair = (data: PlanningSnapshot, steps: PlanStep[], objective: "agp" | "outcome" = "agp") => [evaluatePlan(data, most, objective, steps, false), evaluatePlan(data, most, objective, [], false)] as const;
const range = (data: PlanningSnapshot, steps: PlanStep[], objective?: "agp" | "outcome") => { const net = netStarts(...pair(data, steps, objective)); return (net.range ?? [net.value, net.value]).map(value => +value.toFixed(6)); };
const verdict = (data: PlanningSnapshot, steps: PlanStep[]) => { const net = netStarts(...pair(data, steps)); return againstHold("games", net, 0, true); };
const three = (chance: number | null, points = 5): Row["starts"] => [[0, chance, points], [1, chance, points], [2, chance, points]];
const own = (chance: number | null): Row => ({ id: "own", starts: three(chance) }), fa = (chance: number | null, id = "fa"): Row => ({ id, owned: false, starts: three(chance, 0.2) });
const skater = (id: string, days: number[], owned = true): Row => ({ id, at: "C", owned, starts: days.map(index => [index, null, 1]) });

describe.each([["roster full, must drop", { G: 1 }], ["bench spot open", { G: 1, BN: 3 }]] as const)("a 5%% goalie against mine: %s", (_name, slots) => {
  it("is never suggested while my goalie's chance is unknown, on the plan, the card or Today", () => {
    const data = week([own(null), fa(0.05)], { slots: { ...slots } }), result = planRoster(data, most);
    expect(result.streaming!.chains).toEqual([]);
    const card = candidatePlanForSort(candidatePlanMetrics(data, most).candidates.find(row => row.playerId === "fa")!.plans, "schedule");
    if (card) expect(againstHold("games", card.starts ?? card.netAGP, card.netPoints, !card.pointsIncomplete)).not.toBe("better");
    const today = todayRankings(data, most, result); for (const day of [today.today, today.next]) expect([...day?.matchup ?? [], ...day?.tonight ?? []]).toEqual([]);
  });
  it("gives the same answer as before when my goalie's chance is known", () => {
    const data = week([own(0.6), fa(0.05)], { slots: { ...slots } }); expect(planRoster(data, most).streaming!.chains).toEqual([]);
    expect(range(data, [add("fa", slots.G && !("BN" in slots) ? "own" : undefined)])).toEqual("BN" in slots ? [0, 0] : [-1.65, -1.65]);
  });
});
describe("the bounds", () => {
  it("dropping an unknown goalie could cost every one of his games", () => { const data = week([own(null), fa(0.05)], { slots: { G: 1 } }); expect(range(data, [add("fa", "own")])).toEqual([-2.85, 0.15]); expect(verdict(data, [add("fa", "own")])).toBe("unknown"); });
  it("a known gain survives an unknown incoming goalie, and the unknown adds nothing to it", () => {
    const data = week([own(0.2), { ...fa(null, "new"), starts: [[0, null, 1], [1, 0.9, 1], [2, 0.9, 1]] }], { slots: { G: 1 } });
    expect(range(data, [add("new", "own")])).toEqual([1.2, 2.2]); expect(verdict(data, [add("new", "own")])).toBe("better");
    expect(verdict(week([{ id: "own", starts: [] }, fa(null)], { slots: { G: 1 } }), [add("fa", "own")])).toBe("unknown");
  });
  it("cancels an unknown goalie both lineups can use, in the lineup or on the bench", () => {
    const rows = [own(null), { id: "known", starts: three(0.3) }, skater("mine", [0]), skater("new", [1, 2], false)], data = week(rows, { slots: { G: 1, C: 1, BN: 4 } });
    expect(range(data, [add("new")])).toEqual([2, 2]); expect(verdict(data, [add("new")])).toBe("better");
  });
  it("a swap between two unknown goalies is uncertain", () => { const data = week([own(null), fa(null)], { slots: { G: 1 } }); expect(range(data, [add("fa", "own")])).toEqual([-3, 3]); expect(verdict(data, [add("fa", "own")])).toBe("unknown"); });
  it("two G slots and three goalies: the benched one takes the slot the dropped one leaves", () => {
    const data = week([own(null), { id: "a", starts: three(0.5) }, { id: "b", starts: three(0.4) }, fa(0.9)], { slots: { G: 2, BN: 1 } });
    // Hold at best 1 + 0.5 a day, the plan 0.9 + 0.5; at worst 0.5 + 0.4 against 0.9 + 0.5.
    expect(range(data, [add("fa", "own")])).toEqual([-0.3, 1.5]);
  });
  it("teammates share one start", () => {
    const mate = (id: string, chance: number | null, owned = true): Row => ({ id, team: "T", owned, starts: [[0, chance, 1]] });
    expect(range(week([mate("u", null), mate("k", 0.7), { id: "x", owned: false, starts: [[0, 0.5, 1]] }], { slots: { G: 1 , BN: 1 } }), [add("x", "u")])).toEqual([0, 0]);
    // Two unknown teammates in two slots are worth at most one start together, not two.
    expect(range(week([mate("u", null), mate("v", null), { id: "x", owned: false, starts: [[0, 0.5, 1]] }], { slots: { G: 2 } }), [add("x", "u")])).toEqual([-0.5, 0.5]);
  });
  it("by points, the lineups are set by points, so only the starts that change are uncertain", () => { const data = week([own(null), fa(0.05)], { slots: { G: 1 } }); expect(range(data, [add("fa", "own")], "outcome")).toEqual([-2.85, 0.15]); });
  it("leaves weeks with every chance known, and skaters alone, without a range", () => {
    for (const data of [week([own(0.6), fa(0.9)], { slots: { G: 1 } }), week([skater("mine", [0]), skater("fa", [1, 2], false)], { slots: { C: 1, BN: 2 } })]) expect(netStarts(...pair(data, [add("fa", data.players[0].id)])).range).toBeUndefined();
  });
});
describe("order among proven plans", () => {
  // A gains a known 2 but drops one unknown game, so it surely gains 1; B surely gains 1.5.
  const net = (value: number, range?: [number, number]) => ({ value, ...(range ? { range } : {}) });
  it("goes by what each surely gains, then by known starts", () => {
    expect(byProvenStarts(net(2, [1, 2]), net(1.5))).toBeGreaterThan(0); expect(byProvenStarts(net(2, [1.5, 3]), net(1.5))).toBeLessThan(0);
    expect(byProvenStarts(net(2), net(1.5))).toBeLessThan(0); expect(byProvenStarts(net(2), net(2))).toBe(0); expect(byProvenStarts(null, null)).toBe(0); expect(byProvenStarts(null, 1)).toBeGreaterThan(0);
  });
  it("puts the surer goalie first in the plan, Best Fit and Today", () => {
    // A shares a night with my goalie, whose chance is unknown: known +1.3, surely only +0.3. B plays another night: +0.5 for sure.
    const rows: Row[] = [{ id: "own", starts: [[1, null, 1]] }, { id: "spare", starts: [] }, { id: "a", owned: false, starts: [[1, 1, 1], [2, 0.3, 1]] }, { id: "b", owned: false, starts: [[0, 0.5, 1]] }], data = week(rows, { slots: { G: 1, BN: 1 } });
    expect([range(data, [add("a", "spare")]), range(data, [add("b", "spare")])]).toEqual([[0.3, 1.3], [0.5, 0.5]]);
    const result = planRoster(data, most), metrics = candidatePlanMetrics(data, most), today = todayRankings(data, most, result);
    expect(result.streaming!.chains[0].steps[0].playerId).toBe("b");
    const plan = (id: string) => candidatePlanForSort(metrics.candidates.find(row => row.playerId === id)!.plans, "schedule")!; expect(compareCandidatePlans(plan("a"), plan("b"), "schedule")).toBeGreaterThan(0);
    const names = [...today.today?.matchup ?? [], ...today.next?.matchup ?? []].map(move => move.playerId); expect(names, "the surest goalie is listed at all").toContain("b"); expect(names).toContain("a"); expect(names.indexOf("b")).toBeLessThan(names.indexOf("a"));
  });
});
