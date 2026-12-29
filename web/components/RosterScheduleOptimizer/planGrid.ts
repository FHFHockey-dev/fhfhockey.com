import type { PlanningAssignment } from "lib/rosterScheduleOptimizer/planningTypes";
import type { ActiveSlotInstance } from "lib/rosterScheduleOptimizer/types";
import { goalieStartsText, signedStarts } from "lib/rosterScheduleOptimizer/startCounts";
import type { PlanFacts, PlanDay, StartsNet } from "lib/rosterScheduleOptimizer/planFacts";

/** One add on the day it takes effect, with the player it drops. */
export type PlanMove = { stepId: string; spot: number; playerId: string; dropPlayerId: string | null; effectiveAt: string;
  /** Which add of its period this is, and how many the period allows; null when unknown or unlimited. */
  number: number; limit: number | null;
  /** Waiver claims can fail; other pickups need their availability checked again. */
  claim: boolean; recheck: boolean;
  /** The dropped player was added earlier by this same plan. */
  addedHere: boolean;
  /** Rostered share, when it is high enough that another team may claim the dropped player. */
  widelyRostered: number | null };
/** A plan laid over the optimized week. Every number is read from the evaluated plan (`planFacts`); nothing is added up here. */
export type PlanGrid = { facts: PlanFacts; days: Map<string, PlanDay>; moves: Map<string, PlanMove[]>;
  /** Date → player → the streaming spot he fills that day. */
  streamers: Map<string, Map<string, number>>; spots: number; timeZone: string;
  /** A category league has no fantasy points: only starts are compared. */
  pointsLeague: boolean;
  /** What a net leaves out, in words: unprojected starts (null: no points shown) and unknown goalie chances. Null when complete. */
  partialText: (playerIds: string[] | null, goalieIds?: string[]) => string | null; onMove?: (stepId: string) => void };

/** The full names of the buttons "Preview" and "Choose" (TJ, Dec 28, 2026), for screen readers: who comes in and who goes out. */
export const moveName = (does: "Preview" | "Choose", ins: string[], outs: string[] = []) => `${does} this move: ${[...ins.length ? [`${ins.join(", ")} in`] : [], ...outs.length ? [`${outs.join(", ")} out`] : []].join(", ")}`;
export const signed = (value: number, digits = 0) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;
export const signedPoints = (value: number | null) => value === null ? "unknown" : signed(Math.abs(value) < 0.05 ? 0 : value, 1);
/** What a points net leaves out: starts it changes for players with no projection, and a scored stat nothing projects. The
 * causes come from missingValues.ts (TJ #331). Null when the net is complete. */
export function partialNetText(playerIds: string[] | null, nameOf: (id: string) => string, causeOf?: (id: string) => string | null, without?: string | null, goalieIds: string[] = []): string | null {
  const names = (playerIds ?? []).map(id => { const cause = causeOf?.(id); return `${nameOf(id)}${cause && cause !== "No projection" ? ` (${cause})` : ""}`; });
  const parts = [...names.length ? [`leaves out starts with no projected points: ${names.length < 2 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}`] : [], ...without && playerIds ? [without] : [],
    ...goalieIds.length ? [`start chance not known for ${goalieIds.map(nameOf).join(", ")}`] : []];
  return parts.length ? `Partial: ${parts.join("; ")}` : null;
}
const oneStart = (value: number) => Math.round(Math.abs(value) * 100) === 100;
/** A net in starts: whole active games, and projected goalie starts under their own label (TJ #342). */
export function startsNet(games: number, starts: StartsNet | undefined, unit: "short" | "long" = "short"): string {
  if (!starts) return unit === "short" ? `${signed(games)} AGP` : `${signed(games)} active game${Math.abs(games) === 1 ? "" : "s"}`;
  const parts = [...starts.skaterGames || !starts.goalieStarts ? [startsNet(starts.skaterGames, undefined, unit)] : [],
    ...starts.goalieStarts ? [`${signedStarts(starts.goalieStarts)} ${unit === "short" ? `proj. G start${oneStart(starts.goalieStarts) ? "" : "s"}` : `projected goalie start${oneStart(starts.goalieStarts) ? "" : "s"}`}`] : []];
  return parts.join(", ");
}
/** A lineup's own starts, kept apart the same way; `G` is spelled out beside the Net gain and in the text for screen readers. */
export const startsTotal = (games: number, goalieStarts: number) => ({ shown: `${games} AGP${goalieStarts ? ` + ${goalieStartsText(goalieStarts).replace(/ projected goalie starts?$/, "")} G` : ""}`, full: `${games} active game${games === 1 ? "" : "s"}${goalieStarts ? `, ${goalieStartsText(goalieStarts)}` : ""}` })
/** High, mid and low thirds of a lineup's values; goalies are ranked apart because their scoring runs on another scale. */
export function pointTiers(values: ReadonlyArray<{ playerClass: string; value: number | null | undefined }>) {
  const cutoffs = new Map<string, [number, number]>();
  for (const playerClass of new Set(values.map(row => row.playerClass))) {
    const list = values.filter(row => row.playerClass === playerClass).map(row => row.value).filter((value): value is number => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
    if (list.length >= 3) cutoffs.set(playerClass, [list[Math.floor(list.length / 3)], list[Math.floor(2 * list.length / 3)]]);
  }
  return (playerClass: string, value: number): "high" | "mid" | "low" => { const cut = cutoffs.get(playerClass);
    return !cut || cut[0] === cut[1] ? "mid" : value >= cut[1] ? "high" : value < cut[0] ? "low" : "mid"; };
}
export const moveTime = (instant: string, timeZone: string) => new Date(instant).toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).replace(":00", "");
export const moveNote = (move: PlanMove) => move.claim ? "waiver claim, it may fail" : move.recheck ? "check availability first" : null;

