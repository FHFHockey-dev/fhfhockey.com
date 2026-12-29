import { localDate, planningDay, planningDayEnd, planningDayStart, undatedGameCutoff, zonedMidnight } from "./planningDates";
import { canEligibilityOccupySlot, normalizeEligibility } from "./eligibility";
import { expandActiveSlots } from "./slots";
import { acquisitionEffectiveAt } from "./planningTimeline";
import { ruledOutGames } from "./ruledOut";
import { dropEligible, HIGH_DEMAND_OWNERSHIP_PCT, providerListsOut, reservedPlayerIds } from "./retention";
import { byProvenStarts, goalieNet, netStarts, PLANNED_START_PROBABILITY, START_TOLERANCE, startChance, startScale, startWeight, type NetStarts } from "./startCounts";
import { againstHold, comparablePointsDelta, gainIsConditional, goaliePointsOf, partialNet, ratioCategoriesWorse, totalsComplete } from "./pointsComparison";
import { INFERRED_GOALIE_MINIMUM_KEY, INFERRED_GOALIE_MINIMUM_SOURCE, INFERRED_GOALIE_NOTE_PREFIX } from "./providerRules";
import { createJointSearch, type JointDrop, type JointPlan, type JointPlayer } from "./jointStreaming";
import { keepOptions, planFacts, type KeepOption, type PlanFacts } from "./planFacts";
import { recentPointsPerGame } from "./recentForm";
import type { PlanEvaluation, PlanIntent, PlanStep, PlanningGame, PlanningPlayer, PlanningSnapshot, StreamingChain, StreamingGoalieMinimum, StreamingLeg, StreamingOption, StreamingPlan } from "./planningTypes";

/** Streaming chains (TJ, 2026-10-27): turn the period's remaining adds into the most added active games, then projected
 * fantasy points. A stream spot is a sequence of contiguous day windows; each window's streamer is dropped by the next
 * add. Windows come from team schedules and open lineup slots (small per-day matchings); players are ranked within a
 * window by admitted projected FPts over the games they would start (decisions 2 and 48: no raw recent-form blend until a
 * shrunk, same-basis form component is validated; last-10 FPts/G is shown, breaks exact ties (B04) and nothing else, and a missing projection ranks
 * after every known one, never as 0). Under "Best projected points" chains are FPts-first: the week's projected total
 * beats added games, so a one-game star wins only when he adds more for the matchup. Proposals are heuristic; every returned chain is
 * certified by the plan evaluator, which alone supplies its legality and net totals.
 * Goalie minimum (TJ, 2026-10-27): with goalie coverage set to cover, when the no-move plan falls short of the minimum, a second search
 * puts expected goalie starts (up to the shortfall) ahead of games, and certified chains that meet the minimum rank first.
 * Waiver claims (10-27): in priority-waiver leagues a waiver player can take a window that starts once he clears; the
 * step is conditional (the claim may fail) and free agents win near ties. Budget or unknown waiver policies aren't chained.
 * Open roster spots (TJ #308, 2026-12-21): while the roster has room, a spot may start with an add that drops nobody; its
 * later legs drop the player it added. It competes with every add/drop chain and with holding on the same terms. */
export type StreamingInputs = {
  snapshot: PlanningSnapshot; intent: PlanIntent;
  /** The no-move plan for the same objective the chains are evaluated with. */
  baseline: PlanEvaluation;
  dropOrder: ReadonlyMap<string, number>;
  /** `latestEquivalentActionAt` for this read: when a move due now is timed. */
  dueNow: string | null;
  evaluate: (steps: PlanStep[]) => PlanEvaluation;
  /** Admitted expected fantasy points for one player-game; null when unknown. */
  points: (playerId: string, gameId: string) => number | null;
  /** Epoch ms after which no drop candidate beyond the first few is tried. */
  deadline?: number;
  /** One spot only, for an early legal answer while the full search runs (blueprint B06). */
  firstAnswer?: boolean;
};
/** The goal a streaming alternative is the best different-drop chain for: "games" (most starts) or "points" (best points). */
export type StreamingGoal = "games" | "points";
/** A certified chain with its day-by-day facts (read back from the evaluation) and, for each widely rostered player it adds
 * and later drops, the plan that keeps him (TJ #311). Kept here because `planningTypes.ts` is in the FORGE closure. */
export type StreamingChainDetail = { facts?: PlanFacts;
  /** A projection is missing from the plan's points total or Hold's (TJ #336). */ pointsIncomplete?: true;
  /** The parts of `netGames` when goalies are part of it (TJ #342): whole skater games, and projected goalie starts. */
  starts?: NetStarts; keep?: Record<string, KeepOption>;
  /** Reserve moves a leg needs first (leg index → steps), when the plan search found the suggested plan. */
  before?: Record<number, PlanStep[]> };
export type StreamingAlternative = StreamingChain & StreamingChainDetail & { wins: StreamingGoal[] };
/** The league's goalie minimum with each number kept apart (TJ #334). `baseline` and `met` are projections: only `creditedMeets`
 * says the minimum is met, from games already credited; anything else is "projected to meet". A plan's own credited, confirmed
 * and projected numbers are on its `evaluation.goalie`. */
export type StreamingGoalieMinimumDetail = StreamingGoalieMinimum & Partial<{
  /** Every field below is set on a plan from this search. The event the league counts. Projections count expected starts, which are a floor for appearances. */
  counts: "starts" | "appearances" | "unknown";
  /** The counted event was inferred from the league type (Yahoo doesn't report it) and the manager hasn't entered it. */
  countsInferred: boolean;
  credited: number | null; confirmed: number; creditedMeets: boolean }>;
/** With the best certified chain for each initial drop the offered chains don't start with (VORP S1, best first by the
 * chain objective, at most ALTERNATIVE_DROPS), plus the best such chain by the other goal when no kept alternative starts
 * with its drop (VORP S4). `wins` names the goal(s) each is best for. Alternatives are never recommended; their totals are
 * their own certified ones. `alternativesTruncated` counts the different-drop sets not shown. */
export type StreamingPlanWithAlternatives = StreamingPlan & { goalieMinimum?: StreamingGoalieMinimumDetail; alternatives?: StreamingAlternative[]; alternativesTruncated?: number;
  /** The search didn't cover every option, so the suggestion is the best found (blueprint, step 5). */
  bestFound?: boolean;
  /** Its time ran out before the search ended by itself. */
  stopped?: boolean };
type Elig = ReturnType<typeof normalizeEligibility> & { key: string };
/** `games`: whole skater games plus goalie start chances; `points`: projected FPts (see above); `starts`: expected goalie starts the streamers add, net of the drop's. */
type Value = { games: number; points: number; known: boolean; adds: number; starts: number };
/** `points` is the projection shown; `score` is the same projection total that ranks (null when any game is unknown). */
type Candidate = StreamingOption & { player: PlanningPlayer; playDays: number[]; score: number | null; /** What the games add toward the goalie minimum. */ starts: number;
  /** What the games add in starts: one each for a skater, the start chances for a goalie (TJ #342). */ worth: number };
type Window = { start: number; end: number; ranked: Candidate[] };
type SpotPlan = { start: number; /** Null: the spot takes an open roster place. */ drop: PlanningPlayer | null; windows: Window[]; chosen: Candidate[]; value: Value };
/** A player kept out of legs that start in part of the range (date indexes). */
type RuledOut = { playerId: string; from: number; until: number };
type Context = { removedFrom: Map<string, number>; extras: Elig[][] };

const time = (value: string) => Date.parse(value);
const STREAMABLE = new Set(["free_agent", "manager_available"]);
const isWaiver = (player: PlanningPlayer) => player.availability === "waivers";
/** A leg's `dropPlayerId` when its add takes an open roster place and drops nobody; its step carries no drop at all. */
const OPEN_SPOT = "";
const RESERVES = new Set(["IR", "IR+", "NA"]);
/** Every droppable player is tried for one spot: the first GUARANTEED_DROPS (drop order) always, the rest while the
 * search's window × candidate work stays under EXTRA_WORK (a week fits every drop; a season-long range stops at the
 * guaranteed ones) and before the deadline. Two-spot pairs come from the PAIR_DROPS best single-spot drops. */
