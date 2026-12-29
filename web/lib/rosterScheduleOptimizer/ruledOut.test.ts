// P5-12, step 1: a skater FORGE itself rules out of a game takes no spot and counts no game. Made-up players.
import { describe, expect, it } from "vitest";
import { todayRankings } from "./todayMoves";
import { categoryGuidance } from "./categoryGuidance";
import { DETAILED_PARTICIPATION_NOTES, type RsoParticipationBasis } from "../projections/rsoParticipationNotes";
import { candidatePlanMetrics } from "./candidatePlanMetrics";
import { contributionLedger } from "./contributionLedger";
import { healthyReserves } from "./healthyReserves";
import { lineupGapReport } from "./lineupGaps";
import { planFacts } from "./planFacts";
import { candidateHorizonPoints, evaluatePlan, gameForecastPointsReader, planRoster, shortlist } from "./planning";
import type { GameForecast, PlanIntent, PlanningSnapshot } from "./planningTypes";
import { availabilityWarning, gamesMissed, missesGame, missedSummary, ruledOutGames, ruledOutText } from "./ruledOut";
import { gameId, lines, plan, THURSDAY, TONIGHT } from "./ruledOut.fixture";

const own = "active" as const, hold = (goal: "outcome" | "agp" = "outcome") => (snapshot: PlanningSnapshot, intent: PlanIntent) => evaluatePlan(snapshot, intent, goal, [], false);
const starts = (result: ReturnType<typeof evaluatePlan>) => result.assignments.map(row => `${row.playerId}:${row.date.slice(8)}`).sort();
const SAT = "2026-10-24", star = { id: "star", goals: 0.6, on: [TONIGHT, THURSDAY], own }, guy = { id: "guy", goals: 0.3, on: [TONIGHT], own };
const free = { id: "free", goals: 0.4, on: [TONIGHT] }, ghost = { id: "ghost", goals: 0.9, on: [TONIGHT, THURSDAY] };
const out = <T extends object>(row: T, ...dates: string[]) => ({ ...row, out: dates.length ? dates : [TONIGHT] });
const search = (snapshot: PlanningSnapshot, intent: PlanIntent) => { const found = planRoster(snapshot, intent), today = todayRankings(snapshot, intent, found).today;
  return { adds: [found.selected, ...found.alternatives].map(row => row.steps.filter(step => step.type === "add").map(step => step.playerId)),
    streams: (found.streaming?.chains ?? []).flatMap(chain => chain.legs.flatMap(leg => leg.gameDates.map(date => `${leg.playerId}:${date.slice(8)}`))),
    tonight: today?.tonight.map(row => row.playerId) ?? [], matchup: today?.matchup.map(row => [row.playerId, row.matchup.points, row.matchup.games]) ?? [] }; };

