import { z } from "zod";
import { slateDay } from "./planningDates";
import type { LockedAssignment, PlanningAssignment, PlanningContext, PlanningGame, PlanningPlayer, RosterEntry } from "./planningTypes";

/** TJ #312: a manual league has no provider to say who was in the lineup when a game locked. This device keeps the last
 * lineup RSO showed before each puck drop, so a started game can be planned around as an ASSUMED scenario, clearly labelled.
 * It is never evidence: it adds nothing to banked points, credited starts or minimums, and a manager's own lock always wins.
 * Device only (localStorage), apart from the saved workspace, so it is never in an account save or sent anywhere. */
const entrySchema = z.object({ playerId: z.string().min(1).max(200), slotId: z.string().max(40).nullable(), gameId: z.string().min(1).max(200),
  startsAt: z.string().datetime({ offset: true }), shownAt: z.string().datetime({ offset: true }) }).strict();
const storeSchema = z.object({ version: z.literal(1), days: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.array(entrySchema).max(60)) }).strict();
export type ShownEntry = z.infer<typeof entrySchema>;
export type ShownLineups = z.infer<typeof storeSchema>;
const PREFIX = "fhfh:rso:shown-lineups:v1", DAYS = 14, LEAGUES = 8;
const EMPTY: ShownLineups = { version: 1, days: {} };

