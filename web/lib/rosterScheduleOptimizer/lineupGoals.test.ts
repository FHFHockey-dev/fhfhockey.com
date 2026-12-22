import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { canEligibilityOccupySlot, normalizeEligibility } from "./eligibility";
import { candidatePlanMetrics } from "./candidatePlanMetrics";
import { evaluatePlan, planRoster } from "./planning";
import { comparablePointsDelta, unknownStartChanges } from "./pointsComparison";
import { DROP_MARKS } from "./retention";
import { expandActiveSlots } from "./slots";
import { startValue } from "./startCounts";
import type { GameForecast, PlanIntent, PlanningPlayer, PlanningSnapshot } from "./planningTypes";

/** TJ #334 and #336: the two lineup goals stay separate, and a player without a projection neither sets aside the known
 * ones nor counts as zero. Every small lineup here is checked against all legal lineups. */
const policy = fixtureRsoPolicy(["fixture"], ["pts"]);
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });
const intent: PlanIntent = { revision: 1, steps: [], protectedPlayerIds: [], excludedPlayerIds: [], goalieCoverage: "accept_risk", goalieWindow: "any", goalieSplit: "mon_thu", alternativeCount: 5 };
type Member = { id: string; value: number | null; at?: string[]; start?: number };
type Options = { slots: Record<string, number>; locks?: Array<[string, string | null]>; days?: number; minimum?: Partial<PlanningSnapshot["rules"]["goalieMinimum"]>; weekly?: boolean; timeZone?: string };
const day = (index: number) => `2026-10-0${5 + index}`;
function roster(members: Member[], { slots, locks = [], days = 1, minimum = {}, weekly = false, timeZone = "America/New_York" }: Options): PlanningSnapshot {
  const cutoffAt = "2026-10-05T10:00:00Z", asOf = "2026-10-05T12:00:00Z";
  const players = members.map((member, index): PlanningPlayer => ({ id: member.id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: member.id, name: member.id, teamAbbreviation: `T${index}`,
    eligiblePositions: member.at ?? ["C"], playerClass: member.at?.includes("G") ? "goalie" : "skater", availability: "rostered", eligibilityVerified: true, ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const games = players.flatMap((player, index) => Array.from({ length: days }, (_, at) => ({ id: `${index + 1}-${at}`, scheduleRevision: `s${index}-${at}`, date: day(at), startsAt: `${day(at)}T23:00:00Z`,
    teamAbbreviation: player.teamAbbreviation!, opponent: "X", home: true, status: "scheduled" as const })));
  return { id: "goals", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: day(0), endDate: day(days - 1), timeZone, asOf }, players,
    roster: players.map(player => ({ playerId: player.id, position: "active" })), games,
    forecasts: members.flatMap((member, index): GameForecast[] => member.value === null ? [] : Array.from({ length: days }, (_, at) => ({ playerId: member.id, gameId: `${index + 1}-${at}`,
      ...fixtureRsoBound("fixture", cutoffAt, ["pts"]), stats: { pts: member.value }, conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "f", cutoffAt, issuedAt: cutoffAt,
      expiresAt: `${day(at)}T23:00:00Z`, modelVersion: "fixture", revisionId: "r", issuedContext: { version: "forge-issued-context-v1", playerId: member.id, gameId: `${index + 1}-${at}`, nhlPlayerId: index + 1,
        teamId: index + 1, seasonId: 20262027, scheduledAt: `${day(at)}T23:00:00Z`, scheduleRevision: `s${index}-${at}`, rosterRevision: member.id, observedAt: cutoffAt, scheduleSourceUpdatedAt: null,
        scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: member.start ?? null, confirmedStart: false, limitations: [] }))),
    rules: { lineupMode: weekly ? "weekly" : "daily", rosterSlots: slots, lineupPeriods: weekly ? [{ id: "w", start: "2026-10-05T04:00:00Z", end: "2026-10-12T04:00:00Z", lockAt: "2026-10-05T22:00:00Z" }] : [],
      acquisitionTiming: "same_day", acquisitionCost: 1, periods: [], scoring: { mode: "points", weights: { pts: 1 }, categories: [] },
      goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none", ...minimum }, unsupported: [] },
    lockedAssignments: locks.map(([playerId, slotId]) => ({ date: day(0), playerId, slotId })), realized: {}, opponent: null,
    evidence: { schedule: { source: "fixture", asOf, seasonId: 20262027, completeness: "complete", limitations: [] } } };
}
const starters = (data: PlanningSnapshot, objective: "agp" | "outcome") => {
  const plan = evaluatePlan(data, intent, objective, [], false);
  return { plan, ids: [...new Set(plan.assignments.map(row => row.playerId))].sort() };
};
/** Every legal one-day lineup, scored on what each goal ranks: known points and starts, unknown players counted apart. A goalie start is
 * worth its chance (TJ #342), and one with no projection has no known chance: he only fills a slot left open. */
function best(members: Member[], options: Options, objective: "agp" | "outcome") {
  const slots = expandActiveSlots(options.slots).activeSlots, locks = new Map((options.locks ?? []).map(([id, slot]) => [id, slot]));
  let winner = { starts: -1, points: -Infinity, unknown: -1, filled: -1 };
  const order = (...parts: number[]) => parts.find(part => Math.abs(part) > 1e-9) ?? 0;
  const visit = (index: number, used: Set<string>, starts: number, points: number, unknown: number) => {
    if (index === members.length) {
      const filled = used.size, better = objective === "agp" ? order(starts - winner.starts, points - winner.points, filled - winner.filled)
        : order(points - winner.points, unknown - winner.unknown);
      if (better > 0) winner = { starts, points, unknown, filled };
      return;
    }
    const member = members[index], lock = locks.get(member.id);
    if (!lock) visit(index + 1, used, starts, points, unknown);
    if (lock === null) return;
    for (const slot of slots) if (!used.has(slot.id) && (lock ? lock === slot.id : ![...locks.values()].includes(slot.id)) && canEligibilityOccupySlot(normalizeEligibility(member.at ?? ["C"]), slot.type))
      visit(index + 1, new Set([...used, slot.id]), starts + (member.at?.includes("G") ? member.value === null ? 0 : member.start ?? 0 : 1), points + (member.value ?? 0), unknown + Number(member.value === null));
  };
  visit(0, new Set(), 0, 0, 0);
  return winner;
}
const matches = (members: Member[], options: Options, objective: "agp" | "outcome") => {
  const { plan } = starters(roster(members, options), objective), values = new Map(members.map(member => [member.id, member.value]));
  const mine = { starts: startValue(plan), filled: plan.activeGames, points: plan.assignments.reduce((sum, row) => sum + (values.get(row.playerId) ?? 0), 0), unknown: plan.assignments.filter(row => values.get(row.playerId) === null).length };
  const other = best(members, options, objective);
  expect(plan.legal).toBe(true);
  expect(mine.points).toBeCloseTo(other.points, 8);
  if (objective === "agp") { expect(mine.starts).toBeCloseTo(other.starts, 9); expect(mine.filled).toBe(other.filled); } else expect(mine.unknown).toBe(other.unknown);
};

describe.each(["America/New_York", "UTC"])("a player without a projection (%s)", timeZone => {
  const trio: Member[] = [{ id: "a", value: 1 }, { id: "b", value: null }, { id: "z", value: 10 }];
  it.each(["agp", "outcome"] as const)("starts 1 and 10, not the unknown, when two slots are open (%s)", objective => {
    const { plan, ids } = starters(roster(trio, { slots: { C: 2, BN: 1 }, timeZone }), objective);
    expect(ids).toEqual(["a", "z"]);
    expect([plan.activeGames, plan.knownComparison?.knownValue]).toEqual([2, 11]);
    expect(plan.recommendation?.unresolved.map(row => row.playerId)).toEqual(["b"]);
  });
  it.each(["agp", "outcome"] as const)("keeps the unknown player's legal start where a slot is free, and the total partial (%s)", objective => {
    const { plan, ids } = starters(roster(trio, { slots: { C: 3 }, timeZone }), objective);
    expect(ids).toEqual(["a", "b", "z"]);
    expect([plan.activeGames, plan.projectedValue, plan.knownComparison?.knownValue, plan.knownComparison?.unknownActive]).toEqual([3, null, 11, ["b:2-0"]]);
  });
  it.each(["agp", "outcome"] as const)("keeps the known total when the unprojected player sits, whether or not FORGE sent a row for him (%s)", objective => {
    const data = roster(trio, { slots: { C: 2, BN: 1 }, timeZone }), blank = structuredClone(data.forecasts[0]);
    Object.assign(blank, { playerId: "b", gameId: "2-0", stats: { pts: null }, allowedUses: { assignment: false, totals: false, comparison: false, conditionalTieBreak: false },
      issuedContext: { ...blank.issuedContext!, playerId: "b", gameId: "2-0", nhlPlayerId: 2, teamId: 2, scheduleRevision: "s1-0", rosterRevision: "b" } });
    data.forecasts.push(blank);
    expect(starters(data, objective).plan.knownComparison).toEqual({ knownValue: 11, unknownActive: [], unknownPlayerIds: ["b"] });
  });
  it.each(["agp", "outcome"] as const)("compares supported points when a plan changes an unprojected player's start, and names him (%s)", objective => {
    const slots = { C: 2, BN: 1 }, hold = starters(roster(trio, { slots, timeZone }), objective).plan;
    const without = starters(roster([trio[0], trio[1]], { slots, timeZone }), objective).plan;
    // Hold starts 1 and 10. Without the 10, the unprojected player starts beside the 1.
    expect([comparablePointsDelta({ ...without, knownComparison: { ...without.knownComparison! } }, hold), unknownStartChanges(without, hold)]).toEqual([-10, ["b"]]);
    expect(unknownStartChanges(hold, hold)).toEqual([]);
  });
  it("chooses the same unknown player whatever his id, from the roster's own order", () => {
    const pick = (ids: string[]) => starters(roster(ids.map(id => ({ id, value: null })), { slots: { C: 1, BN: 1 }, timeZone }), "agp").ids;
    expect([pick(["m", "n"]), pick(["n", "m"])]).toEqual([["m"], ["n"]]);
  });
});

describe("Most starts and Best projected points are separate goals", () => {
  it("starts fewer players for more points: a negative goalie sits under points and starts under Most starts", () => {
    const data = () => roster([{ id: "c", value: 4 }, { id: "g", value: -2, at: ["G"], start: 1 }], { slots: { C: 1, G: 1 } });
    const starts = starters(data(), "agp"), points = starters(data(), "outcome");
    expect([starts.ids, starts.plan.activeGames, starts.plan.projectedValue]).toEqual([["c", "g"], 2, 2]);
    expect([points.ids, points.plan.activeGames, points.plan.projectedValue]).toEqual([["c"], 1, 4]);
  });
  it("does the same beside a player with no projection", () => {
    const data = () => roster([{ id: "c", value: 4 }, { id: "g", value: -2, at: ["G"], start: 1 }, { id: "u", value: null, at: ["D"] }], { slots: { C: 1, G: 1, D: 1 } });
    expect(starters(data(), "agp").ids).toEqual(["c", "g", "u"]);
    const points = starters(data(), "outcome");
    expect([points.ids, points.plan.knownComparison?.knownValue]).toEqual([["c", "u"], 4]);
  });
  it("sits a negative skater for the points, not because an unknown is worth more", () => {
    const only = roster([{ id: "n", value: -1 }], { slots: { C: 1 } }), beside = roster([{ id: "n", value: -1 }, { id: "u", value: null }], { slots: { C: 2 } });
    expect([starters(only, "outcome").ids, starters(beside, "outcome").ids, starters(beside, "agp").ids]).toEqual([[], ["u"], ["n", "u"]]);
  });
  it.each([true, false])("lets the goalie minimum change the answer, with an unprojected skater on the roster: %s", unprojected => {
    const minimum = { required: 1, credited: 0, counts: "starts" as const, penalty: "lose_goalie_points" as const, periodStart: day(0), periodEnd: day(1) };
    // Two goalies on one night. Starting neither misses the minimum, which wipes out the 30 banked goalie points.
    const data = (banked: number) => { const row = roster([{ id: "g", value: -2, at: ["G"], start: 1 }, { id: "c", value: 4 }, ...(unprojected ? [{ id: "u", value: null, at: ["D"] }] : [])], { slots: { C: 1, G: 1, D: 1 }, minimum });
      row.rules.scoring.weights = { pts: 1, SHUTOUTS_GOALIE: 3 }; row.realized = { pts: 0, SHUTOUTS_GOALIE: banked };
      for (const forecast of row.forecasts) if (forecast.playerId === "g") { forecast.stats.SHUTOUTS_GOALIE = 0; Object.assign(forecast, bound(forecast)); } return row; };
    const bound = (forecast: GameForecast) => fixtureRsoBound("fixture", forecast.cutoffAt!, ["pts", "SHUTOUTS_GOALIE"]);
    vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], ["pts", "SHUTOUTS_GOALIE"]));
    expect(starters(data(10), "outcome").ids).toContain("g");
    expect(starters(data(0), "outcome").ids).not.toContain("g");
    expect(starters(data(0), "agp").ids).toContain("g");
  });
});

describe("whole-lineup choice against every legal lineup", () => {
  const cases: Array<[string, Member[], Options]> = [
    ["UTIL frees the only slot a defender can fill", [{ id: "d", value: 3, at: ["D"] }, { id: "c", value: 5 }, { id: "w", value: 4, at: ["C", "LW"] }, { id: "u", value: null, at: ["LW"] }], { slots: { C: 1, LW: 1, UTIL: 1, BN: 1 } }],
    ["the higher player's only slot is a lower player's best slot", [{ id: "hi", value: 6, at: ["C"] }, { id: "lo", value: 5, at: ["C", "LW"] }, { id: "lw", value: 4.5, at: ["LW"] }, { id: "u", value: null, at: ["C"] }], { slots: { C: 1, LW: 1, BN: 2 } }],
    ["a locked slot removes the pairwise choice", [{ id: "lock", value: 1 }, { id: "hi", value: 9 }, { id: "mid", value: 5 }, { id: "u", value: null }], { slots: { C: 2, BN: 2 }, locks: [["lock", "C#1"]] }],
    ["a locked bench player stays out", [{ id: "out", value: 9 }, { id: "a", value: 1 }, { id: "u", value: null }], { slots: { C: 1, BN: 2 }, locks: [["out", null]] }],
  ];
  it.each(cases.flatMap(row => (["agp", "outcome"] as const).map(goal => [...row, goal] as const)))("%s", (_, members, options, goal) => matches(members, options, goal));
  it.each(["agp", "outcome"] as const)("matches 400 random rosters with flex slots, dual positions, locks, negatives and unknowns (%s)", objective => {
    let seed = 334;
    const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const spots = [["C"], ["LW"], ["RW"], ["D"], ["C", "LW"], ["LW", "RW"], ["C", "RW"], ["G"]];
    for (let run = 0; run < 400; run++) {
      const members = Array.from({ length: 3 + Math.floor(random() * 4) }, (_, index): Member => ({ id: `p${index}`, at: spots[Math.floor(random() * spots.length)], start: Math.ceil(random() * 100) / 100,
        value: random() < 0.35 ? null : Math.round((random() * 12 - 2) * 1e4) / 1e4 + 1e-4 }));
      const slots = { C: Math.floor(random() * 2) + 1, LW: Math.floor(random() * 2), D: Math.floor(random() * 2), G: Math.floor(random() * 3), UTIL: Math.floor(random() * 2), BN: 6 };
      const locked = random() < 0.3 ? members.find(member => member.at!.includes("C")) : undefined;
      matches(members, { slots, ...(locked ? { locks: [[locked.id, random() < 0.5 ? "C#1" : null]] } : {}) }, objective);
    }
  });
});

describe("weekly lineups", () => {
  it.each(["agp", "outcome"] as const)("ranks the known players, and a player missing one game by the games that have projections (%s)", objective => {
    const data = roster([{ id: "a", value: 1 }, { id: "b", value: 6 }, { id: "z", value: 4 }], { slots: { C: 2, BN: 1 }, days: 2, weekly: true });
    data.forecasts = data.forecasts.filter(row => !(row.playerId === "b" && row.gameId.endsWith("-1")));
    const { plan, ids } = starters(data, objective);
    expect(ids).toEqual(["b", "z"]);
    expect(plan.activeGames).toBe(4);
    expect(plan.projectedValue).toBeNull();
  });
});

describe("dropping a player without a projection (Chef's decision under TJ #331)", () => {
  const league = () => {
    const data = roster([{ id: "keep", value: 5 }, { id: "blank", value: null, at: ["D"] }, { id: "free", value: null, at: ["D"] }], { slots: { C: 1, D: 1 }, days: 3 });
    data.players[2].availability = "free_agent"; data.roster = data.roster.slice(0, 2);
    data.games = data.games.filter(game => game.teamAbbreviation !== "T1" || game.id.endsWith("-0"));
    data.rules.periods = [{ id: "w", start: "2026-10-05T07:00:00Z", end: "2026-10-12T07:00:00Z", remaining: 2, source: "manager" }];
    return data;
  };
  const ticked = { ...intent, objective: "agp" as const, protectedPlayerIds: [DROP_MARKS, "keep"] };
  it("offers him under Most starts once the manager ticks his Drop box, in Best Fit and the plan", () => {
    const data = league(), plan = candidatePlanMetrics(data, ticked).candidates[0].plans[0], result = planRoster(data, ticked);
    expect([plan?.steps[0].dropPlayerId, plan?.netAGP, plan?.netPoints]).toEqual(["blank", 2, null]);
    expect(result.streaming?.chains[0]).toMatchObject({ netGames: 2, netPoints: null });
    expect(result.streaming?.chains[0].steps[0].dropPlayerId).toBe("blank");
  });
  it.each([["no tick", { ...intent, objective: "agp" as const }], ["the points goal", { ...ticked, objective: "outcome" as const }]] as const)("never picks him with %s", (_, goal) => {
    const data = league(), result = planRoster(data, goal);
    const steps = [...candidatePlanMetrics(data, goal).candidates.flatMap(row => row.plans), ...result.streaming?.chains ?? [], ...result.alternatives].flatMap(plan => plan.steps);
    expect(steps.filter(step => step.dropPlayerId === "blank")).toEqual([]);
  });
});

describe("goalie minimum: credited and projected starts stay apart (TJ #334)", () => {
  const minimum = { required: 3, credited: 1, counts: "appearances" as const, penalty: "none" as const, periodStart: day(0), periodEnd: day(1) };
  const goalies = (starts: Array<number | undefined>) => starts.map((start, index): Member => ({ id: `g${index}`, value: 3, at: ["G"], ...(start === undefined ? {} : { start }) }));
  it.each(["agp", "outcome"] as const)("adds projected starts to the credited count without changing it (%s)", objective => {
    const { plan } = starters(roster(goalies([0.9, 0.4]), { slots: { G: 2 }, minimum }), objective);
    expect(plan.goalie).toMatchObject({ credited: 1, required: 3, confirmed: 0, risk: true, minimumSatisfied: false });
    expect([plan.goalie.expectedStarts, plan.goalie.projected]).toEqual([expect.closeTo(1.3, 9), expect.closeTo(2.3, 9)]);
    expect(plan.limitations).toContain("Goalie appearances are projected from starts, a floor: relief appearances can add more.");
  });
  it.each(["agp", "outcome"] as const)("leaves the projected count unknown when one start chance is missing, and keeps the credited one (%s)", objective => {
    const { plan } = starters(roster(goalies([0.9, undefined]), { slots: { G: 2 }, minimum }), objective);
    expect(plan.goalie).toMatchObject({ credited: 1, projected: null, expectedStarts: null, risk: true });
  });
  it("never reads an unread credited count as zero", () => {
    const { plan } = starters(roster(goalies([0.9, 0.9]), { slots: { G: 2 }, minimum: { ...minimum, credited: null } }), "agp");
    expect(plan.goalie).toMatchObject({ credited: null, projected: null, risk: true });
  });
});
