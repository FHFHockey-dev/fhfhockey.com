import { rankingSnapshot } from "./candidatePlanMetrics";
import { canEligibilityOccupySlot, normalizeEligibility } from "./eligibility";
import { scoreSingleMoves, type JointDrop } from "./jointStreaming";
import { currentRsoUsePolicy } from "../player-forecasts/rsoUsePolicy";
import { resolvePlanningContributions } from "../player-forecasts/planningContributions";
import { evaluatePlan, forecastPointsReader, latestEquivalentActionAt, noMoveDropOrder, pointsForfeitTarget } from "./planning";
import { planningDay, planningDayEnd, planningDayStart, slateDay, undatedGameCutoff } from "./planningDates";
import { acquisitionEffectiveAt } from "./planningTimeline";
import type { PlanEvaluation, PlanIntent, PlanStep, PlanningGame, PlanningPlayer, PlanningResult, PlanningSnapshot } from "./planningTypes";
import { againstHold, comparablePointsDelta, gainIsConditional, pointsDeltaOn, totalsComplete, type LineupGoal } from "./pointsComparison";
import { recentPointsPerGame } from "./recentForm";
import { dropEligible, providerListsOut, reservedPlayerIds } from "./retention";
import { ruledOutGames } from "./ruledOut";
import { expandActiveSlots } from "./slots";
import { byProvenStarts, goalieNet, netStarts, rowStarts, startChance, startScale, startWeight, withStarts, type NetStarts, type WithStartCounts } from "./startCounts";

/** Blueprint D2 and D3 (TJ #334, #343): one pickup at a time, for one day. Each move takes effect before that day's first
 * lock and is then kept, with no other move made. Both gains are against holding the same roster: on that day, and from
 * that day to the end of the planning dates (which includes it). */
export type Gain = { /** Skater games plus projected goalie starts (TJ #342): ranks only. */ games: number;
  /** Its parts when goalies are part of it: never shown as one number. */ starts?: NetStarts; /** Null when a projection is missing; no game at all is a known 0. */ points: number | null; /** A projection is missing from either points total (TJ #336). */ pointsIncomplete?: true;
  /** The points hold only if the goalie minimum is reached (V-08). */ conditional?: true };
export type TodayMove = { playerId: string; steps: PlanStep[]; dropPlayerId: string | null; reserve: { playerId: string; position: string } | null;
  effectiveAt: string; /** A waiver claim that may fail. */ claim: boolean;
  /** False when the adds left for these dates aren't known: shown, but not usable yet. */
  budgetVerified: boolean; day: Gain; matchup: Gain;
  /** The week plan this was ranked beside makes the same pickup with another drop (null: nobody): what that gives at this
   * move's own time, in the span where it ranks lower. The page may still show an earlier plan. */
  planDrop?: { dropPlayerId: string | null; span: "day" | "matchup"; gain: Gain } };
/** Best first by the lineup goal. Only moves that beat holding in that list's own dates are in it. */
export type DayMoves = { day: string; goal: LineupGoal; matchup: TodayMove[]; tonight: TodayMove[];
  /** Under Best projected points: moves whose gain in that list holds only if the goalie minimum is reached, ranked among
   * themselves (V-08). Left out when there are none. */
  conditional?: { matchup: TodayMove[]; tonight: TodayMove[] } };
export type TodayRankings = { /** Null when no move can count before today's first lock, or the plan starts later. */ today: DayMoves | null; /** The next day with games, from the plan's first day on. */ next: DayMoves | null };

/** Players put to the plan evaluator per list; the page shows fewer. */
const CERTIFIED = 8;
const RESERVES = new Set(["IR", "IR+", "NA"]);
const time = (value: string | null | undefined) => Date.parse(value ?? "");
type Room = { drop: JointDrop; dropPlayerId: string | null; reserve: TodayMove["reserve"] };