describe("the lineup", () => {
  it.each(["outcome", "agp"] as const)("he takes no spot and counts no start under %s", async goal => {
    const result = await plan([out(star), guy], hold(goal), { goal, slots: { C: 2, BN: 0 } });
    expect([starts(result), result.activeGames, result.projectedValue]).toEqual([["guy:19", "star:22"], 2, 9]);
  });
  it("only that game: his Thursday points stay, and each later game follows its own line", async () => {
    const who = [out({ ...star, on: [TONIGHT, THURSDAY, SAT] }, TONIGHT, SAT)];
    const result = await plan(who, hold());
    expect([starts(result), result.projectedValue]).toEqual([["star:22"], 6]);
  });
  it("ruled out all week: none of his games count, as for a player without games", async () => {
    const [result, idle] = [await plan([guy, out(star, TONIGHT, THURSDAY)], hold()), await plan([guy, { ...star, on: [] }], hold())];
    expect([starts(result), result.activeGames, result.projectedValue]).toEqual([["guy:19"], 1, 3]);
    expect([starts(idle), idle.activeGames, idle.projectedValue]).toEqual([["guy:19"], 1, 3]);
  });
  it("before FORGE has run for Thursday his points there stay unknown, not 0, and the start stays his", async () => {
    // The reader serves a later game as unknown while his latest line has him out; the planner doesn't guess.
    const result = await plan([out(star), guy], hold(), { ran: [TONIGHT] });
    expect([starts(result), result.projectedValue, result.knownComparison]).toEqual([["guy:19", "star:22"], null, { knownValue: 3, unknownActive: ["star:122"], unknownPlayerIds: ["star"] }]);
  });
  it("a corrected line brings him back with the next read", async () => {
    expect(starts(await plan([star], hold()))).toEqual(["star:19", "star:22"]);
  });
  it("a day-to-day mark from Yahoo doesn't bring him back", async () => {
    expect(starts(await plan([out({ ...star, mark: { status: "DTD", label: "Day-to-Day", note: null } }), guy], hold()))).toEqual(["guy:19", "star:22"]);
  });
  it("Yahoo's Out and FORGE's together leave him out once, and his other games too", async () => {
    const result = await plan([out({ ...star, mark: { status: "O", label: "Out", note: null } }), guy], hold());
    expect([starts(result), result.activeGames, result.projectedValue]).toEqual([["guy:19"], 1, 3]);
  });
  it("he doesn't stand in the spot of a teammate whose game has started", async () => {
    // Without recorded spots the planner infers who was lined up when the first game began.
    const early = { ...guy, tonightAt: "2026-10-19T17:00:00Z" }, seen = await plan([out({ ...star, on: [TONIGHT] }), early], hold());
    expect(starts(seen)).toEqual(["guy:19"]);
  });
  it("points already earned stay", async () => {
    const earned = { realized: { GOALS: 2 } };
    const [before, after] = [await plan([star], hold(), earned), await plan([out(star)], hold(), earned)];
    expect(before.projectedValue! - after.projectedValue!).toBeCloseTo(6);
  });
  it("a spot already locked with him stays taken, and counts nothing", async () => {
    const result = await plan([out(star), guy], hold(), { locks: [{ date: TONIGHT, playerId: "star", slotId: "C#1" }] });
    expect(result.legal).toBe(true);
    expect(result.assignments.filter(row => row.date === TONIGHT).map(row => row.playerId)).toEqual(["star"]);
    expect([result.activeGames, result.projectedValue]).toEqual([1, 6]);
  });
  it("the plan says who isn't lined up, and for which game", async () => {
    expect((await plan([out(star)], hold())).limitations).toContain("Not lined up for games they are ruled out of: Made Up star (Oct 19).");
  });
});

describe("weekly lineups, where one player holds a spot for the week", () => {
  const rules = { lineupMode: "weekly" as const, lineupPeriods: [{ id: "w", start: "2026-10-19T04:00:00Z", end: "2026-10-26T04:00:00Z", lockAt: "2026-10-19T21:00:00Z" }] };
  it("he keeps the spot only on the games he plays", async () => {
    const other = { id: "other", goals: 0.35, on: [TONIGHT, THURSDAY], own };
    const result = await plan([out({ ...star, goals: 0.5 }), other], hold(), { rules });
    expect([starts(result), result.projectedValue]).toEqual([["other:19", "other:22"], 7]);
  });
  it("tonight isn't one of his starts of the week", async () => {
    expect((await plan([out(star)], hold(), { rules })).activeGames).toBe(1);
  });
});

