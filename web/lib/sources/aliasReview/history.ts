import { timestampMicros } from "lib/projections/evidenceTime";
import { findAliasReviewOccurrences } from "../playerAliasReview";
import { normalizePlayerNameAlias } from "../playerNameAliases";
import type { ReviewGuard, ReviewQueueRow, ReviewTarget } from "./contracts";
import { readReviewRows, ReviewError, reviewRpc } from "./dependencies";
import { createAliasIdentityQualifier } from "./identity";
import { hashAliasOriginal } from "./original";
import { declareAliasReaders } from "./readers";

type ArchiveCapture = {
  id: string; family: "general" | "ccc"; capture_key: string; partition: string; source: string; source_revision: string;
  original_id: string; carrier_id: string | null; author: string; role: "primary" | "quote"; published_at: string;
  observed_at: string; body: string; revision: string; excluded_reason: string | null; unavailable_reason: string | null;
};
type ArchiveResult = ArchiveCapture & {
  captures: string[];
  pending_spans: Array<Pick<ReviewQueueRow, "raw_name" | "context_text" | "metadata">>;
  linked: boolean;
  canonical: string | null;
  spellings: string[];
};
type ArchivePartition = { partition: string; watermark: string | null; checked: number | null; matched: number | null; reason: string | null;
  first_date: string | null; last_date: string | null; cursor_date: string | null; cursor_capture: string | null; expected: number | null };
type ArchivePage = {
  coverage: { complete: boolean; partitions: ArchivePartition[] };
  rows: ArchiveResult[];
  nextOffset: number | null;
  revision: string;
  stale: boolean;
};
type ArchiveFillReceipt = {
  partition: Omit<ArchivePartition, "matched"> & {
    family: "general" | "ccc";
    normalization: number;
    state: "building" | "covered" | "incomplete";
    base_done: boolean;
  };
  batchChecked: number;
  incrementalPending: number;
};
const archiveColumns = ["id", "family", "capture_key", "partition", "source", "source_revision", "original_id", "carrier_id", "author", "role",
  "published_at", "observed_at", "body", "revision", "excluded_reason", "unavailable_reason"];
const partitionColumns = ["partition", "family", "first_date", "last_date", "watermark", "checked", "expected", "state", "normalization"];
const archiveReference = (row: ArchiveCapture, start: number, end: number) => [row.id, row.revision, start, end].join(":");

function archiveDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === value ? millis : null;
}

/** Each explicitly authorized POST advances one bounded adapter/date partition by at most one batch. */
export async function fillAliasHistory(db: any, request: { family?: unknown; firstDate?: unknown; lastDate?: unknown; limit?: unknown }) {
  if (process.env.PLAYER_ALIAS_ARCHIVE_FILL_ENABLED !== "true") throw new ReviewError(409, "Archive index maintenance is disabled.");
  const { family, firstDate, lastDate, limit = 50 } = request;
  const first = archiveDate(firstDate);
  const last = archiveDate(lastDate);
  if ((family !== "general" && family !== "ccc") || first === null || last === null || last < first || last - first > 366 * 86_400_000
    || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new ReviewError(400, "Choose one retained source, a date range of up to 367 dates, and a batch of 1 to 100 captures.");
  }
  return reviewRpc<ArchiveFillReceipt>(db, "alias_review_archive_fill", {
    p_family: family, p_first: firstDate, p_last: lastDate, p_limit: limit,
  });
}

function queueCoversSpan(row: Pick<ReviewQueueRow, "raw_name" | "context_text" | "metadata">, body: string, start: number, end: number) {
  const literal = row.metadata?.contextAlias ?? row.raw_name;
  if (!literal || normalizePlayerNameAlias(literal) !== normalizePlayerNameAlias(body.slice(start, end))) return false;
  const shift = row.context_text === body ? 0 : row.context_text === body.trim() ? body.length - body.trimStart().length : null;
  // A linked open receipt can outlive its indexed source text. Only current, exact offsets can
  // prove that it covers a different occurrence of the same spelling on that original.
  if (shift === null) return true;
  const range = row.metadata?.evidence;
  if (range) return range.start + shift === start && range.end + shift === end;
  const occurrences = findAliasReviewOccurrences(literal, body);
  return occurrences.length !== 1 || (occurrences[0]?.start === start && occurrences[0]?.end === end);
}