const OPTION_COUNT = 5, RANKED_COUNT = 12, GUARANTEED_DROPS = 3, PAIR_DROPS = 4, EXTRA_WORK = 2_000_000, ALTERNATIVE_DROPS = 3, JOINT_CERTIFIED = 6;
/** Paths tried per spot when the best one needs the same player twice; each reuses the spot's windows. */
const REPEAT_SEARCHES = 12;
const NOBODY: ReadonlySet<string> = new Set();
const ZERO: Value = { games: 0, points: 0, known: true, adds: 0, starts: 0 };
/** More games, then points (points first when `pointsFirst`), then fewer adds; with a goalie-start `need`, expected starts
 * up to it come first. */
const better = (a: Value, b: Value, need: number, pointsFirst: boolean) => {
  const starts = Math.min(need, a.starts) - Math.min(need, b.starts);
  if (Math.abs(starts) > 1e-9) return starts > 0;
  const points = Math.abs(a.points - b.points) > 1e-9 ? a.points > b.points : null;
  if (pointsFirst && points !== null) return points;
  return Math.abs(a.games - b.games) > START_TOLERANCE ? a.games > b.games : points ?? a.adds < b.adds;
};
const plus = (a: Value, b: Value): Value => ({ games: a.games + b.games, points: a.points + b.points, known: a.known && b.known, adds: a.adds + b.adds, starts: a.starts + b.starts });
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** A total order (Astra PR3: the old near-tie band switched rules pairwise and cycled): games first unless points-first,
 * then known projections before unknown ones, the higher exact projection, more games, free agents before waiver claims,
 * then form: fantasy points a game over his last 10 (blueprint B04), unknown last. Form only breaks a tie on all of those
 * and never changes a projection. The player id is the last resort. */
const byForm = (a: number | null, b: number | null) => a === b ? 0 : a === null ? 1 : b === null ? -1 : b - a;
const rankOptions = (pointsFirst: boolean, pointsLeague = true) => (a: Candidate, b: Candidate) => {
  const worth = Math.abs(a.worth - b.worth) > START_TOLERANCE ? b.worth - a.worth : 0;
  if (!pointsFirst && worth) return worth;
  if (a.score === null !== (b.score === null)) return a.score === null ? 1 : -1;
  if (a.score !== null && b.score !== null && a.score !== b.score) return b.score - a.score;
  // Under Best projected points more starts settles an exact tie between two known totals, never between unknown ones.
  if (worth && !(pointsFirst && pointsLeague && a.score === null)) return worth;
  if (isWaiver(a.player) !== isWaiver(b.player)) return isWaiver(a.player) ? 1 : -1;
  const form = byForm(a.recentPointsPerGame, b.recentPointsPerGame);
  if (form) return form;
  return a.player.id < b.player.id ? -1 : a.player.id > b.player.id ? 1 : 0;
};
function maxMatch(slots: string[], players: Elig[]) {
  const owner = new Array<number>(slots.length).fill(-1);
  const fits = players.map(player => slots.map(slot => canEligibilityOccupySlot(player, slot as never)));
  const augment = (index: number, seen: boolean[]): boolean => {
    for (let slot = 0; slot < slots.length; slot++) if (fits[index][slot] && !seen[slot]) {
      seen[slot] = true;
      if (owner[slot] < 0 || augment(owner[slot], seen)) { owner[slot] = index; return true; }
    }
    return false;
  };
  return players.reduce((count, _, index) => count + (augment(index, new Array(slots.length).fill(false)) ? 1 : 0), 0);
}

/** Why a streaming plan has no drop: the shared drop-safety policy (TJ, 2026-11-23) found no eligible roster player. */
export const STREAMING_NO_DROP = `No roster player is eligible to drop: each is Protected, listed Out, held in a reserve slot, rostered in at least ${HIGH_DEMAND_OWNERSHIP_PCT}% of leagues or of unknown ownership, or has no known contribution. Streaming chains need a drop candidate.`;