/** One record per person, provider, season, league and team; the planning dates are left out, so a week change keeps it. */
export const shownLineupsKey = (principalId: string | null, context: PlanningContext) => `${PREFIX}:${encodeURIComponent(principalId ?? "anonymous")}:${
  encodeURIComponent(JSON.stringify([context.provider, context.seasonId, context.leagueId, context.teamId]))}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
/** The stored lineups; empty when there are none or they can't be read, which reads as "not known". */
export function readShownLineups(storage: Pick<Storage, "getItem">, key: string): ShownLineups {
  try { const parsed = storeSchema.safeParse(JSON.parse(storage.getItem(key) ?? "null")); return parsed.success ? parsed.data : EMPTY; } catch { return EMPTY; }
}
const newest = (store: ShownLineups) => Object.values(store.days).flat().reduce((last, entry) => entry.shownAt > last ? entry.shownAt : last, "");

const started = (game: PlanningGame, now: number) => Boolean(game.startsAt) && Date.parse(game.startsAt!) <= now;
const playable = (game: PlanningGame) => ["scheduled", "live", "final"].includes(game.status);

/** Records the lineup on screen for every game that has not started. `shownAt` is when this lineup came on screen, not when
 * it was last drawn, so an older tab can't replace what a newer one showed. A started game's entry is never written again.
 * Only the manager's actual roster is recorded; a player whose spot differs from the no-move lineup is there (or not)
 * because of a move not made yet, so that spot is not known, and anything recorded for them earlier goes too. */
export function recordShownLineup(storage: Store, key: string, shown: { shownAt: string; now: number; roster: RosterEntry[]; players: PlanningPlayer[];
  games: PlanningGame[]; assignments: PlanningAssignment[]; noMoveAssignments: PlanningAssignment[] }): void {
  const store = readShownLineups(storage, key), days = structuredClone(store.days);
  const team = new Map(shown.players.map(player => [player.id, player.teamAbbreviation]));
  const slot = (rows: PlanningAssignment[], playerId: string, gameId: string) => rows.find(row => row.playerId === playerId && row.gameId === gameId)?.slotId ?? null;
  for (const game of shown.games) {
    if (!game.startsAt || game.status !== "scheduled" || started(game, shown.now) || !(Date.parse(shown.shownAt) < Date.parse(game.startsAt))) continue;
    const day = slateDay(game);
    for (const entry of shown.roster) {
      if (["IR", "IR+", "NA"].includes(entry.position) || team.get(entry.playerId) !== game.teamAbbreviation) continue;
      const rows = days[day] ??= [], index = rows.findIndex(row => row.playerId === entry.playerId && row.gameId === game.id);
      if (index >= 0 && Date.parse(rows[index].shownAt) >= Date.parse(shown.shownAt)) continue;
      if (index >= 0) rows.splice(index, 1);
      const slotId = slot(shown.assignments, entry.playerId, game.id);
      if (slotId === slot(shown.noMoveAssignments, entry.playerId, game.id) && rows.length < 60)
        rows.push({ playerId: entry.playerId, slotId, gameId: game.id, startsAt: game.startsAt, shownAt: shown.shownAt });
    }
  }
  const kept = Object.fromEntries(Object.entries(days).filter(([, rows]) => rows.length).sort(([a], [b]) => b.localeCompare(a)).slice(0, DAYS));
  if (JSON.stringify(kept) === JSON.stringify(store.days)) return;
  try {
    if (storage.getItem(key) === null) {
      const others = Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((name): name is string => Boolean(name?.startsWith(`${PREFIX}:`)))
        .sort((a, b) => newest(readShownLineups(storage, b)).localeCompare(newest(readShownLineups(storage, a))));
      for (const name of others.slice(LEAGUES - 1)) storage.removeItem(name);
    }
    storage.setItem(key, JSON.stringify({ version: 1, days: kept }));
  } catch { /* full or blocked storage: these lineups read as not known, and planning goes on */ }
}

export type LineupEvidence = { playerId: string; gameId: string; date: string; slotId: string | null; state: "confirmed" | "assumed" | "unknown"; shownAt?: string };
/** For each rostered player whose game on planning day `day` has started: the manager's own lock (confirmed), else the last
 * lineup shown before that puck drop (assumed), else unknown. Starts and days are the schedule's current ones: a game that
 * was moved later is open again, one moved to another day or called off leaves nothing behind, and a lineup shown after an
 * earlier new start is not a pre-lock lineup. */
export function startedLineup(store: ShownLineups, input: { day: string; now: number; roster: RosterEntry[]; players: PlanningPlayer[]; games: PlanningGame[]; locks: LockedAssignment[] }): LineupEvidence[] {
  const team = new Map(input.players.map(player => [player.id, player.teamAbbreviation])), rows = store.days[input.day] ?? [];
  const games = input.games.filter(game => playable(game) && slateDay(game) === input.day && (started(game, input.now) || game.status !== "scheduled"));
  return input.roster.filter(entry => !["IR", "IR+", "NA"].includes(entry.position)).flatMap(entry => games.filter(game => game.teamAbbreviation === team.get(entry.playerId)).map((game): LineupEvidence => {
    const at = { playerId: entry.playerId, gameId: game.id, date: game.date };
    const lock = input.locks.find(row => row.playerId === entry.playerId && row.date === game.date);
    if (lock) return { ...at, slotId: lock.slotId, state: "confirmed" };
    const seen = rows.find(row => row.playerId === entry.playerId && row.gameId === game.id);
    // A spot the manager has since given to someone else can't still be assumed.
    const taken = seen?.slotId != null && input.locks.some(row => row.date === game.date && row.slotId === seen.slotId);
    return seen && !taken && game.startsAt && Date.parse(seen.shownAt) < Date.parse(game.startsAt) ? { ...at, slotId: seen.slotId, state: "assumed", shownAt: seen.shownAt }
      : { ...at, slotId: null, state: "unknown" };
  }));
}

/** The manager's locks that confirm these assumed spots, bench ("he sat") included; any lock already there stays. */
export const confirmAssumed = (evidence: LineupEvidence[], locks: LockedAssignment[]): LockedAssignment[] => [...locks,
  ...evidence.filter(row => row.state === "assumed" && !locks.some(lock => lock.playerId === row.playerId && lock.date === row.date))
    .map(row => ({ date: row.date, playerId: row.playerId, slotId: row.slotId, source: "manager" as const }))];

/** A cleared or replaced roster takes its assumptions with it: entries for anyone no longer rostered are removed. */
export function clearShownLineups(storage: Store, key: string, roster: RosterEntry[]): void {
  const store = readShownLineups(storage, key), ids = new Set(roster.map(entry => entry.playerId));
  const days = Object.fromEntries(Object.entries(store.days).map(([day, rows]) => [day, rows.filter(row => ids.has(row.playerId))] as const).filter(([, rows]) => rows.length));
  if (JSON.stringify(days) === JSON.stringify(store.days)) return;
  try { if (Object.keys(days).length) storage.setItem(key, JSON.stringify({ version: 1, days })); else storage.removeItem(key); } catch { /* as above */ }
}
