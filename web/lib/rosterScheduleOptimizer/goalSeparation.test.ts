// @vitest-environment node
// TJ #336: Best projected points maximizes supported points over the whole legal lineup, benching or holding where that is
// better, even with fewer starts; Most starts counts starts first. Both goals against every legal sequence, scored here
// without the planner: two center slots and one goalie slot, some goalies projected below zero.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { planRoster } from "./planning";
import { planningDayStart } from "./planningDates";
import type { GameForecast, PlanEvaluation, PlanIntent, PlanningPlayer, PlanningSnapshot } from "./planningTypes";
import { defaultIntent, defaultWorkspace } from "./workspace";

const scope = { component: "fictional-goals", modelMode: "synthetic", codeVersion: "f1".repeat(32), configurationHash: "a".repeat(64), artifactHash: "b".repeat(64),
  targetKey: "GOALS", horizonGames: 1, conditioning: "synthetic-unconditional", participationLineage: "synthetic-only" };
const policy: rsoPolicy.RsoUsePolicy = { version: "rso-target-use-v1", revision: "fictional-goals", revokedReviewIds: [], reviews: [{ id: "fictional-GOALS", binding: scope,
  reviewedAt: "2026-09-01T00:00:00Z", expiresAt: "2100-01-01T00:00:00Z", inputCutoffFrom: "2026-09-01T00:00:00Z", inputCutoffUntil: "2100-01-01T00:00:00Z",
  allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, prospectiveEvidenceRef: "fictional-evidence", ownerApprovalRef: "fictional-approval" }] };
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(policy); });

