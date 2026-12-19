/**
 * FORGE publication holds (TJ, 2026-12-19). On 12-19 the rolling pipeline's
 * goalie step failed twice (32/32 NHL team-log fetches refused), yet
 * run-projection-v2 still finalized seven editions `succeeded` on goalie start
 * priors last written 12-16, and every reader served them as current.
 *
 * A held edition keeps its rows for diagnosis but is never promoted: it
 * finalizes `failed`, with `metrics.publication = { status: "degraded", holds }`.
 * Every reader already skips non-`succeeded` runs (the bridge, the API helpers,
 * the Starter Board and pregame publication SQL), so a held edition fails
 * closed and readers keep the date's last good edition. No migration is needed.
 */

export const FORGE_PUBLICATION_HOLDS = [
  /** The pipeline's goalie step for this run failed: today's goalie start priors were not written. */
  "goalie_step_failed",
  /** Goalie start priors exist for every scheduled game, but some game's newest rows are too old for this run. */
  "goalie_start_priors_stale",
  /** Some (not all) scheduled games have no goalie start priors. All missing stays a blocking preflight FAIL. */
  "goalie_start_priors_missing_games",
] as const;

export type ForgePublicationHold = (typeof FORGE_PUBLICATION_HOLDS)[number];

export type ForgePublicationRecord = {
  status: "degraded";
  holds: ForgePublicationHold[];
  held_at: string;
};

/** Goalie start priors written more than this long before the run are stale. The goalie step writes them for
 * the run date and the days ahead each morning, so a good run's priors are minutes old; a day-old set means
 * that morning's step did not write. */
export const GOALIE_PRIOR_MAX_AGE_HOURS = 30;

const HOLD_SET = new Set<string>(FORGE_PUBLICATION_HOLDS);

/** Known holds from a comma-separated query value, in canonical order; unknown tokens are ignored. */
export function parsePublicationHoldParam(value: unknown): ForgePublicationHold[] {
  const raw = Array.isArray(value) ? value.join(",") : typeof value === "string" ? value : "";
  const tokens = new Set(raw.split(",").map((token) => token.trim()).filter((token) => HOLD_SET.has(token)));
  return FORGE_PUBLICATION_HOLDS.filter((hold) => tokens.has(hold));
}

export function mergePublicationHolds(...lists: Array<readonly string[] | undefined>): ForgePublicationHold[] {
  const tokens = new Set(lists.flatMap((list) => list ?? []));
  return FORGE_PUBLICATION_HOLDS.filter((hold) => tokens.has(hold));
}

/** The final `forge_runs.status` and the publication record for a finished (not timed-out) run. */
export function forgeRunPublication(args: { timedOut: boolean; holds?: readonly string[]; now?: Date }): {
  status: "succeeded" | "failed";
  publication: ForgePublicationRecord | null;
} {
  if (args.timedOut) return { status: "failed", publication: null };
  const holds = mergePublicationHolds(args.holds);
  if (!holds.length) return { status: "succeeded", publication: null };
  return { status: "failed", publication: { status: "degraded", holds, held_at: (args.now ?? new Date()).toISOString() } };
}

export type GoaliePriorRow = { game_id: number | string | null; updated_at?: string | null };

/**
 * Holds from the goalie start priors of a run's scheduled games. A date with no scheduled games needs none (a true
 * no-games date). Missing priors for every game is the blocking `goalie_start_priors_v2` FAIL, not a hold. Past
 * dates (backfills and replays) are never held: their priors are old by nature, and they passed before the gate.
 */
export function goaliePriorPublicationHolds(args: {
  asOfDate: string;
  scheduledGameIds: number[];
  rows: GoaliePriorRow[];
  now: Date;
  maxAgeHours?: number;
}): { holds: ForgePublicationHold[]; staleGameIds: number[]; missingGameIds: number[]; oldestLatestAt: string | null } {
  const empty = { holds: [], staleGameIds: [], missingGameIds: [], oldestLatestAt: null };
  if (!args.scheduledGameIds.length || !args.rows.length) return empty;
  const latest = new Map<number, number>();
  for (const row of args.rows) {
    const gameId = Number(row.game_id);
    if (!Number.isSafeInteger(gameId)) continue;
    const at = row.updated_at ? Date.parse(row.updated_at) : Number.NaN;
    const value = Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
    latest.set(gameId, Math.max(latest.get(gameId) ?? Number.NEGATIVE_INFINITY, value));
  }
  // Past slates (backfills, replays) are judged as before the gate: never held. Past means before today's Eastern
  // date, so an evening rerun after 00:00Z still checks its own slate's priors.
  if (args.asOfDate < easternDate(args.now)) return empty;
  const missingGameIds = args.scheduledGameIds.filter((id) => !latest.has(id));
  const cutoff = args.now.getTime() - (args.maxAgeHours ?? GOALIE_PRIOR_MAX_AGE_HOURS) * 3_600_000;
  const present = args.scheduledGameIds.filter((id) => latest.has(id));
  const staleGameIds = present.filter((id) => latest.get(id)! < cutoff);
  const oldest = present.length ? Math.min(...present.map((id) => latest.get(id)!)) : null;
  const holds: ForgePublicationHold[] = [];
  if (staleGameIds.length) holds.push("goalie_start_priors_stale");
  if (missingGameIds.length) holds.push("goalie_start_priors_missing_games");
  return {
    holds,
    staleGameIds,
    missingGameIds,
    oldestLatestAt: oldest != null && Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
  };
}

function easternDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(now);
}
