const ROUTE = "/api/v1/db/update-players";
const PREFIX = "Failed to update ";

/**
 * update-players saves players and rosters, then runs the player sync; when the sync refuses, the whole job answers 400.
 * The sync raises CANONICAL_SYNC_FORGE_HOLD_LIMIT only after it has found every player's roster row saved by this same
 * run, so that receipt alone proves the rosters were saved. Every other sync refusal stays a failure, and says what its
 * receipt does not show.
 */
export function rosterSyncRefusal(parsed: {
  routePath: string | null; statusCode: number | null; responseIncomplete: boolean; error: string | null; response: unknown;
}): { rostersProven: boolean; note: string } | null {
  const { routePath, statusCode, responseIncomplete, error, response } = parsed;
  if (routePath !== ROUTE || statusCode !== 400 || responseIncomplete || error ||
      !response || typeof response !== "object" || Array.isArray(response)) return null;
  const { success, message } = response as Record<string, unknown>;
  if (success !== false || typeof message !== "string" || !message.startsWith(PREFIX)) return null;
  const cause = message.slice(PREFIX.length);
  if (cause === "CANONICAL_SYNC_FORGE_HOLD_LIMIT") {
    return { rostersProven: true, note: "Rosters saved; player sync skipped: it gave way to FORGE after its 1-second limit. No player was changed. It runs again with the next nightly job." };
  }
  if (/^CANONICAL_SYNC_[A-Z_]+$/.test(cause)) {
    return { rostersProven: false, note: `Player sync refused (${cause}); no player was changed. It stopped before confirming this run's roster rows, so this receipt does not prove the rosters were saved.` };
  }
  if (cause === "canceling statement due to lock timeout") {
    return { rostersProven: false, note: "A database lock timed out (canceling statement due to lock timeout). This receipt does not say which step stopped, so it does not prove the rosters were saved." };
  }
  return null;
}
