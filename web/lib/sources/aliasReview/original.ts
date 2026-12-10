import { createHash } from "node:crypto";
import { timestampMicros } from "lib/projections/evidenceTime";
import { findAliasReviewOccurrences } from "../playerAliasReview";
import { extractTweetIdFromUrl } from "../tweetLineupParsing";
import { tweetPublicationFromUrl } from "../tweetPublicationTime";
import { tweetClaimAttribution } from "../tweetSourceDirectory";
import type { OriginalSpan, ReviewDependency, ReviewGuard, ReviewQueueRow } from "./contracts";
import { readReviewRows } from "./dependencies";

const captureColumns = [
  "capture_key", "source", "tweet_id", "tweet_url", "source_url", "source_handle", "quoted_tweet_id",
  "quoted_tweet_url", "quoted_author_handle", "primary_text_source", "raw_text", "enriched_text",
  "quoted_raw_text", "quoted_enriched_text", "detected_league", "nhl_filter_status", "tweet_posted_at",
  "observed_at", "metadata", "raw_payload", "updated_at",
];

type Capture = Record<string, any>;
type OriginalResult = {
  original: OriginalSpan | null;
  guards: ReviewGuard[];
  reason: string;
  held?: boolean;
};

export function hashAliasOriginal(body: string) {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

function primaryBody(capture: Capture, originalId: string, role: OriginalSpan["role"], retweet: boolean): string | null {
  const payload = capture.raw_payload;
  const expanded = payload?.data?.id === originalId ? payload.data
    : payload?.includes?.tweets?.find((tweet: any) => tweet.id === originalId);
  if (typeof expanded?.text === "string") return expanded.text;
  const fx = role === "quote" ? payload?.fx?.quote : payload?.fx;
  if (fx?.id === originalId && typeof fx.raw_text?.text === "string") return fx.raw_text.text;
  if (retweet) return null;
  // Derived or whitespace-normalized text is parser input, not a witness for the retained original bytes.
  return role === "quote" ? capture.quoted_raw_text : capture.raw_text;
}

function selectedSlice(row: ReviewQueueRow, body: string) {
  const metadata = row.metadata;
  const literal = typeof metadata?.contextAlias === "string" && metadata.contextAlias ? metadata.contextAlias : row.raw_name;
  const recorded = metadata?.evidence;
  const context = row.context_text;
  if (recorded != null) {
    const shift = context === body ? 0
      : context != null && context === body.trim() ? body.length - body.trimStart().length : null;
    if (shift === null || !Number.isSafeInteger(recorded.start) || !Number.isSafeInteger(recorded.end) || recorded.start < 0
      || recorded.end <= recorded.start || (recorded.text != null && recorded.text !== literal)) return null;
    const start = recorded.start + shift;
    const end = recorded.end + shift;
    if (body.slice(start, end) !== literal) return null;
    const hits = findAliasReviewOccurrences(literal, body);
    return hits.some(hit => hit.start === start && hit.end === end && hit.text === literal) ? { start, end, literal } : null;
  }
  if (metadata?.occurrenceOnly || (context != null && context !== body && context !== body.trim())) return null;
  const hits = findAliasReviewOccurrences(literal, body);
  if (hits.length !== 1) return null;
  const hit = hits[0]!;
  return { start: hit.start, end: hit.end, literal: hit.text };
}

/** Queue values name a receipt; the selected original and its clock come from the retained capture. */
export async function bindAliasOriginal(db: any, row: ReviewQueueRow,
  read = (dependency: ReviewDependency) => readReviewRows(db, dependency)): Promise<OriginalResult> {
  const guards: ReviewGuard[] = [];
  const fail = (reason: string, held = false): OriginalResult => ({ original: null, guards, reason, held });
  const captureKey = row.metadata?.captureKey;
  const family = row.source === "lines_ccc" ? "ccc" : "general";
  const table = family === "ccc" ? "lines_ccc" : "line_source_snapshots";
  let captures: Capture[];
  try {
    if (typeof captureKey === "string" && captureKey.trim()) {
      const result = await read({ table, where: { capture_key: captureKey }, columns: captureColumns });
      guards.push(result.guard);
      captures = result.rows;
    } else {
      const id = row.tweet_id ?? extractTweetIdFromUrl(row.source_url);
      if (!id) return fail("No retained capture or original status is linked. Find the original receipt.");
      const results = await Promise.all(["tweet_id", "quoted_tweet_id"].map(field =>
        read({ table, where: { [field]: id }, columns: captureColumns })));
      guards.push(...results.map(result => result.guard));
      captures = [...new Map(results.flatMap(result => result.rows).filter(capture => capture.source === row.source)
        .map(capture => [capture.capture_key, capture])).values()];
    }
  } catch {
    return fail("The retained capture could not be read. Retry the source lookup.");
  }
  if (captures.length !== 1) return fail(captures.length ? "Several captures match this receipt. Identify its exact capture key."
    : "The linked capture is missing. Recover the retained original receipt.");
  const capture = captures[0]!;
  if (capture.source !== row.source || !capture.updated_at || !capture.primary_text_source) {
    return fail("The capture source or retained revision is unbound. Confirm the exact original and receipt.");
  }
  const quote = capture.primary_text_source === "quoted_oembed";
  const credited = tweetClaimAttribution({
    tweetId: capture.tweet_id, tweetUrl: capture.tweet_url, sourceUrl: capture.source_url, sourceHandle: capture.source_handle,
    quotedTweetId: capture.quoted_tweet_id, quotedTweetUrl: capture.quoted_tweet_url, quotedAuthorHandle: capture.quoted_author_handle,
    primaryTextSource: capture.primary_text_source, rawText: capture.raw_text, enrichedText: capture.enriched_text,
    tweetPostedAt: capture.tweet_posted_at, metadata: capture.metadata, rawPayload: capture.raw_payload,
  });
  const originalId = credited.originalTweetId;
  const author = credited.original?.handle;
  const carrierId = capture.tweet_id && capture.tweet_id !== originalId ? capture.tweet_id : null;
  const role = quote ? "quote" : "primary";
  const sourceId = extractTweetIdFromUrl(row.source_url);
  if (!originalId || !author || (quote && (!carrierId || capture.quoted_tweet_id !== originalId))
    || (!quote && credited.relationship === "direct" && capture.source_handle?.replace(/^@/u, "").toLowerCase() !== author)
    || (capture.primary_text_source === "retweet_oembed" && credited.relationship !== "retweet")
    || (row.tweet_id && ![originalId, carrierId].includes(row.tweet_id)) || (sourceId && ![originalId, carrierId].includes(sourceId))
    || (row.metadata?.primaryTweetId && row.metadata.primaryTweetId !== originalId)
    || (row.metadata?.quotedTweetId && row.metadata.quotedTweetId !== capture.quoted_tweet_id)
    || (row.metadata?.sourceRole && row.metadata.sourceRole !== role)) {
    return fail("The credited byline, original status or carrier does not match this receipt. Verify its selected role.");
  }
  const publishedAt = quote ? capture.metadata?.quotedPostedAt ?? credited.originalPublishedAt : credited.originalPublishedAt;
  const published = typeof publishedAt === "string" ? timestampMicros(publishedAt) : null;
  const native = timestampMicros(tweetPublicationFromUrl(credited.originalUrl) ?? "");
  const received = typeof capture.observed_at === "string" ? timestampMicros(capture.observed_at) : null;
  const microsPerSecond = BigInt(1_000_000);
  if (published === null || native === null || published / microsPerSecond !== native / microsPerSecond
    || received === null || received < published) {
    return fail("The original publication and receipt clocks could not be confirmed. Recover the original status time.");
  }
  const body = primaryBody(capture, originalId, role, credited.relationship === "retweet");
  if (typeof body !== "string" || !body.trim()) return fail("The credited original body is unavailable. Recover its retained text.");
  const hash = hashAliasOriginal(body);
  if (row.metadata?.sourceHash && row.metadata.sourceHash !== hash) return fail("The original body has changed. Rebind the retained revision.");
  const slice = selectedSlice(row, body);
  if (!slice) return fail("The exact UTF-16 name span could not be verified. Check the retained body and occurrence offsets.", true);
  const original: OriginalSpan = {
    family, captureKey: capture.capture_key, originalId, carrierId, role, author, publishedAt, receivedAt: capture.observed_at,
    revision: capture.updated_at, body, hash, ...slice, units: "utf16",
  };
  if (capture.nhl_filter_status === "rejected_non_nhl" || (capture.detected_league && capture.detected_league.toUpperCase() !== "NHL")) {
    return { original, guards, reason: "The retained capture identifies a non-NHL report.", held: true };
  }
  return { original, guards, reason: "The original status, clock, body and exact UTF-16 span are confirmed." };
}