describe("moves", () => {
  const open = { adds: 1, slots: { C: 1, BN: 1 } };
  it("his empty spot tonight shows as open, and a player who plays can fill it", async () => {
    const report = await plan([out(star), free], (snapshot, intent) => lineupGapReport(snapshot, intent, hold()(snapshot, intent), candidatePlanMetrics(snapshot, intent).candidates), open);
    expect(report.gaps).toContainEqual({ date: TONIGHT, slot: "C", open: 1 });
    expect(JSON.stringify(report)).toContain('"free"');
  });
  it("a ruled-out free agent doesn't fill it", async () => {
    const report = await plan([out(star), out({ ...ghost, on: [TONIGHT] })], (snapshot, intent) => lineupGapReport(snapshot, intent, hold()(snapshot, intent), candidatePlanMetrics(snapshot, intent).candidates), open);
    expect(JSON.stringify(report)).not.toContain('"ghost"');
  });
  it.each(["outcome", "agp"] as const)("Today offers a pickup for the spot he leaves under %s", async goal => {
    expect((await plan([out(star), free], search, { ...open, goal })).tonight).toEqual(["free"]);
  });
  it("a ruled-out free agent is no pickup for tonight; for the week he counts Thursday alone", async () => {
    const roster = [{ ...guy, on: [TONIGHT] }], found = await plan([...roster, out(ghost), free], search, { adds: 1, slots: { C: 2, BN: 0 } });
    expect(found.tonight).toEqual(["free"]);
    expect(found.matchup.find(row => row[0] === "ghost")).toEqual(["ghost", 9, 1]);
    expect(found.streams).not.toContain("ghost:19");
  });
  it("his rank among free agents counts Thursday alone", async () => {
    expect(await plan([guy, out(ghost)], snapshot => candidateHorizonPoints(snapshot).get("ghost"))).toBe(9);
    // Out of every game: no rank at all, not the rank of a player worth 0.
    expect(await plan([guy, out(ghost, TONIGHT, THURSDAY)], snapshot => candidateHorizonPoints(snapshot).get("ghost"))).toBeNull();
  });
  it("both players of a swap ruled out tonight: the swap gains nothing tonight", async () => {
    const found = await plan([out({ ...star, on: [TONIGHT] }), out({ ...ghost, on: [TONIGHT] })], search, open);
    expect([found.adds.flat(), found.streams, found.tonight, found.matchup]).toEqual([[], [], [], []]);
  });
  it("a teammate with the same positions is still found when he is out", async () => {
    // He projects higher and is owned more, so he used to stand in for the whole team and position.
    const mate = { id: "mate", goals: 0.4, on: [TONIGHT], team: "ghost", ownership: 1 };
    const found = await plan([out(star), out({ ...ghost, on: [TONIGHT], team: "ghost", ownership: 60 }), mate], search, { ...open, goal: "agp" });
    expect(found.adds.flat()).toContain("mate"); expect(found.adds.flat()).not.toContain("ghost");
  });
  it("teammates are matched to open days apart from him", async () => {
    const mate = { ...ghost, id: "mate", team: "ghost" }, fits = await plan([out(star), out({ ...ghost, team: "ghost" }), mate], (snapshot, intent) => planRoster(snapshot, intent).scheduleFits, { ...open, goal: "agp", slots: { C: 2, BN: 0 } });
    expect(fits?.map(row => [row.playerIds, row.dates])).toEqual([[["mate"], [TONIGHT, THURSDAY]], [["ghost"], [THURSDAY]]]);
  });
  it("in a short list the place kept for tonight goes to someone who plays tonight", async () => {
    const who = [out(star), { id: "best", goals: 1, on: [THURSDAY] }, out(ghost), free];
    expect(await plan(who, (snapshot, intent) => shortlist(snapshot, intent, 2, [], candidateHorizonPoints(snapshot)).map(player => player.id), open)).toEqual(["best", "free"]);
  });
  it("Today's places for a closer look aren't used up by players who miss tonight", async () => {
    const many = Array.from({ length: 30 }, (_, index) => out({ id: `g${index}`, goals: 0.9, on: [TONIGHT, THURSDAY] })), both = { ...free, id: "both", on: [TONIGHT, THURSDAY] };
    expect((await plan([out({ ...star, on: [TONIGHT] }), ...many, both], search, { ...open, goal: "agp" })).matchup[0]).toEqual(["both", 8, 2]);
  });
  it("a day he misses isn't listed as a game he sits out on the bench", async () => {
    const days = await plan([guy, out({ ...ghost, on: [THURSDAY, SAT] }, SAT)], (snapshot, intent) => { const found = planRoster(snapshot, intent);
      const adding = found.alternatives.find(row => row.steps.some(step => step.playerId === "ghost"))!;
      return planFacts(snapshot, found.baseline, adding, adding.steps, () => null).days; }, open);
    expect(days.flatMap(day => day.benched)).toEqual([]);
  });
  it("the comparison says why he isn't ranked when he misses every game left", async () => {
    const rows = await plan([guy, out({ ...ghost, on: [TONIGHT] }), free], (snapshot, intent) => candidatePlanMetrics(snapshot, intent), open);
    expect(JSON.stringify(rows.diagnostics?.find(row => row.playerId === "ghost"))).toContain("Ruled out of every game left in the selected range.");
  });
  it("activating a healthy player into his spot adds a start", async () => {
    const [flag] = await plan([out({ ...star, on: [TONIGHT] }), { ...guy, own: "IR" as const }], healthyReserves, { slots: { C: 1, BN: 1, IR: 1 } });
    expect(flag.activation).toMatchObject({ projectedPoints: 3, activeGames: 1 });
  });
});

