import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { candidatePlanMetrics } from "./candidatePlanMetrics";
import { contributionLedger, startsLeft } from "./contributionLedger";
import { evaluatePlan, planRoster } from "./planning";
import { againstHold } from "./pointsComparison";
import { goalieStartsText, netStarts, predictedStartChance, signedStarts, startChance, startCounts, startValue } from "./startCounts";
import { planFacts, type PlanFacts } from "./planFacts";
import { todayRankings } from "./todayMoves";
import type { PlanIntent, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

/** TJ #342: future goalie starts count by their start chance; skater games stay whole. */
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
const run = (data: PlanningSnapshot, objective: "agp" | "outcome" = "agp") => evaluatePlan(data, intent, objective, [], false);
const low: Row = { id: "low", starts: [[0, 0.1, 0.5], [1, 0.1, 0.5], [2, 0.1, 0.5]] }, sure: Row = { id: "sure", starts: [[1, 0.95, 4.75]] };
const starter = (plan: ReturnType<typeof run>, index: number) => plan.assignments.find(row => row.date === day(index) && row.slotId.startsWith("G#"))?.playerId;

describe.each(["agp", "outcome"] as const)("projected goalie starts (%s)", objective => {
  it("counts three games at 10% as 0.3 and one at 95% as 0.95, apart from whole skater games", () => {
    const skater: Row = { id: "sk", at: "C", starts: [[0, null, 2], [2, null, 2]] };
    const a = run(week([low, skater]), objective), b = run(week([sure, skater]), objective);
    expect(startCounts(a)).toEqual({ skaterGames: 2, goalieStarts: expect.closeTo(0.3, 12), confirmedStarts: 0, unknown: [] });
    expect(startCounts(b)).toEqual({ skaterGames: 2, goalieStarts: 0.95, confirmedStarts: 0, unknown: [] });
    // The lineup's own count of filled games is unchanged.
    expect([a.activeGames, b.activeGames]).toEqual([5, 3]);
  });
  it("counts a confirmed start as one projected opportunity, never as credited", () => {
    const plan = run(week([{ id: "g", starts: [[0, "confirmed", 4]] }], { minimum: { required: 1, credited: 0, counts: "appearances", penalty: "none", periodStart: day(0), periodEnd: day(3) } }), objective);
    expect(startCounts(plan)).toMatchObject({ goalieStarts: 1, confirmedStarts: 1 });
    expect(plan.goalie).toMatchObject({ credited: 0, confirmed: 1, minimumSatisfied: false });
  });
  it("leaves an unknown chance unknown: not 0, not 1, and named", () => {
    const plan = run(week([{ id: "g", starts: [[0, null, 3], [1, 0.4, 2]] }]), objective);
    expect(startCounts(plan)).toEqual({ skaterGames: 0, goalieStarts: 0.4, confirmedStarts: 0, unknown: ["g:G-0"] });
    expect(plan.activeGames).toBe(2);
  });
  it("gives a tandem at most one start per team-game", () => {
    const pair = (first: number | "confirmed", second: number) => startCounts(run(week([{ id: "a", team: "TOR", starts: [[0, first, 3]] }, { id: "b", team: "TOR", starts: [[0, second, 2]] }], { slots: { G: 2, BN: 2 } }), objective));
    expect(pair(0.6, 0.4)).toEqual({ skaterGames: 0, goalieStarts: 1, confirmedStarts: 0, unknown: [] });
    expect(pair("confirmed", 0.3)).toEqual({ skaterGames: 0, goalieStarts: 1, confirmedStarts: 1, unknown: [] });
    // Chances that add up past one start conflict: unknown, never capped.
    expect(pair(0.8, 0.7)).toEqual({ skaterGames: 0, goalieStarts: 0, confirmedStarts: 0, unknown: ["a:TOR-0", "b:TOR-0"] });
  });
  it("keeps a locked goalie in his slot and counts his own chance", () => {
    const plan = run(week([{ id: "lo", starts: [[0, 0.1, 0.5]] }, { id: "hi", starts: [[0, 0.9, 4.5]] }], { locks: [[0, "lo", "G#1"]] }), objective);
    expect([starter(plan, 0), startCounts(plan).goalieStarts]).toEqual(["lo", 0.1]);
  });
  it("sums chances over a weekly lineup's games", () => {
    const plan = run(week([low, sure], { weekly: true }), objective);
    expect([starter(plan, 1), startCounts(plan).goalieStarts]).toEqual(["sure", 0.95]);
  });
});
describe("Most starts with goalies", () => {
  it("starts the likelier goalie, and points only break an exact tie", () => {
    const pick = (first: [number, number], second: [number, number]) => starter(run(week([{ id: "a", starts: [[0, ...first]] }, { id: "b", starts: [[0, ...second]] }])), 0);
    expect(pick([0.1, 9], [0.95, 1])).toBe("b");
    expect(pick([0.51, -3], [0.5, 9])).toBe("a");
    expect(pick([0.5, 1], [0.5, 2])).toBe("b");
  });
  it("keeps an open slot filled by an unlikely, negative or unknown goalie", () => {
    for (const row of [[0, 0, 0], [0, 0.02, -2], [0, null, 3], [0, null, -1], [0, null, null]] as Row["starts"]) expect(starter(run(week([{ id: "g", starts: [row] }])), 0)).toBe("g");
  });
  it("prefers a known chance to an unknown one for the same slot", () => {
    expect(starter(run(week([{ id: "a", starts: [[0, null, 5]] }, { id: "b", starts: [[0, 0.2, 1]] }])), 0)).toBe("b");
  });
  it("suggests one start at 95% over three games at 10%, under both goals", () => {
    for (const objective of ["agp", "outcome"] as const) {
      const chain = planRoster(week([{ ...low, owned: false }, { ...sure, owned: false }], { slots: { G: 1 } }), { ...intent, objective }).streaming!.chains[0];
      expect([chain.steps.map(step => step.playerId), chain.netGames]).toEqual([["sure"], 0.95]);
    }
  });
});
describe("a known chance with missing points under Most starts (Astra D07, D08)", () => {
  const goalie = (id: string, chance: number | "confirmed" | null, points: number | null, owned = true): Row => ({ id, owned, starts: [[1, chance, points]] });
  const one = { slots: { G: 1, BN: 3 } }, two = { slots: { G: 2, BN: 3 } };
  const goalies = (plan: ReturnType<typeof run>) => plan.assignments.filter(row => row.slotId.startsWith("G#")).map(row => row.playerId).sort();
  const search = (data: PlanningSnapshot) => (planRoster(data, { ...intent, objective: "agp" }).streaming?.chains ?? []).map(chain => chain.legs.map(leg => leg.playerId));
  describe.each([["daily", false], ["weekly", true]] as const)("in a %s lineup", (_name, weekly) => {
    const lineup = (rows: Row[], shape = one) => run(week(rows, { ...shape, weekly }));
    it.each([["confirmed", 1], [0.8, 0.8], [0.51, 0.51]] as const)("starts a goalie at %s whose points are missing over one at 5%% with points", (chance, starts) => {
      for (const rows of [[goalie("a", chance, null), goalie("b", 0.05, 1)], [goalie("b", 0.05, 1), goalie("a", chance, null)]]) {
        const plan = lineup(rows); expect(goalies(plan)).toEqual(["a"]); expect(startCounts(plan).goalieStarts).toBe(starts);
      }
    });
    it("starts the likelier of two goalies who both lack points, whichever is listed first", () => {
      for (const rows of [[goalie("a", 0.05, null), goalie("b", 0.95, null)], [goalie("b", 0.95, null), goalie("a", 0.05, null)], [goalie("a", 0.95, null), goalie("b", 0.05, null)]]) {
        const plan = lineup(rows); expect(goalies(plan)).toEqual([rows.find(row => row.starts[0][1] === 0.95)!.id]); expect(startCounts(plan).goalieStarts).toBe(0.95);
      }
    });
    it("counts missing points as 0 only to break a tie", () => {
      expect(goalies(lineup([goalie("a", 0.5, null), goalie("b", 0.5, 2)]))).toEqual(["b"]);
      expect(goalies(lineup([goalie("b", 0.5, -2), goalie("c", 0.5, null)]))).toEqual(["c"]);
    });
    it("fills two slots with the two likeliest, points or not", () => {
      expect(goalies(lineup([goalie("a", "confirmed", null), goalie("b", 0.05, 1), goalie("c", 0.6, 3)], two))).toEqual(["a", "c"]);
      expect(goalies(lineup([goalie("a", 0.3, null), goalie("b", 0.2, 9), goalie("c", 0.1, 9), goalie("d", 0.25, null)], two))).toEqual(["a", "d"]);
    });
    it("lets no points outweigh a chance that is higher by a hair", () => {
      for (const more of [1e-3, 1e-6, 1e-7, 1e-8]) expect(goalies(lineup([goalie("a", 0.5 + more, 1), goalie("b", 0.5, 12)])), String(more)).toEqual(["a"]);
      expect(goalies(lineup([goalie("a", 0.5 + 1e-12, 1), goalie("b", 0.5, 12)]))).toEqual(["b"]);
    });
    it("still lets an unknown or zero chance only fill an open slot", () => {
      for (const chance of [null, 0]) {
        expect(goalies(lineup([goalie("a", chance, 9), goalie("b", 0.05, null)]))).toEqual(["b"]);
        expect(goalies(lineup([goalie("a", chance, 9), goalie("b", 0.05, null)], two))).toEqual(["a", "b"]);
      }
    });
  });
  it("keeps his points shown as missing, never as a real 0", () => {
    const plan = run(week([goalie("a", "confirmed", null), goalie("b", 0.05, 1)], one));
    expect(plan.projectedStats.pts ?? null).toBeNull(); expect(plan.projectedValue).toBeNull();
  });
  it("leaves Best projected points alone: there a goalie without points still only fills an open slot", () => {
    expect(goalies(run(week([goalie("a", "confirmed", null), goalie("b", 0.05, 1)], one), "outcome"))).toEqual(["b"]);
  });
  it("suggests no pickup that only looks useful because a likelier goalie was benched", () => {
    expect(search(week([goalie("a", "confirmed", null), goalie("b", 0.05, 1), goalie("c", 0.6, 3, false)], { slots: { G: 1, BN: 1 } }))).toEqual([]);
    expect(search(week([goalie("a", 0.05, 1), goalie("b", 0.05, 1), goalie("c", 0.6, null, false)], { slots: { G: 1, BN: 1 } }))[0]).toEqual(["c"]);
  });
  it("ranks free agents by chance first in the search, and by points only on a tie", () => {
    const pool = (rows: Row[]) => search(week([goalie("held", 0.05, 1), ...rows], { slots: { G: 1, BN: 1 } }))[0];
    for (const more of [1e-3, 1e-5, 1e-6, 1e-7]) expect(pool([goalie("x", 0.5 + more, 1, false), goalie("y", 0.5, 12, false)]), String(more)).toEqual(["x"]);
    expect(pool([goalie("x", 0.5, null, false), goalie("y", 0.5, 12, false)])).toEqual(["y"]);
    // Over several days, where the whole plan is weighed at once: 3 millionths of a start against 13 points.
    const rows: Row[] = [{ id: "a", starts: [[0, 0.8, -1], [1, 0, 2], [2, 0.3, -1]] }, { id: "b", starts: [[1, 0.05, 2], [2, 0.500003, 0]] }, { id: "u", owned: false, starts: [[1, 0.5, 1]] },
      { id: "w", owned: false, starts: [[0, 1, 0], [1, 0.3, 12]] }, { id: "x", owned: false, starts: [[0, 0, 1], [1, 0.500003, 0]] }];
    expect(search(week(rows, { slots: { G: 1, BN: 1 } }))[0]).toEqual(["x"]);
    expect(pool([goalie("x", 0.8, null, false), goalie("y", 0.6, 12, false)])).toEqual(["x"]);
  });
});

describe("net starts against Hold", () => {
  it("adds the two parts for ranking only and keeps them apart", () => {
    const hold = run(week([{ id: "sk", at: "C", starts: [[0, null, 1]] }])), plan = run(week([{ id: "sk", at: "C", starts: [[0, null, 1], [1, null, 1]] }, sure]));
    expect(netStarts(plan, hold)).toEqual({ value: 1.95, skaterGames: 1, goalieStarts: 0.95, confirmedStarts: 0, unknownPlayerIds: [] });
    expect(startValue(plan)).toBeCloseTo(2.95, 12);
  });
  it("treats a gain under one start as a gain, and float noise as a tie", () => {
    expect([againstHold("games", 0.05, 0, true), againstHold("games", 0.1 + 0.2 - 0.3, 0, true), againstHold("games", -0.05, 9, true)]).toEqual(["better", "same", "worse"]);
  });
  it("names a goalie whose unknown chance differs, and cancels one that doesn't", () => {
    const blank: Row = { id: "g", starts: [[0, null, 3]] }, hold = run(week([{ id: "sk", at: "C", starts: [[0, null, 1]] }])), both = run(week([blank]));
    expect(netStarts(both, hold).unknownPlayerIds).toEqual(["g"]);
    expect(netStarts(both, both).unknownPlayerIds).toEqual([]);
  });
});
describe("two teammates whose chances add up to a hair over one", () => {
  it("dropping only the one on the bench proves no start gained, and Today offers nothing for it", () => {
    // Together the two read as unknown; without the second, the first is known again. The pickup's game fits no slot.
    for (const chance of [0.6, 0.6000005, 0.6001]) {
      const data = week([{ id: "a", team: "TOR", starts: [[1, chance, 3]] }, { id: "b", team: "TOR", starts: [[1, 0.4, 0]] }, { id: "y", owned: false, at: "C", starts: [[2, null, 1]] }], { slots: { G: 1, BN: 1 }, locks: [[1, "a", "G#1"]] });
      const at = "2026-10-05T07:00:00Z", steps = [{ id: "s", type: "add" as const, playerId: "y", dropPlayerId: "b", at, effectiveAt: at, conditional: true, dependsOn: [] }];
      const [plan, hold] = [steps, []].map(moves => evaluatePlan(data, intent, "agp", moves, false)), net = netStarts(plan, hold);
      expect(net.range?.[0] ?? net.value, `${chance}`).toBeLessThanOrEqual(1e-6);
      const today = todayRankings(data, intent, planRoster(data, intent));
      expect((today.today ?? today.next)?.matchup.map(move => move.playerId) ?? [], `${chance}`).toEqual([]);
    }
  });
});

describe("goalie minimum", () => {
  it.each(["starts", "appearances"] as const)("adds chances to the credited count when the league counts %s, without calling it met", counts => {
    const plan = run(week([{ id: "a", starts: [[0, 0.95, 4]] }, { id: "b", starts: [[1, 0.1, 1]] }], { minimum: { required: 3, credited: 1, counts, penalty: "none", periodStart: day(0), periodEnd: day(3) } }));
    expect(plan.goalie).toMatchObject({ credited: 1, projected: expect.closeTo(2.05, 9), risk: true, minimumSatisfied: false });
    expect(startCounts(plan).goalieStarts).toBeCloseTo(1.05, 12);
  });
});
describe("every reader of the counts", () => {
  it("gives cards, the plan and its days the same net, with the parts beside it", () => {
    const data = week([{ ...low, owned: false }, { ...sure, owned: false }], { slots: { G: 1 } }), goal = { ...intent, objective: "agp" as const };
    const card = (id: string) => candidatePlanMetrics(data, goal).candidates.find(row => row.playerId === id)!.plans[0];
    expect(card("sure")).toMatchObject({ netAGP: 0.95, starts: { skaterGames: 0, goalieStarts: 0.95, unknownPlayerIds: [] } });
    expect(card("low").netAGP).toBeCloseTo(0.3, 12);
    const chain = planRoster(data, goal).streaming!.chains[0] as ReturnType<typeof planRoster>["streaming"] extends infer P ? P extends { chains: Array<infer C> } ? C & { starts?: unknown; facts?: PlanFacts } : never : never;
    expect(chain.starts).toMatchObject({ skaterGames: 0, goalieStarts: 0.95 });
    // Days keep the parts apart: whole skater games, and that day's and the running goalie starts.
    expect(chain.facts!.days.map(row => [row.date, row.netGames, row.netGoalieStarts, row.totalGoalieStarts])).toEqual([[day(0), 0, 0, 0], [day(1), 0, 0.95, 0.95], [day(2), 0, 0, 0.95]]);
  });
  it("reads a rostered goalie's week as projected starts, unknown when a chance is, and a skater's as whole games", () => {
    const data = week([low, { id: "blank", team: "BL", starts: [[1, null, 3]] }, { id: "sk", at: "C", starts: [[0, null, 1], [1, null, 1]] }], { slots: { G: 2, C: 1, BN: 1 } }), ledger = contributionLedger(data, run(data), intent);
    expect(ledger.get("low")).toMatchObject({ activeGames: 3, projectedStarts: { value: expect.closeTo(0.3, 12) } });
    expect(ledger.get("blank")).toMatchObject({ activeGames: 1, projectedStarts: { value: null, known: 0 } });
    expect(ledger.get("sk")!.projectedStarts).toBeUndefined();
    expect(["blank", "sk"].map(id => startsLeft(ledger.get(id)!))).toEqual([null, 2]);
  });
  it("never shows a small known value as zero", () => {
    expect([goalieStartsText(0.95), goalieStartsText(1), goalieStartsText(0.002), signedStarts(0.002), signedStarts(-1.25)])
      .toEqual(["0.95 projected goalie starts", "1 projected goalie start", "under 0.01 projected goalie starts", "+<0.01", "−1.25"]);
  });
});
describe("the streaming search", () => {
  it("picks a surer goalie, or a skater, over more unlikely goalie games", () => {
    const pool = (...rows: Row[]) => planRoster(week(rows.map(row => ({ ...row, owned: false })), { slots: { G: 1, C: 1 } }), { ...intent, objective: "agp" }, { maxEvaluations: 1 }).streaming!.chains[0]; // The chain search alone.
    const often = (index: number): Row => ({ id: `often${index}`, starts: [[0, 0.1, 0.5], [1, 0.1, 0.5], [2, 0.1, 0.5]] });
    // More unlikely goalies than a leg ranks, so the surer choice survives only when games are weighed by chance.
    const crowd = Array.from({ length: 13 }, (_, index) => often(index));
    expect(pool(...crowd, sure)).toMatchObject({ netGames: 0.95, steps: [{ playerId: "sure" }] });
    expect(pool(...crowd, { id: "sk", at: "C", starts: [[1, null, 1]] })).toMatchObject({ netGames: 1, steps: [{ playerId: "sk" }] });
  });
  it("ignores a goalie whose chances are unknown under Most starts", () => {
    expect(planRoster(week([{ id: "g", owned: false, starts: [[0, null, 3], [1, null, 3]] }], { slots: { G: 1 } }), { ...intent, objective: "agp" }).streaming!.chains).toEqual([]);
  });
});
describe("one reader for the start chance", () => {
  it("keeps a predicted chance as issued, a confirmed start apart, and anything else unknown", () => {
    const row = (startProbability: number | null, confirmedStart = false) => ({ startProbability, confirmedStart });
    // FORGE's chance is not corrected here: 0.92 stays 0.92, however often such goalies really start.
    expect([row(0.92), row(0), row(null), row(1.2), row(NaN), row(0.4, true)].map(predictedStartChance)).toEqual([0.92, 0, null, null, null, 0.4]);
    expect([row(0.92), row(null), row(0.4, true), null].map(startChance)).toEqual([0.92, null, 1, null]);
  });
  it("is the only place planning code reads it", () => {
    const folder = join(process.cwd(), "lib/rosterScheduleOptimizer"), readers = readdirSync(folder).filter(name => /\.tsx?$/.test(name) && !/\.(test|fixture|fixtures)\.tsx?$/.test(name)
      && /[.?]\.?startProbability\b/.test(readFileSync(join(folder, name), "utf8")));
    // providerGoalieStarts writes the chance into the forecast before anything here reads it;
    // reconciliation only checks whether the inputs changed.
    expect(readers.sort()).toEqual(["providerGoalieStarts.ts", "reconciliation.ts", "startCounts.ts"]);
  });
});
describe("a plan's days with an unknown start chance", () => {
  it("leaves that day's goalie net and every later total unknown, and an unchanged unknown cancels", () => {
    const sk: Row = { id: "sk", at: "C", starts: [[0, null, 1]] }, hold = week([sk]), data = week([sk, { id: "g", starts: [[0, 0.5, 2], [1, null, 3], [2, 0.5, 2]] }]);
    const facts = (snapshot: PlanningSnapshot, base: PlanningSnapshot) => planFacts(snapshot, run(base), run(snapshot), [], () => 0).days.map(row => [row.netGoalieStarts, row.totalGoalieStarts]);
    expect(facts(data, hold)).toEqual([[0.5, 0.5], [null, null], [0.5, null]]);
    expect(facts(data, data)).toEqual([[0, 0], [0, 0], [0, 0]]);
  });
});