/** Both lists beside the planner's own no-move plan. Category leagues rank by starts. */
export function todayRankings(snapshot: PlanningSnapshot, intent: PlanIntent, result: Pick<PlanningResult, "baseline" | "noMoveAgp" | "streaming">, deadline?: number): TodayRankings {
  return rankTodayMoves(snapshot, intent, { hold: snapshot.rules.scoring.mode === "categories" ? result.noMoveAgp : result.baseline, dropOrder: noMoveDropOrder(snapshot, intent), deadline, plan: result.streaming?.chains[0]?.steps,
    points: forecastPointsReader(resolvePlanningContributions(snapshot, { consumer: "rso", usePolicy: currentRsoUsePolicy() })) });
}
export function rankTodayMoves(source: PlanningSnapshot, intent: PlanIntent, inputs: {
  /** The no-move plan, and its objective: the goal both lists rank by. */
  hold: PlanEvaluation; dropOrder: ReadonlyMap<string, number>; /** The suggested week plan's moves. */ plan?: PlanStep[];
  points: (playerId: string, gameId: string) => number | null; deadline?: number }): TodayRankings {
  const { asOf, timeZone } = source.context, { rules } = source, now = time(asOf), today = planningDay(asOf), nextDayAdds = rules.acquisitionTiming === "next_day";
  if (rules.lineupMode !== "daily" || rules.acquisitionTiming === "unknown") return { today: null, next: null };
  const undated = undatedGameCutoff(asOf, timeZone);
  const open = source.games.filter(game => game.status === "scheduled" && (game.startsAt ? time(game.startsAt) >= now : game.date > undated));
  const slates = [...new Set(open.map(slateDay))].filter(day => day >= source.context.startDate).sort(), begun = source.games.some(game => slateDay(game) === today
    && (["live", "final"].includes(game.status) || game.status === "scheduled" && time(game.startsAt) <= now));
  const nextDay = slates.find(day => day > today);
  return { today: slates.includes(today) && !begun && !nextDayAdds ? rankDay(source, intent, inputs, open, today) : null,
    next: nextDay ? rankDay(source, intent, inputs, open, nextDay) : null };
}