export async function discoverAliasHistory(db: any, args: { spelling: string; playerId: number; offset: number; limit: number;
  revision?: string; queueId?: string; decisionId?: string }) {
  const limit = Math.min(Math.max(args.limit, 1), 100);
  const offset = Math.max(args.offset, 0);
  if (args.revision != null && !/^[a-f0-9]{64}$/.test(args.revision)) throw new ReviewError(400, "Invalid archive discovery revision.");
  if (offset > 0 && !args.revision) throw new ReviewError(409, "Start historical discovery again to obtain a current revision.");
  const first = Math.floor(offset / 100_000);
  const firstSpan = offset % 100_000;
  const page = await reviewRpc<ArchivePage>(db, "alias_review_archive_discover", {
    p_spelling: args.spelling, p_player: args.playerId, p_offset: first, p_limit: limit,
    p_queue: args.queueId ?? null, p_decision: args.decisionId ?? null, p_revision: args.revision ?? null,
  });
  if (page.stale || (args.revision && args.revision !== page.revision)) {
    throw new ReviewError(409, "Archive coverage or related evidence changed. Restart historical discovery from the first page.");
  }

  const items: Array<{ reference: string; originalId: string; revision: string; literal: string; start: number | null;
    end: number | null; reason: string; eligible: boolean; pending: boolean; captures: string[]; publishedAt: string }> = [];
  for (const [index, row] of page.rows.entries()) {
    const lookup = normalizePlayerNameAlias(args.spelling);
    const sourceSpans = [args.spelling, ...row.spellings.filter(spelling => normalizePlayerNameAlias(spelling) === lookup)]
      .flatMap(spelling => findAliasReviewOccurrences(spelling, row.body));
    const otherSpans = row.spellings.flatMap(spelling => findAliasReviewOccurrences(spelling, row.body));
    const canonicalSpans = row.linked && row.canonical ? findAliasReviewOccurrences(row.canonical, row.body) : [];
    const matchedSpans = [...sourceSpans, ...otherSpans];
    const spans = [...new Map((matchedSpans.length ? matchedSpans : canonicalSpans).map(hit => [hit.start + ":" + hit.end, hit])).values()];
    const candidates = spans.length ? spans : [null];
    for (const [spanIndex, hit] of candidates.entries()) {
      if (index === 0 && spanIndex < firstSpan) continue;
      if (items.length === limit) return { revision: page.revision, coverage: page.coverage, items, nextOffset: (first + index) * 100_000 + spanIndex };
      const pending = Boolean(hit && row.pending_spans.some(queue => queueCoversSpan(queue, row.body, hit.start, hit.end)));
      const eligible = Boolean(hit && sourceSpans.some(span => span.start === hit.start && span.end === hit.end) && !pending && !row.excluded_reason);
      const reason = row.excluded_reason ?? (pending ? "This original span is already covered by pending review."
        : eligible ? "Exact archived spelling. Open a separate preview to qualify this span."
        : otherSpans.length ? "This span belongs to a different spelling in the recorded rule history."
        : canonicalSpans.length ? "The linked player already appears under the canonical spelling."
        : "Related original has no exact target spelling in its credited text.");
      items.push({
        reference: archiveReference(row, hit?.start ?? 0, hit?.end ?? 0), originalId: row.original_id, revision: row.revision,
        literal: hit?.text ?? "", start: hit?.start ?? null, end: hit?.end ?? null, reason, eligible, pending,
        captures: row.captures, publishedAt: row.published_at,
      });
    }
  }
  return { revision: page.revision, coverage: page.coverage, items, nextOffset: page.nextOffset == null ? null : page.nextOffset * 100_000 };
}

