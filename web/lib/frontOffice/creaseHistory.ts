import { resolveOfficialStarter, type CompletedTeamGame, type HistoryAppearance } from "lib/projections/goalie/historyLedger";
import { reconcileSchedule, type ScheduledGame } from "lib/socialShare/modules/creaseShift";
import { teamsInfo } from "lib/teamsInfo";

// One season and game type per ledger. The manual reader uses reviewed team dates
// and names. A stored NHL reader can use the same series with official goalie IDs.
type Start<T> = { team: string; date: string; starter: T | null; gameId?: number };
export const CREASE_WINDOW = 10;
export const CREASE_LOOKBACK = 5;

export function officialTeamStarts(team: string, scheduled: readonly ScheduledGame[],
  reported: readonly CompletedTeamGame[], appearances: readonly HistoryAppearance[]): Start<number>[] {
  const id = teamsInfo[team as keyof typeof teamsInfo]?.id;
  if (!id) return [];
  const schedule = scheduled.filter(g => g.homeTeamId === id || g.awayTeamId === id);
  const dates = new Map(schedule.map(g => [g.id, g.date]));
  if (dates.size !== schedule.length) throw new Error("Duplicate scheduled game.");
  const matching = reported.filter(g => g.team === team && dates.get(g.gameId) === g.date);
  const reconciled = reconcileSchedule(schedule, matching);
  const games = new Set(reconciled.games.map(g => g.gameId));
  if (games.size !== reconciled.games.length) throw new Error("Duplicate team result.");
  // A proven final with a missing report occupies its place in the window.
  // A scheduled game with no final evidence does not advance the clock.
  return schedule.filter(g => g.final).map(g => ({
    team, date: g.date, gameId: g.id,
    starter: games.has(g.id) ? resolveOfficialStarter(appearances.filter(a =>
      a.team === team && a.gameId === g.id && a.date === g.date)) : null,
  }));
}

export function rollingStartShare<T extends string | number>(team: string, goalie: T, ledger: readonly Start<T>[]) {
  const games = ledger.filter(g => g.team === team).sort((a, b) =>
    a.date.localeCompare(b.date) || (a.gameId ?? 0) - (b.gameId ?? 0));
  const points = [];
  let starts = 0, unresolved = 0;
  for (const [i, game] of games.entries()) {
    const expired = games[i - CREASE_WINDOW];
    if (game.starter === goalie) starts++;
    if (game.starter === null) unresolved++;
    if (expired?.starter === goalie) starts--;
    if (expired?.starter === null) unresolved--;
    if (i + 1 < CREASE_WINDOW) continue;
    points.push({ date: game.date, gameId: game.gameId, unresolved,
      starts: unresolved ? null : starts, percent: unresolved ? null : starts * 100 / CREASE_WINDOW });
  }
  const current = points.at(-1)?.percent ?? null;
  const previous = points.at(-1 - CREASE_LOOKBACK)?.percent ?? null;
  return { team, games: games.length, points, current, previous,
    changePp: current === null || previous === null ? null : current - previous };
}
export type CreaseHistory = ReturnType<typeof rollingStartShare>;
