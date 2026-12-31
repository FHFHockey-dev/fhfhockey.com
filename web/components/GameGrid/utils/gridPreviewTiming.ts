import { isValid, parseISO } from "date-fns";
import type { GameData } from "lib/NHL/types";
import { isRegularScheduleGame } from "./helper";

export function validGameDate(value?: string) {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) && isValid(parseISO(value)) ? value : null;
}

export function gridGameState(game: GameData) {
  const states = [game.gameScheduleState, game.gameState].map(state => state?.toUpperCase());
  if (states.some(state => state === "PPD" || state === "POSTPONED")) return "Postponed";
  if (states.some(state => ["CNCL", "CANCELLED", "CANCELED"].includes(state ?? ""))) return "Cancelled";
  if (["FINAL", "OFF", "OVER"].includes(game.gameState?.toUpperCase() ?? "")) return "Completed";
  if (["LIVE", "CRIT", "IN_PROGRESS"].includes(game.gameState?.toUpperCase() ?? "")) return "In progress";
  if (game.gameState?.toUpperCase() === "PRE") return "Pregame";
  if (["FUT", "SCHEDULED"].includes(game.gameState?.toUpperCase() ?? "")) return "Scheduled";
  return "Game state unavailable";
}

/** A date alone (or a timestamp without its zone) is not a proven puck-drop time. */
export function gridStartMillis(value?: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ||
      !validGameDate(value.slice(0, 10))) return NaN;
  return Date.parse(value);
}

/** The NHL's TBD state overrides even a valid-looking stand-in timestamp. */
export function gridGameStart(game: GameData) {
  return game.gameScheduleState?.toUpperCase() === "TBD" ? NaN : gridStartMillis(game.startTimeUTC);
}

export type GridPreviewEntry = { game: GameData; date: string; inferred: boolean; slotDate?: string };
export type ResolvedGridPreview<T extends GridPreviewEntry> = T & { conflicted: boolean };

export function isKnownUntimedGame(entry: ResolvedGridPreview<GridPreviewEntry>) {
  const state = gridGameState(entry.game);
  return !entry.inferred && !entry.conflicted &&
    (state === "Scheduled" || state === "Pregame") &&
    !Number.isFinite(gridGameStart(entry.game));
}

/** Display-only: do not use this to change Week Score or the shared regular-season predicate. */
export function resolveGridPreviewCopies<T extends GridPreviewEntry>(entries: readonly T[], checkedAt = Date.now()) {
  const groups = new Map<number, T[]>();
  entries.forEach(entry => groups.set(entry.game.id, [...(groups.get(entry.game.id) ?? []), entry]));
  const selected: ResolvedGridPreview<T>[] = [];
  const postponed: T[] = [];
  for (const snapshots of groups.values()) {
    // Contradicting snapshots of the same known game date are not evidence
    // of a new confirmed time. Inactive takes priority, then explicit TBD,
    // regardless of insertion order or which calendar slot carried the copy.
    const caution = (entry: T) => {
      const state = gridGameState(entry.game);
      if (state === "Postponed" || state === "Cancelled") return 2;
      return entry.game.gameScheduleState?.toUpperCase() === "TBD" ? 1 : 0;
    };
    const cautions = new Map<string, number>();
    for (const entry of snapshots) {
      if (!entry.inferred) cautions.set(entry.date, Math.max(cautions.get(entry.date) ?? 0, caution(entry)));
    }
    const copies = snapshots.filter(entry => entry.inferred || caution(entry) === cautions.get(entry.date));
    const active = copies.filter(entry => isRegularScheduleGame(entry.game) &&
      !["Postponed", "Cancelled"].includes(gridGameState(entry.game)));
    const datedCopies = copies.filter(entry => entry.game.gameType === 2 && !entry.inferred);
    const latestDated = datedCopies.map(entry => entry.date).sort().at(-1);
    // A game may move earlier: the later date may be the inactive one.
    const latestActive = datedCopies.filter(entry => active.includes(entry)).map(entry => entry.date).sort().at(-1);
    // An elapsed, still-FUT/PRE copy cannot prove a replacement when this
    // same ID has a known later date. Keep actual finished/in-progress
    // observations and competing future times for the conflict check.
    const regular = active.filter(entry => {
      const state = gridGameState(entry.game);
      const start = gridGameStart(entry.game);
      return !(latestDated && !entry.inferred && entry.date < latestDated &&
        (state === "Scheduled" || state === "Pregame") &&
        Number.isFinite(start) && Number.isFinite(checkedAt) && start <= checkedAt);
    });
    const timed = new Map<string, T>();
    for (const entry of regular) {
      const start = gridGameStart(entry.game);
      if (!entry.inferred && Number.isFinite(start) && gridGameState(entry.game) !== "Game state unavailable") {
        const key = entry.date + "/" + start;
        // Repeated identical snapshots are one game; prefer the matching calendar slot.
        const previous = timed.get(key);
        if (!previous || (entry.slotDate === entry.date && previous.slotDate !== previous.date)) timed.set(key, entry);
      }
    }
    const soleTimed = timed.size === 1 ? timed.values().next().value : undefined;
    // A sole timed copy can be the moved-up replacement; only a later
    // active date, not an inactive original, leaves that time unproven.
    const uniqueReplacement = soleTimed && (!latestActive || soleTimed.date >= latestActive) ? soleTimed : undefined;
    if (!uniqueReplacement) {
      const oldDates = new Set<string>();
      for (const entry of copies) {
        if (entry.game.gameType !== 2 || gridGameState(entry.game) !== "Postponed" || oldDates.has(entry.date)) continue;
        oldDates.add(entry.date);
        postponed.push(entry);
      }
    }
    if (uniqueReplacement) {
      selected.push({ ...uniqueReplacement, conflicted: false });
      continue;
    }
    if (!regular.length) continue;
    // The same ID with competing dated copies is not a confirmed replacement.
    const signatures = new Set(regular.map(entry => entry.date + "/" +
      (Number.isFinite(gridGameStart(entry.game)) ? gridGameStart(entry.game) : "untimed")));
    const ordered = [...regular].sort((a, b) => a.date.localeCompare(b.date) ||
      Number(b.slotDate === b.date) - Number(a.slotDate === a.date));
    const pendingStates = ["Scheduled", "Pregame", "Game state unavailable"];
    const representative = ordered.find(entry => entry.date === latestDated && !entry.inferred && pendingStates.includes(gridGameState(entry.game))) ??
      ordered.find(entry => pendingStates.includes(gridGameState(entry.game))) ?? ordered[0];
    selected.push({ ...representative, conflicted: signatures.size > 1 || timed.size > 1 || !!soleTimed });
  }
  return { selected, postponed };
}
