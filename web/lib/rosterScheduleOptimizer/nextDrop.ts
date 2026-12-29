import { planningDay, planningDayStart, undatedGameCutoff } from "./planningDates";
import { noGamesLeft, playerAssignedPoints } from "./planning";
import type { PlanEvaluation, PlanIntent, PlanningGame, PlanningSnapshot, PlanStep } from "./planningTypes";
import { dropEligible, reservedPlayerIds, suggestedDrop } from "./retention";
import { rowStarts } from "./startCounts";

/** The added player's first game for you, or null when none is left in the dates. */
export type FirstGame = { gameId: string; date: string } | null;
export type NextDrop =
  | { playerId: string; pointsLeft: number | null;
    /** "plan": the suggested week plan drops him next. "fewest": the fewest points left on the roster after the move (starts
     * where the league has no points). "only_one": a just-added player, because nobody else may be dropped. */
    source: "plan" | "fewest" | "only_one"; until?: FirstGame;
    /** A pickup who is confirmed out of every game he had left, so nothing protects him any more. */ because?: "out_of_every_game";
    /** A just-added player who would have been named, if he weren't protected. */
    spared?: { playerId: string; pointsLeft: number | null; until: FirstGame } }
  | { playerId: null; reason: "no_adds" | "nobody" };

type Input = { snapshot: PlanningSnapshot; intent: PlanIntent;
  /** The planner's own result for the roster with the move; its steps are the move. */ evaluation: PlanEvaluation;
  /** The moves of the suggested week plan. */ weekPlan?: readonly PlanStep[] | null;
  /** The moves chosen for these dates, also those already made: they tell which roster player is a pickup. */ chosen?: readonly PlanStep[];
  /** Adds left once the move is made; null when that isn't known or there is no limit. */ addsLeft: number | null;
  /** Whether a player is confirmed out of a game. */ misses?: (playerId: string, gameId: string) => boolean };
const same = (a: PlanStep, b: PlanStep) => a.type === b.type && a.playerId === b.playerId && (a.dropPlayerId ?? null) === (b.dropPlayerId ?? null);
const leaving = (step: PlanStep) => step.type === "drop" ? step.playerId : step.dropPlayerId ?? null;

/** Who would be dropped next, once a move is made (TJ, Dec 28, 2026). It only names somebody: no plan, order or points depend
 * on it. A move that belongs to the week plan (same add and same drop) names that plan's next drop, so the page never says two
 * things; any other move leaves the plan behind, and the fewest points left decide, under the present rule of who may be
 * dropped. A just-added player isn't named before his first game for you while a playable game is left, unless nobody else can
 * go. */
