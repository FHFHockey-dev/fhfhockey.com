import { describe, expect, it } from "vitest";
import { classifyTweetFailure, TWEET_MAX_ATTEMPTS, tweetRetryDelayMs } from "./tweetRetryPolicy";

const coded = (code: string, message = "x") => Object.assign(new Error(message), { code });

describe("tweet retry policy", () => {
  it("spaces eight attempts over about eight hours", () => {
    const waits = Array.from({ length: TWEET_MAX_ATTEMPTS - 1 }, (_, index) => tweetRetryDelayMs(index + 1) / 60_000);
    expect(waits).toEqual([1, 3, 9, 27, 81, 180, 180]);
    expect(waits.reduce((sum, wait) => sum + wait, 0)).toBe(481);
  });

  it.each([
    ["a refused capture value", Object.assign(coded("P0001"), { reason: "observation_status_invalid:observed", retryable: false }), "permanent", "capture:observation_status_invalid:observed"],
    ["a capture ahead of the clock", Object.assign(coded("P0001"), { reason: "watermark_in_future", retryable: true }), "transient", "capture:watermark_in_future"],
    ["an unexplained capture refusal", Object.assign(coded("P0001"), { reason: "unclassified", retryable: false }), "unknown", "capture:unclassified"],
    ["text that cannot be stored", coded("22P05"), "permanent", "database_value:22P05"],
    ["a statement timeout", coded("57014"), "transient", "database_busy:57014"],
    ["a deadlock", coded("40P01"), "transient", "database_busy:40P01"],
    ["too many connections", coded("53300"), "transient", "database_busy:53300"],
    ["PostgREST without a database", { code: "PGRST002", message: "x" }, "transient", "database_busy:PGRST002"],
    ["a postgrest-js network error", { code: "", message: "TypeError: fetch failed", details: "", hint: "" }, "transient", "network"],
    ["a raw network error", Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }), "transient", "network:ECONNRESET"],
    ["an aborted request", new DOMException("aborted", "TimeoutError"), "transient", "timeout"],
    ["a gateway error", { status: 503, message: "x" }, "transient", "http_503"],
    ["a rate limit", { status: 429, message: "x" }, "transient", "rate_limited"],
    // These can be cured by a migration, a deploy or another row, so they are never called permanent.
    ["a check violation", coded("23514"), "unknown", "code:23514"],
    ["a failed cast", coded("22P02"), "unknown", "code:22P02"],
    ["a missing column", coded("42703"), "unknown", "code:42703"],
    ["a missing parent row", coded("23503"), "unknown", "code:23503"],
    ["a null column", coded("23502"), "unknown", "code:23502"],
    ["a bare database raise", coded("P0001", "Duplicate goalie capture changes immutable inputs"), "unknown", "code:P0001"],
    ["wording that only sounds permanent", new Error("Invalid or mixed goalie capture"), "unknown", "unclassified"],
    ["a thrown string", "boom", "unknown", "unclassified"],
  ])("classifies %s", (_name, error, kind, reason) => {
    expect(classifyTweetFailure(error)).toEqual({ class: kind, reason });
  });

  it("never copies free text into the stored reason", () => {
    const error = Object.assign(new Error("x"), { reason: "Jakub Dobes starts tonight!", retryable: false });
    expect(classifyTweetFailure(error).reason).toBe("capture:other");
  });
});
