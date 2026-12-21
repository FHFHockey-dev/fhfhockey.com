import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Gate for the lineCombinations-triggered per-game ingest (`skipIfComplete=true`).
 *
 * The skip predicate lives in SQL (`underlying_stats_game_is_current`): a game is
 * current only when its normalization manifest is `complete` and the summary
 * status row records that same normalization fingerprint. Every disagreement,
 * missing row or read failure means "ingest", never "skip".
 *
 * A singleton lease serializes the trigger's fan-out so concurrent per-game
 * invocations stop colliding on the statement-global normalization try-lock.
 * Lease problems never block a game: after the wait budget, or when the lease
 * RPC is unavailable, the game ingests anyway and the receipt says so.
 */

type RpcClient = Pick<SupabaseClient, "rpc" | "from">;

export const UNDERLYING_STATS_CURRENT_REASON = "underlying_stats_current";
// Outlives the 240 s function kill (and the trigger's 270 s request timeout is
// irrelevant once the function is dead), so a live ingest never loses the lease;
// a killed one frees it within 300 s. 300 is the SQL-side maximum.
export const INGEST_LEASE_TTL_SECONDS = 300;
export const INGEST_LEASE_WAIT_MS = 90_000;
const SHA256_HEX = /^[a-f0-9]{64}$/;

export type UnderlyingStatsGameGate =
  | {
      check: "current" | "stale";
      normalizationStatus: string | null;
      normalizationFingerprint: string | null;
      summaryFingerprint: string | null;
    }
  | { check: "unavailable" };

export async function readUnderlyingStatsGameGate(
  client: RpcClient,
  gameId: number,
): Promise<UnderlyingStatsGameGate> {
  try {
    const { data, error } = await client.rpc("underlying_stats_game_is_current", {
      p_game_id: gameId,
    });
    const row = Array.isArray(data) ? data[0] : null;
    if (error || Array.isArray(data) === false || data.length !== 1 || row == null ||
      typeof row.is_current !== "boolean") {
      return { check: "unavailable" };
    }
    return {
      check: row.is_current ? "current" : "stale",
      normalizationStatus: typeof row.normalization_status === "string" ? row.normalization_status : null,
      normalizationFingerprint:
        typeof row.normalization_fingerprint === "string" ? row.normalization_fingerprint : null,
      summaryFingerprint: typeof row.summary_fingerprint === "string" ? row.summary_fingerprint : null,
    };
  } catch {
    return { check: "unavailable" };
  }
}

export type IngestLeaseOutcome = "claimed" | "unclaimed" | "unavailable";

export async function acquireUnderlyingStatsIngestLease(
  client: RpcClient,
  args: {
    owner: string;
    waitMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
  },
): Promise<IngestLeaseOutcome> {
  const now = args.now ?? Date.now;
  const sleep = args.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = args.random ?? Math.random;
  const deadline = now() + (args.waitMs ?? INGEST_LEASE_WAIT_MS);
  while (true) {
    let claimed: boolean;
    try {
      const { data, error } = await client.rpc("claim_underlying_stats_ingest_lease", {
        p_owner: args.owner,
        p_ttl_seconds: INGEST_LEASE_TTL_SECONDS,
      });
      if (error || typeof data !== "boolean") return "unavailable";
      claimed = data;
    } catch {
      return "unavailable";
    }
    if (claimed) return "claimed";
    if (now() >= deadline) return "unclaimed";
    await sleep(1_000 + Math.floor(random() * 500));
  }
}

export async function releaseUnderlyingStatsIngestLease(client: RpcClient, owner: string) {
  try {
    await client.rpc("release_underlying_stats_ingest_lease", { p_owner: owner });
  } catch {
    // The 120 s TTL frees an unreleased lease.
  }
}

export type SummaryStatusRow = {
  gameId: number;
  normalizationFingerprint: unknown;
  normalizationVersion: unknown;
};

/** Best effort: a missing marker only means the next trigger call ingests again. */
export async function recordUnderlyingStatsSummaryStatus(
  client: RpcClient,
  rows: readonly SummaryStatusRow[],
): Promise<{ written: number; completedAt?: string; error?: string }> {
  const valid = rows.filter((row) =>
    Number.isSafeInteger(row.gameId) && row.gameId > 0 &&
    typeof row.normalizationFingerprint === "string" && SHA256_HEX.test(row.normalizationFingerprint) &&
    Number.isSafeInteger(row.normalizationVersion) && Number(row.normalizationVersion) > 0);
  if (valid.length === 0) return { written: 0 };
  // One stamp per batch upsert: it is the stored summaries_completed_at of every row written here.
  const completedAt = new Date().toISOString();
  try {
    const { error } = await (client.from("underlying_stats_summary_status") as any).upsert(
      valid.map((row) => ({
        game_id: row.gameId,
        normalization_fingerprint: row.normalizationFingerprint,
        normalization_version: row.normalizationVersion,
        summaries_completed_at: completedAt,
      })),
      { onConflict: "game_id" },
    );
    if (error) return { written: 0, error: "summary_status_write_failed" };
    return { written: valid.length, completedAt };
  } catch {
    return { written: 0, error: "summary_status_write_failed" };
  }
}
