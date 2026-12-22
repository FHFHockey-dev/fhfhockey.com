import {
  isFinalGameState,
  isLiveGameState,
} from "components/HomePage/homepageGameFormatting";
import { zonedParts } from "components/HomePage/homepageTime";

/** The score fields the homepage refreshes while games are live; nothing else about a game changes. */
export type LiveScore = {
  id: number;
  gameState: string;
  gameScheduleState?: string;
  startTimeUTC?: string;
  clock: { timeRemaining?: string; inIntermission?: boolean } | null;
  periodDescriptor: { number: number; periodType?: string } | null;
  homeTeam: { score?: number; sog?: number };
  awayTeam: { score?: number; sog?: number };
};

const MINUTE = 60_000;
const CHECK_STEP = 5 * MINUTE;
const MAX_CHECKS = 6;

const easternDate = (now: number, daysAgo: number) => {
  const { year, month, day } = zonedParts(new Date(now), "America/New_York");
  return new Date(Date.UTC(year, month - 1, day - daysAgo)).toISOString().slice(0, 10);
};

/**
 * Only today's and yesterday's Eastern dates can hold a game in progress (late
 * games run past midnight), so no other date is worth an NHL call.
 */
export const isLiveSlateDate = (date: string, now: number) =>
  date === easternDate(now, 0) || date === easternDate(now, 1);

/** Every game on this date is over. */
export const isPastSlateDate = (date: string, now: number) => date < easternDate(now, 1);

const side = (team: any) => ({
  ...(typeof team?.score === "number" ? { score: team.score } : {}),
  ...(typeof team?.sog === "number" ? { sog: team.sog } : {}),
});

/** The server's time, but never ahead of this device's clock, which freshness checks would call stale. */
export const notAhead = (iso: string) =>
  Date.parse(iso) > Date.now() ? new Date().toISOString() : iso;

/** Reads the NHL's `/v1/score/{date}` body. A live game without a score or period is left out, never guessed. */
export function parseLiveScores(body: any): LiveScore[] | null {
  if (!Array.isArray(body?.games)) return null;
  return body.games.flatMap((game: any): LiveScore[] => {
    if (typeof game?.id !== "number" || typeof game.gameState !== "string") return [];
    const period = game.periodDescriptor?.number ?? game.period;
    const score: LiveScore = {
      id: game.id,
      gameState: game.gameState,
      gameScheduleState: game.gameScheduleState,
      startTimeUTC: game.startTimeUTC,
      clock: game.clock
        ? { timeRemaining: game.clock.timeRemaining, inIntermission: game.clock.inIntermission }
        : null,
      periodDescriptor:
        typeof period === "number"
          ? { number: period, periodType: game.periodDescriptor?.periodType ?? "REG" }
          : null,
      homeTeam: side(game.homeTeam),
      awayTeam: side(game.awayTeam),
    };
    const started = isLiveGameState(score.gameState) || isFinalGameState(score.gameState);
    if (started && (score.homeTeam.score == null || score.awayTeam.score == null)) return [];
    return isLiveGameState(score.gameState) && !score.periodDescriptor ? [] : [score];
  });
}

/** Not started, not finished, and still on the schedule at a known time. */
const pendingStart = (game: any): number | null => {
  if (isLiveGameState(game?.gameState) || isFinalGameState(game?.gameState)) return null;
  if ((game?.gameScheduleState ?? "OK") !== "OK") return null;
  const start = Date.parse(game?.startTimeUTC);
  return Number.isFinite(start) ? start : null;
};

const isLiveOrDue = (game: any, now: number) => {
  const start = pendingStart(game);
  return isLiveGameState(game?.gameState) || (start !== null && start <= now);
};

function applyScore(game: any, score: LiveScore, updatedAt: string) {
  const {
    scoreNotUpdatedSince: _since, timeRemaining: _time, inIntermission: _intermission, period: _period, periodType: _type, ...kept
  } = game;
  const live = isLiveGameState(score.gameState);
  const finished = isFinalGameState(score.gameState) && !isFinalGameState(game.gameState);
  let analytics = game.analytics;
  if (finished && analytics) {
    // Totals stored part-way through a game are not its final totals.
    const { homeXg, awayXg, xgUpdatedAt, homeShotsOnGoal, awayShotsOnGoal, shotsUpdatedAt, ...rest } = analytics;
    analytics = rest;
  }
  // Shots are replaced only as a pair (rule 23).
  if ((live || finished) && score.homeTeam.sog != null && score.awayTeam.sog != null) {
    analytics = {
      gameId: game.id,
      ...analytics,
      homeShotsOnGoal: score.homeTeam.sog,
      awayShotsOnGoal: score.awayTeam.sog,
      shotsUpdatedAt: notAhead(updatedAt),
    };
  }
  const team = (held: any, next: LiveScore["homeTeam"]) =>
    next.score == null ? held : { ...held, score: next.score };
  return {
    ...kept,
    gameState: score.gameState,
    gameScheduleState: score.gameScheduleState ?? game.gameScheduleState,
    startTimeUTC: score.startTimeUTC ?? game.startTimeUTC,
    clock: score.clock,
    periodDescriptor: score.periodDescriptor,
    homeTeam: team(game.homeTeam, score.homeTeam),
    awayTeam: team(game.awayTeam, score.awayTeam),
    analytics,
  };
}

/**
 * Puts fresh scores on the games already shown. A game that is live or should have
 * started but is not in the answer keeps its last values, marked with their time.
 * `allMissing` means no such game was refreshed, so the slate is not updated either.
 */
export function applyLiveScores(
  games: any[],
  scores: LiveScore[],
  updatedAt: string,
  heldSince: string,
): { games: any[]; allMissing: boolean } {
  const byId = new Map(scores.map((score) => [score.id, score]));
  const wanted = games.filter((game) => isLiveOrDue(game, Date.parse(updatedAt)));
  return {
    allMissing: wanted.length > 0 && !wanted.some((game) => byId.has(game.id)),
    games: games.map((game) => {
      const score = byId.get(game.id);
      if (score) return applyScore(game, score, updatedAt);
      return wanted.includes(game)
        ? { ...game, scoreNotUpdatedSince: game.scoreNotUpdatedSince ?? heldSince }
        : game;
    }),
  };
}

/**
 * When to ask for scores next, or null for never. Every minute while a game is live,
 * waiting up to five minutes after repeated failures. Before that, only 5, 10 … 30
 * minutes after each scheduled start, because pucks drop some minutes late.
 */
export function nextLiveCheckAt(games: any[], lastAttemptAt: number, failures: number): number | null {
  const earliest = lastAttemptAt + Math.min(2 ** Math.max(failures - 1, 0), 5) * MINUTE;
  if (games.some((game) => isLiveGameState(game?.gameState))) return earliest;
  const checks = games.flatMap((game) => {
    const start = pendingStart(game);
    if (start === null) return [];
    const step = Math.max(1, Math.floor((lastAttemptAt - start) / CHECK_STEP) + 1);
    return step > MAX_CHECKS ? [] : [start + step * CHECK_STEP];
  });
  return checks.length ? Math.max(Math.min(...checks), earliest) : null;
}

/** On return to the tab: over a minute old, and a game is live or should have started. */
export const isLiveRefreshDue = (games: any[], lastAttemptAt: number, now: number) =>
  now - lastAttemptAt > MINUTE && games.some((game) => isLiveOrDue(game, now));