describe("category leagues", () => {
  const categories = { mode: "categories" as const, adds: 1, slots: { C: 1, BN: 1 }, opponent: { roster: [], realized: { GOALS: 1 }, remaining: { GOALS: 0.5 }, asOf: "2026-10-19T17:00:00Z" } as unknown as PlanningSnapshot["opponent"] };
  it("offers a pickup for the spot he leaves", async () => {
    const found = await plan([out(star), free], search, { ...categories, goal: "agp" });
    expect(found.adds.flat()).toContain("free");
  });
  it("a category is final once everyone left is ruled out", async () => {
    const opponent = { roster: [], realized: { GOALS: 1 }, remaining: { GOALS: 0 }, asOf: "2026-10-19T17:00:00Z" } as unknown as PlanningSnapshot["opponent"];
    const state = (who: Parameters<typeof plan>[0]) => plan(who, (snapshot, intent) => categoryGuidance(snapshot, hold()(snapshot, intent))[0].reason, { ...categories, adds: 0, opponent, realized: { GOALS: 0 } });
    expect([await state([out({ ...star, on: [TONIGHT] }), { ...guy, on: [] }]), await state([{ ...star, on: [TONIGHT] }])]).toEqual(["final", expect.not.stringMatching(/final/)]);
  });
  it("the pool of goals left counts him for Thursday alone, a ruled-out free agent for nothing tonight", async () => {
    const goals = (who: Parameters<typeof plan>[0]) => plan(who, (snapshot, intent) => JSON.stringify(categoryGuidance(snapshot, evaluatePlan(snapshot, intent, "outcome", [], false))), categories);
    expect(await goals([out(star), out(ghost), free])).toBe(await goals([{ ...star, on: [THURSDAY] }, { ...ghost, on: [THURSDAY] }, free]));
  });
});

/** TJ, 2026-12-28: "The critical acceptance case is immediately before and after puck drop: the exact same confirmed scratch must
 * not make unrelated future projections disappear." FORGE has run for tonight only, so his own Thursday is unknown on both sides. */
