import { planningDay, planningDayEnd, planningDayStart, slateDay } from "./planningDates";
import type { LeagueRules, PlanningGame } from "./planningTypes";

/** Blueprint D3, TJ #343: Today closes at the first game lock of RSO's day (3:00 a.m. to 3:00 a.m. New York) and a later
 * game never reopens it. This reads the schedule, rules and clock only; it plans nothing, so the page can close Today on
 * the minute without a new calculation. */
export type TodayWindow = {
  /** "unknown": a game today has no start time, so the first lock can't be told. "weekly": lineups are set once a week. */
  state: "open" | "closed" | "off" | "unknown" | "weekly";
  day: string;
  /** The first puck drop today, once known: when Today closes, or closed. */
  lockAt: string | null;
  reopensAt: string;
  /** Games still to start tonight after the lock; they count in Full Week only. */
  laterTonight: boolean;
  /** The next day with games in the planning dates; null when none is left. Its first game's time only once every start is known. */
  next: { day: string; firstGameAt: string | null } | null;
  /** Adds count from the next day, so no pickup can help today. `addBy` is the last moment to add for `next`. */
  nextDayAdds: boolean; addBy: string | null;
  /** What runs out before the next game: the current adds period, and the first waiver claim to clear. */
  addsEnd: { at: string; remaining: number | null } | null; waiversFrom: string | null;
};
type Game = Pick<PlanningGame, "id" | "date" | "startsAt" | "status">;
const time = (value: string | null | undefined) => Date.parse(value ?? "");

export function todayWindow(games: readonly Game[], rules: Pick<LeagueRules, "lineupMode" | "acquisitionTiming" | "acquisitionCost" | "periods">,
  now: Date, waiverClears: readonly string[] = []): TodayWindow {
  const day = planningDay(now.toISOString()), at = now.getTime(), slates = new Map<string, Game[]>();
  for (const game of games) if (game.status !== "cancelled" && game.status !== "postponed") slates.set(slateDay(game), [...slates.get(slateDay(game)) ?? [], game]);
  const first = (rows: Game[]) => rows.map(game => game.startsAt!).filter(value => Number.isFinite(time(value))).sort((a, b) => time(a) - time(b))[0] ?? null;
  const today = slates.get(day) ?? [], lockAt = first(today), begun = (game: Game) => game.status !== "scheduled" || time(game.startsAt) <= at;
  const nextDay = [...slates].filter(([date, rows]) => date > day && rows.some(game => game.status === "scheduled")).map(([date]) => date).sort()[0];
  const timed = (rows: Game[]) => rows.every(game => Number.isFinite(time(game.startsAt)));
  const next = nextDay ? { day: nextDay, firstGameAt: timed(slates.get(nextDay)!) ? first(slates.get(nextDay)!) : null } : null;
  const state = rules.lineupMode === "weekly" ? "weekly" : !today.length ? "off" : today.some(begun) ? "closed"
    : timed(today) ? "open" : "unknown";
  // Without every start time only what ends by the start of that day is sure to come before its first game.
  const until = !next ? NaN : next.firstGameAt ? time(next.firstGameAt) : time(planningDayStart(next.day)) + 1;
  const period = rules.periods.find(item => time(item.start) <= at && at < time(item.end));
  const cost = rules.acquisitionCost && rules.acquisitionCost > 0 ? rules.acquisitionCost : 1, left = period?.remaining == null || period.source === "unknown" ? null : Math.floor(period.remaining / cost);
  const nextDayAdds = rules.acquisitionTiming === "next_day";
  // A period ending with the next game's day still open costs nothing: that day's adds are the new period's.
  const addsEnd = state !== "open" && period && !period.unlimited && left !== 0 && time(period.end) < until ? { at: period.end, remaining: left } : null;
  return { state, day, lockAt, reopensAt: planningDayEnd(day), laterTonight: state === "closed" && today.some(game => !begun(game)), next, nextDayAdds,
    addBy: nextDayAdds && next ? planningDayStart(next.day) : null, addsEnd,
    waiversFrom: state === "open" ? null : [...waiverClears].filter(value => time(value) > at && time(value) < until).sort((a, b) => time(a) - time(b))[0] ?? null };
}
/** When the window next changes by itself: the first lock while open, otherwise the day turn. */
export const windowChangesAt = (window: TodayWindow) => time(window.state === "open" ? window.lockAt : window.reopensAt);