export async function prepareArchiveTargets(db: any, references: string[], playerId: number, spelling: string): Promise<ReviewTarget[]> {
  const qualify = createAliasIdentityQualifier(db);
  const unique = new Set<string>();
  const targets: ReviewTarget[] = [];
  for (const reference of references) {
    const match = /^([0-9a-f-]{36}):([0-9a-f]{64}):(\d+):(\d+)$/.exec(reference);
    if (!match) throw new ReviewError(400, "Choose an exact covered historical reference.");
    const [, id, revision, startValue, endValue] = match;
    const start = Number(startValue);
    const end = Number(endValue);
    const lookup = await readReviewRows(db, { table: "player_alias_archive_captures", where: { id: id! }, columns: archiveColumns });
    const archived = lookup.rows[0] as ArchiveCapture | undefined;
    const literal = archived?.body?.slice(start, end) ?? "";
    if (lookup.rows.length !== 1 || !archived || !archived.body || archived.revision !== revision || archived.unavailable_reason || archived.excluded_reason
      || normalizePlayerNameAlias(literal) !== normalizePlayerNameAlias(spelling)
      || !findAliasReviewOccurrences(literal, archived.body).some(hit => hit.start === start && hit.end === end)) {
      throw new ReviewError(409, "The retained revision or spelling changed. Refresh historical discovery.");
    }
    const partition = await readReviewRows(db, { table: "player_alias_archive_partitions", where: { partition: archived.partition }, columns: partitionColumns });
    if (partition.rows.length !== 1 || partition.rows[0].state !== "covered" || partition.rows[0].normalization !== 1
      || partition.rows[0].expected !== partition.rows[0].checked) throw new ReviewError(409, "This retained archive partition needs a complete read first.");
    const key = [archived.original_id, revision, start, end].join(":");
    if (unique.has(key)) throw new ReviewError(400, "This original span appears more than once in the selected historical references.");
    unique.add(key);

    const peers = await readReviewRows(db, { table: "player_alias_archive_captures", where: { revision: revision! }, columns: ["id", "carrier_id", "capture_key"] });
    const guards: ReviewGuard[] = [lookup.guard, partition.guard, peers.guard];
    const ids = [...new Set([archived.original_id, ...peers.rows.map(row => row.carrier_id)].filter((value): value is string => Boolean(value)))];
    const queueColumns = ["id", "status", "metadata", "raw_name", "context_text"];
    const [linkedQueue, journalLinks] = await Promise.all([
      readReviewRows(db, { table: "lineup_unresolved_player_names", where: { tweet_id: ids }, columns: queueColumns }),
      readReviewRows(db, { table: "player_alias_review_queue_history", where: { original_id: ids }, columns: ["queue_id"] }),
    ]);
    guards.push(linkedQueue.guard, journalLinks.guard);
    const queueIds = [...new Set([...linkedQueue.rows.map(row => row.id), ...journalLinks.rows.map(row => row.queue_id)])];
    const currentQueue = queueIds.length ? await readReviewRows(db, { table: "lineup_unresolved_player_names", where: { id: queueIds }, columns: queueColumns }) : null;
    if (currentQueue) guards.push(currentQueue.guard);
    const exactQueue = (currentQueue?.rows ?? []).filter(row => queueCoversSpan(row, archived.body, start, end));
    const journal = exactQueue.length ? await readReviewRows(db, { table: "player_alias_review_queue_history",
      where: { queue_id: exactQueue.map(row => row.id) }, columns: ["queue_id", "seq", "open"] }) : null;
    if (journal) guards.push(journal.guard);
    const latest = new Map<string, { seq: number; open: boolean }>();
    for (const entry of journal?.rows ?? []) {
      if (Number(entry.seq) > (latest.get(entry.queue_id)?.seq ?? -1)) latest.set(entry.queue_id, { seq: Number(entry.seq), open: entry.open });
    }
    const outstanding = exactQueue.length ? await readReviewRows(db, { table: "player_alias_review_targets",
      where: { queue_id: exactQueue.map(row => row.id) }, columns: ["queue_id", "state"] }) : null;
    if (outstanding) guards.push(outstanding.guard);
    if (exactQueue.some(row => row.status === "pending" || latest.get(row.id)?.open) || outstanding?.rows.some(row =>
      ["queued", "running", "awaiting", "deferred", "conflict", "exhausted"].includes(row.state))) {
      targets.push({ key, queueId: null, revision: revision!, classification: "unchanged", reason: "This exact occurrence is already in pending review.",
        original: null, teamId: null, role: null, guards, readers: [] });
      continue;
    }
    const condition: ReviewQueueRow = {
      id: id!, created_at: archived.observed_at, updated_at: archived.source_revision, raw_name: literal, normalized_name: spelling,
      status: "pending", resolved_player_id: null, resolved_alias_id: null, tweet_id: archived.carrier_id ?? archived.original_id,
      source: archived.source, source_url: null, team_id: null, team_abbreviation: null, context_text: archived.body,
      metadata: { captureKey: archived.capture_key, sourceRole: archived.role, primaryTweetId: archived.original_id,
        sourceHash: hashAliasOriginal(archived.body), occurrenceOnly: true, evidence: { start, end, text: literal } },
    };
    const proof = await qualify(condition, playerId);
    const original = proof.original;
    if (original && (original.originalId !== archived.original_id || original.author !== archived.author || original.role !== archived.role
      || timestampMicros(original.revision) !== timestampMicros(archived.source_revision)
      || timestampMicros(original.publishedAt) !== timestampMicros(archived.published_at))) {
      throw new ReviewError(409, "The original custody or publication changed. Refresh historical discovery.");
    }
    const target: ReviewTarget = { key, queueId: null, revision: revision!, classification: proof.classification, reason: proof.reason,
      original, role: proof.role, teamId: proof.teamId, guards: [...guards, ...proof.guards], readers: [] };
    if (target.classification === "eligible" && original) {
      try { target.readers = await declareAliasReaders(db, original, playerId); }
      catch (error) {
        target.classification = "unavailable";
        target.reason = error instanceof Error ? error.message : "Reader evidence is unavailable.";
      }
    }
    targets.push(target);
  }
  return targets;
}