describe("one minute before and after puck drop", () => {
  const FRIDAY = "2026-10-23", who = [out(star), { ...guy, on: [TONIGHT, FRIDAY] }, { id: "pal", goals: 0.4, on: [FRIDAY], own }, { id: "well", goals: 0.5, on: [FRIDAY] }];
  const at = (minute: string, locks: PlanningSnapshot["lockedAssignments"]) => plan(who, (snapshot, intent) => {
    const read = gameForecastPointsReader(snapshot), later = (id: string, date: string) => read(id, gameId(who, id, date)), held = evaluatePlan(snapshot, intent, "outcome", [], false), found = planRoster(snapshot, intent);
    return { tonight: held.assignments.filter(row => row.date === TONIGHT && !row.locked).map(row => row.playerId), games: held.activeGames, known: held.knownComparison,
      later: { others: ["guy", "pal", "well"].map(id => later(id, FRIDAY).expected), his: later("star", THURSDAY), lineup: starts(held).filter(row => !row.endsWith(":19")), rank: candidateHorizonPoints(snapshot).get("well"),
        adds: found.alternatives.map(row => row.steps.map(step => step.playerId)), stream: found.streaming?.chains.map(chain => [Math.round(chain.netPoints! * 1e6) / 1e6, chain.legs.map(leg => leg.playerId)]) } };
  }, { ran: [TONIGHT], at: new Date(`2026-10-19T${minute}:00Z`), locks, adds: 1, slots: { C: 3, BN: 1 } });
  it("nothing about later games changes", async () => {
    const before = await at("22:59", []), after = await at("23:01", [{ date: TONIGHT, playerId: "guy", slotId: "C#1" }, { date: TONIGHT, playerId: "star", slotId: null }]);
    expect(after.later).toEqual(before.later);
    expect(before.later).toMatchObject({ others: [3, 4, 5], his: { expected: null, ifDresses: 6 }, rank: 5 });
    expect([before.tonight, before.games, after.tonight, after.games]).toEqual([["guy"], 4, [], 3]);
    // The one known difference is tonight's own 3 points.
    expect(before.known!.knownValue - after.known!.knownValue).toBeCloseTo(3);
  });
});

/** The same results as if his team had no game on the dates he misses: what is planned, and every number. */
describe("made-up weeks", () => {
  const WEEK = [TONIGHT, "2026-10-20", "2026-10-21", THURSDAY, "2026-10-23", SAT, "2026-10-25"];
  const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  it.each(Array.from({ length: 24 }, (_, seed) => seed))("week %i: a game he misses is planned like a day without a game", async seed => {
    const next = random(seed + 1), pick = (chance: number) => WEEK.filter(() => next() < chance);
    const who = Array.from({ length: 9 }, (_, index) => { const on = pick(0.5); return { id: `p${index}`, goals: Math.round(next() * 90 + 5) / 100 + index / 10_000, on, ...(index < 5 ? { own } : {}),
      positions: [["C"], ["LW"], ["C", "LW"]][Math.floor(next() * 3)], out: on.filter(() => next() < 0.35) }; });
    const options = { adds: 2, slots: { C: 2, LW: 1, BN: 2 }, goal: seed % 2 ? "agp" as const : "outcome" as const, ...(seed % 3 ? {} : { mode: "categories" as const, opponent: { roster: [], realized: { GOALS: 1 }, remaining: { GOALS: 2 }, asOf: "2026-10-19T17:00:00Z" } as unknown as PlanningSnapshot["opponent"] }) };
    const read = (snapshot: PlanningSnapshot, intent: PlanIntent) => { const found = planRoster(snapshot, intent), held = evaluatePlan(snapshot, intent, options.goal, [], false), metrics = candidatePlanMetrics(snapshot, intent), show = (row: typeof found.selected) => [row.steps.map(step => [step.type, step.playerId, step.dropPlayerId, step.effectiveAt]), starts(row), row.activeGames, row.projectedValue];
      return { plans: [found.baseline, found.selected, ...found.alternatives].map(show), chains: (found.streaming?.chains ?? []).map(chain => chain.legs.map(leg => [leg.playerId, leg.gameDates])),
        today: todayRankings(snapshot, intent, found).today, facts: planFacts(snapshot, found.baseline, found.selected, found.selected.steps, () => null), guidance: categoryGuidance(snapshot, held, metrics.candidates),
        metrics: metrics.candidates.map(row => [row.playerId, row.plans.map(item => [item.steps.map(step => [step.type, step.playerId, step.dropPlayerId]), item.netAGP, item.netPoints])]), gaps: lineupGapReport(snapshot, intent, held, metrics.candidates),
        ledger: [...contributionLedger(snapshot, held, intent)].map(([player, row]) => [player, row.scheduledGames, row.activeGames, row.benchGames, row.projectedPoints]), horizon: [...candidateHorizonPoints(snapshot)].filter(([, points]) => points) }; };
    // Fits no spot; his games keep every date a day with NHL games in both weeks.
    who.push({ id: "filler", goals: 0.1, on: WEEK, positions: ["D"], out: [] });
    expect(who.some(row => row.out.length)).toBe(true);
    expect(await plan(who, read, options)).toEqual(await plan(who.map(row => ({ ...row, on: row.on.filter(date => !row.out.includes(date)), out: [] })), read, options));
  });
});