const WEEK = Array.from({ length: 7 }, (_, day) => `2026-${day < 6 ? "10" : "11"}-${String(day < 6 ? 26 + day : 1).padStart(2, "0")}`), asOf = "2026-10-26T14:00:00Z";
type Row = { id: string; on: number[]; value: number; own?: boolean; keep?: boolean; goalie?: boolean };
type Slots = { C: number; G: number };
function week(rows: Row[], slots: Slots, bench: number, adds: number): PlanningSnapshot {
  const base = defaultWorkspace(new Date(asOf)), context = { ...base.context, startDate: WEEK[0], endDate: WEEK[6], timeZone: "America/New_York", asOf };
  const games = rows.flatMap(row => row.on.map(day => ({ id: `${row.id}-${day}`, date: WEEK[day], startsAt: `${WEEK[day]}T23:00:00Z`, scheduleRevision: `s-${row.id}`, teamAbbreviation: row.id.toUpperCase(), opponent: "OPP", home: true, status: "scheduled" as const })));
  const players: PlanningPlayer[] = rows.map((row, index) => ({ id: row.id, nhlId: index + 1, nhlTeamId: index + 1, rosterRevision: `r-${row.id}`, name: `Synthetic ${row.id}`, teamAbbreviation: row.id.toUpperCase(), eligiblePositions: [row.goalie ? "G" : "C"],
    eligibilityVerified: true, playerClass: row.goalie ? "goalie" : "skater", availability: row.own ? "rostered" : "free_agent", canDrop: true, ownership: 5, holdValue: null, reserveEligibility: [] }));
  const forecasts = rows.flatMap((row, index) => row.on.map(day => { const game = games.find(item => item.id === `${row.id}-${day}`)!;
    return { playerId: row.id, gameId: game.id, stats: { GOALS: row.value }, conditioning: "unconditional", sourceKind: "detailed", sourceWatermark: "fixture-only", cutoffAt: "2026-10-25T12:00:00Z", issuedAt: "2026-10-25T12:00:00Z", expiresAt: game.startsAt,
      revisionId: `rev-${game.id}`, modelVersion: "fixture", producerCodeVersion: "f1".repeat(32), startProbability: row.goalie ? 1 : null, confirmedStart: false, allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, limitations: [],
      rsoTargetBindings: { GOALS: { ...scope, cutoffAt: "2026-10-25T12:00:00Z" } }, issuedContext: { version: "forge-issued-context-v1", playerId: row.id, gameId: game.id, nhlPlayerId: index + 1, teamId: index + 1, seasonId: context.seasonId, scheduledAt: game.startsAt,
        scheduleRevision: game.scheduleRevision, rosterRevision: `r-${row.id}`, observedAt: "2026-10-25T12:00:00Z", scheduleSourceUpdatedAt: "2026-10-25T12:00:00Z", scheduleFetchedAt: "2026-10-25T12:00:00Z", identityUpdatedAt: "2026-10-25T12:00:00Z", membershipCreatedAt: ["2026-09-01T00:00:00Z"] } } as unknown as GameForecast; }));
  return { id: "goals", context, players, games, forecasts, roster: rows.filter(row => row.own).map(row => ({ playerId: row.id, position: "active" as const })), lockedAssignments: [], realized: {}, opponent: null,
    rules: { ...base.rules, lineupMode: "daily", rosterSlots: { ...slots, BN: bench }, acquisitionTiming: "same_day", acquisitionCost: 1, scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      periods: [{ id: "week", start: planningDayStart(WEEK[0]), end: planningDayStart("2026-11-02"), remaining: adds, source: "provider" }] },
    evidence: { schedule: { source: "fixture", asOf, seasonId: context.seasonId, completeness: "complete", limitations: [] } } };
}
type Goal = "outcome" | "agp";
type Total = { games: number; points: number };
const beats = (a: Total, b: Total, goal: Goal) => goal === "agp" ? a.games !== b.games ? a.games > b.games : a.points > b.points + 1e-9 : a.points > b.points + 1e-9;
/** One night: points fields only players worth more than nothing; starts fields everyone it can, the best first. */
const night = (rows: Row[], slots: Slots, goal: Goal): Total => [false, true].reduce((total, goalie) => {
  const values = rows.filter(row => !!row.goalie === goalie && (goal === "agp" || row.value > 0)).map(row => row.value).sort((a, b) => b - a).slice(0, goalie ? slots.G : slots.C);
  return { games: total.games + values.length, points: total.points + values.reduce((sum, value) => sum + value, 0) };
}, { games: 0, points: 0 });
function everySequence(rows: Row[], slots: Slots, capacity: number, adds: number, goal: Goal): { best: Total; hold: Total } {
  const memo = new Map<string, Total>(), playing = (held: number, day: number) => rows.filter((row, index) => held & (1 << index) && row.on.includes(day));
  const go = (day: number, held: number, used: number, left: number): Total => {
    if (day === 7) return { games: 0, points: 0 };
    const key = `${day}|${held}|${used}|${left}`, known = memo.get(key);
    if (known) return known;
    const tonight = night(playing(held, day), slots, goal), later = go(day + 1, held, used, left);
    let best = { games: tonight.games + later.games, points: tonight.points + later.points };
    if (left) rows.forEach((row, index) => { if (used & (1 << index)) return;
      const size = rows.filter((_, other) => held & (1 << other)).length;
      for (const gone of [...(size < capacity ? [-1] : []), ...rows.flatMap((other, at) => held & (1 << at) && !other.keep ? [at] : [])]) {
        const next = go(day, (gone < 0 ? held : held & ~(1 << gone)) | (1 << index), used | (1 << index), left - 1);
        if (beats(next, best, goal)) best = next;
      } });
    memo.set(key, best); return best;
  };
  const own = rows.reduce((mask, row, index) => row.own ? mask | (1 << index) : mask, 0);
  return { best: go(0, own, own, adds), hold: WEEK.reduce((sum, _, day) => { const one = night(playing(own, day), slots, goal); return { games: sum.games + one.games, points: sum.points + one.points }; }, { games: 0, points: 0 }) };
}
const plan = (rows: Row[], slots: Slots, bench: number, adds: number, goal: Goal) => planRoster(week(rows, slots, bench, adds),
  { ...defaultIntent(), objective: goal, goalieCoverage: "accept_risk", protectedPlayerIds: rows.filter(row => row.own && row.keep).map(row => row.id) } as PlanIntent);
const total = (evaluation: PlanEvaluation): Total => ({ games: evaluation.activeGames, points: evaluation.projectedValue! });