export function nextDrop({ snapshot, intent, evaluation, weekPlan, chosen = [], addsLeft, misses = () => false }: Input): NextDrop {
  if (addsLeft !== null && addsLeft <= 0) return { playerId: null, reason: "no_adds" };
  if (!evaluation.legal) return { playerId: null, reason: "nobody" };
  const { asOf, timeZone, startDate, endDate } = snapshot.context, now = Date.parse(asOf), moves = evaluation.steps.filter(step => step.type !== "reserve");
  const added = new Map(moves.filter(step => step.type === "add").map(step => [step.playerId, step])), gone = new Set(moves.map(leaving));
  const points = snapshot.rules.scoring.mode === "points";
  /** What he still brings. A pickup without a playable game brings nothing, whatever his forecast says. */
  const left = (playerId: string): number | null => { const state = pickup(playerId); return state && "out" in state ? 0 : brings(playerId); };
  const brings = (playerId: string): number | null => points ? playerAssignedPoints(snapshot, evaluation, playerId)
    : evaluation.assignments.filter(row => row.playerId === playerId).reduce<number | null>((sum, row) => { const start = rowStarts(evaluation, row); return sum === null || start === null ? null : sum + start; }, 0);
  const shown = (playerId: string) => points ? left(playerId) : null;

  const inLineup = (playerId: string, date: string) => { const day = snapshot.pastLineups?.find(row => row.date === date); if (!day) return undefined;
    const name = snapshot.players.find(row => row.id === playerId)?.name; return day.entries.find(row => row.playerId === playerId || row.playerId === null && row.name === name) ?? null; };
  /** Since when he is yours, for a pickup of these dates; undefined for everybody else. A move of this plan or a chosen one says
   * so. One made only in the league's app shows in the recorded lineups: he is missing from an earlier day. */
  const since = (playerId: string): string | undefined => {
    const step = added.get(playerId) ?? chosen.find(row => row.type === "add" && row.playerId === playerId);
    if (step) return step.effectiveAt;
    const days = (snapshot.pastLineups ?? []).map(row => row.date).filter(date => date >= startDate).sort(), missing = days.filter(date => !inLineup(playerId, date)).at(-1);
    return missing === undefined ? undefined : planningDayStart(days.find(date => date > missing) ?? planningDay(asOf));
  };
  /** Where a pickup stands: protected while a playable game is left, until his first game for you. A game that is postponed,
   * cancelled or that he is confirmed out of isn't playable, and one he sat on your bench for wasn't one for you. Once his
   * first game has started he counts like everybody else. Undefined: no pickup, or no longer protected as one. */
  const pickup = (playerId: string): { until: FirstGame } | { out: boolean; /** One of the missed games is still to come. */ ahead: boolean } | undefined => {
    const from = since(playerId), team = snapshot.players.find(row => row.id === playerId)?.teamAbbreviation;
    if (from === undefined) return undefined;
    const started = (game: PlanningGame) => game.startsAt ? Date.parse(game.startsAt) <= now : game.date < undatedGameCutoff(asOf, timeZone);
    const games = snapshot.games.filter(game => game.teamAbbreviation === team && game.date >= startDate && game.date <= endDate && !["postponed", "cancelled"].includes(game.status)
      && Date.parse(game.startsAt ?? `${game.date}T23:59:59Z`) >= Date.parse(from)).sort((a, b) => a.date.localeCompare(b.date)), playable = games.filter(game => !misses(playerId, game.id));
    if (playable.some(game => started(game) && inLineup(playerId, game.date)?.slotId !== null)) return undefined;
    const open = playable.filter(game => !started(game)), first = open.find(game => evaluation.assignments.some(row => row.playerId === playerId && row.gameId === game.id));
    return open.length ? { until: first ? { gameId: first.id, date: first.date } : null } : { out: games.some(game => misses(playerId, game.id)), ahead: games.some(game => misses(playerId, game.id) && !started(game)) };
  };
  const guarded = (playerId: string) => { const state = pickup(playerId); return state && "until" in state ? state : undefined; };
  const because = (playerId: string) => { const state = pickup(playerId); return state && "out" in state && state.out ? { because: "out_of_every_game" as const } : {}; };

  /** Today's rule of who may be dropped. Yahoo doesn't say of a free agent whether he may be dropped later; only its plain "no" counts.
   * One exception (TJ, Dec 28, 2026): whom Yahoo lists as out may be named if he is a pickup confirmed out of every game he has left.
   * Yahoo's word alone never says that, and Keep, the ownership limit and the league's own limits still hold. */
  const reserved = reservedPlayerIds(snapshot.roster), allowed = (id: string) => { const row = snapshot.players.find(player => player.id === id), state = pickup(id), absent = !!state && "ahead" in state && state.ahead;
    return !!row && dropEligible({ ...row, canDrop: added.has(id) && row.canDrop === null ? true : row.canDrop, injury: absent ? null : row.injury }, intent, reserved); };

  // The week plan can be older than the last Keep or Drop tick, or than Yahoo's newest shares, so the rule holds here too.
  if (weekPlan && moves.every(move => weekPlan.some(step => same(step, move)))) {
    const next = weekPlan.filter(step => !moves.some(move => same(step, move))).sort((a, b) => Date.parse(a.effectiveAt) - Date.parse(b.effectiveAt))
      .map(leaving).find(id => id !== null && !gone.has(id) && (added.has(id) || snapshot.roster.some(row => row.playerId === id)) && allowed(id) && !guarded(id));
    if (next) return { playerId: next, pointsLeft: shown(next), source: "plan", ...because(next) };
  }
  const mayGo = [...snapshot.roster.map(row => row.playerId), ...added.keys()].filter(id => !gone.has(id) && allowed(id)).flatMap(id => snapshot.players.find(player => player.id === id) ?? [])
    .filter(player => added.has(player.id) || "because" in because(player.id) || !noGamesLeft(snapshot, player));
  const all = suggestedDrop(mayGo, player => left(player.id)).player, free = suggestedDrop(mayGo.filter(player => !guarded(player.id)), player => left(player.id)).player;
  if (!all) return { playerId: null, reason: "nobody" };
  if (!free) return { playerId: all.id, pointsLeft: shown(all.id), source: "only_one", until: guarded(all.id)?.until ?? null };
  return { playerId: free.id, pointsLeft: shown(free.id), source: "fewest", ...because(free.id), ...(all.id !== free.id ? { spared: { playerId: all.id, pointsLeft: shown(all.id), until: guarded(all.id)?.until ?? null } } : {}) };
}
