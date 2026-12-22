import { canEligibilityOccupySlot, normalizeEligibility } from "./eligibility";
import { calendarWeek, lineupPeriodAtDate } from "./planningDates";
import { expandActiveSlots } from "./slots";
import type { PlanningPlayer, PlanningWorkspace } from "./planningTypes";
import type { ActiveSlotType } from "./types";

/** The locks that still bind on RSO's day `today`: this Mon–Sun week's and later ones, and an earlier lock whose own lineup
 * window is still running. A matchup's older locks stay saved as its history and restrict nothing (TJ #333). */
export function currentLineupLocks<T extends { date: string }>(locks: readonly T[] | undefined,
  { rules, context }: Pick<PlanningWorkspace, "rules" | "context">, today: string): T[] {
  const from = calendarWeek(today).startDate;
  const window = (date: string) => rules.lineupMode === "weekly" ? lineupPeriodAtDate(date, rules.lineupPeriods, context.timeZone)?.id : undefined;
  const running = window(today);
  return (locks ?? []).filter(lock => lock.date >= from || running !== undefined && window(lock.date) === running);
}

/** Validate each effective lineup independently. Repeated evidence for the same seat is harmless. */
export function lineupLockProblem(
  { rules, context, lockedAssignments }: Pick<PlanningWorkspace, "rules" | "context" | "lockedAssignments">,
  players: ReadonlyMap<string, PlanningPlayer>,
): string | null {
  if (!lockedAssignments?.length) return null;

  // Use the optimizer's slot aliases, without expanding an untrusted save's counts into arrays.
  const slots = new Map<string, { type: ActiveSlotType; count: number }>();
  for (const [label, count] of Object.entries(rules.rosterSlots)) {
    if (!Number.isSafeInteger(count) || count <= 0) continue;
    const type = expandActiveSlots({ [label]: 1 }).activeSlots[0]?.type;
    if (type) slots.set(type, { type, count: (slots.get(type)?.count ?? 0) + count });
  }

  const windows = new Map<string, { playerSlots: Map<string, string | null>; slotOwners: Map<string, string> }>();
  for (const { playerId, slotId, date } of lockedAssignments) {
    const period = rules.lineupMode === "weekly" ? lineupPeriodAtDate(date, rules.lineupPeriods, context.timeZone) : undefined;
    const key = period ? `week:${period.id}` : `day:${date}`;
    if (!windows.has(key)) windows.set(key, { playerSlots: new Map(), slotOwners: new Map() });
    const { playerSlots, slotOwners } = windows.get(key)!;
    if ((playerSlots.has(playerId) && playerSlots.get(playerId) !== slotId)
      || (slotId !== null && slotOwners.has(slotId) && slotOwners.get(slotId) !== playerId)) {
      return period ? `Conflicting weekly locks in ${period.id}.` : `Conflicting daily locks on ${date}.`;
    }
    playerSlots.set(playerId, slotId);
    if (slotId === null) continue;
    const match = /^([A-Z]+)#([1-9]\d*)$/.exec(slotId);
    const slot = match && slots.get(match[1]);
    if (!slot || Number(match[2]) > slot.count) return `Locked slot ${slotId} does not exist on ${date}.`;
    const player = players.get(playerId);
    if (!player) return `Locked player ${playerId} on ${date} cannot be verified.`;
    const eligibility = normalizeEligibility(player.eligiblePositions);
    if (eligibility.playerClass !== player.playerClass || !canEligibilityOccupySlot(eligibility, slot.type)) {
      return `Locked player ${playerId} is not eligible for ${slotId} on ${date}.`;
    }
    slotOwners.set(slotId, playerId);
  }
  return null;
}