export function buildStreamingChains(inputs: StreamingInputs): StreamingPlanWithAlternatives {
  const { snapshot, intent, baseline, dropOrder } = inputs;
  const plan: StreamingPlanWithAlternatives = { policyVersion: "rso-stream-v1", recommended: null, chains: [], limitations: [] };
  const zone = snapshot.context.timeZone, asOf = snapshot.context.asOf, rules = snapshot.rules;
  // The minimum is reported when missing it costs something, and targeted only when the manager chose to cover it
  // (TJ, 10-27: "accept risk" never pushes goalies up). The evaluator alone says whether it is met.
  const required = rules.goalieMinimum.required ?? 0;
  const cover = intent.goalieCoverage === "cover";
  const targeted = required > 0 && rules.goalieMinimum.penalty !== "none" && cover;
  if (required > 0 && rules.goalieMinimum.penalty !== "none") {
    const { counts, credited } = rules.goalieMinimum, inference = snapshot.evidence?.[INFERRED_GOALIE_MINIMUM_KEY];
    plan.goalieMinimum = { required, baseline: baseline.goalie.projected, met: !baseline.goalie.risk, cover, counts,
      countsInferred: inference?.source === INFERRED_GOALIE_MINIMUM_SOURCE && inference.limitations.some(note => note.startsWith(INFERRED_GOALIE_NOTE_PREFIX.counts)),
      credited, confirmed: baseline.goalie.confirmed, creditedMeets: credited !== null && credited >= required };
  }
  // Starts and appearances are both reached by lining up likely starters: every start is an appearance. An unknown unit isn't targeted.
  const need = targeted && rules.goalieMinimum.counts !== "unknown" && baseline.goalie.risk && baseline.goalie.projected !== null
    ? required - baseline.goalie.projected : 0;
  // Category leagues also count planned starts (TJ #547), so an unknown chance on the roster doesn't end the search for it.
  const plannedStarts = targeted && rules.scoring.mode === "categories" && baseline.goalie.risk && rules.goalieMinimum.counts !== "unknown" && rules.goalieMinimum.credited !== null;
  if (rules.lineupMode !== "daily") { plan.limitations.push("Streaming chains need a daily lineup league."); return plan; }
  if (rules.acquisitionTiming === "unknown" || rules.acquisitionCost === null || rules.acquisitionCost <= 0) {
    plan.limitations.push("Streaming chains need acquisition timing and cost. Review Acquisitions."); return plan;
  }
  const today = planningDay(asOf), undatedCutoff = undatedGameCutoff(asOf, zone);
  const dates: string[] = [];
  for (let date = snapshot.context.startDate > today ? snapshot.context.startDate : today; date <= snapshot.context.endDate; date = addDays(date, 1)) dates.push(date);
  const n = dates.length;
  // When a leg effective on dates[i] is claimed: the search's add timing. A move due now is timed by `dueNow`, and must
  // still fall on its action date (same-day) or before the day it takes effect (next-day).
  const nextDay = rules.acquisitionTiming === "next_day";
  const timing = dates.map(date => {
    let at = planningDayStart(nextDay ? addDays(date, -1) : date);
    if (time(at) < time(asOf)) at = inputs.dueNow ?? asOf;
    const claimedOn = planningDay(at);
    if (nextDay ? claimedOn >= date : claimedOn !== date) return null;
    const effectiveAt = acquisitionEffectiveAt(snapshot, { availability: "free_agent" } as PlanningPlayer, at);
    return effectiveAt ? { at, effectiveAt, actionDate: claimedOn } : null;
  });
  const first = timing.find(Boolean);
  const period = first ? rules.periods.find(item => time(item.start) <= time(first.at) && time(first.at) < time(item.end)) : undefined;
  if (!first || !period) { plan.limitations.push("No remaining day in this range can take a streaming add."); return plan; }
  if (period.remaining === null || period.source === "unknown") { plan.limitations.push("Streaming chains need the period's remaining adds."); return plan; }
  // One acquisition period per chain; a later period's allowance is not spent here.
  let periodEnds = false;
  timing.forEach((item, index) => {
    if (item && !(time(period.start) <= time(item.at) && time(item.at) < time(period.end))) { timing[index] = null; periodEnds = true; }
  });
  if (periodEnds) plan.limitations.push("Streaming chains stop at the end of the current acquisition period.");
  // A chain adds at most once per spot (two at most) per day, so a larger allowance (a no-limit league) never binds.
  const budget = Math.min(Math.floor(period.remaining / rules.acquisitionCost), 2 * n);
  if (budget < 1) { plan.limitations.push("No adds remain this period; hold the roster."); return plan; }

  const claimable = (game: PlanningGame, effectiveAt: string) => game.startsAt ? time(effectiveAt) <= time(game.startsAt) : time(effectiveAt) < time(zonedMidnight(game.date, zone));
  const open = (game: PlanningGame) => game.status === "scheduled" && (game.startsAt ? time(game.startsAt) >= time(asOf) : game.date > undatedCutoff);
  const gameOn = new Map<string, PlanningGame>();
  for (const game of snapshot.games) if (open(game)) gameOn.set(`${game.teamAbbreviation}:${game.date}`, game);
  /** His own game that day: his team's, unless he is ruled out of it. */
  const ruledOut = ruledOutGames(snapshot);
  const gameFor = (player: PlanningPlayer, date: string) => { const game = gameOn.get(`${player.teamAbbreviation}:${date}`); return game && !ruledOut.has(`${player.id}:${game.id}`) ? game : undefined; };
  const elig = (player: PlanningPlayer): Elig => { const value = normalizeEligibility(player.eligiblePositions); return { ...value, key: value.positions.join(",") }; };
  const players = new Map(snapshot.players.map(player => [player.id, player]));
  const owned = new Set(snapshot.roster.map(entry => entry.playerId));
  // Per day: slots held by locked or started rows, and the roster players who compete for the rest.
  const activeSlots = expandActiveSlots(rules.rosterSlots).activeSlots;
  const days = dates.map(date => {
    const locks = snapshot.lockedAssignments.filter(lock => lock.date === date);
    const fixed = baseline.assignments.filter(row => row.date === date && row.locked);
    const taken = new Set([...fixed.map(row => row.slotId), ...locks.flatMap(lock => lock.slotId ? [lock.slotId] : [])]);
    const held = new Set([...fixed.map(row => row.playerId), ...locks.map(lock => lock.playerId)]);
    const flexible = snapshot.roster.flatMap(entry => {
      const player = players.get(entry.playerId);
      return player && !RESERVES.has(entry.position) && !held.has(player.id) && !providerListsOut(player)
        && gameFor(player, date) ? [player] : [];
    });
    return { fixed: taken.size, slots: activeSlots.filter(slot => !taken.has(slot.id)).map(slot => slot.type as string), flexible };
  });
  const memo = new Map<string, number>();
  const capacity = (day: number, context: Context, extra?: Elig, absent: ReadonlySet<string> = NOBODY) => {
    const removed = [...context.removedFrom].filter(([, from]) => from <= day).map(([id]) => id).concat([...absent]).sort();
    const extras = [...context.extras[day], ...(extra ? [extra] : [])];
    const key = `${day}|${removed.join(",")}|${extras.map(item => item.key).sort().join(";")}`;
    if (!memo.has(key)) memo.set(key, days[day].fixed + maxMatch(days[day].slots,
      [...days[day].flexible.filter(player => !removed.includes(player.id)).map(elig), ...extras]));
    return memo.get(key)!;
  };
  const priorityWaivers = rules.waivers?.mode === "priority";
  const pool = snapshot.players.filter(player => !owned.has(player.id)
    && (STREAMABLE.has(player.availability) || priorityWaivers && isWaiver(player) && Number.isFinite(time(player.waiverClearsAt ?? "")))
    // Out per the provider: the evaluator never lines him up, so he must not take a proposal slot (TJ, 2026-11-16).
    && !providerListsOut(player)
    && !intent.excludedPlayerIds.includes(player.id) && !!player.teamAbbreviation && elig(player).valid
    && elig(player).playerClass === player.playerClass && dates.some(date => gameFor(player, date)));
  if (!pool.length) { plan.limitations.push("No available player has a remaining game to stream."); return plan; }
  const reserved = reservedPlayerIds(snapshot.roster);
  const drops = snapshot.roster.flatMap(entry => players.get(entry.playerId) ?? [])
    .filter(player => dropOrder.has(player.id) && dropEligible(player, intent, reserved))
    .sort((a, b) => dropOrder.get(a.id)! - dropOrder.get(b.id)!);
  // Open roster places, by the evaluator's own capacity rule (reserve slots hold no active or bench place).
  const { activeSlots: capacitySlots, benchCapacity } = expandActiveSlots(rules.rosterSlots);
  const openSpots = Math.max(0, capacitySlots.length + benchCapacity - snapshot.roster.filter(entry => !RESERVES.has(entry.position)).length);
  if (!drops.length && !openSpots) { plan.limitations.push(STREAMING_NO_DROP); return plan; }
  const forms = new Map<string, number | null>();
  const recent = (player: PlanningPlayer) => {
    if (!forms.has(player.id)) forms.set(player.id, recentPointsPerGame(player, rules.scoring));
    return forms.get(player.id)!;
  };
  /** Ranking value of one player-game: the admitted projection alone (decisions 2, 48); null when unknown. */
  const blended = (player: PlanningPlayer, gameId: string) => inputs.points(player.id, gameId);
  const pointsFirst = baseline.objective === "outcome";
  const ranks = { games: rankOptions(false), points: rankOptions(true, rules.scoring.mode === "points") };
  if (targeted && baseline.goalie.risk && !need && !plannedStarts) plan.limitations.push("Goalie start progress is unknown, so streaming chains can't target the goalie minimum.");
  const forecasts = new Map(snapshot.forecasts.filter(row => !row.expiresAt || time(row.expiresAt) > time(asOf)).map(row => [`${row.playerId}:${row.gameId}`, row]));
  /** Expected start for a goalie's game (proposals only; the evaluator certifies). */
  const chanceOf = (player: PlanningPlayer, gameId: string) => player.playerClass === "goalie" ? startChance(forecasts.get(`${player.id}:${gameId}`)) ?? 0 : 0;

  /** The minimum is also reached by enough planned starts, each likelier than not, whatever their chances add up to. */
  const likelyStart = (chance: number) => Number(chance > PLANNED_START_PROBABILITY);

  // The evaluator's own drop rules, so no path is proposed that must fail: who may be dropped once added, and until when
  // a provider lock holds a rostered player.
  const droppable = (player: PlanningPlayer) => player.canDrop === true && !intent.protectedPlayerIds.includes(player.id);
  const lockedUntil = (player: PlanningPlayer) => Math.max(-Infinity, ...snapshot.lockedAssignments.filter(lock => lock.playerId === player.id)
    .map(lock => time(planningDayEnd(lock.date))));
  const deadline = inputs.deadline ?? Infinity;
  let work = 0;
  /** Per player: games he would start on each day, their projected points and the first-day claim for each window start. */
  const streamRows = (used: ReadonlySet<string>, gainsOf: (player: PlanningPlayer) => number[], likely = false) => pool.filter(player => !used.has(player.id)).map(player => {
    const gains = gainsOf(player);
    const games = dates.map(date => gameFor(player, date));
    const starts = games.map((game, day) => !!game && gains[day] > 0 && !(likely && player.playerClass === "goalie" && !likelyStart(chanceOf(player, game.id))));
    const points = games.map((game, day) => starts[day] ? inputs.points(player.id, game!.id) : 0);
    const scores = games.map((game, day) => starts[day] ? blended(player, game!.id) : 0);
    const chances = games.map((game, day) => starts[day] ? chanceOf(player, game!.id) : 0);
    const counted = likely ? chances.map(likelyStart) : chances;
    const firstDay = timing.map((item, day) => !!item && starts[day] && claimable(games[day]!, item.effectiveAt));
    // A waiver player only takes a window effective once he has cleared.
    const clears = isWaiver(player) ? time(player.waiverClearsAt!) : -Infinity;
    return { player, starts, points, scores, chances, counted, firstDay, clears, form: recent(player) };
  });
  type StreamRow = ReturnType<typeof streamRows>[number];
  const optionOn = (row: StreamRow, playDays: number[]): Candidate => {
    const sum = (values: Array<number | null>) => values.every(value => value !== null && Number.isFinite(value))
      ? values.reduce<number>((total, value) => total + value!, 0) : null;
    const chances = playDays.reduce((total, day) => total + row.chances[day], 0);
    return { player: row.player, playerId: row.player.id, games: playDays.length, gameDates: playDays.map(day => dates[day]), playDays,
      points: sum(playDays.map(day => row.points[day])), score: sum(playDays.map(day => row.scores[day])),
      starts: playDays.reduce((total, day) => total + row.counted[day], 0), worth: row.player.playerClass === "goalie" ? chances : playDays.length,
      recentPointsPerGame: row.form, recentGames: row.form === null ? null : row.player.recentTotals?.games ?? null,
      ...(isWaiver(row.player) ? { waiverClearsOn: localDate(row.player.waiverClearsAt!, zone) } : {}) };
  };
  /** Everyone with a game to start in a window that begins on dates[start], unranked. */
  const rankRows = (rows: StreamRow[], start: number, end: number) => rows.flatMap(row => {
    if (row.clears > time(timing[start]!.effectiveAt)) return [];
    const playDays = [...(row.firstDay[start] ? [start] : [])];
    for (let day = start + 1; day < end; day++) if (row.starts[day]) playDays.push(day);
    return playDays.length ? [optionOn(row, playDays)] : [];
  });
  /** Best chain for one spot that starts by dropping `drop` (nobody when null: an open roster place), on top of
   * `context` (another spot's streamers). With a goalie `goal`, each window also offers its best goalie by expected starts, and starts up to `goal` outrank games.
   * With `likely`, starts are planned starts instead of expected ones. */
  const runSpot = (context: Context, drop: PlanningPlayer | null, adds: number, used: ReadonlySet<string>, goal = 0, byPoints = pointsFirst, likely = false): SpotPlan | null => {
    const rank = byPoints ? ranks.points : ranks.games;
    const without: Context = drop ? { removedFrom: new Map([...context.removedFrom, [drop.id, 0]]), extras: context.extras } : context;
    const gain = new Map<string, number[]>();
    // Aiming for planned starts, an own goalie who likely sits gives his place that day to one who likely starts.
    const sitting = dates.map(date => likely ? new Set(snapshot.roster.flatMap(({ playerId }) => { const player = players.get(playerId), game = gameOn.get(`${player?.teamAbbreviation}:${date}`);
      return player?.playerClass === "goalie" && game && !likelyStart(chanceOf(player, game.id)) ? [playerId] : []; })) : NOBODY);
    const gainFor = (value: Elig) => {
      if (!gain.has(value.key)) gain.set(value.key, dates.map((_, day) => capacity(day, without, value, sitting[day]) - capacity(day, without, undefined, sitting[day])));
      return gain.get(value.key)!;
    };
    const lossSlots = dates.map((_, day) => capacity(day, context) - capacity(day, without));
    const lossRows = dates.map((date, day) => drop && lossSlots[day] > 0 ? baseline.assignments.find(item => item.playerId === drop.id && item.date === date) : undefined);
    const lossPoints = lossRows.map(row => row ? blended(drop!, row.gameId) : 0);
    const lossStarts = lossRows.map(row => row ? chanceOf(drop!, row.gameId) : 0);
    const lossGames = drop?.playerClass === "goalie" ? lossStarts : lossSlots, lossCounted = likely ? lossStarts.map(likelyStart) : lossStarts;
    const rows = streamRows(used, player => gainFor(elig(player)), likely);
    work += rows.length * n * (n + 1) / 2;
    const windows: Window[][] = dates.map(() => []), goalieWindows: Window[][] = dates.map(() => []);
    for (let start = 0; start < n; start++) if (timing[start]) for (let end = start + 1; end <= n; end++) {
      const ranked = rankRows(rows, start, end).sort(rank);
      windows[start][end] = { start, end, ranked: ranked.slice(0, RANKED_COUNT) };
      if (goal > 0) goalieWindows[start][end] = { start, end, ranked: ranked.filter(option => option.starts > 0)
        .sort((a, b) => Math.min(goal, b.starts) - Math.min(goal, a.starts) || rank(a, b)).slice(0, RANKED_COUNT) };
    }
    // Tables a leg can come from: the games ranking and, with a goalie goal, the expected-starts ranking.
    const tables = goal > 0 ? [windows, goalieWindows] : [windows];
    const valueOf = (option: Candidate): Value => ({ games: option.worth, points: option.score ?? 0, known: option.score !== null, adds: 1, starts: option.starts });
    /** A window's best option: only a player who may be dropped again unless he is held to the end, and never one a
     * retry has ruled out of legs starting in that part of the range. */
    const optionFor = (window: Window | undefined, ruledOut: RuledOut[]) => window?.ranked.find(option => (window.end === n || droppable(option.player))
      && !ruledOut.some(rule => rule.playerId === option.playerId && rule.from <= window.start && window.start < rule.until));
    type Path = { start: number; value: Value; legs: Window[]; kinds: number[] };
    const positive = (value: Value) => value.games > START_TOLERANCE || goal > 0 && value.starts > 1e-9 || byPoints && value.known && value.points > 1e-9;
    /** The best path of legs, each valued by its window's best option on its own. */
    const solve = (ruledOut: RuledOut[]): Path | null => {
      // best[start][used]: the most from a leg effective on dates[start] onward, `used` adds already spent.
      const best: Array<Array<{ value: Value; end: number; table: number } | null>> = Array.from({ length: n + 1 }, () => new Array(adds).fill(null));
      for (let start = n - 1; start >= 0; start--) if (timing[start]) for (let end = start + 1; end <= n; end++) for (const [table, windowsFor] of tables.entries()) {
        const option = optionFor(windowsFor[start][end], ruledOut);
        if (!option) continue;
        for (let spent = 0; spent < adds; spent++) {
          // The last streamer is held to the end; any other is dropped by the next leg, effective the day his window ends.
          const rest = end === n ? ZERO : spent + 1 < adds && timing[end] ? best[end][spent + 1]?.value ?? null : null;
          if (!rest) continue;
          const total = plus(valueOf(option), rest);
          if (!best[start][spent] || better(total, best[start][spent]!.value, goal, byPoints)) best[start][spent] = { value: total, end, table };
        }
      }
      let chosen: { start: number; value: Value } | null = null;
      for (let start = 0; start < n; start++) {
        const entry = best[start][0];
        if (!entry || drop && time(timing[start]!.effectiveAt) < lockedUntil(drop)) continue;
        const lost = lossGames.slice(start).reduce((sum, value) => sum + value, 0);
        const lostPoints = lossPoints.slice(start);
        const value: Value = { games: entry.value.games - lost, adds: entry.value.adds, known: entry.value.known && lostPoints.every(item => item !== null),
          points: entry.value.points - lostPoints.reduce<number>((sum, item) => sum + (item ?? 0), 0),
          starts: entry.value.starts - lossCounted.slice(start).reduce((sum, item) => sum + item, 0) };
        if (!chosen || better(value, chosen.value, goal, byPoints)) chosen = { start, value };
      }
      if (!chosen || !positive(chosen.value)) return null;
      const legs: Window[] = [], kinds: number[] = [];
      for (let start = chosen.start, spent = 0; start < n; spent++) {
        const entry = best[start][spent]!;
        legs.push(tables[entry.table][start][entry.end]);
        kinds.push(entry.table);
        start = entry.end;
      }
      return { ...chosen, legs, kinds };
    };
    // A path may want one player for two legs, which is never legal. Any legal plan leaves him out before the second of
    // those legs or from it on, so both halves are searched (fewer adds included) and the best plan with no repeat wins.
    // A path's own value caps every plan under it, so a half that can't beat the best plan found is skipped.
    let found: (Path & { picks: Candidate[] }) | null = null;
    const open: RuledOut[][] = [[]];
    for (let solved = 0; open.length && solved < REPEAT_SEARCHES && (!solved || Date.now() < deadline); solved++) {
      const ruledOut = open.shift()!, path = solve(ruledOut);
      if (!path || found && !better(path.value, found.value, goal, byPoints)) continue;
      const wanted = path.legs.map(window => optionFor(window, ruledOut)!), taken = new Set<string>();
      const again = wanted.findIndex((option, index) => wanted.findIndex(other => other.playerId === option.playerId) < index);
      // Next-ranked stand-ins keep the path usable; it is then valued by who actually plays.
      const picks = again < 0 ? wanted : path.legs.map(window => {
        const pick = window.ranked.find(option => !taken.has(option.playerId) && (window.end === n || droppable(option.player)));
        if (pick) taken.add(pick.playerId);
        return pick;
      });
      if (picks.every((pick): pick is Candidate => !!pick)) {
        const change = (key: "games" | "points" | "starts") => picks.reduce((sum, pick, index) => sum + valueOf(pick)[key] - valueOf(wanted[index])[key], 0);
        const value = again < 0 ? path.value : { ...path.value, games: path.value.games + change("games"), points: path.value.points + change("points"),
          starts: path.value.starts + change("starts"), known: path.value.known && picks.every(pick => pick.score !== null) };
        if (positive(value) && (!found || better(value, found.value, goal, byPoints))) found = { ...path, value, picks };
      }
      if (again >= 0) {
        const playerId = wanted[again].playerId, split = path.legs[again].start;
        open.push([...ruledOut, { playerId, from: 0, until: split }], [...ruledOut, { playerId, from: split, until: n }]);
      }
    }
    if (!found) return null;
    const { legs, kinds, picks } = found;
    // Claim each streamer for his first game, not earlier: the player he replaces stays on the roster until then.
    for (const [index, pick] of picks.entries()) {
      const first = Math.min(...pick.playDays), window = legs[index];
      if (first <= window.start || !timing[first] || !tables[kinds[index]][first][window.end]) continue;
      legs[index] = tables[kinds[index]][first][window.end];
      if (index) legs[index - 1] = tables[kinds[index - 1]][legs[index - 1].start][first];
    }
    return { start: legs[0].start, drop, windows: legs, chosen: picks, value: found.value };
  };
  const contextWith = (base: Context, spot: SpotPlan): Context => ({
    removedFrom: spot.drop ? new Map([...base.removedFrom, [spot.drop.id, spot.start]]) : base.removedFrom,
    extras: base.extras.map((items, day) => {
      const index = spot.windows.findIndex(window => window.start <= day && day < window.end);
      return index >= 0 && spot.chosen[index].playDays.includes(day) ? [...items, elig(spot.chosen[index].player)] : items;
    }),
  });
  const empty: Context = { removedFrom: new Map(), extras: dates.map(() => []) };

  const toLegs = (spots: SpotPlan[]): StreamingLeg[] => spots.flatMap((spot, index) => spot.windows.map((window, leg) => {
    const pick = spot.chosen[leg], item = timing[window.start]!;
    const prior = leg ? spot.chosen[leg - 1].playerId : spot.drop?.id ?? OPEN_SPOT;
    const step: PlanStep = { id: `stream:${index}:${leg}:${pick.playerId}`, type: "add", playerId: pick.playerId, ...(prior ? { dropPlayerId: prior } : {}),
      at: item.at, effectiveAt: acquisitionEffectiveAt(snapshot, pick.player, item.at)!,
      conditional: time(item.at) > time(asOf) || isWaiver(pick.player), dependsOn: leg ? [`stream:${index}:${leg - 1}:${spot.chosen[leg - 1].playerId}`] : [] };
    const others = spots.flatMap(other => other === spot ? spot.chosen.filter((_, position) => position !== leg) : other.chosen).map(option => option.playerId);
    const options = window.ranked.filter(option => !others.includes(option.playerId)).slice(0, OPTION_COUNT)
      .map(({ playerId, games, gameDates, points, recentPointsPerGame, recentGames, waiverClearsOn }) =>
        ({ playerId, games, gameDates, points, recentPointsPerGame, recentGames, ...(waiverClearsOn ? { waiverClearsOn } : {}) }));
    return { spot: index, step, actionDate: item.actionDate, startDate: dates[window.start], endDate: dates[window.end - 1],
      playerId: pick.playerId, dropPlayerId: prior, games: pick.games, gameDates: pick.gameDates, points: pick.points, options };
  }));
  const openGames = new Set([...gameOn.values()].map(game => game.id));
  /** Projected FPts over a lineup's remaining assignments (the ranking total); null when any is unknown. */
  const scoreOf = (evaluation: PlanEvaluation) => {
    let total = 0;
    for (const row of evaluation.assignments) if (openGames.has(row.gameId) && row.date >= dates[0] && !(row.slotId.startsWith("G#") && goaliePointsOf(evaluation)?.state === "lost")) {
      const player = players.get(row.playerId), value = player ? blended(player, row.gameId) : null;
      if (value === null) return null;
      total += value;
    }
    return total;
  };
  const baselineScore = scoreOf(baseline);
  const certify = (spots: SpotPlan[]): StreamingChain | null => {
    const legs = toLegs(spots), steps = legs.map(leg => leg.step);
    const evaluation = inputs.evaluate(steps);
    if (!evaluation.legal || !evaluation.budgetVerified) {
      plan.limitations.push(`A proposed ${spots.length === 1 ? "one" : "two"}-spot chain failed rule checks: ${evaluation.limitations[0] ?? "unknown reason"}`);
      return null;
    }
    // Leg games and points come from the certified lineup, not the proposal.
    for (const leg of legs) {
      const rows = evaluation.assignments.filter(row => row.playerId === leg.playerId && row.date >= leg.startDate && row.date <= leg.endDate);
      const values = rows.map(row => inputs.points(leg.playerId, row.gameId));
      Object.assign(leg, { games: rows.length, gameDates: rows.map(row => row.date).sort(),
        points: values.every(value => value !== null) ? values.reduce<number>((sum, value) => sum + value!, 0) : null });
      const own = leg.options.find(option => option.playerId === leg.playerId);
      if (own) Object.assign(own, { games: leg.games, gameDates: leg.gameDates, points: leg.points });
    }
    // Difference-based (TJ, 2026-11-12): an unknown player's unchanged games cancel; differing unknowns stay unknown.
    const netPoints = comparablePointsDelta(evaluation, baseline);
    const score = scoreOf(evaluation);
    const worse = rules.scoring.mode === "categories" ? ratioCategoriesWorse(snapshot, evaluation, baseline) : [];
    const labelled = worse.length ? { ...evaluation, limitations: [...evaluation.limitations,
      `Tradeoff: more starts with a worse or unknown ${worse.join(", ")} than holding; ${targeted && !evaluation.goalie.risk ? "ranked by the goalie minimum first" : "shown as a choice, not ranked above chains that keep every ratio"}.`] } : evaluation;
    const net = netStarts(evaluation, baseline);
    const detail: StreamingChainDetail = { facts: planFacts(snapshot, baseline, evaluation, steps, inputs.points), ...(totalsComplete(evaluation, baseline) ? {} : { pointsIncomplete: true as const }) };
    return { ...detail, spots: spots.length as 1 | 2, legs, steps, evaluation: labelled, netGames: net.value, ...(goalieNet(net) ? { starts: net } : {}), netPoints,
      netScore: score !== null && baselineScore !== null ? score - baselineScore : null, addsUsed: steps.length, addsAvailable: budget };
  };
  /** The evaluator's certified net when known, else the projection over remaining assignments. */
  const pointsOf = (chain: StreamingChain) => chain.netPoints ?? chain.netScore ?? null;
  /** Spots that drop nobody (always 0 on a full roster): an exact tie goes to the chain that keeps more of the roster. */
  const openAdds = (chain: StreamingChain) => chain.legs.filter(leg => leg.dropPlayerId === OPEN_SPOT).length;
  // "Most starts": games, then points. "Best projected points": the week's points, then games.
  /** Every game in the plan's points total, and in Hold's, has a projection. */
  const supported = (chain: StreamingChain) => chain.netPoints !== null && totalsComplete(chain.evaluation, baseline);
  const startsOf = (chain: StreamingChain) => (chain as StreamingChainDetail).starts ?? chain.netGames;
  const objectiveOrder = (byPoints: boolean) => (a: StreamingChain, b: StreamingChain) => {
    const left = pointsOf(a), right = pointsOf(b);
    const points = left !== null && right !== null && Math.abs(left - right) > 1e-9 ? left > right : null;
    if (byPoints && points !== null) return points;
    // More starts has the last word on an exact points tie, but only between totals with nothing missing (TJ #336).
    if (byPoints && rules.scoring.mode === "points" && !(supported(a) && supported(b))) return a.addsUsed !== b.addsUsed ? a.addsUsed < b.addsUsed : openAdds(a) > openAdds(b);
    const starts = byProvenStarts(startsOf(a), startsOf(b));
    return starts ? starts < 0 : points ?? (a.addsUsed !== b.addsUsed ? a.addsUsed < b.addsUsed : openAdds(a) > openAdds(b));
  };
  const objectiveBetter = objectiveOrder(pointsFirst);
  const meets = (chain: StreamingChain) => !chain.evaluation.goalie.risk;
  // A chain that keeps (or reaches) the goalie minimum beats one that misses it, whatever its AGP or points.
  const chainOrder = (order: typeof objectiveBetter) => (a: StreamingChain, b: StreamingChain) => targeted && meets(a) !== meets(b) ? meets(a) : order(a, b);
  // Decision 51 (category leagues): a chain whose ratio categories are worse than holding is a tradeoff; it never ranks
  // above a chain that keeps every ratio, whatever its extra starts.
  const categoryLeague = rules.scoring.mode === "categories";
  const ratioTradeoff = (chain: StreamingChain) => categoryLeague && ratioCategoriesWorse(snapshot, chain.evaluation, baseline).length > 0;
  // The goalie minimum the manager covers comes before that too (TJ #547).
  const chainBetter = chainOrder((a, b) => ratioTradeoff(a) !== ratioTradeoff(b) ? !ratioTradeoff(a) : objectiveBetter(a, b));
  // Dec 19 audit R1: a chain is offered for a goal only when it beats holding (the optimized no-move lineup, same week,
  // rules and objective). Most starts: more active games. Best projected points: a known net points gain, or equal points
  // (within 1e-9) with more active games; an unknown net never supports a points chain (decision 49). A full tie goes to
  // holding. Meeting a goalie minimum the roster misses stays the explicit exception.
  // While a goalie's start chance is unknown, starts are a gain only when every possible chance says so (TJ #434).
  const winsGoal = (chain: StreamingChain) => (need > 0 || plannedStarts) && meets(chain) || againstHold(pointsFirst ? "points" : "games", startsOf(chain), chain.netPoints, supported(chain)) === "better";
  /** Not a proven gain in starts, but it could be one: kept for the manager, never pruned or suggested for it. */
  const couldGain = (chain: StreamingChain) => ((chain as StreamingChainDetail).starts?.range?.[1] ?? chain.netGames) > START_TOLERANCE;
  const seen = new Set<string>();
  const certifyAll = (proposals: SpotPlan[][]) => {
    return proposals.flatMap(spots => {
      const key = spots.map(spot => `${spot.drop?.id ?? OPEN_SPOT}:${spot.windows.map(window => window.start)}:${spot.chosen.map(option => option.playerId)}`).join("/");
      if (seen.has(key)) return [];
      seen.add(key);
      let chain = certify(spots);
      // One path failing a rule check is not "no plan": the same spot is tried again with fewer adds, unless the roster
      // itself fails, which no plan can fix.
      for (let adds = spots[0].windows.length - 1; !chain && baseline.legal && spots.length === 1 && adds > 0 && Date.now() < deadline; adds--) {
        const shorter = goals.flatMap(goal => runSpot(empty, spots[0].drop, adds, new Set(), goal) ?? [])[0];
        if (shorter) chain = certify([shorter]);
      }
      return chain && (couldGain(chain) || (need > 0 || plannedStarts) && meets(chain) || pointsFirst && (pointsOf(chain) ?? 0) > 1e-9) ? [chain] : [];
    });
  };
  const top = (chains: StreamingChain[], order: typeof objectiveBetter) => chains.reduce<StreamingChain | null>((result, chain) => !result || order(chain, result) ? chain : result, null);
  const goals = need > 0 ? [0, need] : [0];
  const extraAllowed = () => work <= EXTRA_WORK && Date.now() < deadline;
  let skipped = 0;
  const singles: Array<{ drop: PlanningPlayer | null; spots: SpotPlan[] }> = [];
  if (openSpots) {
    // One extra spot search, outside the drop order and its work count, so the drops tried stay the same.
    singles.push({ drop: null, spots: goals.flatMap(goal => runSpot(empty, null, budget, new Set(), goal) ?? []) });
    work = 0;
  }
  for (const [index, drop] of drops.entries()) {
    if (index >= GUARANTEED_DROPS && !extraAllowed()) { skipped = drops.length - index; break; }
    singles.push({ drop, spots: goals.flatMap(goal => runSpot(empty, drop, budget, new Set(), goal) ?? []) });
  }
  const ones = certifyAll(singles.flatMap(single => single.spots.map(spot => [spot])));
  // Pair the drops whose own best spot does most (drop order breaks ties; a drop with no spot goes last).
  const spotValue = (spots: SpotPlan[]) => spots.reduce<Value | null>((result, spot) => !result || better(spot.value, result, need, pointsFirst) ? spot.value : result, null);
  const pairDrops = singles.map((single, order) => ({ drop: single.drop, order, value: spotValue(single.spots) }))
    .sort((a, b) => a.value && b.value ? (better(a.value, b.value, need, pointsFirst) ? -1 : better(b.value, a.value, need, pointsFirst) ? 1 : a.order - b.order)
      : a.value ? -1 : b.value ? 1 : a.order - b.order)
    .slice(0, PAIR_DROPS).map(item => item.drop);
  const bestSplit = (orders: Array<[PlanningPlayer | null, PlanningPlayer | null]>, goal: number, byPoints = pointsFirst, likely = false): SpotPlan[] | null => {
    let bestPair: { spots: SpotPlan[]; value: Value } | null = null;
    for (const [a, b] of orders) for (let split = 1; split < budget; split++) {
      const spotA = runSpot(empty, a, split, new Set(), goal, byPoints, likely);
      if (!spotA) continue;
      const spotB = runSpot(contextWith(empty, spotA), b, budget - split, new Set(spotA.chosen.map(option => option.playerId)), Math.max(0, goal - spotA.value.starts), byPoints, likely);
      if (!spotB) continue;
      const value = plus(spotA.value, spotB.value);
      if (!bestPair || better(value, bestPair.value, goal, byPoints)) bestPair = { spots: [spotA, spotB], value };
    }
    return bestPair?.spots ?? null;
  };
  const rankTypes = [...new Set(activeSlots.map(slot => slot.type as string))];
  const typeBits = (player: PlanningPlayer) => rankTypes.reduce((bits, type, index) => canEligibilityOccupySlot(elig(player), type as never) ? bits | (1 << index) : bits, 0);
  const jointPlans = (): { ones: JointPlan[]; twos: JointPlan[]; complete: boolean } => {
    // Under Most starts any start outranks any points, and a goalie's game is worth his start chance (TJ #342). Best projected points counts points alone (TJ #336): a start adds
    // nothing by itself, and a player projected below zero sits.
    // Chances can differ by millionths, so with goalies the points weigh 1/128 here: they still break a tie, and no more (Astra D08).
    const goalies = rankTypes.includes("G") && [...pool, ...days.flatMap(day => day.flexible)].some(player => player.playerClass === "goalie"), scale = startScale(goalies);
    const weight = (player: PlanningPlayer, gameId: string, points: number | null) => pointsFirst ? points ?? 0
      : startWeight(player.playerClass === "goalie" ? chanceOf(player, gameId) : 1, goalies && points !== null ? points / 128 : points, scale);
    // Between equal plans the search keeps the player listed first: free agents, then better form (blueprint B04), then id.
    const ordered = [...pool].sort((a, b) => Number(isWaiver(a)) - Number(isWaiver(b)) || byForm(recent(a), recent(b)) || (a.id < b.id ? -1 : 1));
    const players = ordered.flatMap((player): JointPlayer[] => {
      const games = dates.map(date => gameFor(player, date)), clears = isWaiver(player) ? time(player.waiverClearsAt!) : -Infinity;
      const points = games.map(game => game ? blended(player, game.id) : null);
      // An unknown projection can't support a points plan (decision 49).
      if (pointsFirst && games.some((game, day) => game && points[day] === null)) return [];
      const held = games.map((game, day) => game ? weight(player, game.id, points[day]) : 0);
      return [{ id: player.id, types: typeBits(player), held, droppable: droppable(player),
        added: held.map((value, day) => games[day] && timing[day] && claimable(games[day]!, timing[day]!.effectiveAt) ? value : 0),
        canEnter: timing.map(item => !!item && clears <= time(item.effectiveAt)) }];
    });
    const search = createJointSearch({ pool: players, budget, expired: () => Date.now() >= deadline,
      days: days.map((day, index) => ({ slots: day.slots.map(slot => rankTypes.indexOf(slot)),
        roster: day.flexible.map(player => { const game = gameFor(player, dates[index])!; return { id: player.id, types: typeBits(player), weight: weight(player, game.id, blended(player, game.id)) }; }) })) });
    const firsts: JointDrop[] = [...Array.from({ length: Math.min(2, openSpots) }, () => ({ id: null, from: 0 })), ...drops.map(player => {
      const until = lockedUntil(player), from = timing.findIndex(item => !!item && time(item.effectiveAt) >= until);
      return { id: player.id, from: from < 0 ? Infinity : from };
    })];
    const alone = firsts.map(first => ({ first, plan: search.plan([first]) }));
    const worth = (plan: JointPlan | null) => plan?.value ?? 0, byValue = (a: JointPlan, b: JointPlan) => b.value - a.value;
    // Most promising pairs first, so a search that runs out of time or work has tried those.
    const together = alone.flatMap((a, index) => alone.slice(index + 1).map(b => ({ drops: [a.first, b.first], hint: worth(a.plan) + worth(b.plan) })))
      .sort((a, b) => b.hint - a.hint).flatMap(({ drops }) => search.plan(drops) ?? []);
    if (!search.isComplete()) plan.bestFound = true;
    return { complete: search.isComplete(), ones: alone.flatMap(item => item.plan ?? []).sort(byValue).slice(0, JOINT_CERTIFIED),
      twos: together.filter(item => item.spots.every(legs => legs.length)).sort(byValue).slice(0, JOINT_CERTIFIED) };
  };
  /** A joint plan as spots, with each leg's ranked options beside the other spot's plan. */
  const toSpots = (joint: JointPlan): SpotPlan[] => {
    const rank = pointsFirst ? ranks.points : ranks.games, everyGame = streamRows(new Set(), () => dates.map(() => 1));
    const rowOf = new Map(everyGame.map(row => [row.player.id, row]));
    const bare = joint.spots.map((legs, index): SpotPlan => ({ start: legs[0].start, drop: joint.drops[index].id === null ? null : players.get(joint.drops[index].id!)!, value: ZERO,
      windows: legs.map(({ start, end }) => ({ start, end, ranked: [] })),
      chosen: legs.map(({ playerId, start, end }) => { const row = rowOf.get(playerId)!;
        return optionOn(row, dates.flatMap((_, day) => day === start && row.firstDay[day] || day > start && day < end && row.starts[day] ? [day] : [])); }) }));
    return bare.map((spot, index) => {
      const other = bare[1 - index], context = other ? contextWith(empty, other) : empty;
      const without: Context = spot.drop ? { removedFrom: new Map([...context.removedFrom, [spot.drop.id, 0]]), extras: context.extras } : context;
      const gains = new Map<string, number[]>();
      const rows = streamRows(new Set(), player => { const value = elig(player);
        if (!gains.has(value.key)) gains.set(value.key, dates.map((_, day) => capacity(day, without, value) - capacity(day, without)));
        return gains.get(value.key)!; });
      return { ...spot, windows: spot.windows.map((window, leg) => {
        const ranked = rankRows(rows, window.start, window.end).sort(rank).slice(0, RANKED_COUNT), own = spot.chosen[leg];
        return { ...window, ranked: ranked.slice(0, OPTION_COUNT).some(option => option.playerId === own.playerId) ? ranked : [own, ...ranked.filter(option => option.playerId !== own.playerId)] };
      }) };
    });
  };
  // Both spots planned together (blueprint B06): every droppable player is tried as a first drop, alone and in pairs. The
  // one-spot search above stays in the running, so this can only improve on it.
  const joint = inputs.firstAnswer ? { ones: [], twos: [], complete: true } : jointPlans();
  ones.push(...certifyAll(joint.ones.map(toSpots)));
  const jointTwos = certifyAll(joint.twos.map(toSpots));
  // The split search below still covers what the joint one can't: a goalie minimum, a range too long to search whole, and
  // a joint plan the rules refuse.
  const splitGoals = inputs.firstAnswer ? [] : joint.complete && (jointTwos.length || !joint.twos.length) ? goals.filter(goal => goal > 0) : goals;
  // Two spots: the first spot keeps `split` adds, the second spends the rest on top of it (and any goalie shortfall left).
  // With an open roster place, "drop nobody" takes one of the PAIR_DROPS places, so the number of pairs is unchanged; only
  // two or more open places add one pair, which drops nobody at all.
  const pairs: SpotPlan[][] = [];
  if (budget >= 2 && openSpots >= 2 && Date.now() < deadline) {
    const spent = work;
    pairs.push(...splitGoals.flatMap(goal => { const pair = bestSplit([[null, null]], goal); return pair ? [pair] : []; }));
    work = spent;
  }
  let pairCount = 0;
  if (budget >= 2) for (const [index, firstDrop] of pairDrops.entries()) for (const secondDrop of pairDrops.slice(index + 1)) for (const goal of splitGoals) {
    if (pairCount++ >= GUARANTEED_DROPS * splitGoals.length && !extraAllowed()) { skipped++; continue; }
    const pair = bestSplit([[firstDrop, secondDrop], [secondDrop, firstDrop]], goal);
    if (pair) pairs.push(pair);
  }
  const twos = [...jointTwos, ...certifyAll(pairs)];
  // Category leagues: when nothing found reaches the minimum, look once more for enough planned starts (TJ #547). Points
  // leagues have the planner's own search for that. It runs last and outside the work count, so the drops tried above stay the same.
  if (plannedStarts && ![...ones, ...twos].some(meets)) {
    const planned = new Set(baseline.assignments.flatMap(row => { const player = players.get(row.playerId);
      return player && likelyStart(chanceOf(player, row.gameId)) ? [`${row.gameId}:${player.teamAbbreviation}`] : []; }));
    const goal = required - (rules.goalieMinimum.credited ?? 0) - planned.size, spent = work;
    ones.push(...certifyAll(singles.flatMap(({ drop }) => Date.now() < deadline ? runSpot(empty, drop, budget, new Set(), goal, pointsFirst, true) ?? [] : []).map(spot => [spot])).filter(meets));
    if (budget >= 2 && !ones.some(meets)) twos.push(...certifyAll([...(openSpots >= 2 ? [[null, null] as [null, null]] : []), ...pairDrops.flatMap((a, index) => pairDrops.slice(index + 1).map(b => [a, b] as [PlanningPlayer | null, PlanningPlayer | null]))]
      .flatMap(([a, b]) => { const pair = Date.now() < deadline ? bestSplit(a === b ? [[a, b]] : [[a, b], [b, a]], goal, pointsFirst, true) : null; return pair ? [pair] : []; })).filter(meets));
    work = spent;
  }
  const one = top(ones.filter(winsGoal), chainBetter), two = top(twos.filter(winsGoal), chainBetter);
  // A two-spot split is suggested only when it ranks above the one-spot chain; the one-spot chain is always offered.
  if (one && two && chainBetter(two, one)) { plan.recommended = 2; plan.chains = [two, one]; }
  else if (one) { plan.recommended = 1; plan.chains = [one]; }
  else if (two) { plan.recommended = 2; plan.chains = [two]; }
  if (skipped) plan.limitations.push("Streaming search reached its work or time limit; some drop candidates were not tried.");
  // The early answer has compared one-spot plans only, so it can't say that no plan helps.
  if (!plan.chains.length && inputs.firstAnswer) plan.limitations.push("No one-spot plan beats holding the roster. Two-spot plans haven't been compared yet.");
  else if (!plan.chains.length) plan.limitations.push(pointsFirst ? "No streaming chain adds projected points over holding the roster."
    : "No streaming chain adds active games over holding the roster.");
  // Meeting the minimum is never traded silently: the best chain that misses it is offered beside the one that meets it.
  const unconstrained = top([...ones, ...twos].filter(winsGoal), objectiveBetter);
  if (targeted && unconstrained && !meets(unconstrained) && plan.chains.length && meets(plan.chains[0]) && !plan.chains.includes(unconstrained)) plan.chains.push(unconstrained);
  // A chain that loses to one with a different first drop stays as that drop's alternative (searched drops only).
  const initialDrops = (chain: StreamingChain) => chain.legs.filter(leg => !leg.step.dependsOn.length).map(leg => leg.dropPlayerId).sort().join("|");
  const offered = new Set(plan.chains.map(initialDrops)), byDrop = new Map<string, StreamingChain>();
  for (const chain of [...ones, ...twos].filter(winsGoal)) {
    const key = initialDrops(chain), best = byDrop.get(key);
    if (!offered.has(key) && (!best || chainBetter(chain, best))) byDrop.set(key, chain);
  }
  const ranked = [...byDrop].sort(([left, a], [right, b]) => chainBetter(a, b) ? -1 : chainBetter(b, a) ? 1 : left.localeCompare(right));
  const goal: StreamingGoal = pointsFirst ? "points" : "games", otherGoal: StreamingGoal = pointsFirst ? "games" : "points";
  const kept = ranked.slice(0, ALTERNATIVE_DROPS).map(([, chain]) => chain);
  // The other goal's best different-drop chain is never cut by the cap (VORP S4): it joins when no kept one starts with its drop.
  // Offered only beside a suggestion: with none, the itinerary would show it first, as if it beat holding.
  const otherBest = plan.chains.length ? top([...ones, ...twos].filter(chain => !offered.has(initialDrops(chain))), chainOrder(objectiveOrder(!pointsFirst))) : null;
  plan.alternatives = kept.map(chain => ({ ...chain, wins: chain === otherBest ? [goal, otherGoal] : [goal] }));
  if (otherBest && !kept.some(chain => initialDrops(chain) === initialDrops(otherBest))) plan.alternatives.push({ ...otherBest, wins: [otherGoal] });
  plan.alternativesTruncated = ranked.length - plan.alternatives.length;
  // Blueprint D7: under Most starts, a plan with fewer starts and more points stands beside the recommendation. The search
  // above ranks by starts, so the recommended plan's own drops are searched once more by points; nothing else is.
  const lead = plan.chains[0];
  if (!inputs.firstAnswer && !pointsFirst && !categoryLeague && lead?.netPoints != null && Date.now() < deadline) {
    const firstLegs = lead.legs.filter(leg => !leg.step.dependsOn.length), ids = firstLegs.map(leg => leg.dropPlayerId);
    const dropped = ids.map(id => id === OPEN_SPOT ? null : players.get(id)!), spent = work;
    const single = dropped.length === 1 ? runSpot(empty, dropped[0], budget, new Set(), 0, true) : null;
    const spots = dropped.length === 1 ? single && [single] : bestSplit([[dropped[0], dropped[1]], ...(dropped[0] === dropped[1] ? [] : [[dropped[1], dropped[0]] as [PlanningPlayer | null, PlanningPlayer | null]])], 0, true);
    work = spent;
    const chain = spots && certify(spots);
    if (chain && chain.netPoints !== null && chain.netPoints > lead.netPoints + 1e-9 && lead.netGames - chain.netGames > START_TOLERANCE)
      plan.alternatives.unshift({ ...chain, wins: ["points"] });
  }
  // Only the offered chains get the keep-him comparison, so it costs an evaluation per warned drop at most.
  for (const chain of [...plan.chains, ...plan.alternatives] as Array<StreamingChain & StreamingChainDetail>) {
    const keep = keepOptions(chain.steps, chain.facts!, steps => { const evaluation = inputs.evaluate(steps);
      return { usable: evaluation.legal && evaluation.budgetVerified, netGames: netStarts(evaluation, baseline).value, starts: goalieNet(netStarts(evaluation, baseline)), netPoints: comparablePointsDelta(evaluation, baseline), partial: partialNet(evaluation, baseline), ...(gainIsConditional(evaluation, baseline) ? { conditional: true as const } : {}), ...(totalsComplete(evaluation, baseline) ? {} : { pointsIncomplete: true as const }) }; });
    if (Object.keys(keep).length) chain.keep = keep;
  }
  if (inputs.firstAnswer) plan.bestFound = true;
  if (Date.now() >= deadline) plan.bestFound = plan.stopped = true;
  if ((need > 0 || plannedStarts) && plan.chains.length && !plan.chains.some(meets)) plan.limitations.push("No streaming chain reaches the goalie minimum with the adds left.");
  if (!priorityWaivers && snapshot.players.some(player => !owned.has(player.id) && isWaiver(player)))
    plan.limitations.push("Waiver claims are chained only in priority-waiver leagues; this league's waiver policy is a budget or unverified.");
  return plan;
}

