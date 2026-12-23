// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { fixtureRsoBound, fixtureRsoPolicy } from "../player-forecasts/rsoUsePolicy.fixtures";
import { candidatePlanMetrics } from "./candidatePlanMetrics";
import { categoryGuidance, categoryShortlist, rankForCategory } from "./categoryGuidance";
import { evaluatePlan } from "./planning";
import type { PlanningPlayer, PlanningSnapshot, ScoringCategory, StatLine } from "./planningTypes";
import { defaultIntent } from "./workspace";

/** Synthetic week, checked Thursday: TOR plays Thu, Fri and Sat; NYI plays Friday only and BOS Saturday only. The manager has one skater (C) and
 * one goalie (G) and no bench, so every add needs a drop. */
const TARGETS = ["GOALS", "SHOTS_ON_GOAL", "HITS", "PLUS_MINUS", "GOALS_AGAINST_GOALIE", "GOALIE_MINUTES", "SAVES_GOALIE", "SHOTS_AGAINST_GOALIE"];
const SOG: ScoringCategory = { key: "SHOTS_ON_GOAL", direction: "higher" }, HITS: ScoringCategory = { key: "HITS", direction: "higher" };
const GA: ScoringCategory = { key: "GOALS_AGAINST_GOALIE", direction: "lower" }, PM: ScoringCategory = { key: "PLUS_MINUS", direction: "higher" };
const GAA: ScoringCategory = { key: "GOALS_AGAINST_AVERAGE", direction: "lower", numerator: "GOALS_AGAINST_GOALIE", denominator: "GOALIE_MINUTES", multiplier: 60 };
const SV: ScoringCategory = { key: "SAVE_PERCENTAGE", direction: "higher", numerator: "SAVES_GOALIE", denominator: "SHOTS_AGAINST_GOALIE" };
const AS_OF = "2026-10-22T14:00:00Z", THU = "2026-10-22", FRI = "2026-10-23", SAT = "2026-10-24", SUN = "2026-10-25";
const skater = (sog: number, hits = 1): StatLine => ({ GOALS: 0.5, SHOTS_ON_GOAL: sog, HITS: hits, PLUS_MINUS: 0 });
const goalie = (against: number, saves = 27): StatLine => ({ GOALS_AGAINST_GOALIE: against, GOALIE_MINUTES: 60, SAVES_GOALIE: saves, SHOTS_AGAINST_GOALIE: saves + against });
const zeros: StatLine = Object.fromEntries(TARGETS.map(key => [key, 0]));
beforeEach(() => { vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy(["fixture"], TARGETS)); });