describe("the reason on screen", () => {
  const who = [out({ ...star, on: [TONIGHT, THURSDAY, SAT] })];
  it("names the source and the time, and warns on the later games only", async () => {
    await plan(who, snapshot => {
      const missed = gamesMissed(snapshot, snapshot.players[0]);
      expect(missed.map(row => row.game.date)).toEqual([TONIGHT]);
      expect(ruledOutText(missed[0].forecast, "America/New_York")).toMatch(/^Ruled out for this game, so he isn't counted\. Source: FORGE's roster information, forecast of Oct 19, 8:00\sAM\.$/);
      expect(missedSummary(missed)).toBe("Ruled out Oct 19");
      expect([TONIGHT, THURSDAY, SAT].map(date => availabilityWarning(missed, date))).toEqual([null, "Ruled out Oct 19. Check his status before this game.", "Ruled out Oct 19. Check his status before this game."]);
    });
  });
  it("his day by day says he is ruled out, and leaves nothing unknown", async () => {
    const row = await plan([out(star)], (snapshot, intent) => contributionLedger(snapshot, hold()(snapshot, intent), intent).get("star")!);
    expect(row.days.find(day => day.date === TONIGHT)).toMatchObject({ state: "ruled_out", source: "FORGE's roster information" });
    expect([row.scheduledGames, row.activeGames, row.benchGames, row.projectedPoints]).toEqual([1, 1, 0, 6]);
  });
});

describe("who is not ruled out", () => {
  const line = (changes: Partial<GameForecast>) => ({ ...lines([star]).forecasts[0], ...changes }) as GameForecast;
  it("a true forecast of 0 still counts as a start", async () => {
    expect((await plan([{ ...star, goals: 0, on: [TONIGHT] }], hold("agp"), { goal: "agp" })).activeGames).toBe(1);
  });
  it("an uncertain status stays unknown and keeps its game", async () => {
    const result = await plan([{ ...star, on: [TONIGHT], unsure: [TONIGHT] }], hold("agp"), { goal: "agp" });
    expect(result.activeGames).toBe(1);
    expect([null, undefined, 0.01, 1].map(value => missesGame(line({ appearanceProbability: value as number })))).toEqual([false, false, false, false]);
  });
  it("an injury nobody has confirmed for this game (assumed out) isn't enough", () => {
    const misses = (basis: RsoParticipationBasis) => missesGame(line({ appearanceProbability: 0, limitations: [DETAILED_PARTICIPATION_NOTES[basis]] }));
    expect([misses("confirmed_out"), misses("assumed_out")]).toEqual([true, false]);
  });
  it("a goalie follows the rules for goalies", async () => {
    await plan([star], snapshot => {
      const forecasts = snapshot.forecasts.map(row => ({ ...row, appearanceProbability: 0 }));
      expect(ruledOutGames({ forecasts, players: snapshot.players }).size).toBe(2);
      const again = [...forecasts];
      expect(ruledOutGames({ forecasts: again, players: snapshot.players.map(player => ({ ...player, playerClass: "goalie" as const })) }).size).toBe(0);
    });
  });
});