/** Where each start is drawn. Slots of one position are interchangeable, so a streaming spot keeps one row in each position
 * it plays, at the bottom of that position's rows, and everyone else keeps theirs where they can. Display only: positions,
 * players and dates are the plan's, and a locked start stays in its own slot. A streamer who does not start that day is
 * drawn in his spot's row when it is free, marked as on the bench. */
export function planLanes(slots: readonly ActiveSlotInstance[], dates: readonly string[], assignments: readonly PlanningAssignment[], streamers: PlanGrid["streamers"]) {
  const at = new Map<string, PlanningAssignment>(), resting = new Map<string, string>(), lanes = new Set<string>();
  const groups = new Map<string, string[]>(), typeOf = new Map(slots.map(slot => [slot.id, slot.type as string]));
  for (const slot of slots) groups.set(slot.type, [...groups.get(slot.type) ?? [], slot.id]);
  const spotOf = (date: string, playerId: string) => streamers.get(date)?.get(playerId);
  /** Spot → date → the position it starts at. */
  const played = new Map<number, Map<string, string>>();
  for (const row of assignments) { const spot = spotOf(row.date, row.playerId), type = typeOf.get(row.slotId);
    if (spot !== undefined && type && dates.includes(row.date)) played.set(spot, new Map([...played.get(spot) ?? [], [row.date, type]])); }
  const laneOf = (spot: number, type: string) => { const ids = groups.get(type) ?? [], spots = [...played].filter(([, days]) => [...days.values()].includes(type)).map(([item]) => item).sort((a, b) => a - b);
    return ids[ids.length - spots.length + spots.indexOf(spot)] ?? null; };
  for (const [type, ids] of groups) {
    const usual = new Map<string, string>(), reserved = [...played.keys()].filter(spot => [...played.get(spot)!.values()].includes(type)).map(spot => laneOf(spot, type));
    reserved.forEach(id => id && lanes.add(id));
    for (const date of dates) {
      const rows = assignments.filter(row => row.date === date && ids.includes(row.slotId)), free = (id: string | null | undefined): id is string => Boolean(id) && !at.has(`${date}|${id}`);
      const put = (row: PlanningAssignment, id: string) => { at.set(`${date}|${id}`, row); if (spotOf(date, row.playerId) === undefined) usual.set(row.playerId, id); };
      const waiting = rows.filter(row => !row.locked || (put(row, row.slotId), false));
      const rest = waiting.filter(row => { const spot = spotOf(date, row.playerId), lane = spot === undefined ? null : laneOf(spot, type); if (!free(lane)) return true; put(row, lane); return false; });
      const moved = rest.filter(row => { const id = usual.get(row.playerId); if (!free(id)) return true; put(row, id); return false; });
      for (const row of moved) put(row, ids.find(id => free(id) && !reserved.includes(id)) ?? ids.find(id => free(id))!);
    }
  }
  for (const date of dates) for (const [playerId, spot] of streamers.get(date) ?? []) {
    if (assignments.some(row => row.date === date && row.playerId === playerId)) continue;
    const days = [...played.get(spot) ?? []].sort(([a], [b]) => a.localeCompare(b)), near = days.filter(([day]) => day < date).at(-1) ?? days.find(([day]) => day > date), lane = near && laneOf(spot, near[1]);
    if (lane && !at.has(`${date}|${lane}`)) resting.set(`${date}|${lane}`, playerId);
  }
  return { at, resting, lanes };
}

/** The strip's label in full, for the tooltip and screen readers: the strip itself is small and may be cut. */
export const spotLabel = (spot: number, spots: number, move?: PlanMove) => `Streaming spot${spots > 1 ? ` ${spot + 1}` : ""}: ${move ? stripLabel(spot, spots, move).toLowerCase().replace("/", " of ") : "held"}`;
/** The strip beside a streaming spot: its spot on held days, which add this is on move days. */
export const stripLabel = (spot: number, spots: number, move?: PlanMove) => move ? `${move.claim ? "CLAIM" : "ADD"} ${move.number}${move.limit === null ? "" : `/${move.limit}`}` : `STREAM${spots > 1 ? ` ${spot + 1}` : ""}`;
