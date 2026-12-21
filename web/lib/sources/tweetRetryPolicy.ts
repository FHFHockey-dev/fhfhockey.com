/**
 * When a failed tweet event runs again, and when it stops.
 *
 * claim_tweet_pipeline_job allows eight attempts and refuses a claim before next_attempt_at, so the whole schedule is
 * the seven waits below: attempts at 0, 1, 4, 13, 40, 121, 301 and 481 minutes, about eight hours end to end.
 */
export const TWEET_MAX_ATTEMPTS = 8;
const FIRST_WAIT_MINUTES = 1, WAIT_FACTOR = 3, LONGEST_WAIT_MINUTES = 180;

/** The wait after the given attempt (1-based) fails. */
export function tweetRetryDelayMs(attempt: number): number {
  return Math.min(FIRST_WAIT_MINUTES * WAIT_FACTOR ** (Math.max(1, attempt) - 1), LONGEST_WAIT_MINUTES) * 60_000;
}

/** `unknown` is retried exactly like `transient`; the separate name keeps unexplained failures visible. */
export type TweetFailureClass = "transient" | "permanent" | "unknown";
export type TweetFailureVerdict = { class: TweetFailureClass; reason: string };
export type TweetRetryEnd = "rejected" | "exhausted" | "day_closed";

// PostgreSQL cannot store this value at all: too long, out of range, an impossible date, or undecodable text. A check
// violation (23514) or a failed cast (22P02) is left out: a trigger, or a schema out of step with the code, raises those
// for every post, and a wrong "permanent" would end each one on its first attempt.
const REFUSED_VALUE = new Set(["22001", "22003", "22007", "22008", "22021", "22P05"]);
const DATABASE_BUSY = new Set(["40001", "40P01", "55P03", "57014", "57P01", "57P02", "57P03", "PGRST000", "PGRST001", "PGRST002", "PGRST003"]);
const NETWORK = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ETIMEDOUT", "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

const safe = (value: string) => /^[\w:.,-]{1,120}$/.test(value) ? value : "other";

/** Classify on structured fields. A message is read only for postgrest-js network errors, whose code is always "". */
export function classifyTweetFailure(error: unknown): TweetFailureVerdict {
  const value = (error && typeof error === "object" ? error : {}) as {
    code?: unknown; reason?: unknown; retryable?: unknown; name?: unknown; message?: unknown; status?: unknown; cause?: { code?: unknown };
    receipt?: { reasons?: unknown };
  };
  // Our own capture check names what it found and says whether identical inputs could ever pass.
  if (typeof value.reason === "string" && typeof value.retryable === "boolean") {
    if (value.retryable) return { class: "transient", reason: `capture:${safe(value.reason)}` };
    if (value.reason !== "unclassified") return { class: "permanent", reason: `capture:${safe(value.reason)}` };
    return { class: "unknown", reason: "capture:unclassified" };
  }
  const code = typeof value.code === "string" ? value.code : "";
  if (REFUSED_VALUE.has(code)) return { class: "permanent", reason: `database_value:${code}` };
  // Classes 08 (connection) and 53 (resources).
  if (DATABASE_BUSY.has(code) || /^(08|53)[0-9A-Z]{3}$/.test(code)) return { class: "transient", reason: `database_busy:${code}` };
  const network = [code, value.cause?.code].find((item) => typeof item === "string" && NETWORK.has(item));
  if (network) return { class: "transient", reason: `network:${network}` };
  if (value.name === "TimeoutError" || value.name === "AbortError") return { class: "transient", reason: "timeout" };
  if (value.name === "ForecastScheduleError") {
    return Array.isArray(value.receipt?.reasons) && value.receipt.reasons.includes("read_deadline")
      ? { class: "transient", reason: "timeout" } : { class: "unknown", reason: "forecast_schedule" };
  }
  if (typeof value.status === "number" && (value.status === 408 || value.status === 429 || value.status >= 500)) {
    return { class: "transient", reason: value.status === 429 ? "rate_limited" : `http_${value.status}` };
  }
  if (code) return { class: "unknown", reason: `code:${safe(code)}` };
  const message = typeof value.message === "string" ? value.message : "";
  if (/^(TimeoutError|AbortError): /.test(message)) return { class: "transient", reason: "timeout" };
  if (/^(TypeError|FetchError): /.test(message) && value.code === "" || value.name === "TypeError" && message === "fetch failed") {
    return { class: "transient", reason: "network" };
  }
  return { class: "unknown", reason: "unclassified" };
}

/**
 * What enrichment returned on the attempt that failed after it. The next attempt reuses it, so the report text, and
 * with it every report, snapshot and capture key, cannot change between attempts.
 */
export type TweetRetryEnrichment = { wrapper: unknown; quote?: unknown };
const PIN_KEY = "lineSourceRetryEnrichment";

export function pinTweetRetryPayload(rawPayload: unknown, pin: TweetRetryEnrichment): Record<string, unknown> {
  return { ...(rawPayload as Record<string, unknown> | null), [PIN_KEY]: pin };
}

/**
 * The event as intake stored it, and its pinned enrichment. The pin is removed because raw_payload is copied into the
 * snapshot whose exact content the derived evidence is checked against.
 */
export function takeTweetRetryPin<T extends { raw_payload: Record<string, unknown> }>(event: T): { event: T; pin: TweetRetryEnrichment | null } {
  // Shadow mode proves the stored payload byte for byte, so it must see the row untouched.
  if (process.env.TWEET_CLAIMS_MODE === "shadow" || !event.raw_payload?.[PIN_KEY]) return { event, pin: null };
  const { [PIN_KEY]: pin, ...rawPayload } = event.raw_payload;
  return { event: { ...event, raw_payload: rawPayload }, pin: pin as TweetRetryEnrichment };
}