function rankDay(source: PlanningSnapshot, intent: PlanIntent, { hold, dropOrder, plan: weekPlan = [], points, deadline = Infinity }: Parameters<typeof rankTodayMoves>[2], open: PlanningGame[], day: string): DayMoves | null {
  const { rules, context: { asOf } } = source, now = time(asOf), pointsGoal = hold.objective === "outcome" && rules.scoring.mode === "points", goal: LineupGoal = pointsGoal ? "points" : "games";
  const slate = open.filter(game => slateDay(game) === day), starts = slate.map(game => time(game.startsAt));
  // Without every start time the first lock isn't known, so no move can be promised to beat it.
  if (!slate.length || !starts.every(Number.isFinite)) return null;
  const lock = Math.min(...starts), soonest = latestEquivalentActionAt(source) ?? asOf;
  const dayStart = planningDayStart(rules.acquisitionTiming === "next_day" ? planningDay(new Date(time(planningDayStart(day)) - 1).toISOString()) : day);
  const at = time(dayStart) < now ? soonest : dayStart;
  const players = new Map(source.players.map(player => [player.id, player])), owned = new Set(source.roster.map(row => row.playerId));
  const effective = (player: PlanningPlayer) => { const value = acquisitionEffectiveAt(source, player, at); return value && time(value) < lock ? value : null; };
  const teamGames = new Map<string, PlanningGame[]>();
  for (const game of open) teamGames.set(game.teamAbbreviation, [...teamGames.get(game.teamAbbreviation) ?? [], game]);
  const out = ruledOutGames(source);
  const gamesOf = (player: PlanningPlayer, from: string) => (teamGames.get(player.teamAbbreviation ?? "") ?? []).filter(game => out.has(`${player.id}:${game.id}`) ? false : game.startsAt ? time(game.startsAt) >= time(from) : game.date > planningDay(from));
  const pool = source.players.flatMap(player => {
    const eligibility = normalizeEligibility(player.eligiblePositions);
    if (owned.has(player.id) || intent.excludedPlayerIds.includes(player.id) || player.eligibilityVerified !== true || !eligibility.valid || eligibility.playerClass !== player.playerClass
      || !["free_agent", "manager_available", "waivers"].includes(player.availability) || providerListsOut(player)) return [];
    const effectiveAt = effective(player);
    if (!effectiveAt) return [];
    const games = gamesOf(player, effectiveAt);
    // Under Best projected points an unknown projection supports no ranking (decision 49).
    return games.length && !(pointsGoal && games.some(game => points(player.id, game.id) === null)) ? [{ player, effectiveAt, games }] : [];
  });
  const result: DayMoves = { day, goal, matchup: [], tonight: [] };
  if (!pool.length) return result;

  // Ways to make room, the ones that keep more of the roster first: an equal gain goes to the earlier one.
  const { activeSlots, benchCapacity } = expandActiveSlots(rules.rosterSlots), reserved = reservedPlayerIds(source.roster);
  const held = source.roster.filter(row => !RESERVES.has(row.position)), free = activeSlots.length + benchCapacity - held.length;
  // A dropped player stays until the pickup counts, which in a next-day league is after tonight's games. Every pickup here
  // counts after the last game before this day and before its first lock, so one time serves them all. A reserve move is
  // made with the add request, which needs the open spot.
  const dropAt = Math.min(...pool.map(row => time(row.effectiveAt))), reserveAt = time(at);
  const lockedPast = (id: string, moment: number) => source.lockedAssignments.some(row => row.playerId === id && time(planningDayEnd(row.date)) > moment);
  const dates = [...new Set(open.map(game => game.date))].sort(), firstDate = (moment: number) => Math.max(0, dates.findIndex(date => open.some(game => game.date === date && time(game.startsAt) >= moment)));
  const rooms: Room[] = free > 0 ? [{ drop: { id: null, from: 0 }, dropPlayerId: null, reserve: null }] : [
    ...held.flatMap((row): Room[] => { const player = players.get(row.playerId);
      const position = player && !lockedPast(player.id, reserveAt) ? [...player.reserveEligibility].sort().find(slot => (rules.rosterSlots[slot] ?? 0) > source.roster.filter(entry => entry.position === slot).length) : undefined;
      return position ? [{ drop: { id: player!.id, from: firstDate(reserveAt) }, dropPlayerId: null, reserve: { playerId: player!.id, position } }] : []; }),
    ...source.roster.flatMap(row => players.get(row.playerId) ?? []).filter(player => dropOrder.has(player.id) && dropEligible(player, intent, reserved) && !lockedPast(player.id, dropAt))
      .sort((a, b) => dropOrder.get(a.id)! - dropOrder.get(b.id)!).map((player): Room => ({ drop: { id: player.id, from: firstDate(dropAt) }, dropPlayerId: player.id, reserve: null }))];
  if (!rooms.length) return result;

  // Score every pickup with every way to make room by the lineups it would allow, then let the evaluator certify the best.
  const types = [...new Set(activeSlots.map(slot => slot.type as string))];
  const bits = (player: PlanningPlayer) => { const eligibility = normalizeEligibility(player.eligiblePositions); return types.reduce((mask, type, index) => canEligibilityOccupySlot(eligibility, type as never) ? mask | (1 << index) : mask, 0); };
  const forecasts = new Map(source.forecasts.filter(row => !row.expiresAt || time(row.expiresAt) > now).map(row => [`${row.playerId}:${row.gameId}`, row]));
  const goalie = (id: string) => players.get(id)?.playerClass === "goalie", scale = startScale(types.includes("G") && [...pool.map(row => row.player.id), ...held.map(row => row.playerId)].some(goalie));
  const weight = (id: string, game: PlanningGame) => pointsGoal ? points(id, game.id) ?? 0
    : startWeight(goalie(id) ? startChance(forecasts.get(`${id}:${game.id}`)) : 1, points(id, game.id), scale);
  const weights = (id: string, games: PlanningGame[]) => dates.map(date => { const game = games.find(row => row.date === date); return game ? weight(id, game) : 0; });
  const lineups = dates.map(date => {
    const taken = hold.assignments.filter(row => row.date === date && row.locked), lockedIds = new Set([...taken.map(row => row.playerId), ...source.lockedAssignments.filter(row => row.date === date).map(row => row.playerId)]);
    const usedSlots = new Set([...taken.map(row => row.slotId), ...source.lockedAssignments.flatMap(row => row.date === date && row.slotId ? [row.slotId] : [])]);
    return { slots: activeSlots.filter(slot => !usedSlots.has(slot.id)).map(slot => types.indexOf(slot.type as string)),
      roster: held.flatMap(row => { const player = players.get(row.playerId), game = player && open.find(item => item.date === date && item.teamAbbreviation === player.teamAbbreviation && !out.has(`${player.id}:${item.id}`));
        return player && game && !lockedIds.has(player.id) && !providerListsOut(player) ? [{ id: player.id, types: bits(player), weight: weight(player.id, game) }] : []; }) };
  });
  const drops = rooms.map(room => room.drop), slateDates = dates.map(date => slate.some(game => game.date === date));
  const pickups = pool.map(({ player, games }) => ({ types: bits(player), held: weights(player.id, games) }));
  let scored = scoreSingleMoves(lineups, pickups, drops, slateDates);
  // A league date can straddle the 3 a.m. Eastern reset. The outgoing skater keeps his earlier
  // start and slot even if the pickup first plays on a later date. A later game of his still costs a start.
  let later: typeof scored = [];
  if (rules.acquisitionTiming === "next_day") {
    const from = firstDate(dropAt), date = dates[from];
    const sameDate = pool.map(({ player, games }) => player.playerClass === "skater" && games.some(game => game.date === date && time(game.startsAt) >= dropAt));
    const after = drops.map((drop, index) => {
      const player = players.get(rooms[index].dropPlayerId ?? "");
      if (player?.playerClass !== "skater") return drop;
      const games = teamGames.get(player.teamAbbreviation ?? "")?.filter(game => game.date === date && !out.has(`${player.id}:${game.id}`));
      return games?.length && games.every(game => time(game.startsAt) < dropAt) ? { ...drop, from: from + 1 } : drop;
    });
    if (after.some((drop, index) => drop !== drops[index])) {
      const kept = scoreSingleMoves(lineups, pickups, after, slateDates);
      later = kept.filter((move, index) => !sameDate[move.player] && pool[move.player].player.playerClass === "skater"
        && after[move.drop] !== drops[move.drop] && move.total > scored[index].total + 1e-9);
      scored = scored.map((move, index) => sameDate[move.player] ? kept[index] : move);
    }
  }
  const snapshot = rankingSnapshot(source), slateIds = new Set(slate.map(game => game.id)), onlyHold = { ...intent, steps: [] };
  // A league that takes every goalie point away below a minimum (V-07): goalies then count together, not night by night. Only
  // goalies fill G spots, so their part of a move is evaluated by itself, once for each goalie coming or going, and added to the
  // skaters' part.
  const { penalty, required, credited } = rules.goalieMinimum, together = pointsGoal && pointsForfeitTarget(source) !== null ? goaliesTogether() : null;
  // While the progress isn't known, goalie moves are listed apart (V-08), so they get their own places to be certified.
  const apart = pointsGoal && !together && penalty === "lose_goalie_points" && (required ?? 0) > (credited ?? 0);
  const goalieMove = (move: { player: number; drop: number }) => goalie(pool[move.player].player.id) || goalie(rooms[move.drop].drop.id ?? "");
  if (together) {
    const skaters = scoreSingleMoves(lineups.map(day => ({ ...day, roster: day.roster.filter(row => !goalie(row.id)) })), pool.map(({ player, games }) => ({ types: bits(player), held: goalie(player.id) ? dates.map(() => 0) : weights(player.id, games) })), drops, slateDates);
    scored = scored.map((move, index) => { const part = together(move.player, move.drop); return part ? { ...move, first: skaters[index].first + part.first, total: skaters[index].total + part.total } : move; });
  }
  const shortlist = (value: (move: typeof scored[number]) => number, among: (move: typeof scored[number]) => boolean = () => true, moves = scored) => {
    const best = new Map<number, typeof scored[number]>();
    for (const move of moves) if (among(move) && value(move) > 1e-9 && (!best.has(move.player) || value(move) > value(best.get(move.player)!) + 1e-9)) best.set(move.player, move);
    return [...best.values()].sort((a, b) => value(b) - value(a) || order(pool[a.player].player, pool[b.player].player)).slice(0, CERTIFIED);
  };
  const form = new Map(pool.map(({ player }) => [player.id, recentPointsPerGame(player, rules.scoring) ?? -Infinity]));
  // Exact ties: free agents before claims, then the better last 10 (blueprint B04), then the id.
  const order = (a: PlanningPlayer, b: PlanningPlayer) => Number(a.availability === "waivers") - Number(b.availability === "waivers")
    || (form.get(a.id) === form.get(b.id) ? 0 : form.get(b.id)! - form.get(a.id)!) || (a.id < b.id ? -1 : 1);

  const certified = new Map<string | number, TodayMove | null>();
  /** What a move changes for the goalies, by the evaluator's own numbers; null when it touches none, or that isn't known. */
  function goaliesTogether() {
    // The goalies with one lined-up skater, so a plan without a goalie still has a total; the others would only cost time. Bench
    // room for everybody: whether the move itself is legal is certified below, on the whole roster.
    const skater = hold.assignments.find(row => !row.slotId.startsWith("G#"))?.playerId, ids = new Set([...source.roster.map(row => row.playerId), ...pool.map(row => row.player.id)].filter(id => goalie(id) || id === skater));
    const teams = new Set([...ids].map(id => players.get(id)!.teamAbbreviation)), few: PlanningSnapshot = { ...snapshot, players: snapshot.players.filter(player => ids.has(player.id)), roster: snapshot.roster.filter(row => ids.has(row.playerId)),
      games: snapshot.games.filter(game => teams.has(game.teamAbbreviation)), forecasts: snapshot.forecasts.filter(row => ids.has(row.playerId)), lockedAssignments: snapshot.lockedAssignments.filter(row => ids.has(row.playerId)),
      rules: { ...snapshot.rules, rosterSlots: { ...rules.rosterSlots, BN: ids.size } } };
    const alone = evaluatePlan(few, onlyHold, hold.objective, [], false), held = { ...alone, comparisonEligible: alone.comparisonEligible && hold.comparisonEligible }, known = new Map<string, { first: number; total: number } | null>();
    return (player: number, drop: number): { first: number; total: number } | null => {
      const pickup = goalie(pool[player].player.id) ? pool[player] : null, room = rooms[drop], leaving = goalie(room.drop.id ?? "") ? room.drop.id! : null, key = `${pickup?.player.id ?? ""}|${leaving ?? ""}`;
      if (!pickup && !leaving) return null;
      if (!known.has(key)) {
        if (Date.now() >= deadline) return null;
        const conditional = time(at) > time(asOf), leaves: PlanStep[] = !leaving ? [] : [{ id: "today:leave", ...(room.reserve ? { type: "reserve" as const, reservePosition: room.reserve.position as PlanStep["reservePosition"], effectiveAt: at } : { type: "drop" as const, effectiveAt: new Date(dropAt).toISOString() }), playerId: leaving, at, conditional: false, dependsOn: [] }];
        const plan = evaluatePlan(few, onlyHold, hold.objective, [...leaves, ...(pickup ? [{ id: "today:add", type: "add" as const, playerId: pickup.player.id, at, effectiveAt: pickup.effectiveAt, conditional: conditional || pickup.player.availability === "waivers", dependsOn: [] }] : [])], false);
        const total = plan.legal ? comparablePointsDelta(plan, held) : null;
        known.set(key, total === null ? null : { first: pointsDeltaOn(plan, held, row => slateIds.has(row.gameId), points, 0)!, total });
      }
      return known.get(key)!;
    };
  }
  /** That day's part of a plan, counted as the evaluator counts the whole. */
  const startsOn = (plan: PlanEvaluation): Pick<PlanEvaluation, "activeGames" | "objective"> & WithStartCounts => {
    const rows = plan.assignments.filter(row => slateIds.has(row.gameId)), goalies = rows.filter(row => row.slotId.startsWith("G#")), chances = goalies.map(row => rowStarts(plan, row));
    // A weekly lineup is set for the whole window, so one day of it is compared as evaluated.
    const goalieChoices = (plan as WithStartCounts).goalieChoices?.map(choice => ({ ...choice, goalies: choice.goalies.map(row => ({ ...row, games: row.games.filter(game => slateIds.has(game.key.slice(game.key.indexOf(":", row.id.length) + 1))) })).filter(row => row.games.length || row.forced) }));
    return { activeGames: rows.length, objective: rules.lineupMode === "weekly" ? "outcome" : plan.objective, ...(goalieChoices ? { goalieChoices } : {}), starts: { ...withStarts([]).starts, skaterGames: rows.length - goalies.length, goalieStarts: chances.reduce<number>((sum, value) => sum + (value ?? 0), 0),
      unknown: goalies.flatMap((row, index) => chances[index] === null ? [`${row.playerId}:${row.gameId}`] : []).sort() } };
  };
  const gain = (plan: Pick<PlanEvaluation, "activeGames" | "objective">, base: Pick<PlanEvaluation, "activeGames" | "objective">) => { const net = netStarts(plan, base); return { games: net.value, ...(goalieNet(net) ? { starts: net } : {}) }; };
  const onSlate = (row: { gameId: string }) => slateIds.has(row.gameId);
  /** Points that aren't known for another reason, such as a missing projection, stay unknown, without the minimum's words. */
  const pointsOf = (plan: PlanEvaluation, points: number | null, on?: typeof onSlate) => ({ points, ...(points !== null && gainIsConditional(plan, hold, on) ? { conditional: true as const } : {}) });
  const missing = (plan: PlanEvaluation) => rules.scoring.mode === "points" && !totalsComplete(plan, hold) ? { pointsIncomplete: true as const } : {};
  const certify = (move: Pick<typeof scored[number], "player" | "drop">, extra: boolean): TodayMove | null => {
    const { player, effectiveAt } = pool[move.player], room = rooms[move.drop];
    // Preserve the original choices. Cache alternatives by room so a drop at reset can never
    // reuse a move to reserve at request time for the same skater.
    const key = extra ? move.player * rooms.length + move.drop : `${player.id}|${room.dropPlayerId ?? room.reserve?.playerId ?? ""}`;
    if (certified.has(key)) return certified.get(key)!;
    const first: PlanStep[] = room.reserve ? [{ id: `today:reserve:${room.reserve.playerId}`, type: "reserve", playerId: room.reserve.playerId, reservePosition: room.reserve.position as PlanStep["reservePosition"], at, effectiveAt: at, conditional: false, dependsOn: [] }] : [];
    const claim = player.availability === "waivers", steps: PlanStep[] = [...first, { id: `today:add:${player.id}`, type: "add", playerId: player.id, ...(room.dropPlayerId ? { dropPlayerId: room.dropPlayerId } : {}),
      at, effectiveAt, conditional: claim || time(at) > time(asOf), dependsOn: first.map(step => step.id) }];
    const plan = evaluatePlan(snapshot, onlyHold, hold.objective, steps, false);
    certified.set(key, !plan.legal ? null : { playerId: player.id, steps, dropPlayerId: room.dropPlayerId, reserve: room.reserve, effectiveAt, claim, budgetVerified: plan.budgetVerified,
      day: { ...gain(startsOn(plan), startsOn(hold)), ...pointsOf(plan, rules.scoring.mode === "points" ? pointsDeltaOn(plan, hold, onSlate, points) : null, onSlate) },
      matchup: { ...gain(plan, hold), ...pointsOf(plan, rules.scoring.mode === "points" ? comparablePointsDelta(plan, hold) : null), ...missing(plan) } });
    return certified.get(key)!;
  };
  /** The same pickup with the week plan's drop (TJ #533): taken when this list ranks it as high or higher, so the two agree; otherwise what it would give. */
  const besidePlan = (mine: TodayMove, player: number, own: "day" | "matchup", other: "day" | "matchup", extra: boolean): TodayMove[] => {
    const step = weekPlan.find(row => row.type === "add" && row.playerId === mine.playerId), dropPlayerId = step?.dropPlayerId ?? null;
    // Where nobody has to go, a drop is never swapped in.
    if (!step || mine.dropPlayerId === null || dropPlayerId === mine.dropPlayerId) return [mine];
    const reserves = weekPlan.flatMap(row => row.type === "reserve" ? [row.playerId] : []);
    const drop = rooms.findIndex(room => dropPlayerId ? room.dropPlayerId === dropPlayerId : room.reserve !== null && reserves.includes(room.reserve.playerId));
    const theirs = drop < 0 || Date.now() >= deadline ? null : certify({ player, drop }, extra);
    if (!theirs) return [mine];
    // A gain that depends on the goalie minimum is never compared with one that doesn't, so both stand.
    if (!!theirs[own].conditional !== !!mine[own].conditional) return [{ ...mine, planDrop: { dropPlayerId, span: own, gain: theirs[own] } }, theirs];
    const gap = compare(goal, theirs[own], mine[own]);
    if ((gap || compare(goal, theirs[other], mine[other])) <= 0) return [theirs];
    const span = gap ? own : other;
    return [{ ...mine, planDrop: { dropPlayerId, span, gain: theirs[span] } }];
  };
  // A slate can cover parts of two league dates. The faster date score can prefer a drop that
  // earns no extra start on the actual slate. Certify both original lists before trying alternatives.
  const ranked = (own: "day" | "matchup", other: "day" | "matchup", extra = false) => {
    const value = (move: typeof scored[number]) => own === "day" ? move.first : move.total;
    const choices = extra ? shortlist(value, undefined, later)
      : apart ? [...shortlist(value, move => !goalieMove(move)), ...shortlist(value, goalieMove)] : shortlist(value);
    return choices.flatMap(move => {
      const mine = Date.now() < deadline ? certify(move, extra) : null;
      return mine ? besidePlan(mine, move.player, own, other, extra) : [];
    }).filter(move => againstHold(goal, move[own].starts ?? move[own].games, move[own].points, !move[own].pointsIncomplete) === "better");
  };
  const found = { matchup: ranked("matchup", "day"), tonight: ranked("day", "matchup") };
  if (later.length && Date.now() < deadline) {
    const matchup = ranked("matchup", "day", true), tonight = ranked("day", "matchup", true);
    if (Date.now() < deadline) {
      found.matchup.push(...matchup);
      found.tonight.push(...tonight);
    }
  }
  // Stable ties keep the original certified drop.
  const sort = (list: TodayMove[], own: "day" | "matchup", other: "day" | "matchup") => list.sort((a, b) =>
    compare(goal, a[own], b[own]) || compare(goal, a[other], b[other]) || (a.playerId === b.playerId ? 0 : order(players.get(a.playerId)!, players.get(b.playerId)!)));
  sort(found.matchup, "matchup", "day");
  sort(found.tonight, "day", "matchup");
  // Each player stands once in a list, with his best way to make room there.
  const part = (list: TodayMove[], own: "day" | "matchup", conditional: boolean) => list.filter(move => !(pointsGoal && move[own].conditional) === !conditional)
    .filter((move, index, rows) => rows.findIndex(other => other.playerId === move.playerId) === index).slice(0, CERTIFIED);
  result.matchup = part(found.matchup, "matchup", false); result.tonight = part(found.tonight, "day", false);
  const conditional = { matchup: part(found.matchup, "matchup", true), tonight: part(found.tonight, "day", true) };
  return conditional.matchup.length || conditional.tonight.length ? { ...result, conditional } : result;
}
/** The goal's own number first; the other only settles an exact tie. */
const compare = (goal: LineupGoal, a: Gain, b: Gain) => {
  const by = (left: number | null, right: number | null) => { const gap = (right ?? -Infinity) - (left ?? -Infinity); return Number.isNaN(gap) || Math.abs(gap) < 1e-9 ? 0 : gap; };
  const starts = byProvenStarts(a.starts ?? a.games, b.starts ?? b.games);
  // A gain that depends on the goalie minimum isn't compared with one that doesn't: the confirmed one goes first (V-08).
  const points = Number(!!a.conditional) - Number(!!b.conditional) || by(a.points, b.points);
  // Starts settle a level points total only between complete ones, which go first (TJ #336).
  return goal === "points" ? points || Number(!!a.pointsIncomplete) - Number(!!b.pointsIncomplete) || (a.pointsIncomplete ? 0 : starts) : starts || points;
};
