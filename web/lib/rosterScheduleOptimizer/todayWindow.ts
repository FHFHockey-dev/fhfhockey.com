import { planningDay, planningDayEnd, planningDayStart, slateDay } from "./planningDates";
import type { LeagueRules, PlanningGame } from "./planningTypes";

/** Blueprint D3, TJ #343: Today closes at the first game lock of RSO's day (3:00 a.m. to 3:00 a.m. New York) and a later
 * game never reopens it. This reads the schedule, rules and clock only; it plans nothing, so the page can close Today on
 * the minute without a new calculation. `planDay`: the day the plan starts from, followed when it is later than today. */
export type TodayWindow = {
  /** "unknown": a game that day has no start time, so the first lock can't be told. "weekly": lineups are set once a week.
   * "ahead": a later day with games, which nothing can be used for yet. */
  state: "open" | "closed" | "off" | "unknown" | "weekly" | "ahead";
  /** RSO's day, or the later day the plan starts from (TJ, F-042); and how many games it has. */
  day: string; isToday: boolean; games: number;
  /** The first puck drop that day, once known: when Today closes, or closed. */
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
  now: Date, waiverClears: readonly string[] = [], planDay?: string): TodayWindow {
  const current = planningDay(now.toISOString()), day = planDay && planDay > current ? planDay : current, isToday = day === current, at = now.getTime(), slates = new Map<string, Game[]>();
  for (const game of games) if (game.status !== "cancelled" && game.status !== "postponed") slates.set(slateDay(game), [...slates.get(slateDay(game)) ?? [], game]);
  const first = (rows: Game[]) => rows.map(game => game.startsAt!).filter(value => Number.isFinite(time(value))).sort((a, b) => time(a) - time(b))[0] ?? null;
  const today = slates.get(day) ?? [], lockAt = first(today), begun = (game: Game) => game.status !== "scheduled" || time(game.startsAt) <= at;
  const nextDay = [...slates].filter(([date, rows]) => (isToday ? date > day : date >= day) && rows.some(game => game.status === "scheduled")).map(([date]) => date).sort()[0];
  const timed = (rows: Game[]) => rows.every(game => Number.isFinite(time(game.startsAt)));
  const next = nextDay ? { day: nextDay, firstGameAt: timed(slates.get(nextDay)!) ? first(slates.get(nextDay)!) : null } : null;
  const state = rules.lineupMode === "weekly" ? "weekly" : !today.length ? "off" : isToday && today.some(begun) ? "closed"
    : !timed(today) ? "unknown" : isToday ? "open" : "ahead";
  // Without every start time only what ends by the start of that day is sure to come before its first game.
  const until = !next ? NaN : next.firstGameAt ? time(next.firstGameAt) : time(planningDayStart(next.day)) + 1;
  const period = rules.periods.find(item => time(item.start) <= at && at < time(item.end));
  const cost = rules.acquisitionCost && rules.acquisitionCost > 0 ? rules.acquisitionCost : 1, left = period?.remaining == null || period.source === "unknown" ? null : Math.floor(period.remaining / cost);
  const nextDayAdds = rules.acquisitionTiming === "next_day";
  // A period ending with the next game's day still open costs nothing: that day's adds are the new period's.
  const addsEnd = isToday && state !== "open" && period && !period.unlimited && left !== 0 && time(period.end) < until ? { at: period.end, remaining: left } : null;
  return { state, day, isToday, games: new Set(today.map(game => game.id)).size, lockAt, reopensAt: planningDayEnd(current), laterTonight: state === "closed" && today.some(game => !begun(game)), next, nextDayAdds,
    addBy: nextDayAdds && next ? planningDayStart(next.day) : null, addsEnd,
    waiversFrom: !isToday || state === "open" ? null : [...waiverClears].filter(value => time(value) > at && time(value) < until).sort((a, b) => time(a) - time(b))[0] ?? null };
}
/** When the window next changes by itself: the first lock while open, otherwise the day turn. */
export const windowChangesAt = (window: TodayWindow) => time(window.state === "open" ? window.lockAt : window.reopensAt);