type Member = { id: string; team?: string; line: StatLine | null; owned?: boolean };
const own: Member[] = [{ id: "center", line: skater(3), owned: true }, { id: "keeper", line: goalie(3), owned: true }];
function league(categories: ScoringCategory[], { members = own, realized = zeros, opponent = { realized: zeros, remaining: zeros }, adds = 1, games = true }: {
  members?: Member[]; realized?: StatLine; opponent?: { realized: StatLine; remaining: StatLine | null } | null; adds?: number | null; games?: boolean } = {}): PlanningSnapshot {
  const id = (value: string) => [...value].reduce((sum, char) => sum * 31 + char.charCodeAt(0), 7) % 1e8;
  const players: PlanningPlayer[] = members.map(({ id: name, team = "TOR", line, owned }) => ({ id: name, nhlId: id(name), nhlTeamId: id(team), rosterRevision: "r", name, teamAbbreviation: team,
    eligiblePositions: [line && "GOALIE_MINUTES" in line || name === "keeper" ? "G" : "C"], eligibilityVerified: true, playerClass: line && "GOALIE_MINUTES" in line || name === "keeper" ? "goalie" : "skater",
    availability: owned ? "rostered" : "free_agent", ownership: 5, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const schedule = !games ? [] : [["TOR", THU], ["TOR", FRI], ["TOR", SAT], ["NYI", FRI], ["BOS", SAT]].map(([team, date]) => ({ id: `${team}-${date}`, scheduleRevision: "s", date,
    startsAt: `${date}T23:00:00Z`, teamAbbreviation: team, opponent: "OPP", home: true, status: "scheduled" as const }));
  const issuedAt = "2026-10-22T10:00:00Z";
  return { id: "week", context: { provider: "manual", seasonId: 20262027, leagueId: "l", teamId: "t", startDate: THU, endDate: SUN, timeZone: "America/New_York", asOf: AS_OF }, players,
    roster: members.filter(row => row.owned).map(row => ({ playerId: row.id, position: "active" })), games: schedule,
    forecasts: schedule.flatMap(game => members.flatMap(({ id: name, team = "TOR", line }) => {
      const player = players.find(row => row.id === name)!;
      return line && team === game.teamAbbreviation ? [{ playerId: name, gameId: game.id, ...fixtureRsoBound("fixture", issuedAt, Object.keys(line)), stats: line, conditioning: "unconditional" as const,
        sourceKind: "detailed" as const, sourceWatermark: "w", cutoffAt: issuedAt, issuedAt, expiresAt: game.startsAt, modelVersion: "fixture", revisionId: `${name}-${game.id}`,
        issuedContext: { version: "forge-issued-context-v1" as const, playerId: name, gameId: game.id, nhlPlayerId: player.nhlId!, teamId: player.nhlTeamId!, seasonId: 20262027, scheduledAt: game.startsAt,
          scheduleRevision: "s", rosterRevision: "r", observedAt: issuedAt, scheduleSourceUpdatedAt: null, scheduleFetchedAt: null, identityUpdatedAt: null, membershipCreatedAt: [] },
        allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, startProbability: player.playerClass === "goalie" ? 1 : null, confirmedStart: false, limitations: [] }] : [];
    })),
    rules: { lineupMode: "daily", rosterSlots: { C: 1, G: 1 }, acquisitionTiming: "same_day", acquisitionCost: 1, waivers: { mode: "priority", remainingBudget: null },
      periods: [{ id: "week", start: "2026-10-19T04:00:00Z", end: "2026-10-26T04:00:00Z", remaining: adds, source: adds === null ? "unknown" : "manager" }],
      scoring: { mode: "categories", weights: {}, categories }, goalieMinimum: { required: null, credited: null, counts: "unknown", penalty: "none" }, unsupported: [] },
    lockedAssignments: [], realized, opponent: opponent && { roster: [], ...opponent },
    evidence: { schedule: { source: "s", asOf: AS_OF, seasonId: 20262027, completeness: "complete", limitations: [] } } };
}
const against = (realized: StatLine, remaining: StatLine | null = zeros) => ({ realized: { ...zeros, ...realized }, remaining });
function read(data: PlanningSnapshot) {
  const hold = evaluatePlan(data, defaultIntent(), "agp", [], false), { candidates } = candidatePlanMetrics(data, defaultIntent());
  return { hold, candidates, guides: categoryGuidance(data, hold, candidates) };
}
const only = (data: PlanningSnapshot) => read(data).guides[0];

describe("category states", () => {
  // The center's three starts project nine shots.
  it.each([
    ["ahead by more than an event or a start", 5, "defend", "ahead"],
    ["one start short of losing the lead", 6, "close", "one_start"],
    ["one start from catching up", 12, "close", "one_start"],
    ["tied", 9, "close", "tied"],
    ["a gap of one whole shot", 10, "close", "one_event"],
  ])("%s", (_, shots, state, reason) => {
    // The opponent still has projected shots, so nothing is settled by the score alone.
    expect(only(league([SOG], { opponent: against({ SHOTS_ON_GOAL: shots - 1 }, { ...zeros, SHOTS_ON_GOAL: 1 }) }))).toMatchObject({ state, reason, decided: null, own: 9, opponent: shots, swingPlayerId: reason === "one_start" ? "center" : null });
  });
  it("reads a lower total as ahead when lower is better", () => {
    expect(only(league([GA], { opponent: against({ GOALS_AGAINST_GOALIE: 14 }) }))).toMatchObject({ own: 9, lead: 5, state: "defend" });
    expect(only(league([GAA], { opponent: against({ GOALS_AGAINST_GOALIE: 6, GOALIE_MINUTES: 60 }) }))).toMatchObject({ own: 3, opponent: 6, lead: 3, state: "defend" });
  });
  it("chases only when a checked legal swap catches up, and says how many do", () => {
    const guide = only(league([SOG], { members: [...own, { id: "shooter", line: skater(8) }], opponent: against({ SHOTS_ON_GOAL: 16 }) }));
    expect(guide).toMatchObject({ state: "chase", reason: "plan_catches_up", own: 9 });
    expect(guide.changing).toBeGreaterThan(0);
    expect(guide.changing).toBeLessThanOrEqual(guide.checked);
  });
  it("concedes only when the best case, every start plus the best add, still falls short", () => {
    const members = [...own, { id: "shooter", line: skater(8) }];
    expect(only(league([SOG], { members, opponent: against({ SHOTS_ON_GOAL: 35 }) }))).toMatchObject({ state: "concede", reason: "best_case_short", decided: null });
    // 9 + 24 = 33 is possible with no slot limits, but no checked swap gets there: not proven either way.
    expect(only(league([SOG], { members, opponent: against({ SHOTS_ON_GOAL: 32 }) }))).toMatchObject({ state: "unknown", reason: "behind_unproven", changing: 0 });
  });
  it("does not concede while a rostered player's projection is missing, and names him", () => {
    expect(only(league([SOG], { members: [{ ...own[0], line: null }, own[1]], opponent: against({ SHOTS_ON_GOAL: 90 }) }))).toMatchObject({ state: "unknown", reason: "own_projection_missing", missingPlayerId: "center", own: null });
  });
  it("concedes a ratio by its pooled parts", () => {
    // 18 against in 120 minutes banked; three more 3-goal games give 27 in 300 = 5.40, and nobody better can be added.
    expect(only(league([GAA], { realized: { GOALS_AGAINST_GOALIE: 18, GOALIE_MINUTES: 120 }, opponent: against({ GOALS_AGAINST_GOALIE: 4, GOALIE_MINUTES: 120 }) }))).toMatchObject({ own: expect.closeTo(5.4, 9), opponent: 2, state: "concede" });
  });
});

describe("already decided", () => {
  it.each([[8, "defend", "won"], [9, "close", "tied"], [10, "concede", "lost"]])("with nothing left on either side, their %i shots", (shots, state, decided) => {
    expect(only(league([SOG], { games: false, realized: { SHOTS_ON_GOAL: 9 }, opponent: against({ SHOTS_ON_GOAL: shots }) }))).toMatchObject({ state, decided, reason: "final" });
  });
  it("settles a count that can only rise once it passes their final total, in either direction", () => {
    expect(only(league([SOG], { realized: { SHOTS_ON_GOAL: 20 }, opponent: against({ SHOTS_ON_GOAL: 15 }) }))).toMatchObject({ state: "defend", decided: "won" });
    expect(only(league([GA], { realized: { GOALS_AGAINST_GOALIE: 20 }, opponent: against({ GOALS_AGAINST_GOALIE: 15 }) }))).toMatchObject({ state: "concede", decided: "lost" });
  });
  it("never settles plus/minus early, or anything while the opponent has more to come", () => {
    expect(only(league([PM], { realized: { PLUS_MINUS: 9 }, opponent: against({ PLUS_MINUS: 2 }) })).decided).toBeNull();
    expect(only(league([SOG], { realized: { SHOTS_ON_GOAL: 20 }, opponent: against({ SHOTS_ON_GOAL: 5 }, { ...zeros, SHOTS_ON_GOAL: 1 }) })).decided).toBeNull();
  });
});

describe("missing and zero values", () => {
  it("tells a zero denominator from a missing one", () => {
    const noGoalie = [own[0]];
    expect(only(league([SV], { members: noGoalie, realized: { SAVES_GOALIE: 0, SHOTS_AGAINST_GOALIE: 0 } }))).toMatchObject({ state: "unknown", reason: "own_undefined", own: null });
    expect(only(league([SV], { opponent: against({}) }))).toMatchObject({ state: "unknown", reason: "opponent_undefined", opponent: null });
    expect(only(league([SV], { realized: { SAVES_GOALIE: 50 }, opponent: against({ SAVES_GOALIE: 50, SHOTS_AGAINST_GOALIE: 55 }) }))).toMatchObject({ state: "unknown", reason: "own_banked_missing", own: null });
    expect(only(league([GAA], { opponent: { realized: { GOALS_AGAINST_GOALIE: 4 }, remaining: { GOALS_AGAINST_GOALIE: 0 } } }))).toMatchObject({ state: "unknown", reason: "opponent_part_missing" });
  });
  it("does not count a missing or null banked total as zero", () => {
    const opponent = against({ SHOTS_ON_GOAL: 12 });
    for (const realized of [{}, { SHOTS_ON_GOAL: null }] as StatLine[]) expect(only(league([SOG], { realized, opponent }))).toMatchObject({ state: "unknown", reason: "own_banked_missing", own: null });
  });
  it("leaves goalie categories unknown when the minimum may be missed, and skater ones alone", () => {
    const data = league([SOG, GA], { opponent: against({ SHOTS_ON_GOAL: 2, GOALS_AGAINST_GOALIE: 20 }) });
    data.rules.goalieMinimum = { required: 9, credited: 0, counts: "starts", penalty: "lose_goalie_categories", periodStart: "2026-10-19", periodEnd: "2026-10-26" };
    expect(read(data).guides.map(row => [row.key, row.state, row.reason])).toEqual([["SHOTS_ON_GOAL", "defend", "ahead"], ["GOALS_AGAINST_GOALIE", "unknown", "goalie_minimum"]]);
  });
});

describe("no opponent projection (Yahoo today)", () => {
  const members = [...own, { id: "shooter", line: skater(8) }];
  it.each([["no opponent", null, "opponent_missing", null], ["rest of week null", against({ SHOTS_ON_GOAL: 12 }, null), "opponent_remaining_missing", 12]] as const)("%s: no state is claimed, and manual focus still ranks", (_, opponent, reason, theirs) => {
    const { guides: [guide], candidates } = read(league([SOG], { members, realized: { SHOTS_ON_GOAL: 4 }, opponent }));
    expect(guide).toMatchObject({ state: "unknown", reason, own: 13, opponent: null, lead: null, ownBanked: 4, opponentBanked: theirs });
    expect(rankForCategory(candidates, SOG, false).ranked[0]).toMatchObject({ playerId: "shooter", delta: 15 });
  });
});

describe("specialist ranking", () => {
  // One Friday game with 20 shots replaces the center's Friday and Saturday games: a start fewer, fourteen more shots, two hits lost.
  const members = [...own, { id: "specialist", team: "NYI", line: skater(20, 0) }, { id: "regular", line: skater(3.5, 1) }];
  it("ranks a specialist who loses starts first in his category, with every trade-off kept", () => {
    const { candidates } = read(league([SOG, HITS], { members, opponent: null }));
    const shots = rankForCategory(candidates, SOG, false), hits = rankForCategory(candidates, HITS, false);
    const best = shots.ranked[0];
    expect(best.playerId).toBe("specialist");
    expect(best.delta).toBeGreaterThan(shots.ranked.find(row => row.playerId === "regular")!.delta!);
    const heavy = candidates.find(row => row.playerId === "specialist")!.plans.map(plan => ({ games: plan.netAGP, shots: plan.categoryBreakdown!.find(row => row.key === "SHOTS_ON_GOAL")!.delta, hits: plan.categoryBreakdown!.find(row => row.key === "HITS")!.delta }));
    expect(heavy).toContainEqual({ games: -1, shots: 14, hits: -2 });
    expect(hits.ranked.map(row => row.playerId)).not.toContain("regular");
  });
  it("wins the category by losing a start", () => {
    const data = league([SOG, HITS], { members: members.slice(0, 3), opponent: against({ SHOTS_ON_GOAL: 14 }) });
    const { guides, candidates } = read(data);
    expect(guides[0]).toMatchObject({ state: "chase", own: 9 });
    const { plan, delta } = rankForCategory(candidates, SOG, false).ranked[0];
    expect([plan.netAGP, 9 + delta!]).toEqual([-1, 23]);
  });
  it("puts a drop in a lower-is-better category first and a worse one out of the ranking", () => {
    const { candidates } = read(league([GAA], { members: [...own, { id: "stingy", team: "NYI", line: goalie(1) }, { id: "leaky", team: "BOS", line: goalie(5) }], opponent: null }));
    const { ranked, noGain } = rankForCategory(candidates, GAA, false);
    expect(ranked.map(row => row.playerId)).toEqual(["stingy"]);
    expect(ranked[0].delta).toBeLessThan(0);
    expect(noGain.map(row => row.playerId)).toContain("leaky");
  });
  it("lists an unknown change last, never as zero", () => {
    const { candidates } = read(league([SOG], { members, opponent: null }));
    const blank = candidates.map(row => row.playerId !== "specialist" ? row : { ...row, plans: row.plans.map(plan => ({ ...plan, categoryBreakdown: null })), alternatives: [] });
    const result = rankForCategory(blank, SOG, false);
    expect(result.unknown.map(row => [row.playerId, row.delta])).toEqual([["specialist", null]]);
    expect(result.ranked.map(row => row.playerId)).toEqual(["regular"]);
  });
  it("shortlists by the category, so a one-game specialist isn't cut for playing less", () => {
    const data = league([SOG, GAA], { members: [...members, { id: "stingy", team: "NYI", line: goalie(1) }], opponent: null }), { hold } = read(data);
    expect(categoryShortlist(data, hold, "SHOTS_ON_GOAL")).toEqual(["specialist", "regular"]);
    expect(categoryShortlist(data, hold, "GOALS_AGAINST_AVERAGE")).toEqual(["stingy"]);
  });
  it("gets a one-game specialist compared when forty players have more games", () => {
    const crowd = Array.from({ length: 40 }, (_, index) => ({ id: `r${String(index).padStart(2, "0")}`, line: skater(2) }));
    const data = league([SOG], { members: [...own, ...crowd, { id: "specialist", team: "NYI", line: skater(20) }], opponent: null });
    const compared = (requestedPlayerIds: string[]) => candidatePlanMetrics(data, defaultIntent(), { requestedPlayerIds }).candidates;
    expect(compared([]).map(row => row.playerId)).not.toContain("specialist");
    const hold = evaluatePlan(data, defaultIntent(), "agp", [], false);
    expect(rankForCategory(compared(categoryShortlist(data, hold, "SHOTS_ON_GOAL")), SOG, false).ranked[0].playerId).toBe("specialist");
  });
});

it("says nothing about a points league", () => {
  const data = league([SOG]); data.rules.scoring.mode = "points";
  expect(categoryGuidance(data, evaluatePlan(data, defaultIntent(), "agp", [], false))).toEqual([]);
});

it("counts a goalie's starts by chance, as the planner does, and never weights them twice (TJ #342)", () => {
  // Projections are already unconditional: a 50% goalie projects half of 27 saves on 30 shots a night.
  const data = league([{ key: "SAVES_GOALIE", direction: "higher" }, SV], { members: [own[0], { id: "keeper", line: { GOALS_AGAINST_GOALIE: 1.5, GOALIE_MINUTES: 30, SAVES_GOALIE: 13.5, SHOTS_AGAINST_GOALIE: 15 }, owned: true }], opponent: against({ SAVES_GOALIE: 80, SHOTS_AGAINST_GOALIE: 100 }) });
  data.forecasts = data.forecasts.map(row => row.playerId === "keeper" ? { ...row, startProbability: 0.5 } : row);
  const { hold, guides } = read(data);
  expect(guides.map(row => row.own)).toEqual([40.5, 0.9]);
  expect(guides.map(row => row.own)).toEqual(hold.categoryResults.map(row => row.own));
});

it("reads the page's admitted projections as they are, outside the read that approved them", () => {
  const data = league([SOG], { members: [...own, { id: "shooter", line: skater(8) }], opponent: against({ SHOTS_ON_GOAL: 90 }) }), { hold, candidates } = read(data);
  vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixtureRsoPolicy([], []));
  expect(categoryGuidance(data, hold, candidates)[0].state).toBe("concede");
  expect(categoryShortlist(data, hold, "SHOTS_ON_GOAL")).toEqual(["shooter"]);
});

describe("unknown goalie start chances (TJ #342, #434)", () => {
  const SAVES: ScoringCategory = { key: "SAVES_GOALIE", direction: "higher" };
  const unknownFor = (data: PlanningSnapshot, ...ids: string[]) => { data.forecasts = data.forecasts.map(row => ids.includes(row.playerId) ? { ...row, startProbability: null } : row); return data; };
  const stingy: Member = { id: "stingy", team: "NYI", line: goalie(1, 100) };
  it("leaves the manager's goalie categories unknown and names the goalie; skater ones are untouched", () => {
    const data = unknownFor(league([SOG, SAVES, GAA], { opponent: against({ SHOTS_ON_GOAL: 2, SAVES_GOALIE: 20, GOALS_AGAINST_GOALIE: 9, GOALIE_MINUTES: 60 }) }), "keeper");
    expect(read(data).guides.map(row => [row.state, row.reason, row.own, row.lead, row.unknownGoalieIds])).toEqual([["defend", "ahead", 9, 7, []],
      ["unknown", "goalie_chance_unknown", null, null, ["keeper"]], ["unknown", "goalie_chance_unknown", null, null, ["keeper"]]]);
  });
  it("still says so with no opponent projection, and still settles a banked count that can't come back", () => {
    expect(only(unknownFor(league([SAVES], { opponent: against({ SAVES_GOALIE: 20 }, null) }), "keeper"))).toMatchObject({ reason: "goalie_chance_unknown", own: null });
    expect(only(unknownFor(league([SAVES], { realized: { SAVES_GOALIE: 40 }, opponent: against({ SAVES_GOALIE: 20 }) }), "keeper"))).toMatchObject({ state: "defend", decided: "won", reason: "already_settled" });
  });
  it("never chases on a swap whose goalie may not start, nor concedes while he could help", () => {
    const data = () => league([SAVES], { members: [...own, stingy], opponent: against({ SAVES_GOALIE: 125 }) });
    expect(only(data())).toMatchObject({ state: "chase", own: 81 });
    expect(only(unknownFor(data(), "stingy"))).toMatchObject({ state: "unknown", reason: "behind_unproven", changing: 0 });
    const far = () => league([SAVES], { members: [...own, stingy], opponent: against({ SAVES_GOALIE: 400 }) });
    expect(only(far()).state).toBe("concede");
    expect(only(unknownFor(far(), "stingy"))).toMatchObject({ state: "unknown", reason: "behind_unproven" });
  });
  it("ranks sure gains only, then keeps the uncertain apart from no gain and unknown", () => {
    const members = [...own, stingy, { id: "steady", team: "BOS", line: goalie(1, 60) }];
    const { candidates } = read(unknownFor(league([SAVES, SOG], { members, opponent: null }), "stingy")), result = rankForCategory(candidates, SAVES, false);
    expect(result.ranked.map(row => row.playerId)).toEqual(["steady"]);
    expect(result.uncertain.map(row => [row.playerId, row.delta! > 0])).toEqual([["stingy", true]]);
    expect([...result.noGain, ...result.unknown]).toEqual([]);
  });
  it("ranks a skater swap as usual when the unknown goalie is on both sides", () => {
    const data = unknownFor(league([SOG, SAVES], { members: [...own, { id: "shooter", line: skater(8) }], opponent: null }), "keeper"), { candidates } = read(data);
    expect(rankForCategory(candidates, SOG, false)).toMatchObject({ ranked: [{ playerId: "shooter", delta: 15 }], uncertain: [] });
    expect(rankForCategory(candidates, SAVES, false)).toMatchObject({ ranked: [], uncertain: [], noGain: [{ playerId: "shooter", delta: 0 }] });
  });
  /** As FORGE's bridge sends it: no chance, and every stat blank. */
  const blank = (data: PlanningSnapshot, ...ids: string[]) => { data.forecasts = data.forecasts.map(row => ids.includes(row.playerId) ? { ...row, startProbability: null, stats: Object.fromEntries(Object.keys(row.stats).map(key => [key, null])) } : row); return data; };
  it("names every goalie whose chance is unknown when his line is blank, before calling it a missing projection", () => {
    const pair = league([SAVES, GAA], { members: [...own, { id: "backup", team: "NYI", line: goalie(2), owned: true }], opponent: against({ SAVES_GOALIE: 20, GOALS_AGAINST_GOALIE: 9, GOALIE_MINUTES: 60 }) });
    pair.rules.rosterSlots = { C: 1, G: 2 };
    expect(read(blank(pair, "keeper", "backup")).guides.map(row => [row.state, row.reason, row.own, row.unknownGoalieIds])).toEqual(Array(2).fill(["unknown", "goalie_chance_unknown", null, ["backup", "keeper"]]));
    expect(only(blank(league([SAVES], { opponent: against({ SAVES_GOALIE: 20 }, null) }), "keeper"))).toMatchObject({ reason: "goalie_chance_unknown" });
    // The banked count alone still settles it.
    expect(only(blank(league([SAVES], { realized: { SAVES_GOALIE: 40 }, opponent: against({ SAVES_GOALIE: 20 }) }), "keeper"))).toMatchObject({ state: "defend", decided: "won", reason: "already_settled" });
  });
  it("counts compared swaps whose change isn't known apart from no swaps at all", () => {
    const guide = only(blank(league([SAVES], { members: [...own, stingy], opponent: against({ SAVES_GOALIE: 125 }) }), "stingy"));
    expect(guide).toMatchObject({ state: "unknown", reason: "behind_unproven", checked: expect.any(Number) });
    expect(guide.unclear).toBeGreaterThan(0);
    expect(only(league([SOG], { opponent: against({ SHOTS_ON_GOAL: 32 }), adds: 0 })).unclear).toBe(0);
  });
  it("doesn't concede while an available goalie has a blank line or no line at all", () => {
    const far = () => league([SAVES], { members: [...own, stingy], opponent: against({ SAVES_GOALIE: 400 }) });
    expect(only(far()).state).toBe("concede");
    expect(only(blank(far(), "stingy"))).toMatchObject({ state: "unknown", reason: "behind_unproven" });
    const none = far(); none.forecasts = none.forecasts.filter(row => row.playerId !== "stingy");
    expect(only(none)).toMatchObject({ state: "unknown", reason: "behind_unproven" });
  });
  it("never calls a ratio gain sure while an unknown goalie is in both lineups", () => {
    // The keeper stops 39 of 40 over three games; one 27-of-30 goalie is swapped for an 8-of-9 one. If the keeper never starts, SV% falls.
    const line = (saves: number, shots: number): StatLine => ({ GOALS_AGAINST_GOALIE: shots - saves, GOALIE_MINUTES: 60, SAVES_GOALIE: saves, SHOTS_AGAINST_GOALIE: shots });
    const data = league([SV, SAVES], { members: [own[0], { id: "keeper", line: line(39, 40), owned: true }, { id: "busy", team: "NYI", line: line(27, 30), owned: true }, { id: "quiet", team: "NYI", line: line(8, 9) }], opponent: null });
    data.rules.rosterSlots = { C: 1, G: 2 };
    const plan = (delta: number, key: string) => ({ playerId: "quiet", complete: true, plans: [{ ...read(data).candidates[0].plans[0], starts: undefined, categoryBreakdown: [{ key, direction: "higher" as const, ratio: key === "SAVE_PERCENTAGE", multiplier: 1, before: 0.95, after: 0.95 + delta, delta, gain: null, sacrifice: null, components: null, opponent: null, coverage: "known" as const, reason: null }] }] });
    const ratio = [plan(0.009, "SAVE_PERCENTAGE")], count = [plan(3, "SAVES_GOALIE")];
    expect(rankForCategory(ratio, SV, false).ranked).toHaveLength(1);
    expect(rankForCategory(ratio, SV, true)).toMatchObject({ ranked: [], uncertain: [{ playerId: "quiet" }] });
    // In a count he adds the same to both sides, so he cancels.
    expect(rankForCategory(count, SAVES, true).ranked).toHaveLength(1);
  });
});

it("concedes only when the best case is more than one event short, as Close counts it", () => {
  // Hits: the center projects one a game, three in all, and nobody can be added.
  const best = (theirs: number) => only(league([HITS], { adds: 0, realized: { HITS: 1.2 }, members: [{ ...own[0], line: skater(3, 1) }, own[1]], opponent: against({ HITS: theirs }) }));
  expect(best(5)).toMatchObject({ state: "close", reason: "one_event" });
  // The lineup can't use the second center's three hits, so it is well behind, but the best case comes within one.
  const crowded = (theirs: number) => {
    const data = league([HITS], { adds: 0, realized: { HITS: 0.2 }, members: [...own, { id: "second", line: skater(3, 1), owned: true }], opponent: against({ HITS: theirs }) });
    data.rules.rosterSlots = { C: 1, G: 1, BN: 1 };
    return only(data);
  };
  expect(crowded(7)).toMatchObject({ state: "unknown", reason: "behind_unproven" });
  expect(crowded(20)).toMatchObject({ state: "concede", reason: "best_case_short" });
});
