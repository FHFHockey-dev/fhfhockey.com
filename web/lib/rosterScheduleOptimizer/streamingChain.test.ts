import { beforeEach, describe, expect, it, vi } from "vitest";
import * as rsoPolicy from "../player-forecasts/rsoUsePolicy";
import { defaultIntent, defaultWorkspace } from "./workspace";
import { checkPlanSteps, evaluatePlan, forecastPointsReader, hasKnownPointsComparison, noMoveDropOrder, planRoster, playerAssignedPoints } from "./planning";
import { candidatePlanForSort, candidatePlanMetrics } from "./candidatePlanMetrics";
import { comparablePointsDelta } from "./pointsComparison";
import { lineupGapReport } from "./lineupGaps";
import { knownDropOrder } from "./retention";
import { reconcileIntent } from "./reconciliation";
import { INFERRED_GOALIE_MINIMUM_KEY, INFERRED_GOALIE_MINIMUM_SOURCE, supplementProviderRules } from "./providerRules";
import { yahooInferredGoalieMinimum } from "../integrations/yahoo/rosterPlanning";
import { buildStreamingChains, STREAMING_NO_DROP, streamingChainSteps, type StreamingChainDetail, type StreamingPlanWithAlternatives } from "./streamingChain";
import { planningDayStart } from "./planningDates";
import { snapshotSchema } from "../in-season/workspaceSchema";
import type { GameForecast, PlanIntent, PlanStep, PlanningPlayer, PlanningSnapshot, StreamingChain } from "./planningTypes";

// Synthetic teams and players only. One fictional review covers the single scored target.
const fixtureScope = { component: "fictional-streams", modelMode: "synthetic", codeVersion: "f1".repeat(32),
  configurationHash: "a".repeat(64), artifactHash: "b".repeat(64), targetKey: "GOALS", horizonGames: 1,
  conditioning: "synthetic-unconditional", participationLineage: "synthetic-only" };
const fixturePolicy: rsoPolicy.RsoUsePolicy = { version: "rso-target-use-v1", revision: "fictional-stream-reviews",
  revokedReviewIds: [], reviews: [{ id: "fictional-GOALS", binding: fixtureScope, reviewedAt: "2026-09-01T00:00:00Z",
    expiresAt: "2100-01-01T00:00:00Z", inputCutoffFrom: "2026-09-01T00:00:00Z", inputCutoffUntil: "2100-01-01T00:00:00Z",
    allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false },
    prospectiveEvidenceRef: "fictional-evidence", ownerApprovalRef: "fictional-approval" }] };
beforeEach(() => vi.spyOn(rsoPolicy, "currentRsoUsePolicy").mockReturnValue(fixturePolicy));

const ZONE = "America/New_York";
// Mon 2026-10-26 … Sun 2026-11-01; every game starts 7 p.m. ET.
const WEEK = Array.from({ length: 7 }, (_, day) => new Date(Date.UTC(2026, 9, 26 + day)).toISOString().slice(0, 10));
type Spec = { id: string; team: string; days: number[]; perGame: number; rostered?: boolean; positions?: string[];
  recentTotals?: PlanningPlayer["recentTotals"]; startProbability?: number; waiverClearsAt?: string };
type WeekOptions = { asOf?: string; remaining?: number; slots?: Record<string, number>; startDate?: string;
  goalieMinimum?: Partial<PlanningSnapshot["rules"]["goalieMinimum"]>; waivers?: PlanningSnapshot["rules"]["waivers"] };

function week(specs: Spec[], options: WeekOptions = {}): PlanningSnapshot {
  const workspace = defaultWorkspace(new Date("2026-10-26T12:00:00Z"));
  const asOf = options.asOf ?? "2026-10-26T14:00:00Z";
  const teams = new Map<string, number[]>();
  for (const spec of specs) teams.set(spec.team, [...new Set([...(teams.get(spec.team) ?? []), ...spec.days])]);
  const games = [...teams].flatMap(([team, days]) => days.map(day => ({ id: `${team}-${day}`, date: WEEK[day],
    startsAt: `${WEEK[day]}T23:00:00Z`, scheduleRevision: `schedule-${team}`, teamAbbreviation: team, opponent: "OPP",
    home: true, status: "scheduled" as const })));
  const players: PlanningPlayer[] = specs.map((spec, index) => ({ id: spec.id, nhlId: index + 1, nhlTeamId: index + 1,
    rosterRevision: `roster-${spec.id}`, name: `Synthetic ${spec.id}`, teamAbbreviation: spec.team,
    eligiblePositions: spec.positions ?? ["C"], eligibilityVerified: true, playerClass: spec.positions?.includes("G") ? "goalie" : "skater",
    availability: spec.rostered ? "rostered" : spec.waiverClearsAt ? "waivers" : "free_agent", canDrop: true,
    ...(spec.waiverClearsAt ? { waiverClearsAt: spec.waiverClearsAt } : {}), ownership: spec.rostered ? 5 : null, holdValue: null,
    reserveEligibility: [], ...(spec.recentTotals ? { recentTotals: spec.recentTotals } : {}) }));
  const snapshot: PlanningSnapshot = { id: "streaming-week", context: { ...workspace.context, startDate: options.startDate ?? WEEK[0], endDate: WEEK[6], timeZone: ZONE, asOf },
    players, roster: specs.filter(spec => spec.rostered).map(spec => ({ playerId: spec.id, position: "active" as const })), games, forecasts: [],
    rules: { ...workspace.rules, lineupMode: "daily", rosterSlots: options.slots ?? { C: 1, UTIL: 1, BN: 0 }, acquisitionTiming: "same_day", acquisitionCost: 1,
      periods: [{ id: "week", start: planningDayStart(WEEK[0]), end: planningDayStart("2026-11-02"), remaining: options.remaining ?? 4, source: "provider" }],
      scoring: { mode: "points", weights: { GOALS: 1 }, categories: [] },
      goalieMinimum: { ...workspace.rules.goalieMinimum, ...options.goalieMinimum }, ...(options.waivers ? { waivers: options.waivers } : {}) },
    lockedAssignments: [], realized: {}, opponent: null,
    evidence: { schedule: { source: "Local fixture", asOf, seasonId: workspace.context.seasonId, completeness: "complete", limitations: [] } } };
  snapshot.forecasts = specs.flatMap((spec, index) => spec.days.map(day => {
    const game = games.find(row => row.id === `${spec.team}-${day}`)!;
    return { playerId: spec.id, gameId: game.id, stats: { GOALS: spec.perGame }, conditioning: "unconditional", sourceKind: "detailed",
      sourceWatermark: "fixture-only", cutoffAt: "2026-10-25T12:00:00Z", issuedAt: "2026-10-25T12:00:00Z", expiresAt: game.startsAt,
      revisionId: `revision-${spec.id}-${day}`, modelVersion: "fixture", producerCodeVersion: "f1".repeat(32), startProbability: spec.startProbability ?? null, confirmedStart: false,
      allowedUses: { assignment: true, totals: true, comparison: true, conditionalTieBreak: false }, limitations: [],
      rsoTargetBindings: { GOALS: { ...fixtureScope, cutoffAt: "2026-10-25T12:00:00Z" } },
      issuedContext: { version: "forge-issued-context-v1", playerId: spec.id, gameId: game.id, nhlPlayerId: index + 1, teamId: index + 1,
        seasonId: snapshot.context.seasonId, scheduledAt: game.startsAt, scheduleRevision: game.scheduleRevision, rosterRevision: `roster-${spec.id}`,
        observedAt: "2026-10-25T12:00:00Z", scheduleSourceUpdatedAt: "2026-10-25T12:00:00Z", scheduleFetchedAt: "2026-10-25T12:00:00Z",
        identityUpdatedAt: "2026-10-25T12:00:00Z", membershipCreatedAt: ["2026-09-01T00:00:00Z"] } } as GameForecast;
  }));
  return snapshot;
}

