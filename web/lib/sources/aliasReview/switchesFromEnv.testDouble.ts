// Test double for lib/featureSwitches (vi.mock). It maps the retired alias env keys onto the "alias.grouped" row, so
// the existing alias tests keep their setup. Never imported by application code.
export async function getSwitch(key: string) {
  if (key !== "alias.grouped" || process.env.PLAYER_ALIAS_GROUPED_REVIEW_ENABLED !== "true") return { on: false, payload: null };
  const payload: Record<string, unknown> = { writes: process.env.PLAYER_ALIAS_GROUPED_REPLAY_POST_READY === "true" };
  if (process.env.PLAYER_ALIAS_PROJECTED_READER_ORIGIN !== undefined) payload.readerOrigin = process.env.PLAYER_ALIAS_PROJECTED_READER_ORIGIN;
  return { on: true, payload };
}
export const FEATURE_SWITCHES = {};
export const SWITCH_CACHE_TTL_MS = 30_000;
export const SWITCH_READ_TIMEOUT_MS = 2_000;