describe("the two lineup goals stay separate", () => {
  it("takes the plan with fewer starts than holding when it is worth more points", () => {
    // The holder plays four nights for 1 each; the star plays once for 9.
    const rows: Row[] = [{ id: "holder", on: [1, 2, 3, 4], value: 1, own: true }, { id: "star", on: [5], value: 9 }, { id: "busy", on: [1, 2, 3, 4, 5], value: 0.5 }];
    const slots = { C: 1, G: 0 }, points = plan(rows, slots, 0, 1, "outcome"), starts = plan(rows, slots, 0, 1, "agp");
    expect(everySequence(rows, slots, 1, 1, "outcome").best).toEqual({ games: 5, points: 13 });
    expect(total(points.streaming!.chains[0].evaluation)).toEqual({ games: 5, points: 13 });
    // Without the first four nights to keep, the only better week has fewer starts.
    const late: Row[] = [{ id: "holder", on: [4, 5, 6], value: 1, own: true }, { id: "star", on: [4], value: 9 }, { id: "busy", on: [3, 4, 5, 6], value: 0.5 }];
    const [first, hold] = [plan(late, slots, 0, 1, "outcome").streaming!.chains[0], everySequence(late, slots, 1, 1, "outcome")];
    expect([hold.hold, hold.best]).toEqual([{ games: 3, points: 3 }, { games: 1, points: 9 }]);
    expect([first.netGames, first.netPoints, first.steps[0].playerId]).toEqual([-2, 6, "star"]);
    expect(plan(late, slots, 0, 1, "agp").streaming!.chains[0].steps[0].playerId).toBe("busy");
    expect(starts.streaming!.chains[0].netGames).toBeGreaterThan(0);
  });
  it("sits a goalie projected below zero, and never adds one, under Best projected points only", () => {
    const rows: Row[] = [{ id: "skater", on: [0, 3], value: 2, own: true, keep: true }, { id: "cold", on: [1, 2], value: -4, own: true, goalie: true }, { id: "worse", on: [1, 2, 3, 4], value: -1, goalie: true }, { id: "good", on: [5], value: 3, goalie: true }];
    const slots = { C: 1, G: 1 }, points = plan(rows, slots, 0, 1, "outcome"), starts = plan(rows, slots, 0, 1, "agp");
    expect(total(points.baseline)).toEqual({ games: 2, points: 4 });
    expect(total(points.streaming!.chains[0].evaluation)).toEqual(everySequence(rows, slots, 2, 1, "outcome").best);
    expect(points.streaming!.chains[0].steps[0].playerId).toBe("good");
    expect(starts.baseline.activeGames).toBe(4);
    expect(starts.streaming!.chains[0].evaluation.activeGames).toBe(everySequence(rows, slots, 2, 1, "agp").best.games);
  });
  it("matches every legal sequence for each goal on seeded weeks", () => {
    let seed = 336; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; }, pick = (count: number) => Math.floor(random() * count);
    const nights = (most: number) => [0, 1, 2, 3, 4, 5, 6].filter(() => pick(7) < most), seen = { fewerStarts: 0, negativeHeld: 0, plans: 0, differ: 0 };
    for (let round = 0; round < 80; round++) {
      const rows: Row[] = [{ id: "ka", on: nights(3), value: 3 + pick(5), own: true, keep: true }, { id: "da", on: nights(4), value: 1 + pick(3), own: true }, { id: "db", on: nights(3), value: 1 + pick(2), own: true },
        { id: "ga", on: nights(3), value: pick(8) - 4 || 1, own: true, goalie: true, keep: true }, ...["fa", "fb", "fc"].map(id => ({ id, on: nights(1 + pick(4)), value: 1 + pick(9) })), { id: "gb", on: nights(3), value: pick(9) - 4 || 1, goalie: true }];
      const slots = { C: 2, G: 1 }, adds = 1 + pick(3), found: Total[] = [];
      for (const goal of ["outcome", "agp"] as const) {
        const { best, hold } = everySequence(rows, slots, 4, adds, goal), result = plan(rows, slots, 1, adds, goal), top = result.streaming!.chains[0], got = top ? total(top.evaluation) : total(result.baseline);
        expect(total(result.baseline), `hold ${round} ${goal}`).toEqual(hold);
        expect(goal === "agp" ? got.games : got.points, `best ${round} ${goal}`).toBeCloseTo(goal === "agp" ? best.games : best.points, 6);
        found.push(got);
        if (top) seen.plans++;
        if (goal === "outcome" && top && top.netGames < 0) seen.fewerStarts++;
      }
      if (rows[3].value < 0) seen.negativeHeld++;
      if (found[0].games < found[1].games) seen.differ++;
    }
    // The seeded weeks must include the cases this test is for.
    expect(seen.fewerStarts).toBeGreaterThan(2); expect(seen.negativeHeld).toBeGreaterThan(20); expect(seen.differ).toBeGreaterThan(20); expect(seen.plans).toBeGreaterThan(100);
  }, 60_000);
});
