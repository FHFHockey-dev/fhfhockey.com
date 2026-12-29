import { useEffect, useState } from "react";
import { z } from "zod";
import type { TeamGameTotals } from "lib/gameGridForecasts/teamCategoryTotals";

/** readAt is when the server read the numbers; a page left open must never pass them off as newer. */
export type TeamForecasts = { status: "loading" | "ready" | "unavailable"; games: TeamGameTotals[];
  readAt: string | null };

const count = z.number().int().nonnegative();
const category = z.object({ value: z.number().finite().nonnegative().nullable(),
  status: z.enum(["total", "partial", "unavailable", "no_forecast"]), counted: count, expected: count, missing: z.number().int(),
  duplicates: count, reason: z.literal("conflicting_lines").optional() });
const replySchema = z.object({ status: z.enum(["ok", "unavailable"]), generatedAt: z.string(),
  games: z.array(z.object({ gameId: z.number().int(), date: z.string(), startsAt: z.string(), teamId: z.number().int().nullable(),
    team: z.string(), opponent: z.string(),
    edition: z.object({ date: z.string(), issuedAt: z.string(),
      state: z.enum(["current", "pending", "last_good", "held", "failed", "unknown", "unavailable"]) }).nullable(),
    ruledOut: z.array(z.object({ name: z.string(), when: z.literal("at_forecast") })),
    categories: z.object({ G: category, A: category, SOG: category, PPP: category, HIT: category, BLK: category, PIM: category }),
  })).max(400) });

const loading: TeamForecasts = { status: "loading", games: [], readAt: null };
const unavailable: TeamForecasts = { status: "unavailable", games: [], readAt: null };

/** One read of the shared team totals per visit, once the schedule is ready. It never repeats by itself: the reply
 * covers every upcoming game, so switching weeks or opening a team needs no further read. */
export default function useTeamForecasts(enabled: boolean) {
  const [wanted, setWanted] = useState(enabled);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<TeamForecasts>(loading);
  const [, setTick] = useState(0);
  if (enabled && !wanted) setWanted(true);

  useEffect(() => {
    if (!wanted) return;
    let current = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    setState(loading);
    void (async () => {
      try {
        const response = await fetch("/api/v1/forge/team-categories", { signal: controller.signal });
        if (!response.ok) throw new Error("status");
        const reply = replySchema.parse(await response.json());
        // An "unavailable" answer is a failed read or no interim forecast, never "no forecast for this game".
        if (current) setState(reply.status === "ok"
          ? { status: "ready", games: reply.games as TeamGameTotals[], readAt: reply.generatedAt } : unavailable);
      } catch {
        if (current) setState(unavailable);
      } finally {
        clearTimeout(timeout);
      }
    })();
    return () => { current = false; clearTimeout(timeout); controller.abort(); };
  }, [wanted, attempt]);

  // Keep the visible age current even after the page has been open for hours. Never refresh data on a timer.
  useEffect(() => {
    if (state.status !== "ready" || !state.games.length) return;
    const clock = setInterval(() => setTick(value => value + 1), 60_000);
    return () => clearInterval(clock);
  }, [state]);

  // Rerender at the next puck drop, so a started game leaves, and an hour after the read, so it is called old. No read.
  const now = Date.now();
  const nextChange = Math.min(...[...state.games.map(game => Date.parse(game.startsAt)), Date.parse(state.readAt ?? "") + 3_600_000]
    .filter(at => at > now));
  useEffect(() => {
    if (!Number.isFinite(nextChange)) return;
    const timer = setTimeout(() => setTick(value => value + 1), Math.min(2_000_000_000, Math.max(1, nextChange - Date.now())));
    return () => clearTimeout(timer);
  }, [nextChange]);

  return { ...state, checkedAt: new Date(now).toISOString(), retry: () => { setState(loading); setAttempt(value => value + 1); } };
}