/** TJ's example week (10-27): one open UTIL spot, a drop candidate with no games, team schedules that chain to +7. */
const tjWeek: Spec[] = [
  { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
  { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
  { id: "lak", team: "LAK", days: [0], perGame: 1.1 },
  { id: "njd", team: "NJD", days: [1, 2], perGame: 1.2 },
  { id: "phi", team: "PHI", days: [1, 2], perGame: 1.6, positions: ["LW"] },
  { id: "wpg", team: "WPG", days: [3, 4], perGame: 2 },
  { id: "ott", team: "OTT", days: [5, 6], perGame: 1.5, recentTotals: { games: 10, stats: { GOALS: 4 } } },
  { id: "edm", team: "EDM", days: [5, 6], perGame: 1.52, recentTotals: { games: 10, stats: { GOALS: 20 } } },
  // Four spread games for one add: the greedy pick a chain must beat.
  { id: "dec", team: "DEC", days: [0, 2, 4, 6], perGame: 1 },
];
const intent = (): PlanIntent => defaultIntent();
const legSummary = (snapshot: PlanningSnapshot) => planRoster(snapshot, intent()).streaming!;

describe("streaming chain", () => {
  it("builds TJ's +7 four-add chain with hold days, ranked by projection", () => {
    const plan = legSummary(week(tjWeek));
    expect(plan.recommended).toBe(1);
    const [chain] = plan.chains;
    expect(chain).toMatchObject({ spots: 1, netGames: 7, addsUsed: 4, addsAvailable: 4 });
    expect(chain.evaluation).toMatchObject({ legal: true, budgetVerified: true });
    expect(chain.legs.map(leg => [leg.startDate, leg.endDate, leg.playerId, leg.dropPlayerId, leg.games])).toEqual([
      [WEEK[0], WEEK[0], "lak", "drop", 1],
      // NJD and PHI both cover Tue/Wed; PHI projects more.
      [WEEK[1], WEEK[2], "phi", "lak", 2],
      [WEEK[3], WEEK[4], "wpg", "phi", 2],
      // EDM projects 1.52 to OTT's 1.5; last-10 FPts/G is shown but never orders them.
      [WEEK[5], WEEK[6], "edm", "wpg", 2],
    ]);
    expect(chain.legs[1].options.map(option => option.playerId).slice(0, 2)).toEqual(["phi", "njd"]);
    expect(chain.legs[3].options.slice(0, 2).map(option => [option.playerId, option.recentPointsPerGame])).toEqual([["edm", 2], ["ott", 0.4]]);
    expect(chain.netPoints).toBeCloseTo(1.1 + 3.2 + 4 + 3.04);
    // Today's move is due before puck drop (latest equivalent instant) and conditional; later ones at 3:00 a.m. New York time.
    expect(chain.steps.map(step => [step.at, step.conditional])).toEqual([
      ["2026-10-26T22:59:00.000Z", true], [planningDayStart(WEEK[1]), true], [planningDayStart(WEEK[3]), true], [planningDayStart(WEEK[5]), true]]);
    expect(chain.steps.map(step => step.dependsOn)).toEqual([[], [chain.steps[0].id], [chain.steps[1].id], [chain.steps[2].id]]);
  });

  describe("drop safety on the same +7 move (TJ, 2026-11-23)", () => {
    const withDrop = (patch: Partial<PlanningPlayer>) => {
      const snapshot = week(tjWeek);
      // core is a 90%-rostered starter, so the idle player is the only drop the safety policy could allow.
      snapshot.players = snapshot.players.map(row => row.id === "drop" ? { ...row, ...patch } : row.id === "core" ? { ...row, ownership: 90 } : row);
      return snapshot;
    };
    const dropsIdle = (plan: ReturnType<typeof legSummary>) => plan.chains.some(chain => chain.legs.some(leg => leg.dropPlayerId === "drop"));
    it("keeps the +7 chain while the idle outgoing player is eligible (5% rostered)", () => {
      expect(dropsIdle(legSummary(week(tjWeek)))).toBe(true);
      expect(legSummary(withDrop({})).chains[0]).toMatchObject({ netGames: 7, addsUsed: 4 });
    });
    it.each([
      ["Protected", (snapshot: PlanningSnapshot) => planRoster(snapshot, { ...intent(), protectedPlayerIds: ["drop"] }).streaming!, {}],
      ["rostered in 85% of leagues", legSummary, { ownership: 85 }],
      ["of unknown ownership", legSummary, { ownership: null }],
    ] as const)("never drops him when he is %s, and says why", (_label, plan, patch) => {
      const result = plan(withDrop(patch));
      expect(dropsIdle(result)).toBe(false);
      expect(result.limitations).toContain(STREAMING_NO_DROP);
    });
    it("labels the points impact unknown when streamers lack projections, never a verified gain", () => {
      const snapshot = week(tjWeek);
      snapshot.forecasts = snapshot.forecasts.filter(row => row.playerId === "core");
      const plan = legSummary(snapshot);
      expect(plan.chains.every(chain => chain.netPoints === null)).toBe(true);
    });
    it("gains nothing from streamers whose games can't start (no open slot)", () => {
      const plan = legSummary(week(tjWeek, { slots: { C: 1, UTIL: 0, BN: 1 } }));
      expect(plan.recommended).toBeNull();
      expect(plan.chains.every(chain => chain.netGames <= 0)).toBe(true);
    });
  });

  it("starts mid-week from the provider's remaining adds and skips past days", () => {
    const plan = legSummary(week(tjWeek, { asOf: "2026-10-28T14:00:00Z", remaining: 2 }));
    const [chain] = plan.chains;
    expect(chain).toMatchObject({ spots: 1, netGames: 4, addsUsed: 2, addsAvailable: 2 });
    expect(chain.legs.map(leg => [leg.startDate, leg.playerId, leg.games])).toEqual([[WEEK[3], "wpg", 2], [WEEK[5], "edm", 2]]);
    expect(chain.steps.every(step => Date.parse(step.at) >= Date.parse("2026-10-28T14:00:00Z"))).toBe(true);
  });

  it("suggests a two-spot split only when it adds more, and always offers the one-spot chain", () => {
    const twoOpen: Spec[] = [
      { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
      { id: "drop1", team: "IDLE", days: [], perGame: 0, rostered: true },
      { id: "drop2", team: "IDLE", days: [], perGame: 0, rostered: true },
      { id: "early1", team: "EAR", days: [0, 1, 2, 3], perGame: 1 },
      { id: "early2", team: "EAR", days: [0, 1, 2, 3], perGame: 0.9 },
      { id: "late1", team: "LAT", days: [4, 5, 6], perGame: 1 },
      { id: "late2", team: "LAT", days: [4, 5, 6], perGame: 0.9 },
    ];
    const plan = legSummary(week(twoOpen, { slots: { C: 1, UTIL: 2, BN: 0 } }));
    expect(plan.recommended).toBe(2);
    expect(plan.chains.map(chain => [chain.spots, chain.netGames, chain.addsUsed])).toEqual([[2, 14, 4], [1, 7, 2]]);
    expect(new Set(plan.chains[0].legs.map(leg => leg.playerId)).size).toBe(4);
    expect(plan.chains[0].legs.filter(leg => leg.dropPlayerId.startsWith("drop")).map(leg => leg.dropPlayerId).sort()).toEqual(["drop1", "drop2"]);
    // With one open spot a second stream only costs games: the one-spot chain stands alone.
    expect(legSummary(week(tjWeek)).chains.map(chain => chain.spots)).toEqual([1]);
  });

  it("keeps chain steps legal on newer reads", () => {
    const read = week(tjWeek);
    const chain = legSummary(read).chains[0];
    // Same copy as the component's select handler.
    const selected: PlanIntent = { ...intent(), revision: 1, steps: chain.steps.map(step => ({ ...step, dependsOn: [...step.dependsOn] })) };
    for (const asOf of ["2026-10-26T13:58:00Z", read.context.asOf, "2026-10-26T14:03:20Z", "2026-10-26T14:45:00Z"]) {
      const snapshot = { ...read, id: `${read.id}:${asOf}`, context: { ...read.context, asOf } };
      const evaluation = evaluatePlan(snapshot, selected, "outcome", selected.steps);
      expect(evaluation.legal, evaluation.limitations.join(" ")).toBe(true);
      expect(evaluation.activeGames - evaluatePlan(snapshot, selected, "outcome", []).activeGames).toBe(7);
      expect(reconcileIntent(snapshot, selected, read)).toMatchObject({ issues: [], suggestedSteps: null });
    }
  });

  it("times next-day adds the day before they take effect", () => {
    const read = week(tjWeek);
    read.rules.acquisitionTiming = "next_day";
    const [chain] = legSummary(read).chains;
    // Monday's game can't be reached any more; the chain starts Tuesday.
    expect(chain).toMatchObject({ netGames: 6, addsUsed: 3 });
    expect(chain.legs.map(leg => [leg.actionDate, leg.startDate, leg.playerId])).toEqual([[WEEK[0], WEEK[1], "phi"], [WEEK[2], WEEK[3], "wpg"], [WEEK[4], WEEK[5], "edm"]]);
    expect(chain.steps.map(step => [step.at, step.effectiveAt])).toEqual([
      ["2026-10-26T22:59:00.000Z", planningDayStart(WEEK[1])],
      [planningDayStart(WEEK[2]), planningDayStart(WEEK[3])],
      [planningDayStart(WEEK[4]), planningDayStart(WEEK[5])]]);
    expect(evaluatePlan(read, { ...intent(), steps: chain.steps }, "outcome", chain.steps).legal).toBe(true);
  });

  it("swaps a leg to another ranked option and re-links the next drop", () => {
    const chain = legSummary(week(tjWeek)).chains[0];
    const steps: PlanStep[] = streamingChainSteps(chain, { 1: "njd" });
    expect(steps.map(step => [step.playerId, step.dropPlayerId])).toEqual([["lak", "drop"], ["njd", "lak"], ["wpg", "njd"], ["edm", "wpg"]]);
    expect(steps[2].dependsOn).toEqual([steps[1].id]);
    const read = week(tjWeek);
    const evaluation = evaluatePlan(read, { ...intent(), steps }, "outcome", steps);
    expect(evaluation.legal, evaluation.limitations.join(" ")).toBe(true);
    expect(evaluation.activeGames - evaluatePlan(read, intent(), "outcome", []).activeGames).toBe(7);
  });
});

/** TJ's league mid-week (Wed): 2 adds left, a 3-start goalie minimum with 1 credited, and one rostered goalie who starts Thu. */
const goalieWeek: Spec[] = [
  { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
  { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
  { id: "g1", team: "GA", days: [3], perGame: 4, rostered: true, positions: ["G"], startProbability: 1 },
  { id: "wpg", team: "WPG", days: [3, 4], perGame: 2 },
  { id: "edm", team: "EDM", days: [5, 6], perGame: 1.52 },
  { id: "gs", team: "GS", days: [4, 5], perGame: 0.8, positions: ["G"], startProbability: 0.6 },
  { id: "gx", team: "GX", days: [6], perGame: 0.5, positions: ["G"], startProbability: 0.4 },
];
const midWeekOf = (credited: number | null, required: number | null = 3): WeekOptions => ({ asOf: "2026-10-28T14:00:00Z", remaining: 2,
  slots: { C: 1, UTIL: 1, G: 1, BN: 0 }, goalieMinimum: { required, credited, counts: "starts", penalty: "lose_goalie_categories",
    periodStart: "2026-10-26", periodEnd: "2026-11-02" } });
const legRows = (chain: StreamingChain) => chain.legs.map(leg => [leg.startDate, leg.endDate, leg.playerId, leg.dropPlayerId]);
const cover = (extra: Partial<PlanIntent> = {}): PlanIntent => ({ ...intent(), goalieCoverage: "cover", ...extra });

describe.each(["starts", "appearances"] as const)("streaming chain goalie minimum counted in %s", counts => {
  const midWeek = (credited: number | null, required: number | null = 3) => { const options = midWeekOf(credited, required); return { ...options, goalieMinimum: { ...options.goalieMinimum, counts } }; };
  const facts = { counts, countsInferred: false, confirmed: 0 };
  it("streams a goalie to reach 3/3 when the lineup would miss, and still offers the most-games chain", () => {
    const plan = planRoster(week(goalieWeek, midWeek(1)), cover()).streaming!;
    expect(plan.goalieMinimum).toEqual({ required: 3, baseline: 2, met: false, cover: true, ...facts, credited: 1, creditedMeets: false });
    // Best: a second spot swaps the rostered goalie, after his last start, for a goalie streamer.
    expect(plan.recommended).toBe(2);
    expect(plan.chains.map(chain => [chain.spots, chain.netGames, chain.evaluation.goalie.risk])).toEqual([[2, 4, false], [1, 3, false], [1, 4, true]]);
    const [two, one, mostGames] = plan.chains;
    expect(legRows(two)).toEqual([[WEEK[4], WEEK[6], "gs", "g1"], [WEEK[3], WEEK[6], "wpg", "drop"]]);
    expect(two.evaluation).toMatchObject({ legal: true, budgetVerified: true });
    expect(two.evaluation.goalie.projected).toBeCloseTo(3.2);
    expect(legRows(one)).toEqual([[WEEK[3], WEEK[3], "wpg", "drop"], [WEEK[4], WEEK[6], "gs", "wpg"]]);
    // The chain with more points misses the minimum: it stays visible, ranked after the ones that meet it.
    expect(legRows(mostGames)).toEqual([[WEEK[3], WEEK[4], "wpg", "drop"], [WEEK[5], WEEK[6], "edm", "wpg"]]);
    expect(mostGames.netPoints!).toBeGreaterThan(two.netPoints!);
    expect(mostGames.evaluation.goalie.projected).toBe(2);
    expect(plan.limitations).not.toContain("No streaming chain reaches the goalie minimum with the adds left.");
  });

  it("streams a goalie through the one open spot when the rostered goalie is protected", () => {
    const plan = planRoster(week(goalieWeek, midWeek(1)), cover({ protectedPlayerIds: ["g1"] })).streaming!;
    expect(plan.recommended).toBe(1);
    const [chain, mostGames] = plan.chains;
    expect(legRows(chain)).toEqual([[WEEK[3], WEEK[3], "wpg", "drop"], [WEEK[4], WEEK[6], "gs", "wpg"]]);
    expect(chain).toMatchObject({ netGames: 3, evaluation: { legal: true, goalie: { risk: false } } });
    expect(chain.evaluation.goalie.projected).toBeCloseTo(3.2);
    // Meeting the minimum costs one AGP here; the +4 chain that misses it is shown beside it.
    expect(mostGames).toMatchObject({ spots: 1, netGames: 4, evaluation: { goalie: { risk: true, projected: 2 } } });
    expect(plan.chains).toHaveLength(2);
  });

  it("leaves the chain alone when the minimum is met, absent or its risk accepted", () => {
    const met = planRoster(week(goalieWeek, midWeek(3)), cover()).streaming!;
    const none = planRoster(week(goalieWeek, midWeek(null, null)), cover()).streaming!;
    // "Accept risk" reports the shortfall but never pushes goalies up.
    const accepted = legSummary(week(goalieWeek, midWeek(1)));
    expect(met.goalieMinimum).toMatchObject({ required: 3, met: true, credited: 3, creditedMeets: true });
    expect(none.goalieMinimum).toBeUndefined();
    expect(accepted.goalieMinimum).toEqual({ required: 3, baseline: 2, met: false, cover: false, ...facts, credited: 1, creditedMeets: false });
    expect(accepted.chains[0].evaluation.goalie.risk).toBe(true);
    for (const plan of [met, none, accepted]) {
      expect(plan.chains.map(legRows)).toEqual([[[WEEK[3], WEEK[4], "wpg", "drop"], [WEEK[5], WEEK[6], "edm", "wpg"]]]);
      expect(plan.chains[0].netGames).toBe(4);
    }
  });

  it("says so when no chain can reach the minimum", () => {
    const short = goalieWeek.filter(spec => spec.id !== "gs");
    const plan = planRoster(week(short, midWeek(0)), cover()).streaming!;
    expect(plan.goalieMinimum).toMatchObject({ baseline: 1, met: false });
    expect(plan.limitations).toContain("No streaming chain reaches the goalie minimum with the adds left.");
    expect(plan.chains[0].netGames).toBeGreaterThan(0);
  });
});

describe("streaming chain goalie minimum, by where the rule came from", () => {
  const yahoo = () => {
    const inferred = yahooInferredGoalieMinimum({ minimumGoalieStarts: 3, leagueType: "categories", scoringTypeRecognized: true })!, options = midWeekOf(1);
    const snapshot = week(goalieWeek, { ...options, goalieMinimum: { ...options.goalieMinimum, counts: inferred.counts, penalty: inferred.penalty } });
    snapshot.evidence[INFERRED_GOALIE_MINIMUM_KEY] = { source: INFERRED_GOALIE_MINIMUM_SOURCE, asOf: null, seasonId: snapshot.context.seasonId, completeness: "partial", limitations: inferred.notes };
    return snapshot;
  };
  it("targets a Yahoo league's inferred appearances rule, labelled inferred until the manager enters it", () => {
    const snapshot = yahoo(), plan = planRoster(snapshot, cover()).streaming as StreamingPlanWithAlternatives;
    expect(plan.goalieMinimum).toMatchObject({ counts: "appearances", countsInferred: true, credited: 1, creditedMeets: false });
    expect(plan.chains[0]).toMatchObject({ evaluation: { goalie: { credited: 1, risk: false, minimumSatisfied: false } } });
    expect(legRows(plan.chains[0])).toContainEqual([WEEK[4], WEEK[6], "gs", "g1"]);
    const confirmed = supplementProviderRules(snapshot, { goalieMinimum: { counts: "starts" } }).snapshot;
    expect((planRoster(confirmed, cover()).streaming as StreamingPlanWithAlternatives).goalieMinimum).toMatchObject({ counts: "starts", countsInferred: false });
    // Accepting the risk pushes no goalie up, whatever the league counts.
    expect(planRoster(snapshot, intent()).streaming!.chains.map(legRows)).toEqual([[[WEEK[3], WEEK[4], "wpg", "drop"], [WEEK[5], WEEK[6], "edm", "wpg"]]]);
  });
  it("targets nothing while the counted event is unknown", () => {
    const options = midWeekOf(1), plan = planRoster(week(goalieWeek, { ...options, goalieMinimum: { ...options.goalieMinimum, counts: "unknown" } }), cover()).streaming!;
    expect(plan.chains.map(legRows)[0]).toEqual([[WEEK[3], WEEK[4], "wpg", "drop"], [WEEK[5], WEEK[6], "edm", "wpg"]]);
  });
});

/** One add left on Wed: a one-game star (Thu) against a two-game streamer (Thu–Fri) for the one open spot. */
const starWeek = (twoPerGame: number, starForm?: number): Spec[] => [
  { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
  { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
  { id: "star", team: "STA", days: [3], perGame: 5, ...(starForm === undefined ? {} : { recentTotals: { games: 10, stats: { GOALS: starForm * 10 } } }) },
  { id: "two", team: "TWO", days: [3, 4], perGame: twoPerGame },
];
const pick = (specs: Spec[], objective: "agp" | "outcome") => {
  const plan = planRoster(week(specs, { asOf: "2026-10-28T14:00:00Z", remaining: 1 }), { ...intent(), objective }).streaming!;
  expect(plan.chains[0].evaluation.objective).toBe(objective);
  return plan.chains[0].legs.map(leg => leg.playerId);
};

describe("streaming chain star vs streamer", () => {
  it("takes the one-game star under Best projected points only when he adds more for the week", () => {
    // 5 FPts in one game beats 2 + 2; 3 + 3 beats 5.
    expect(pick(starWeek(2), "outcome")).toEqual(["star"]);
    expect(pick(starWeek(3), "outcome")).toEqual(["two"]);
    // Most starts stays games-first.
    expect(pick(starWeek(2), "agp")).toEqual(["two"]);
  });

  it("ranks on projected FPts alone; last-10 FPts/G never moves the order (decisions 2, 48)", () => {
    // A cold last 10 (1 FPts/G) no longer sinks the star's 5 under the streamer's 2 + 2 (the old blend gave 3).
    expect(pick(starWeek(2, 1), "outcome")).toEqual(["star"]);
    // A hot last 10 (7 FPts/G) no longer lifts his one game (5) over 2.9 + 2.9 (the old blend gave 6).
    expect(pick(starWeek(2.9, 7), "outcome")).toEqual(["two"]);
    const plan = planRoster(week(starWeek(2.9, 7), { asOf: "2026-10-28T14:00:00Z", remaining: 1 }), { ...intent(), objective: "outcome" }).streaming!;
    // The ranking net is the projection net.
    expect(plan.chains[0].netGames).toBe(2);
    expect(plan.chains[0].netPoints).toBeCloseTo(5.8);
    expect(plan.chains[0].netScore).toBeCloseTo(5.8);
  });
});

/** Decisions 2 and 48 (W1 P0 #26): streaming ranks on qualified projections only until a shrunk, same-basis form blend is
 * validated. Astra E1: steady projects 2/G with a 10-game form of 2; hot projects 1/G with a one-game form of 4, both on the
 * same two dates. The raw 50/50 blend picked hot (+2 projected) over steady (+4). */
const formWeek: Spec[] = [
  { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
  { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
  { id: "steady", team: "STD", days: [3, 4], perGame: 2, recentTotals: { games: 10, stats: { GOALS: 20 } } },
  { id: "hot", team: "HOT", days: [3, 4], perGame: 1, recentTotals: { games: 1, stats: { GOALS: 4 } } },
];
/** Astra PR3: equal games, all free agents, projections 17 / 18.15 / 19.3 and forms 3 / 2 / 1. The old near-tie
 * comparator cycled on blended 10 / 10.075 / 10.15 (A < B < C < A), so permuting identical candidate records changed the pick. */
const cycleWeek = (order: string[]): Spec[] => {
  const all: Record<string, Spec> = {
    a: { id: "a", team: "TA", days: [3], perGame: 17, recentTotals: { games: 10, stats: { GOALS: 30 } } },
    b: { id: "b", team: "TB", days: [3], perGame: 18.15, recentTotals: { games: 10, stats: { GOALS: 20 } } },
    c: { id: "c", team: "TC", days: [3], perGame: 19.3, recentTotals: { games: 10, stats: { GOALS: 10 } } },
  };
  return [{ id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
    { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true }, ...order.map(id => all[id])];
};

describe("streaming rank uses qualified projections only (decisions 2, 48)", () => {
  it.each(["outcome", "agp"] as const)("picks the stronger projection over a one-game hot streak (%s)", objective => {
    const plan = planRoster(week(formWeek, { asOf: "2026-10-28T14:00:00Z", remaining: 1 }), { ...intent(), objective }).streaming!;
    expect(plan.chains[0].legs.map(leg => leg.playerId)).toEqual(["steady"]);
    expect(plan.chains[0]).toMatchObject({ netGames: 2, netPoints: 4 });
    // Recent form stays visible as context; it does not move the order.
    expect(plan.chains[0].legs[0].options.map(option => [option.playerId, option.recentPointsPerGame])).toEqual([["steady", 2], ["hot", 4]]);
  });

  it("picks the same streamer whatever order identical candidate records arrive in", () => {
    const orders = [["a", "b", "c"], ["b", "c", "a"], ["c", "a", "b"], ["c", "b", "a"]];
    const picks = orders.map(order => planRoster(week(cycleWeek(order), { asOf: "2026-10-28T14:00:00Z", remaining: 1 }),
      { ...intent(), objective: "outcome" }).streaming!.chains[0].legs.map(leg => leg.playerId));
    expect(picks).toEqual(orders.map(() => ["c"]));
    const options = orders.map(order => planRoster(week(cycleWeek(order), { asOf: "2026-10-28T14:00:00Z", remaining: 1 }),
      { ...intent(), objective: "outcome" }).streaming!.chains[0].legs[0].options.map(option => option.playerId));
    expect(options).toEqual(orders.map(() => ["c", "b", "a"]));
  });
});

/** Decisions 3, 47, 49 (W1 P0 #27, Astra E4c): one roster player has games but no forecast. The old games-tier fallback
 * ranked him first to drop, so streaming, the planner and Best Fit proposed dropping an unknown. The per-player evidence
 * gate keeps him out of every drop surface, while the known players stay droppable. */
const unknownWeek: Spec[] = [
  { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
  { id: "low", team: "LOW", days: [1, 3], perGame: 0.2, rostered: true },
  { id: "zero", team: "ZRO", days: [2, 4], perGame: 0, rostered: true },
  { id: "unknown", team: "UNK", days: [0], perGame: 1, rostered: true },
  { id: "fa", team: "FAS", days: [3, 4, 5, 6], perGame: 2 },
];
const withoutForecast = (snapshot: PlanningSnapshot, id: string) => ({ ...snapshot, forecasts: snapshot.forecasts.filter(row => row.playerId !== id) });

describe("unknown roster players are never automatic drops (decisions 3, 47, 49)", () => {
  const slots = { slots: { C: 2, UTIL: 1, BN: 1 }, asOf: "2026-10-26T14:00:00Z", remaining: 1 };
  it.each(["outcome", "agp"] as const)("streams and plans without dropping the unknown player (%s)", objective => {
    const snapshot = withoutForecast(week(unknownWeek, slots), "unknown");
    const plan = planRoster(snapshot, { ...intent(), objective });
    const drops = (steps: PlanStep[]) => steps.flatMap(step => step.dropPlayerId ? [step.dropPlayerId] : []);
    const streaming = plan.streaming as StreamingPlanWithAlternatives;
    expect(streaming.chains.length).toBeGreaterThan(0);
    expect([...streaming.chains, ...streaming.alternatives ?? []].flatMap(chain => drops(chain.steps))).not.toContain("unknown");
    expect([plan.selected, ...plan.alternatives].flatMap(evaluation => drops(evaluation.steps))).not.toContain("unknown");
    // The known players stay ranked; the unknown one is in no tier.
    const order = noMoveDropOrder(snapshot, intent());
    expect(order.has("unknown")).toBe(false);
    expect([...order.keys()]).toEqual(expect.arrayContaining(["low", "zero", "core"]));
  });
  it("Best Fit and the DROP chip never suggest the unknown player", () => {
    const snapshot = withoutForecast(week(unknownWeek, slots), "unknown");
    const metrics = candidatePlanMetrics(snapshot, intent());
    expect(metrics.candidates.flatMap(row => row.plans).flatMap(plan => plan.steps).some(step => step.dropPlayerId === "unknown")).toBe(false);
    const report = lineupGapReport(snapshot, intent(), evaluatePlan(snapshot, intent(), "outcome", [], false));
    expect(report.bestDrop?.playerId).not.toBe("unknown");
    expect(report.unprojectedDrops).toEqual(["unknown"]);
  });
});

describe("Best projected points with an unknown player in the lineup (decision 132.1)", () => {
  it("keeps the points objective on the known part instead of silently planning for most starts", () => {
    // unknown (no forecast) starts Monday in C; drop is idle; fa adds 2 a game Thu–Sun. Adding fa for drop leaves the
    // unknown player's game unchanged, so the net (+8) is known and the plan can be recommended on points.
    const snapshot = withoutForecast(week([
      { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
      { id: "unknown", team: "UNK", days: [0], perGame: 1, rostered: true },
      { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
      { id: "fa", team: "FAS", days: [3, 4, 5, 6], perGame: 2 },
    ], { slots: { C: 1, UTIL: 1, BN: 1 }, asOf: "2026-10-26T14:00:00Z", remaining: 1 }), "unknown");
    const result = planRoster(snapshot, { ...intent(), objective: "outcome" });
    expect(result.noMoveOutcome.recommendation?.eligible).toBe(false);
    expect(hasKnownPointsComparison(result.noMoveOutcome)).toBe(true);
    const noForecasts = planRoster({ ...snapshot, forecasts: [] }, { ...intent(), objective: "outcome" });
    expect(hasKnownPointsComparison(noForecasts.noMoveOutcome)).toBe(false);
    expect(noForecasts.selected.objective).toBe("agp");
    expect(result.selected.objective).toBe("outcome");
    expect(result.search.limitations).not.toContain("Best projected points needs projections for your whole lineup; planning for most starts until then.");
    expect(result.search.limitations.some(text => text.startsWith("Best projected points compares plans on their known part: 1 player has unknown"))).toBe(true);
    const swap = result.alternatives.find(plan => plan.steps.some(step => step.playerId === "fa" && step.dropPlayerId === "drop"))!;
    expect(swap.objective).toBe("outcome");
    expect(comparablePointsDelta(swap, result.noMoveOutcome)).toBeCloseTo(8, 9);
    // Never a drop of the unknown player, and no outcome plan with an unknown net is offered.
    expect(result.alternatives.flatMap(plan => plan.steps).some(step => step.dropPlayerId === "unknown")).toBe(false);
    expect(result.alternatives.filter(plan => plan.steps.length && plan.objective === "outcome")
      .every(plan => comparablePointsDelta(plan, result.noMoveOutcome) !== null)).toBe(true);
  });
});

describe("team-game start mass above 1 (W2-8 D2)", () => {
  it("reads the team-game's expected starts as unknown instead of capping them at 1", () => {
    const goalies = (second: number): Spec[] => [
      { id: "g1", team: "GT", days: [3], perGame: 1, rostered: true, positions: ["G"], startProbability: 0.7 },
      { id: "g2", team: "GT", days: [3], perGame: 1, rostered: true, positions: ["G"], startProbability: second }];
    const evaluate = (second: number) => evaluatePlan(week(goalies(second), { slots: { G: 2, BN: 0 } }), intent(), "agp", [], false);
    // 0.7 + 0.3 is a consistent team-game: one expected start.
    expect(evaluate(0.3).goalie.expectedStarts).toBeCloseTo(1, 12);
    // 0.7 + 0.6 is inconsistent evidence; the old cap reported exactly 1 start.
    expect(evaluate(0.6).goalie.expectedStarts).toBeNull();
    expect(evaluate(0.6).limitations).toContain("Goalie start chances for one team-game sum above 1; its expected starts are unknown.");
  });
});

/** C/LW/RW play daily for little, so they rank first to drop, but dropping one loses as many games as the D streamer adds.
 * The D plays Monday only (4th in drop order): only his drop gains. */
const fourthDrop: Spec[] = [
  { id: "c1", team: "TC", days: [0, 1, 2, 3, 4, 5, 6], perGame: 0.01, rostered: true, positions: ["C"] },
  { id: "lw1", team: "TL", days: [0, 1, 2, 3, 4, 5, 6], perGame: 0.02, rostered: true, positions: ["LW"] },
  { id: "rw1", team: "TR", days: [0, 1, 2, 3, 4, 5, 6], perGame: 0.03, rostered: true, positions: ["RW"] },
  { id: "d1", team: "TD", days: [0], perGame: 0.4, rostered: true, positions: ["D"] },
  { id: "dfa", team: "DFA", days: [1, 2, 3, 4, 5, 6], perGame: 1, positions: ["D"] },
];
const fourSlots = { slots: { C: 1, LW: 1, RW: 1, D: 1, BN: 0 } };

describe("streaming chain drop candidates", () => {
  it("tries drops past the first three", () => {
    const plan = legSummary(week(fourthDrop, fourSlots));
    expect(plan.chains[0].legs.map(leg => [leg.startDate, leg.endDate, leg.playerId, leg.dropPlayerId])).toEqual([[WEEK[1], WEEK[6], "dfa", "d1"]]);
    expect(plan.chains[0].netGames).toBe(6);
    expect(plan.limitations).not.toContain("Streaming search reached its work or time limit; some drop candidates were not tried.");
  });

  it("stops after the first three past the deadline and says so", () => {
    const snapshot = week(fourthDrop, fourSlots), base = intent();
    // Most starts: under Best projected points, swapping a 0.01 C for the 1.0 D is a points gain on its own.
    const baseline = evaluatePlan(snapshot, base, "agp", []);
    const dropOrder = knownDropOrder(snapshot.players.filter(player => player.availability === "rostered"),
      player => playerAssignedPoints(snapshot, baseline, player.id));
    expect([...dropOrder.keys()]).toEqual(["c1", "lw1", "rw1", "d1"]);
    const plan = buildStreamingChains({ snapshot, intent: base, baseline, dropOrder, dueNow: null, deadline: 0,
      evaluate: steps => evaluatePlan(snapshot, base, "agp", steps, false), points: forecastPointsReader(snapshot) });
    expect(plan.chains).toEqual([]);
    expect(plan.limitations).toContain("Streaming search reached its work or time limit; some drop candidates were not tried.");
  });
});

/** TJ's week plus a better Thu–Fri streamer on waivers, clearing Wed 6 a.m. ET (or Fri, too late for Thu). */
const waiverWeek = (clearsAt = "2026-10-28T10:00:00Z"): Spec[] => [...tjWeek, { id: "wv", team: "WV", days: [3, 4], perGame: 3, waiverClearsAt: clearsAt }];
const priority = { waivers: { mode: "priority" as const, remainingBudget: null } };

describe("streaming chain waiver claims", () => {
  it("claims a cleared waiver player as a conditional step in a priority league", () => {
    const read = week(waiverWeek(), priority);
    const [chain] = legSummary(read).chains;
    expect(chain.legs.map(leg => [leg.startDate, leg.playerId])).toEqual([[WEEK[0], "lak"], [WEEK[1], "phi"], [WEEK[3], "wv"], [WEEK[5], "edm"]]);
    expect(chain).toMatchObject({ netGames: 7, evaluation: { legal: true, budgetVerified: true } });
    expect(chain.steps[2]).toMatchObject({ playerId: "wv", conditional: true, effectiveAt: planningDayStart(WEEK[3]) });
    expect(chain.legs[2].options.slice(0, 2).map(option => [option.playerId, option.waiverClearsOn ?? null])).toEqual([["wv", WEEK[2]], ["wpg", null]]);
    // Swapping the claim back to the free agent keeps the chain legal; a waiver option always makes its step conditional.
    const steps = streamingChainSteps(chain, { 2: "wpg" });
    const evaluation = evaluatePlan(read, { ...intent(), steps }, "outcome", steps);
    expect(evaluation.legal, evaluation.limitations.join(" | ")).toBe(true);
    const unflagged = { legs: chain.legs.map((leg, index) => index === 2 ? { ...leg, step: { ...leg.step, conditional: false } } : leg) };
    expect(streamingChainSteps(unflagged)[2]).toMatchObject({ playerId: "wv", conditional: true });
  });

  it("skips a waiver player for windows before he clears", () => {
    const [chain] = legSummary(week(waiverWeek("2026-10-30T10:00:00Z"), priority)).chains;
    expect(chain.legs.map(leg => leg.playerId)).toEqual(["lak", "phi", "wpg", "edm"]);
  });

  it("chains free agents only, and says why, when waivers use a budget", () => {
    const plan = legSummary(week(waiverWeek(), { waivers: { mode: "budget", remainingBudget: 100 } }));
    expect(plan.chains[0].legs.map(leg => leg.playerId)).toEqual(["lak", "phi", "wpg", "edm"]);
    expect(plan.limitations).toContain("Waiver claims are chained only in priority-waiver leagues; this league's waiver policy is a budget or unverified.");
  });
});

describe("streaming chain planning range", () => {
  it("starts at a later plan-from day (Thu) and runs to the range end", () => {
    const plan = legSummary(week(tjWeek, { startDate: WEEK[3] }));
    const [chain] = plan.chains;
    expect(chain.legs.map(leg => [leg.startDate, leg.endDate, leg.playerId])).toEqual([[WEEK[3], WEEK[4], "wpg"], [WEEK[5], WEEK[6], "edm"]]);
    expect(chain).toMatchObject({ netGames: 4, addsUsed: 2, evaluation: { legal: true } });
    expect(chain.steps.map(step => step.at)).toEqual([planningDayStart(WEEK[3]), planningDayStart(WEEK[5])]);
    expect(chain.legs.every(leg => leg.gameDates.every(date => date >= WEEK[3] && date <= WEEK[6]))).toBe(true);
  });
});

describe("saved snapshots with recent totals", () => {
  it("round-trips recentTotals and still accepts an older snapshot without it", () => {
    const withTotals = week(tjWeek);
    withTotals.players[2].recentTotals = { games: 10, stats: { GOALS: 4, FACEOFFS_WON: null } };
    const saved = JSON.parse(JSON.stringify(withTotals));
    expect(snapshotSchema.parse(saved).players.map(player => player.recentTotals ?? null))
      .toEqual(withTotals.players.map(player => player.recentTotals ?? null));
    const older = JSON.parse(JSON.stringify({ ...withTotals, players: withTotals.players.map(({ recentTotals: _, ...player }) => player) }));
    expect(snapshotSchema.parse(older).players.every(player => player.recentTotals === undefined)).toBe(true);
    // The field stays strict: an unknown key inside it is still rejected.
    const extra = JSON.parse(JSON.stringify(withTotals));
    extra.players[2].recentTotals.label = "hot";
    expect(snapshotSchema.safeParse(extra).success).toBe(false);
  });
});

describe("streaming chain alternatives (VORP S1)", () => {
  // Drop order is d1 (0.7), d2 (1.4), g3 (2.0), core. The two D-like fillers play every day, so streaming over either
  // swaps a start for a start; g3 plays once, so dropping him opens a slot six days. Protected, out and IR+ players
  // would free a spot for nothing, but are never drops.
  const all = [0, 1, 2, 3, 4, 5, 6];
  const scarce: Spec[] = [
    { id: "core", team: "CORE", days: all, perGame: 3, rostered: true },
    { id: "d1", team: "DA", days: all, perGame: 0.1, rostered: true },
    { id: "d2", team: "DB", days: all, perGame: 0.2, rostered: true },
    { id: "g3", team: "GT", days: [6], perGame: 2, rostered: true },
    { id: "prot", team: "IDLE", days: [], perGame: 0, rostered: true },
    { id: "out", team: "IDLE", days: [], perGame: 0, rostered: true },
    { id: "ir", team: "IDLE", days: [], perGame: 0, rostered: true },
    { id: "s1", team: "SA", days: [0, 1, 2, 3, 4, 5], perGame: 1 },
    { id: "s2", team: "SB", days: [0, 1, 2], perGame: 0.9 },
    { id: "s3", team: "SC", days: [3, 4, 5, 6], perGame: 0.8 },
  ];
  const data = () => {
    const snapshot = week(scarce, { slots: { C: 1, UTIL: 3, BN: 2, "IR+": 1 } });
    snapshot.players = snapshot.players.map(player => player.id === "out" ? { ...player, injury: { status: "O", label: "Out", note: null } }
      : player.id === "ir" ? { ...player, reserveEligibility: ["IR+"] } : player);
    snapshot.roster = snapshot.roster.map(entry => entry.playerId === "ir" ? { ...entry, position: "IR+" as const } : entry);
    return snapshot;
  };
  const droppable = ["core", "d1", "d2", "g3"];
  const initial = (chain: StreamingChain) => chain.legs.filter(leg => !leg.step.dependsOn.length).map(leg => leg.dropPlayerId).sort().join("|");
  const run = (protectedPlayerIds: string[]) => planRoster(data(), { ...intent(), protectedPlayerIds });

  it("finds the third-ordered drop when the first two are poor, without inventing alternatives (most starts)", () => {
    // Streaming over d1 or d2 trades a start for a start, so only g3's chain adds games; no drop chain is certified for them.
    const plan = planRoster(data(), { ...intent(), objective: "agp", protectedPlayerIds: ["prot"] }).streaming as StreamingPlanWithAlternatives;
    expect(plan.chains.map(chain => [initial(chain), chain.netGames])).toEqual([["g3", 6]]);
    expect(plan.alternatives).toEqual([]);
    expect(plan.alternativesTruncated).toBe(0);
  });

  it("keeps the best certified chain for each other initial drop, with its own certified totals (best points)", () => {
    const result = run(["prot"]), plan = result.streaming as StreamingPlanWithAlternatives;
    // Unchanged recommendation: the two-spot d1 + d2 split, then the one-spot d1 chain.
    expect(plan.chains.map(initial)).toEqual(["d1|d2", "d1"]);
    // Before S1 that was all. Now the best chain of each other first drop follows, best points first, capped at three.
    // g3's own six-start chain (+4.8) ranks fourth by points; since S4 it still follows as the most-starts alternative.
    const alternatives = plan.alternatives!;
    expect(alternatives.map(initial)).toEqual(["d1|g3", "d2|g3", "d2", "g3"]);
    expect(alternatives.map(chain => chain.wins)).toEqual([["points"], ["points"], ["points"], ["games"]]);
    expect(plan.alternativesTruncated).toBe(0);
    for (const chain of alternatives) {
      expect(chain.evaluation).toMatchObject({ legal: true, budgetVerified: true });
      expect(chain.netGames).toBe(chain.evaluation.activeGames - result.baseline.activeGames);
      expect(chain.netPoints).toBeCloseTo(chain.evaluation.projectedValue! - result.baseline.projectedValue!);
    }
    // Oracle: with every other drop protected, the planner's own best chain for that drop is the alternative.
    const only = run(["prot", ...droppable.filter(id => id !== "d2")]).streaming!;
    const { wins: _, ...d2 } = alternatives[2];
    expect(only.chains).toEqual([d2]);
  });

  it("never starts or continues a chain by dropping a protected, out or reserve-held player", () => {
    const plan = run(["prot"]).streaming as StreamingPlanWithAlternatives;
    const drops = [...plan.chains, ...plan.alternatives!].flatMap(chain => chain.legs.map(leg => leg.dropPlayerId));
    expect(drops.length).toBeGreaterThan(0);
    expect(drops.filter(id => ["prot", "out", "ir"].includes(id))).toEqual([]);
  });

  it("changes only the alternatives when another drop is protected", () => {
    const open = run(["prot"]).streaming as StreamingPlanWithAlternatives, fewer = run(["prot", "g3"]).streaming as StreamingPlanWithAlternatives;
    expect(fewer.alternatives!.map(initial)).toEqual(["d2"]);
    // The only other drop is the best by both goals, so it is listed once with both (VORP S4).
    expect(fewer.alternatives![0].wins).toEqual(["points", "games"]);
    expect(fewer.recommended).toBe(open.recommended);
    expect(fewer.chains).toEqual(open.chains);
  });
});

describe("streaming alternatives cover both goals (VORP S4)", () => {
  // One add and no C on the roster: a 7-game C streamer (0.5 a game) fills the open C slot whoever is dropped. Each D
  // drop plays the last 1-5 days in his own slot, so dropping him loses those games: fewer games lost means more AGP,
  // but dF's five games are worth almost nothing, so his chain has the fewest starts and the most points.
  const d = (id: string, games: number, perGame: number): Spec => ({ id, team: `T${id}`, days: [6, 5, 4, 3, 2].slice(0, games), perGame, rostered: true, positions: ["D"] });
  const specs: Spec[] = [d("dA", 1, 3), d("dB", 2, 1.4), d("dD", 3, 0.9), d("dE", 4, 0.6), d("dF", 5, 0.01),
    // Holds the last roster place and never plays: with that place open, adding sC and dropping nobody would win outright (#308).
    { id: "held", team: "HLD", days: [], perGame: 0, rostered: true, positions: ["C"] },
    { id: "sC", team: "SC", days: [0, 1, 2, 3, 4, 5, 6], perGame: 0.5, positions: ["C"] }];
  const run = (objective: PlanIntent["objective"]) => {
    const result = planRoster(week(specs, { remaining: 1, slots: { C: 1, D: 5, BN: 0 } }), { ...intent(), protectedPlayerIds: ["held"], objective });
    return { result, plan: result.streaming as StreamingPlanWithAlternatives };
  };
  const first = (chain: StreamingChain) => chain.legs[0].dropPlayerId;
  const summary = (chain: StreamingChain & { wins?: string[] }) => [first(chain), chain.netGames, Number(chain.netPoints!.toFixed(2)), chain.wins ?? null];

  it("keeps the best-points chain for another drop under Most starts, though it ranks past the cap", () => {
    const { result, plan } = run("agp");
    expect(plan.chains.map(summary)).toEqual([["dA", 6, 0.5, null]]);
    // Most starts keeps three (dB, dD, dE); dF's chain is last by starts but first by points, so it follows them.
    expect(plan.alternatives!.map(summary)).toEqual([["dB", 5, 0.7, ["games"]], ["dD", 4, 0.8, ["games"]], ["dE", 3, 1.1, ["games"]], ["dF", 2, 3.45, ["points"]]]);
    expect(plan.alternativesTruncated).toBe(0);
    for (const chain of plan.alternatives!) {
      expect(chain.evaluation).toMatchObject({ legal: true, budgetVerified: true });
      expect(chain.netGames).toBe(chain.evaluation.activeGames - result.baseline.activeGames);
    }
  });

  it("keeps the most-starts chain for another drop under Best projected points", () => {
    const { plan } = run("outcome");
    expect(plan.chains.map(summary)).toEqual([["dF", 2, 3.45, null]]);
    expect(plan.alternatives!.map(summary)).toEqual([["dE", 3, 1.1, ["points"]], ["dD", 4, 0.8, ["points"]], ["dB", 5, 0.7, ["points"]], ["dA", 6, 0.5, ["games"]]]);
    expect(plan.alternativesTruncated).toBe(0);
  });

  it("adds nothing past the cap when a kept alternative already wins the other goal, and counts the rest as truncated", () => {
    // A cheaper dA (2.6 a game) is now second by points as well as first by starts; a sixth drop dG (4 games at 0.9) trails.
    const more = [...specs.map(spec => spec.id === "dA" ? { ...spec, perGame: 2.6 } : spec), d("dG", 4, 0.9)];
    const plan = planRoster(week(more, { remaining: 1, slots: { C: 1, D: 6, BN: 0 } }), { ...intent(), protectedPlayerIds: ["held"], objective: "outcome" }).streaming as StreamingPlanWithAlternatives;
    expect(plan.chains.map(first)).toEqual(["dF"]);
    expect(plan.alternatives!.map(chain => [first(chain), chain.wins])).toEqual([["dE", ["points"]], ["dA", ["points", "games"]], ["dD", ["points"]]]);
    // dG's chain (+3 games, -0.1 points) loses to holding under Best projected points, so it is not a hidden alternative
    // either (Dec 19 audit R1); before, it was counted here as the second truncated chain.
    expect(plan.alternativesTruncated).toBe(1);
  });
});

describe("Out free agents (TJ, 2026-11-16)", () => {
  // Twelve Out free agents play every day and out-project the one healthy streamer, so unfiltered they fill every
  // window's ranked list (RANKED_COUNT) and the healthy streamer is never proposed.
  const crowded = (status: string): PlanningSnapshot => {
    const outs: Spec[] = Array.from({ length: 12 }, (_, index) => ({ id: `out${index + 1}`, team: "OUT", days: [0, 1, 2, 3, 4, 5, 6], perGame: 2 }));
    const snapshot = week([
      { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
      { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
      ...outs,
      { id: "fit", team: "FIT", days: [0, 1, 2, 3], perGame: 1 },
    ], { remaining: 1 });
    snapshot.players = snapshot.players.map(player => player.id.startsWith("out") ? { ...player, injury: { status, label: status, note: null } } : player);
    return snapshot;
  };
  const streamed = (plan: StreamingPlanWithAlternatives) => plan.chains.flatMap(chain => chain.legs.flatMap(leg => [leg.playerId, ...leg.options.map(option => option.playerId)]));

  it.each(["O", "IR", "IR-LT", "IR-NR"])("leaves %s free agents out of the proposal pool, so the next healthy streamer is proposed", status => {
    const plan = legSummary(crowded(status)) as StreamingPlanWithAlternatives;
    expect(plan.recommended).toBe(1);
    expect(plan.chains[0]).toMatchObject({ netGames: 4, addsUsed: 1 });
    expect(plan.chains[0].legs.map(leg => [leg.playerId, leg.dropPlayerId])).toEqual([["fit", "drop"]]);
    expect(streamed(plan).some(id => id.startsWith("out"))).toBe(false);
  });

  it("still streams a day-to-day free agent: only Out leaves the pool", () => {
    const plan = legSummary(crowded("DTD")) as StreamingPlanWithAlternatives;
    expect(plan.chains[0].legs[0].playerId).toMatch(/^out/);
    expect(plan.chains[0].netGames).toBe(7);
  });
});

/** Dec 19 audit R1 (TJ, Chef ticket 2026-12-19): the suggested stream must beat holding (the optimized no-move lineup)
 * under the selected goal. One C slot, no bench, one add: "drop" plays Wednesday, "a" plays the days listed. */
describe("streaming chains must beat holding the roster", () => {
  const holdOrStream = (dropPoints: number, days: number[], perGame: number, objective: "agp" | "outcome") =>
    planRoster(week([{ id: "drop", team: "DRP", days: [2], perGame: dropPoints, rostered: true }, { id: "a", team: "AAA", days, perGame }],
      { remaining: 1, slots: { C: 1, BN: 0 } }), { ...intent(), objective }).streaming as StreamingPlanWithAlternatives;

  it("offers no points chain that loses to holding, while Most starts keeps the extra games as its own tradeoff", () => {
    // Hold 10 on Wednesday, or buy 1 a game Monday to Wednesday: +2 AGP and -7 projected points.
    const points = holdOrStream(10, [0, 1, 2], 1, "outcome");
    expect(points.chains).toEqual([]);
    expect(points.alternatives).toEqual([]);
    expect(points.limitations).toContain("No streaming chain adds projected points over holding the roster.");
    const starts = holdOrStream(10, [0, 1, 2], 1, "agp");
    expect(starts.chains[0].legs.map(leg => leg.playerId)).toEqual(["a"]);
    expect(starts.chains[0].netGames).toBe(2);
    expect(starts.chains[0].netPoints).toBeCloseTo(-7);
  });

  it("still suggests a chain that adds points over holding", () => {
    const points = holdOrStream(1, [0, 1, 2], 1, "outcome");
    expect(points.chains[0].legs.map(leg => leg.playerId)).toEqual(["a"]);
    expect(points.chains[0].netGames).toBe(2);
    expect(points.chains[0].netPoints).toBeCloseTo(2);
  });

  it("breaks a points tie on active games, and a full tie goes to holding", () => {
    // Tie rule: equal points (within 1e-9) need more active games; equal points and games keep the roster.
    const moreGames = holdOrStream(2, [0, 2], 1, "outcome");
    expect(moreGames.chains[0].netGames).toBe(1);
    expect(moreGames.chains[0].netPoints).toBeCloseTo(0);
    const fullTie = holdOrStream(2, [2], 2, "outcome");
    expect(fullTie.chains).toEqual([]);
    expect(fullTie.limitations).toContain("No streaming chain adds projected points over holding the roster.");
  });
});

/** RSO correctness 1 (TJ #308, 2026-12-21): with an open roster spot, an add that drops nobody competes with every
 * add/drop and with holding. "useful" plays Sunday for 3; "a" plays Monday and Tuesday for 2 a game. */
describe("open roster spots", () => {
  const core: Spec = { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 4, rostered: true };
  const useful: Spec = { id: "useful", team: "USE", days: [6], perGame: 3, rostered: true };
  const a: Spec = { id: "a", team: "AAA", days: [0, 1], perGame: 2 }, b: Spec = { id: "b", team: "BBB", days: [3, 4], perGame: 2 };
  const OPEN = { C: 2, BN: 1 }, FULL = { C: 2, BN: 0 };
  const run = (snapshot: PlanningSnapshot, objective: "agp" | "outcome", over: Partial<PlanIntent> = {}) =>
    planRoster(snapshot, { ...intent(), protectedPlayerIds: ["core"], objective, ...over }).streaming as StreamingPlanWithAlternatives;
  const moves = (chain: StreamingChain) => chain.steps.map(step => `${step.playerId}/${step.dropPlayerId ?? "-"}`);
  const goals = ["agp", "outcome"] as const;

  it.each(goals)("adds into the open spot instead of dropping a useful player (%s)", objective => {
    const [chain] = run(week([core, useful, a], { remaining: 1, slots: OPEN }), objective).chains;
    expect(moves(chain)).toEqual(["a/-"]);
    expect("dropPlayerId" in chain.steps[0]).toBe(false);
    expect([chain.netGames, chain.netPoints]).toEqual([2, 4]);
    expect(chain.evaluation).toMatchObject({ legal: true, budgetVerified: true });
  });

  it.each(goals)("lets a later leg drop the player the open spot took (%s)", objective => {
    const [chain] = run(week([core, useful, a, b], { remaining: 2, slots: OPEN }), objective).chains;
    expect([chain.netGames, chain.netPoints]).toEqual([4, 8]);
    expect(moves(chain)).toEqual(["a/-", "b/a"]);
  });

  it.each(goals)("still drops when the roster is full, exactly as before (%s)", objective => {
    const [chain] = run(week([core, useful, a], { remaining: 1, slots: FULL }), objective).chains;
    expect(moves(chain)).toEqual(["a/useful"]);
    expect([chain.netGames, chain.netPoints]).toEqual([1, 1]);
  });

  it("plans an open spot when nobody can be dropped, and keeps the no-drop reason for a full roster", () => {
    const nobody = { protectedPlayerIds: ["core", "useful"] };
    const open = run(week([core, useful, a], { remaining: 1, slots: OPEN }), "agp", nobody);
    expect(open.chains.map(moves)).toEqual([["a/-"]]);
    expect(open.limitations).not.toContain(STREAMING_NO_DROP);
    const full = run(week([core, useful, a], { remaining: 1, slots: FULL }), "agp", nobody);
    expect(full.chains).toEqual([]);
    expect(full.limitations).toEqual([STREAMING_NO_DROP]);
  });

  it("fills two open spots at once, and never proposes more no-drop spots than are open", () => {
    const same = { ...b, days: [0, 1] };
    const two = run(week([core, useful, a, same], { remaining: 2, slots: { C: 3, BN: 1 } }), "agp");
    expect(two.chains[0]).toMatchObject({ spots: 2, netGames: 4, netPoints: 8 });
    expect(moves(two.chains[0]).sort()).toEqual(["a/-", "b/-"]);
    const one = run(week([core, useful, a, same], { remaining: 2, slots: { C: 3, BN: 0 } }), "agp");
    expect(moves(one.chains[0]).sort()).toEqual(["a/-", "b/useful"]);
    for (const plan of [two, one]) expect(plan.limitations.filter(text => text.includes("failed rule checks"))).toEqual([]);
  });

  it("tries every pair of first drops, and pairs dropping nobody with each of them only when a spot is open", () => {
    // Four idle-ish drops, each missing a different day; two same-day streamers need two spots. d4 costs the most to drop.
    const drops: Spec[] = [1, 2, 3, 4].map(value => ({ id: `d${value}`, team: `DR${value}`, days: [6], perGame: value, rostered: true }));
    const pool: Spec[] = [{ id: "x", team: "XXX", days: [0, 1, 2], perGame: 5 }, { id: "y", team: "YYY", days: [0, 1, 2], perGame: 5 }];
    const pairs = (slots: Record<string, number>) => {
      const snapshot = week([core, ...drops, ...pool], { remaining: 2, slots }), go = { ...intent(), protectedPlayerIds: ["core"], objective: "outcome" as const }, tried = new Set<string>();
      const baseline = evaluatePlan(snapshot, go, "outcome", []);
      buildStreamingChains({ snapshot, intent: go, baseline, dropOrder: noMoveDropOrder(snapshot, go), dueNow: null, points: forecastPointsReader(snapshot),
        evaluate: steps => { const first = steps.filter(step => !step.dependsOn.length); if (first.length === 2) tried.add(first.map(step => step.dropPlayerId ?? "-").sort().join("+")); return evaluatePlan(snapshot, go, "outcome", steps); } });
      return [...tried].sort();
    };
    expect(pairs({ C: 5, BN: 0 })).toEqual(["d1+d2", "d1+d3", "d1+d4", "d2+d3", "d2+d4", "d3+d4"]);
    // Only the six best pairs are put to the evaluator.
    expect(pairs({ C: 5, BN: 1 })).toEqual(["-+d1", "-+d2", "-+d3", "-+d4", "d1+d2", "d1+d3"]);
  });
  it("prefers dropping nobody when a drop would score exactly the same", () => {
    const [chain] = run(week([core, { ...useful, days: [], perGame: 0 }, a], { remaining: 1, slots: OPEN }), "agp").chains;
    expect(moves(chain)).toEqual(["a/-"]);
  });

  it.each(goals)("holds when an open-spot add changes nothing (%s)", objective => {
    // Both C slots are already full on a's only day, by better players.
    const crowded = [core, { ...useful, id: "mate", days: [0], team: "MAT" }, { ...a, days: [0], perGame: 1 }];
    const plan = run(week(crowded, { remaining: 1, slots: OPEN }), objective);
    expect([plan.chains, plan.alternatives]).toEqual([[], []]);
    expect(plan.recommended).toBeNull();
  });

  it("claims a waiver player into the open spot only once he clears", () => {
    const [chain] = run(week([core, useful, { ...a, days: [0, 1, 2], waiverClearsAt: "2026-10-27T07:00:00Z" }],
      { remaining: 1, slots: OPEN, waivers: { mode: "priority", remainingBudget: null } }), "agp").chains;
    expect(moves(chain)).toEqual(["a/-"]);
    expect(chain.steps[0].conditional).toBe(true);
    expect(Date.parse(chain.steps[0].effectiveAt)).toBeGreaterThanOrEqual(Date.parse("2026-10-27T07:00:00Z"));
  });

  it("adds tonight around a provider lock that would block the drop", () => {
    // 7:01 p.m.: "useful" is locked into tonight's lineup; a's game starts at 10 p.m.
    const snapshot = week([core, { ...useful, days: [0, 6] }, a], { asOf: "2026-10-26T23:01:00Z", remaining: 1, slots: { C: 3, BN: 0 } });
    snapshot.games.find(game => game.id === "AAA-0")!.startsAt = "2026-10-27T02:00:00Z";
    snapshot.lockedAssignments = [{ date: WEEK[0], playerId: "core", slotId: "C#1", source: "provider" }, { date: WEEK[0], playerId: "useful", slotId: "C#2", source: "provider" }] as PlanningSnapshot["lockedAssignments"];
    const [chain] = run(snapshot, "agp").chains;
    expect(moves(chain)).toEqual(["a/-"]);
    expect(chain).toMatchObject({ netGames: 2, evaluation: { legal: true } });
  });

  it("plans an open-spot add in a category league", () => {
    const snapshot = week([core, useful, a], { remaining: 1, slots: OPEN });
    snapshot.rules.scoring = { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] };
    snapshot.opponent = { roster: [], realized: { GOALS: 0 }, remaining: { GOALS: 30 } };
    snapshot.realized = { GOALS: 0 };
    const [chain] = run(snapshot, "agp").chains;
    expect(moves(chain)).toEqual(["a/-"]);
    expect(chain.netGames).toBe(2);
  });

  it("never turns an unknown projection into a points gain, and says unknown under Most starts", () => {
    const snapshot = week([core, useful, a], { remaining: 1, slots: OPEN });
    snapshot.forecasts = snapshot.forecasts.filter(row => row.playerId !== "a");
    expect(run(snapshot, "outcome").chains).toEqual([]);
    const [chain] = run(snapshot, "agp").chains;
    expect(moves(chain)).toEqual(["a/-"]);
    expect([chain.netGames, chain.netPoints]).toEqual([2, null]);
  });
});

/** RSO correctness 2 (TJ #308): Plan alternatives, priced on the known part when a rostered player has no projection. */
describe("plan alternatives must not lose to holding on the selected goal", () => {
  const lossy = (objective: "agp" | "outcome") => {
    const snapshot = week([{ id: "mystery", team: "MYS", days: [5], perGame: 1, rostered: true }, { id: "drop", team: "DRP", days: [2], perGame: 10, rostered: true },
      { id: "a", team: "AAA", days: [0, 1, 2], perGame: 1 }], { remaining: 1, slots: { C: 2, BN: 0 } });
    snapshot.forecasts = snapshot.forecasts.filter(row => row.playerId !== "mystery");
    const result = planRoster(snapshot, { ...intent(), alternativeCount: 10, objective });
    expect(result.baseline.objective).toBe(objective);
    return result.alternatives.filter(plan => plan.steps.length).map(plan => [plan.activeGames - result.baseline.activeGames, comparablePointsDelta(plan, result.baseline)]);
  };
  it("lists no plan that is known to lose points under Best projected points", () => {
    expect(lossy("outcome").filter(([, points]) => points !== null && points < 0)).toEqual([]);
  });
  it("keeps the extra games as a plan under Most starts", () => {
    expect(lossy("agp")).toContainEqual([2, -7]);
  });
  it("lists no plan with fewer active games under Most starts", () => {
    // One slot: "idle" plays the weekend for 1 a game, "star" once on Friday for 9. Dropping idle for star is +7 points and one game fewer.
    const result = planRoster(week([{ id: "idle", team: "IDL", days: [5, 6], perGame: 1, rostered: true }, { id: "star", team: "STR", days: [4], perGame: 9 }],
      { remaining: 1, slots: { C: 1, BN: 0 } }), { ...intent(), alternativeCount: 10, objective: "agp" });
    expect(result.alternatives.map(plan => plan.activeGames - result.baseline.activeGames).filter(games => games < 0)).toEqual([]);
  });
});

/** RSO correctness 3 (TJ #308): a plan edited by swapping options is re-checked whole by the evaluator. */
describe("repeated players in a plan", () => {
  const core: Spec = { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true };
  const hold: Spec = { id: "hold", team: "HLD", days: [], perGame: 0, rostered: true };
  const specs: Spec[] = [core, hold, { id: "first", team: "FFF", days: [0, 1], perGame: 3 }, { id: "second", team: "SSS", days: [3, 4], perGame: 3 },
    { id: "other", team: "OOO", days: [0, 3], perGame: 2 }, { id: "third", team: "TTT", days: [3], perGame: 1 }];
  const setup = (objective: "agp" | "outcome", options: WeekOptions = {}) => {
    const snapshot = week(specs, { remaining: 2, slots: { C: 2, BN: 0 }, ...options }), go = { ...intent(), protectedPlayerIds: ["core"], objective };
    const result = planRoster(snapshot, go);
    return { snapshot, go, chain: result.streaming!.chains[0], check: (steps: PlanStep[]) => checkPlanSteps(snapshot, go, result.baseline, steps) };
  };

  it.each(["agp", "outcome"] as const)("rejects the same player in two steps after option swaps, and accepts a legal mix (%s)", objective => {
    const { chain, check } = setup(objective);
    expect(chain.legs.map(leg => leg.playerId)).toEqual(["first", "second"]);
    // Both legs list "other", so two swaps put him in the plan twice.
    for (const leg of chain.legs) expect(leg.options.map(option => option.playerId)).toContain("other");
    expect(check(streamingChainSteps(chain, { 0: "other", 1: "other" }))).toMatchObject({ usable: false });
    // The planner's own chain re-checks to its certified totals; a legal mix gets its own.
    expect(check(streamingChainSteps(chain))).toMatchObject({ usable: true, netGames: chain.netGames, netPoints: chain.netPoints });
    expect(check(streamingChainSteps(chain, { 1: "third" }))).toMatchObject({ usable: true, netGames: 3, netPoints: 7 });
  });

  // Whether add, drop, re-add is ever legal is the evaluator's call. Today it rejects every one, whatever the timing:
  // a dropped player's availability and waiver state are unknown.
  it.each([["same_day", 1, 3], ["next_day", 2, 5]] as const)("finds no legal re-add of a player this plan dropped (%s)", (acquisitionTiming, second, third) => {
    const snapshot = week(specs.map(spec => ({ ...spec, days: [0, 1, 2, 3, 4, 5, 6] })), { remaining: 3, slots: { C: 2, BN: 0 } });
    snapshot.rules.acquisitionTiming = acquisitionTiming;
    const go = { ...intent(), protectedPlayerIds: ["core"] }, baseline = evaluatePlan(snapshot, go, "agp", []);
    const add = (id: string, playerId: string, dropPlayerId: string, day: number, dependsOn: string[]): PlanStep => ({ id, type: "add", playerId, dropPlayerId,
      at: planningDayStart(WEEK[day]), effectiveAt: planningDayStart(WEEK[acquisitionTiming === "next_day" ? day + 1 : day]), conditional: true, dependsOn });
    const prefix = [add("1", "first", "hold", second - 1 || 1, []), add("2", "second", "first", second + 1, ["1"])];
    expect(checkPlanSteps(snapshot, go, baseline, prefix)).toMatchObject({ usable: true });
    const again = checkPlanSteps(snapshot, go, baseline, [...prefix, add("3", "first", "second", third, ["2"])]);
    expect(again.usable).toBe(false);
    expect(again.reason).toMatch(/was dropped in this plan; reacquisition needs new availability/);
    // Someone new in that third step is fine.
    expect(checkPlanSteps(snapshot, go, baseline, [...prefix, add("3", "third", "second", third, ["2"])])).toMatchObject({ usable: true });
  });

  it("re-checks waiver clearance, protection and unknown points on the edited plan", () => {
    const { snapshot, go, chain } = setup("agp"), baseline = evaluatePlan(snapshot, go, "agp", []);
    const swapped = streamingChainSteps(chain, { 0: "other" });
    expect(checkPlanSteps(snapshot, { ...go, protectedPlayerIds: ["core", "hold"] }, baseline, swapped).usable).toBe(false);
    const waiver = { ...snapshot, players: snapshot.players.map(player => player.id === "other" ? { ...player, availability: "waivers" as const, waiverClearsAt: "2026-10-31T07:00:00Z" } : player) };
    expect(checkPlanSteps(waiver, go, baseline, swapped).usable).toBe(false);
    const unknown = { ...snapshot, forecasts: snapshot.forecasts.filter(row => row.playerId !== "other") };
    expect(checkPlanSteps(unknown, go, evaluatePlan(unknown, go, "agp", []), swapped)).toMatchObject({ usable: true, netPoints: null });
  });
});

/** RSO slice 3 (TJ #309, 2026-12-21): a plan that needs the same player twice, a player who can't be dropped again, or a
 * drop who is locked today no longer ends the search; the best legal plan inside the same limits is still found. */
describe("a failed path never ends the search", () => {
  const core: Spec = { id: "core", team: "COR", days: [0, 2, 4], perGame: 2, rostered: true };
  const onDays = (mask: number) => [0, 2, 4].filter((_, index) => mask & 1 << index);
  const run = (snapshot: PlanningSnapshot, objective: "agp" | "outcome") => planRoster(snapshot, { ...intent(), protectedPlayerIds: ["core"], objective }).streaming!;
  // The Dec 19 audit's 38 misses, all with three adds left: Mon/Wed/Fri masks for drop, a and b, then the best plan's
  // net games and points from the audit's exhaustive reference.
  it.each([["agp",0,2,5,2,6],["outcome",0,2,5,2,6],["agp",0,3,5,3,5],["outcome",0,3,5,2,6],["agp",0,5,2,2,4],["outcome",0,5,2,2,4],["agp",0,6,5,3,5],["outcome",0,6,5,2,6],
    ["agp",0,7,2,3,3],["outcome",0,7,2,2,4],["agp",0,7,5,3,5],["outcome",0,7,5,2,6],["agp",2,2,5,1,3],["outcome",2,2,5,1,3],["agp",2,3,5,2,1],["outcome",2,3,5,1,3],
    ["agp",2,5,2,1,1],["outcome",2,5,2,1,1],["agp",2,6,5,2,1],["outcome",2,6,5,1,3],["agp",2,7,2,2,-1],["outcome",2,7,2,1,1],["agp",2,7,5,2,1],["outcome",2,7,5,1,3],
    ["agp",4,2,5,1,2],["outcome",4,2,5,1,2],["agp",4,3,5,2,1],["outcome",4,3,5,1,2],["agp",4,5,2,1,0],["agp",4,6,5,2,1],["outcome",4,6,5,1,2],["agp",4,7,2,2,-1],
    ["agp",4,7,5,2,1],["outcome",4,7,5,1,2],["agp",6,3,5,1,-3],["agp",6,6,5,1,-3],["agp",6,7,2,1,-5],["agp",6,7,5,1,-3]] as const)(
    "finds the best plan the audit's reference found (%s, drop %i, a %i, b %i)", (objective, drop, a, b, games, points) => {
    const [chain] = run(week([core, { id: "drop", team: "DRP", days: onDays(drop), perGame: 4, rostered: true }, { id: "a", team: "AAA", days: onDays(a), perGame: 1 }, { id: "b", team: "BBB", days: onDays(b), perGame: 3 }],
      { remaining: 3, slots: { C: 2, BN: 0 } }), objective).chains;
    expect([chain.netGames, chain.netPoints]).toEqual([games, points]);
    expect(chain.evaluation).toMatchObject({ legal: true, budgetVerified: true });
    const added = chain.steps.map(step => step.playerId);
    expect(new Set(added).size).toBe(added.length);
  });

  const all: Spec = { ...core, days: [0, 1, 2], perGame: 1 }, idle: Spec = { id: "drop", team: "DRP", days: [], perGame: 0, rostered: true };
  it("holds a streamer who can't be dropped instead of planning to drop him", () => {
    const snapshot = week([all, idle, { id: "a", team: "AAA", days: [0], perGame: 3 }, { id: "b", team: "BBB", days: [1], perGame: 2 }], { remaining: 2, slots: { C: 2, BN: 0 } });
    snapshot.players.find(player => player.id === "a")!.canDrop = false;
    for (const [objective, first] of [["outcome", "a"], ["agp", "a"]] as const) {
      const plan = run(snapshot, objective);
      expect(plan.chains[0].steps.map(step => step.playerId)).toEqual([first]);
      expect(plan.limitations.filter(text => text.includes("failed rule checks"))).toEqual([]);
    }
  });
  it("starts the day after a lock on the drop ends", () => {
    const snapshot = week([all, idle, { id: "a", team: "AAA", days: [0, 1, 2], perGame: 2 }], { remaining: 1, slots: { C: 2, BN: 0 } });
    snapshot.lockedAssignments = [{ date: WEEK[0], playerId: "drop", slotId: null, source: "provider" }];
    const [chain] = run(snapshot, "outcome").chains;
    expect(chain).toMatchObject({ netGames: 2, netPoints: 4 });
    expect(chain.legs[0].startDate).toBe(WEEK[1]);
  });
  it("at 12:30 a.m. New York time, plans a legal move for 3:00 a.m. around a player still locked from last night", () => {
    // Monday's games are over by the clock but Monday's lineup lock holds until RSO's day turns.
    const snapshot = week([all, { ...idle, days: [0] }, { id: "a", team: "AAA", days: [1, 2], perGame: 2 }], { asOf: "2026-10-27T04:30:00Z", remaining: 1, slots: { C: 2, BN: 0 } });
    snapshot.lockedAssignments = [{ date: WEEK[0], playerId: "core", slotId: "C#1", source: "provider" }, { date: WEEK[0], playerId: "drop", slotId: "C#2", source: "provider" }];
    const go = { ...intent(), protectedPlayerIds: ["core"], objective: "outcome" as const }, result = planRoster(snapshot, go), [chain] = result.streaming!.chains;
    expect(result.baseline.legal).toBe(true);
    expect(chain).toMatchObject({ netGames: 2, netPoints: 4, evaluation: { legal: true, budgetVerified: true } });
    expect(chain.legs[0]).toMatchObject({ playerId: "a", dropPlayerId: "drop", startDate: WEEK[1] });
    expect(chain.steps[0].effectiveAt).toBe("2026-10-27T07:00:00.000Z");
    expect(checkPlanSteps(snapshot, go, result.baseline, chain.steps)).toMatchObject({ usable: true, netGames: 2, netPoints: 4 });
    // The same move a minute earlier would drop a locked player.
    const early = { ...chain.steps[0], at: "2026-10-27T06:59:00.000Z", effectiveAt: "2026-10-27T06:59:00.000Z" };
    expect(checkPlanSteps(snapshot, go, result.baseline, [early])).toMatchObject({ usable: false, reason: "Drop conflicts with locked assignment for drop." });
  });
  it("does not retry shorter plans when the roster itself fails a rule check", () => {
    // 7:01 p.m. with no recorded locks: every plan fails for the same reason, so trying fewer adds can't help.
    const snapshot = week([{ ...all, days: [0, 1, 2, 3, 4, 5, 6] }, { ...idle, days: [0] }, { id: "a", team: "AAA", days: [1, 2], perGame: 3 }, { id: "b", team: "BBB", days: [3, 4], perGame: 3 }, { id: "c", team: "CCC", days: [5, 6], perGame: 3 }],
      { asOf: "2026-10-26T23:01:00Z", remaining: 3, slots: { C: 2, BN: 0 } });
    const plan = run(snapshot, "outcome");
    expect(plan.chains).toEqual([]);
    expect(plan.limitations.filter(text => text.includes("failed rule checks"))).toHaveLength(1);
  });
  it("still holds when no legal path beats the roster", () => {
    const plan = run(week([all, { ...idle, days: [0, 1, 2], perGame: 5 }, { id: "a", team: "AAA", days: [0, 2], perGame: 2 }, { id: "b", team: "BBB", days: [1], perGame: 3 }], { remaining: 3, slots: { C: 2, BN: 0 } }), "outcome");
    expect(plan.chains).toEqual([]);
  });
});

/** TJ #311 (2026-12-21): short stays. The chain itself is unchanged; the drop step carries what is lost. */
describe("adding a widely rostered player and dropping him later", () => {
  const plan = (ownership: number | null, over: Partial<PlanIntent> = {}) => {
    const snapshot = week(tjWeek);
    snapshot.players.find(player => player.id === "phi")!.ownership = ownership;
    const result = planRoster(snapshot, { ...intent(), ...over });
    return { result, chain: result.streaming!.chains[0] as StreamingChain & StreamingChainDetail };
  };
  it("is allowed, with the known share on that drop and a legal plan that keeps him", () => {
    const { result, chain } = plan(82);
    expect(chain.legs.map(leg => leg.playerId)).toEqual(["lak", "phi", "wpg", "edm"]);
    expect(chain.netGames).toBe(7);
    const [, , wpg, edm] = chain.steps;
    expect(chain.facts!.drops[wpg.id]).toEqual({ playerId: "phi", games: 0, points: 0, addedHere: true, ownership: 82, widelyRostered: true });
    expect(chain.facts!.drops[edm.id]).toMatchObject({ playerId: "wpg", ownership: null, widelyRostered: false });
    expect(Object.keys(chain.keep!)).toEqual([wpg.id]);
    expect(chain.keep![wpg.id].steps.map(step => step.playerId)).toEqual(["lak", "phi"]);
    expect(chain.keep![wpg.id].netGames).toBe(3);
    // The days add up to the plan's own totals.
    expect(chain.facts!.days.reduce((sum, day) => sum + day.netGames, 0)).toBe(chain.netGames);
    expect(chain.facts!.days.reduce((sum, day) => sum + day.netPoints!, 0)).toBeCloseTo(chain.netPoints!);
    expect(result.baseline.steps).toEqual([]);
  });
  it("adds no warning below 50% or when the share is unknown", () => {
    for (const ownership of [49, null]) expect(plan(ownership).chain.keep).toBeUndefined();
    expect(Object.values(plan(null).chain.facts!.drops).map(drop => drop.ownership)).toEqual([5, null, null, null]);
  });
  it("never adds then drops a protected player", () => {
    const { chain } = plan(82, { protectedPlayerIds: ["phi"] });
    expect(chain.steps.some(step => step.dropPlayerId === "phi")).toBe(false);
  });
});

/** Blueprint D7: under Most starts, a plan with fewer starts and more points is offered beside the suggestion. */
describe("higher-points plan under Most starts", () => {
  const specs = (star: number): Spec[] => [{ id: "core", team: "COR", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true }, { id: "drop", team: "DRP", days: [], perGame: 0, rostered: true },
    { id: "many", team: "MNY", days: [0, 1, 2], perGame: 1 }, { id: "star", team: "STR", days: [1, 2], perGame: star }];
  const run = (star: number, objective: "agp" | "outcome" = "agp") => planRoster(week(specs(star), { remaining: 1, slots: { C: 2, BN: 0 } }), { ...intent(), protectedPlayerIds: ["core"], objective }).streaming as StreamingPlanWithAlternatives;
  const nets = (chain: StreamingChain) => [chain.steps[0].playerId, chain.netGames, chain.netPoints];
  it("keeps the most starts as the suggestion and lists the same drop's higher-points plan", () => {
    const plan = run(5);
    expect(plan.chains.map(nets)).toEqual([["many", 3, 3]]);
    expect(plan.alternatives!.map(nets)).toEqual([["star", 2, 10]]);
    expect(plan.alternatives![0].evaluation).toMatchObject({ legal: true, budgetVerified: true });
  });
  it("has no threshold, and lists nothing without more points", () => {
    expect(run(1.625).alternatives!.map(nets)).toEqual([["star", 2, 3.25]]);
    expect(run(1.5).alternatives).toEqual([]);
    expect(run(1).alternatives).toEqual([]);
  });
  it("changes nothing under Best projected points", () => {
    const plan = run(5, "outcome");
    expect(plan.chains.map(nets)).toEqual([["star", 2, 10]]);
    expect(plan.alternatives).toEqual([]);
  });
});

/** RSO slice 8 (TJ #309): the Suggested plan, the first plan alternative and Hold never contradict each other. */
describe("one full-week answer", () => {
  const run = (snapshot: PlanningSnapshot, objective: "agp" | "outcome", over: Partial<PlanIntent> = {}) => planRoster(snapshot, { ...intent(), alternativeCount: 10, protectedPlayerIds: ["core"], objective, ...over });
  const agree = (result: ReturnType<typeof planRoster>) => {
    const [hold, first] = result.alternatives, [suggested] = result.streaming!.chains;
    expect(hold.steps).toEqual([]);
    expect(first.steps.map(step => [step.playerId, step.dropPlayerId])).toEqual(suggested.steps.map(step => [step.playerId, step.dropPlayerId]));
    return suggested;
  };
  it("takes a swap that replaces a weaker starter, with its facts", () => {
    // Swapping a bench player for a better starter adds 4 points and no starts; it beats b, who adds a start and 1 point.
    const snapshot = week([{ id: "core", team: "COR", days: [0], perGame: 1, rostered: true }, { id: "drop", team: "DRP", days: [], perGame: 0, rostered: true },
      { id: "a", team: "AAA", days: [0], perGame: 5 }, { id: "b", team: "BBB", days: [1], perGame: 1 }], { remaining: 1, slots: { C: 1, BN: 1 } });
    const result = run(snapshot, "outcome"), suggested = agree(result) as StreamingChain & StreamingChainDetail;
    expect([suggested.netGames, suggested.netPoints, suggested.addsUsed, suggested.addsAvailable]).toEqual([0, 4, 1, 1]);
    expect(suggested.legs.map(leg => [leg.playerId, leg.dropPlayerId, leg.startDate, leg.endDate])).toEqual([["a", "drop", WEEK[0], WEEK[6]]]);
    expect(suggested.facts!.days.reduce((sum, day) => sum + day.netPoints!, 0)).toBe(4);
    expect(suggested.legs[0].options[0].playerId).toBe("a");
    // Under Most starts the same swap adds no start, so b's extra game is the answer.
    expect(agree(run(snapshot, "agp")).steps[0].playerId).toBe("b");
  });
  it("suggests a legal plan that needs an IR move first, with the move", () => {
    const snapshot = week([{ id: "core", team: "COR", days: [0, 1, 2], perGame: 3, rostered: true }, { id: "hurt", team: "HRT", days: [4, 5, 6], perGame: 3, rostered: true }, { id: "a", team: "AAA", days: [0, 1], perGame: 2 }],
      { remaining: 1, slots: { C: 2, BN: 0, IR: 1 } });
    const hurt = snapshot.players.find(player => player.id === "hurt")!;
    hurt.reserveEligibility = ["IR"]; hurt.injury = { status: "IR", label: "Injured reserve", note: null };
    const suggested = agree(run(snapshot, "outcome")) as StreamingChain & StreamingChainDetail;
    expect(suggested.steps.map(step => step.type)).toEqual(["reserve", "add"]);
    expect(suggested.before![0].map(step => [step.playerId, step.reservePosition])).toEqual([["hurt", "IR"]]);
    expect(suggested).toMatchObject({ netGames: 2, netPoints: 4 });
  });
  it.each(["agp", "outcome"] as const)("leads with the week plan on TJ's example (%s)", objective => {
    const suggested = agree(run(week(tjWeek), objective));
    expect(suggested.netGames).toBe(7);
  });
  it("leaves a category league's alternatives to the category search", () => {
    // One search step can't reach the two-add chain, so listing it would mean the chain was inserted.
    const snapshot = week([{ id: "core", team: "COR", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true }, { id: "drop", team: "DRP", days: [], perGame: 0, rostered: true }, { id: "a", team: "AAA", days: [0, 1], perGame: 2 }, { id: "b", team: "BBB", days: [3, 4], perGame: 2 }], { remaining: 2, slots: { C: 2, BN: 0 } });
    const go = { ...intent(), alternativeCount: 10 as const, protectedPlayerIds: ["core"], objective: "agp" as const }, adds = (result: ReturnType<typeof planRoster>) => Math.max(...result.alternatives.map(plan => plan.steps.length));
    expect(adds(planRoster(snapshot, go, { maxSteps: 1 }))).toBe(2);
    snapshot.rules.scoring = { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] };
    snapshot.realized = { GOALS: 0 }; snapshot.opponent = { roster: [], realized: { GOALS: 0 }, remaining: { GOALS: 30 } };
    const category = planRoster(snapshot, go, { maxSteps: 1 });
    expect(category.streaming!.chains[0].steps).toHaveLength(2);
    expect(adds(category)).toBe(1);
  });
  it.each(["agp", "outcome"] as const)("recommends holding on a tie or with no improvement (%s)", objective => {
    const result = run(week([{ id: "core", team: "COR", days: [0, 1], perGame: 3, rostered: true }, { id: "drop", team: "DRP", days: [2], perGame: 2, rostered: true }, { id: "a", team: "AAA", days: [2], perGame: 2 }], { remaining: 1, slots: { C: 2, BN: 0 } }), objective);
    expect(result.streaming!.chains).toEqual([]);
    expect(result.streaming!.recommended).toBeNull();
    expect(result.alternatives.map(plan => plan.steps.length)).toEqual([0]);
  });
});

/** TJ #308: Hold is compared over the same objective. A player projected below zero is benched by the points lineup and
 * started by the most-starts lineup, so the two Holds differ in games and in points. */
describe("Best Fit measures each goal against its own Hold", () => {
  // Two C slots. "minus" plays Monday for -2; "a" plays Monday and Tuesday for 1 a game.
  const setup = (objective: "agp" | "outcome") => {
    const snapshot = week([{ id: "core", team: "COR", days: [0, 1], perGame: 3, rostered: true }, { id: "minus", team: "MIN", days: [0], perGame: -2, rostered: true }, { id: "a", team: "AAA", days: [0, 1], perGame: 1 }], { remaining: 1, slots: { C: 2, BN: 0 } });
    const go = { ...intent(), protectedPlayerIds: ["core"], objective }, metrics = candidatePlanMetrics(snapshot, go);
    return { snapshot, go, metrics, hold: evaluatePlan(snapshot, go, objective, []), plan: candidatePlanForSort(metrics.candidates[0].plans, objective === "agp" ? "schedule" : "points")! };
  };
  it("has two different Holds here", () => {
    expect([setup("agp").hold, setup("outcome").hold].map(hold => [hold.activeGames, hold.projectedValue])).toEqual([[3, 4], [2, 6]]);
  });
  it.each([["agp", 1, 4], ["outcome", 2, 2]] as const)("nets a swap against the %s Hold", (objective, games, points) => {
    const { snapshot, go, metrics, hold, plan } = setup(objective);
    expect(metrics.baseline).toMatchObject({ objective, activeGames: hold.activeGames, projectedPoints: hold.projectedValue });
    expect([plan.netAGP, plan.netPoints]).toEqual([games, points]);
    // The card, the planner and the itinerary's check agree on the same swap.
    const evaluation = evaluatePlan(snapshot, go, objective, plan.steps);
    expect([evaluation.activeGames - hold.activeGames, evaluation.projectedValue! - hold.projectedValue!]).toEqual([games, points]);
    const [chain] = planRoster(snapshot, go).streaming!.chains;
    expect([chain.netGames, chain.netPoints]).toEqual([games, points]);
  });
});

describe("ties between equal pickups (blueprint B04)", () => {
  // Same nights and projection; only their last 10 differ. "a" would win on id.
  const form = (goals: number | null) => goals === null ? {} : { recentTotals: { games: 10, stats: { GOALS: goals } } };
  const tied = (cold: number | null, hot: number | null, coldValue = 2): Spec[] => [
    { id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true }, { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
    { id: "a", team: "AAA", days: [2, 4], perGame: coldValue, ...form(cold) }, { id: "z", team: "ZZZ", days: [2, 4], perGame: 2, ...form(hot) }];
  const first = (specs: Spec[], goal: "agp" | "outcome") => { const chain = planRoster(week(specs, { remaining: 1 }), { ...intent(), objective: goal }).streaming!.chains[0]; return [chain.legs[0].playerId, chain.legs[0].options.map(option => option.playerId), chain.netPoints]; };
  it.each(["agp", "outcome"] as const)("go to the better last 10 under %s, with nothing else changed", goal => {
    expect(first(tied(5, 20), goal)).toEqual(["z", ["z", "a"], 4]);
    expect(first(tied(20, 5), goal)).toEqual(["a", ["a", "z"], 4]);
    // A known last 10 beats an unknown one; two unknowns fall back to the id.
    expect(first(tied(null, 5), goal)[0]).toBe("z");
    expect(first(tied(null, null), goal)[0]).toBe("a");
    // Any projected edge, however small, still decides.
    expect(first(tied(0, 90, 2.001), goal)[0]).toBe("a");
  });
  it("hold in a two-spot plan too", () => {
    const specs: Spec[] = [...tied(5, 20).filter(spec => spec.id !== "drop"), { id: "d1", team: "IDA", days: [], perGame: 0, rostered: true }, { id: "d2", team: "IDB", days: [], perGame: 0, rostered: true }, { id: "m", team: "MMM", days: [2, 4], perGame: 2, ...form(30) }];
    const chain = planRoster(week(specs, { remaining: 2, slots: { C: 3, BN: 0 } }), { ...intent(), objective: "outcome" }).streaming!.chains[0];
    expect([chain.spots, chain.netPoints, chain.legs.map(leg => leg.playerId).sort()]).toEqual([2, 8, ["m", "z"]]);
  });
});

describe("the order on an exact points tie (TJ #336)", () => {
  // 4 points either way: "two" plays two nights for 2, "one" plays once for 4 and has the better last 10.
  const tie = (extra: Spec[] = []): Spec[] => [{ id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true }, { id: "drop", team: "IDLE", days: [], perGame: 0, rostered: true },
    { id: "one", team: "ONE", days: [3], perGame: 4, recentTotals: { games: 10, stats: { GOALS: 90 } } }, { id: "two", team: "TWO", days: [2, 4], perGame: 2 }, ...extra];
  const best = (snapshot: PlanningSnapshot) => { const chain = planRoster(snapshot, { ...intent(), objective: "outcome", protectedPlayerIds: ["core"] }).streaming!.chains[0]; return [chain?.legs[0].playerId, chain?.netGames, chain && Number(chain.netPoints!.toFixed(6))]; };
  it("is points, then starts, then the better last 10", () => {
    expect(best(week(tie(), { remaining: 1 }))).toEqual(["two", 2, 4]);
    // A tenth of a point more beats any number of starts.
    expect(best(week(tie().map(spec => spec.id === "one" ? { ...spec, perGame: 4.1 } : spec), { remaining: 1 }))).toEqual(["one", 1, 4.1]);
  });
  it("never counts starts as a gain when points are level and a total is incomplete", () => {
    // "swap" trades the holder's one 2-point night for two 1-point nights: level points, one more start.
    const specs: Spec[] = [{ id: "core", team: "CORE", days: [0], perGame: 3, rostered: true }, { id: "hold", team: "HLD", days: [5], perGame: 2, rostered: true }, { id: "swap", team: "SWP", days: [2, 4], perGame: 1 }];
    const known = week(specs, { remaining: 1 });
    expect(best(known)).toEqual(["swap", 1, 0]);
    const partial = week([...specs, { id: "blank", team: "BLK", days: [5], perGame: 1, rostered: true }], { remaining: 1, slots: { C: 1, UTIL: 1, BN: 1 } });
    partial.forecasts = partial.forecasts.filter(row => row.playerId !== "blank");
    expect(best(partial)).toEqual([undefined, undefined, undefined]);
  });
});

/** TJ's approved example (#334): one open roster spot and one add left. A helps tonight only; B has no game tonight and
 * helps more over the rest of the week. */
const todayOrWeek: Spec[] = [{ id: "core", team: "CORE", days: [0, 1, 2, 3, 4, 5, 6], perGame: 3, rostered: true },
  { id: "a", team: "AAA", days: [0], perGame: 5 }, { id: "b", team: "BBB", days: [2, 4, 6], perGame: 4 }];
const oneSpotLeft: WeekOptions = { remaining: 1, slots: { C: 2, BN: 0 } };
describe("the best pickup for the whole week, not for tonight (TJ #334)", () => {
  it.each(["agp", "outcome"] as const)("adds B without a drop under %s, against the same Hold", goal => {
    const snapshot = week(todayOrWeek, oneSpotLeft), result = planRoster(snapshot, { ...intent(), objective: goal }), plan = result.streaming!.chains[0] as StreamingChain & StreamingChainDetail;
    expect([plan.steps.map(step => [step.playerId, step.dropPlayerId]), plan.netGames, plan.netPoints]).toEqual([[["b", undefined]], 3, 12]);
    const hold = evaluatePlan(snapshot, { ...intent(), objective: goal }, result.baseline.objective, []);
    expect([result.baseline.activeGames, result.baseline.projectedValue]).toEqual([7, 21]);
    expect([hold.activeGames, hold.projectedValue]).toEqual([7, 21]);
    // Tonight alone: A is worth a start and 5 points; B is a known 0, never unknown.
    const tonight = (playerId: string) => { const step = { ...plan.steps[0], id: playerId, playerId, at: snapshot.context.asOf, effectiveAt: snapshot.context.asOf }, facts = checkPlanSteps(snapshot, { ...intent(), objective: goal }, result.baseline, [step]).facts!;
      const day = facts.days.find(row => row.date === WEEK[0]); return day ? [day.netGames, day.netPoints] : null; };
    expect(tonight("a")).toEqual([1, 5]);
    expect(tonight("b")).toEqual([0, 0]);
  });
});
/** NOT BUILT: the acceptance test for the Today view, which ranks tonight apart from the full week (TJ #334). It stays
 * pending until that slice exists. */
describe("Today view (not built)", () => {
  it.todo("ranks A first for tonight: +1 start and +5 projected points, over the same Hold");
  it.todo("ranks B second for tonight as a supported 0 (no game tonight), not as unknown");
  it.todo("ranks B first for the full week beside it: +3 starts and +12 projected points; A is +1 and +5");
  it.todo("labels which list is tonight and which is the full week, and neither changes the chosen plan");
});