/** A legal plan from the planner's own search, laid out as a chain (TJ #309): each add that drops an earlier add continues
 * that player's spot, every other add opens one. Its steps, evaluation and totals are the plan's own. */
export function chainFromPlan(snapshot: PlanningSnapshot, baseline: PlanEvaluation, evaluation: PlanEvaluation, addsAvailable: number,
  points: (playerId: string, gameId: string) => number | null, evaluate: (steps: PlanStep[]) => PlanEvaluation): StreamingChain & StreamingChainDetail {
  const day = planningDay, { steps } = evaluation;
  const adds = steps.filter(step => step.type === "add"), spotOf = new Map<string, number>(), before: Record<number, PlanStep[]> = {};
  let spots = 0;
  const legs = adds.map((step, index): StreamingLeg => {
    const spot = step.dropPlayerId !== undefined && spotOf.has(step.dropPlayerId) ? spotOf.get(step.dropPlayerId)! : spots++;
    spotOf.set(step.playerId, spot);
    const needed = steps.filter(other => other.type !== "add" && step.dependsOn.includes(other.id));
    if (needed.length) before[index] = needed;
    const next = adds.slice(index + 1).find(other => other.dropPlayerId === step.playerId);
    const startDate = day(step.effectiveAt), endDate = next ? addDays(day(next.effectiveAt), -1) : snapshot.context.endDate;
    const rows = evaluation.assignments.filter(row => row.playerId === step.playerId), values = rows.map(row => points(step.playerId, row.gameId));
    const own = { playerId: step.playerId, games: rows.length, gameDates: rows.map(row => row.date).sort(), points: values.every(value => value !== null) ? values.reduce<number>((sum, value) => sum + value!, 0) : null };
    return { spot, step, actionDate: day(step.at), startDate, endDate: endDate < startDate ? startDate : endDate, dropPlayerId: step.dropPlayerId ?? OPEN_SPOT, ...own, options: [{ ...own, recentPointsPerGame: null, recentGames: null }] };
  });
  const net = (plan: PlanEvaluation) => ({ usable: plan.legal && plan.budgetVerified, netGames: netStarts(plan, baseline).value, starts: goalieNet(netStarts(plan, baseline)), netPoints: comparablePointsDelta(plan, baseline), partial: partialNet(plan, baseline), ...(gainIsConditional(plan, baseline) ? { conditional: true as const } : {}), ...(totalsComplete(plan, baseline) ? {} : { pointsIncomplete: true as const }) });
  const facts = planFacts(snapshot, baseline, evaluation, steps, points), keep = keepOptions(steps, facts, tried => net(evaluate(tried))), { netGames, netPoints } = net(evaluation);
  return { spots: spots as 1 | 2, legs, steps, evaluation, netGames, ...(goalieNet(netStarts(evaluation, baseline)) ? { starts: netStarts(evaluation, baseline) } : {}), netPoints, addsUsed: adds.length, addsAvailable, facts, ...(totalsComplete(evaluation, baseline) ? {} : { pointsIncomplete: true as const }), ...(Object.keys(keep).length ? { keep } : {}), ...(Object.keys(before).length ? { before } : {}) };
}

/** The chain's steps with some legs swapped to another ranked option (leg index → player id). Timing is unchanged:
 * every option is claimed at the same moment (a waiver option has cleared by then, and keeps the step conditional);
 * the next leg drops whoever this leg adds. */
export function streamingChainSteps(chain: Pick<StreamingChain, "legs">, overrides: Readonly<Record<number, string>> = {}): PlanStep[] {
  const lastBySpot = new Map<number, PlanStep>();
  return chain.legs.map((leg, index) => {
    const playerId = overrides[index] ?? leg.playerId, prior = lastBySpot.get(leg.spot);
    const waiver = !!leg.options.find(option => option.playerId === playerId)?.waiverClearsOn;
    const position = chain.legs.slice(0, index).filter(item => item.spot === leg.spot).length;
    const step: PlanStep = { ...leg.step, id: `stream:${leg.spot}:${position}:${playerId}`, playerId, conditional: leg.step.conditional || waiver,
      dependsOn: prior ? [prior.id] : [] };
    if (prior) step.dropPlayerId = prior.playerId;
    lastBySpot.set(leg.spot, step);
    return step;
  });
}
