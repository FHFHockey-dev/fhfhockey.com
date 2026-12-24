const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;

// The day's rows arrive in parts: scores from 11:00 to 11:16 UTC (vercel.json),
// skater trends at 12:00 UTC (job 392). The window ends at 13:00 to leave room
// for a late run. Move it when either job moves.
const WRITES_START = 11 * 60 * MINUTE;
const WRITES_END = 13 * 60 * MINUTE;

/**
 * Cache-Control for a trends reply that has rows. While the day's rows are being
 * written a copy lives for a minute. Otherwise it is shared for 15 minutes, then
 * for up to an hour while a fresh one is computed, but never into the next window.
 */
export function trendsCacheControl(nowMs = Date.now()): string {
  const second = Math.floor(nowMs / 1000) % DAY;
  if (second >= WRITES_START && second < WRITES_END) {
    return "s-maxage=60, stale-while-revalidate=0";
  }
  const untilWrites = (WRITES_START - second + DAY) % DAY;
  const fresh = Math.min(15 * MINUTE, Math.max(MINUTE, untilWrites));
  const stale = Math.min(60 * MINUTE, Math.max(0, untilWrites - fresh));
  return `s-maxage=${fresh}, stale-while-revalidate=${stale}`;
}
