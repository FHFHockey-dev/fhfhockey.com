import { clubGoalieGraphicWindowOpen, nativeClubGoalieGraphicInput } from "./reportedClubGoalieGraphic";
import { withheldProtectedGoalieReports } from "./goaliePairReview";
import { verifiedFxSnapshotUrl } from "./tweetSourceDirectory";
import { createHash } from "node:crypto";
import { timestampMicros } from "lib/projections/evidenceTime";
import type { ParsedLinesCccSource } from "./linesCccIngestion";
import { getPrimaryTextForSource, isDisputedRetainedProjectionSubject, toLinesCccRow } from "./linesCccIngestion";
import { tweetPipelineFlags, type TweetInterpretation } from "./tweetInterpretation";
import { easternReportDate, explicitPracticeSession, publicProjectionReport, selectProjectedUnitSets, verifiedOriginalTweetUrl, type ProtectedGoalieReadScope, type ProjectionReport, type ProjectedUnitSet } from "./projectedLineups";
import { applyLegacyAliasEditions, readAliasReaderEditions } from "./aliasReview/readerEditions";
import { fetchAllSupabasePages } from "lib/supabase/pagination";
import { classifyInjuryEvent, readGoalieWarmup } from "./tweetPlayerEvents";
import { capturePlayerForecastSourceRows, type ForecastLineSourceRow } from "lib/player-forecasts/sourceObservations";
import { persistTweetClaimSources } from "./tweetClaimRegistry";
import { isRelayAccount } from "lib/lines/authority";
import { compareInterpretationVersions, isDatedInterpretationVersion } from "./interpretationVersion";
import { expectedLineupBulletin, expectedLineupFitsGame } from "./reportedLineupEntry";
import type { LineGame } from "../lines/types";
import { nativeTweetProjectionWriter, type TweetProjectionWriter } from "./tweetProjectionWriter";

export function projectedSetsToForecastRows(sets: ProjectedUnitSet[]): ForecastLineSourceRow[] {
  const groups = new Map<string, ProjectedUnitSet[]>();
  for (const set of sets) {
    const report = set.reports[0]!;
    if (!report.gameId || set.group || report.interpretation.context !== "game") continue;
    const key = `${report.gameId}:${report.teamId}`;
    groups.set(key, [...(groups.get(key) ?? []), set]);
  }
  return [...groups.entries()].map(([key, values]) => {
    const reports = [...new Map(values.flatMap((set) => set.reports).map((report) => [report.key, report])).values()];
    reports.sort((a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!));
    const latest = reports[0]!;
    const interpretation: TweetInterpretation = { ...latest.interpretation, formation: values.find((set) => set.situation === "es")?.reports[0]?.interpretation.formation, units: values.flatMap((set) => set.units), events: [], unresolved: [] };
    const base = toLinesCccRow({ source: { snapshotDate: latest.date, team: { id: latest.teamId, abbreviation: latest.teamAbbreviation } as any,
      gameId: latest.gameId, nhlFilterStatus: "accepted", classification: "lineup", rawText: latest.text, tweetPostedAt: latest.publishedAt,
      observedAt: reports.map((report) => report.receivedAt).sort().at(-1), metadata: { interpretation } }, rosterEntries: [] });
    return { ...base, capture_key: `projection:${key}:${createHash("sha256").update(reports.map((report) => report.key).sort().join(":")).digest("hex")}`,
      source_group: "tweet_projection", source_key: "validated_units", source_account: null, source_url: latest.originalUrl,
      metadata: { interpretation, projectionReports: reports, situationReports: values.map((set) => ({ situation: set.situation, publishedAt: set.publishedAt, originals: set.reports.map((report) => report.originalUrl) })) },
    } as ForecastLineSourceRow;
  });
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

function projectionProvenanceJson(payload: any): string {
  // Raw source storage refreshes updated_at on retry; it is not an evidence version.
  return canonicalJson({ ...payload, sources: payload.sources.map(({ table, snapshot }: any) => {
    const { updated_at: _updatedAt, ...evidence } = snapshot;
    return { table, snapshot: evidence };
  }) });
}

function retainedOriginalIdentityMatches(snapshot: any, report: ProjectionReport): boolean {
  const usesQuote = snapshot.primary_text_source === "quoted_oembed";
  const originalUrl = usesQuote
    ? verifiedOriginalTweetUrl(snapshot.quoted_tweet_url ?? null, snapshot.quoted_author_handle)
    : verifiedOriginalTweetUrl(snapshot.source_url ?? null);
  if (originalUrl?.toLowerCase() !== report.originalUrl?.toLowerCase()) return false;
  const originalId = originalUrl?.match(/\/status\/(\d+)$/)?.[1] ?? null;
  if (report.provenance?.originalTweetId !== originalId
    || report.provenance?.attributionStatus !== (originalUrl ? "resolved" : "pending")) return false;
  const originalPublishedAt = usesQuote || originalUrl ? report.publishedAt : null;
  if (originalPublishedAt == null ? report.originalPublishedAt != null
    : report.originalPublishedAt == null || Date.parse(report.originalPublishedAt) !== Date.parse(originalPublishedAt)) return false;
  // Direct original reports identify the relay itself; quoted reports identify a separate source.
  if (!usesQuote && originalId && originalId !== snapshot.tweet_id) return false;
  if (usesQuote && originalUrl) {
    if (originalId === snapshot.tweet_id) return false;
    const author = snapshot.quoted_author_handle?.replace(/^@/, "");
    if (!author || !/^[A-Za-z0-9_]{1,15}$/.test(author)
      || author.toLowerCase() !== new URL(originalUrl).pathname.split("/")[1]!.toLowerCase()) return false;
    if (snapshot.quoted_tweet_id != null && snapshot.quoted_tweet_id !== originalId) return false;
  }
  // A known retained URL ID may not contradict the relay/quote IDs, even when attribution is pending.
  const urlTweetId = (value: string | null | undefined) => {
    if (!value) return null;
    try { const url = new URL(value); return /^(?:www\.)?(?:x|twitter)\.com$/i.test(url.hostname)
      ? url.pathname.match(/^\/[A-Za-z0-9_]+\/(?:web\/)?status\/(\d+)$/)?.[1] ?? null : null; } catch { return null; }
  };
  for (const value of [snapshot.source_url, snapshot.tweet_url]) {
    const id = urlTweetId(value);
    if (id && id !== snapshot.tweet_id) return false;
    const verified = !usesQuote && verifiedOriginalTweetUrl(value ?? null);
    if (verified && verified.toLowerCase() !== report.originalUrl?.toLowerCase()) return false;
  }
  const quotedId = urlTweetId(snapshot.quoted_tweet_url);
  return !usesQuote || snapshot.quoted_tweet_id == null || !quotedId || snapshot.quoted_tweet_id === quotedId;
}

type ProjectedEvent = { report: ProjectionReport; kind: "goalie" | "injury" };

function retainedEventRow({ report, kind }: ProjectedEvent, original: any): ForecastLineSourceRow {
  const events = report.interpretation.events!.filter((event) => !event.goalieObservationContinuation && event.kind === kind && (event.teamId == null || event.teamId === report.teamId));
  // Recreate the compatibility columns from the relay that won the immutable report.
  // A later relay of that original may have different wrapper text, labels, or matched names.
  const base = toLinesCccRow({ source: {
    snapshotDate: report.date, team: { id: report.teamId, abbreviation: report.teamAbbreviation, name: original.team_name } as any,
    gameId: report.gameId, tweetPostedAt: report.publishedAt, tweetPostedLabel: original.tweet_posted_label,
    observedAt: report.receivedAt, sourceLabel: original.source_label, classification: original.classification,
    detectedLeague: original.detected_league, nhlFilterStatus: original.nhl_filter_status, nhlFilterReason: original.nhl_filter_reason,
    rawText: original.raw_text, enrichedText: original.enriched_text,
    quotedRawText: original.quoted_raw_text, quotedEnrichedText: original.quoted_enriched_text,
    keywordHits: original.keyword_hits, matchedNames: original.matched_player_names,
    matchedPlayerIds: original.matched_player_ids, unmatchedNames: original.unmatched_names,
    goalies: [original.goalie_1_name, original.goalie_2_name], injuries: original.injured_player_names,
    scratches: original.scratches_player_names, metadata: { interpretation: report.interpretation },
  } });
  return { ...base, capture_key: `${report.key}:${kind}`, source_group: "tweet_projection", source_key: "validated_events",
    source_account: validatedEventReporter({ quotedAuthorHandle: original.quoted_author_handle }, report), source_url: report.originalUrl,
    observed_at: report.receivedAt, tweet_posted_at: report.publishedAt, classification: kind === "goalie" ? "goalie_start" : "injury",
    ...(kind === "goalie" ? {
      goalie_1_player_id: events[0]?.playerId ?? null, goalie_1_name: events[0]?.playerName ?? null,
      goalie_2_player_id: events[1]?.playerId ?? null, goalie_2_name: events[1]?.playerName ?? null,
    } : {}),
    metadata: { projectionReports: [report], interpretation: { ...report.interpretation, units: [], events } },
  };
}

/** Retain a versioned derivation, not a fabricated original tweet, before publishing children. */
async function persistProjectionSourceSnapshots(supabase: any, unitRows: ForecastLineSourceRow[], events: ProjectedEvent[]): Promise<ForecastLineSourceRow[]> {
  const reports = [...new Map([...unitRows.flatMap((row) => row.metadata?.projectionReports as ProjectionReport[]), ...events.map((event) => event.report)]
    .map((report) => [report.key, report])).values()];
  const tweetIds = [...new Set(reports.map((report) => report.provenance?.relayTweetId).filter((id): id is string => Boolean(id)))];
  if (reports.some((report) => !report.provenance?.relayTweetId)) throw new Error("Projection source lineage is missing its retained relay tweet.");
  const sources: Array<{ table: string; snapshot: any }> = [];
  for (const table of ["line_source_snapshots", "lines_ccc"]) {
    const retained = await fetchAllSupabasePages<any>(({ from, to }) => supabase.from(table).select("*")
      .in("tweet_id", tweetIds).order("capture_key", { ascending: true }).range(from, to));
    sources.push(...retained.map((snapshot) => ({ table, snapshot })));
  }
  const lineage = new Map(reports.map((report) => {
    const matches = sources.filter(({ snapshot }) => snapshot.tweet_id === report.provenance!.relayTweetId
      && snapshot.team_id === report.teamId && snapshot.game_id === report.gameId && snapshot.snapshot_date === report.date
      && snapshot.nhl_filter_status === "accepted" && snapshot.status === "observed"
      && (snapshot.primary_text_source === "quoted_oembed" ? snapshot.quoted_enriched_text ?? snapshot.quoted_raw_text ?? ""
        : snapshot.enriched_text ?? snapshot.raw_text ?? "") === report.text
      && Date.parse(snapshot.observed_at) === Date.parse(report.receivedAt)
      && Date.parse(snapshot.tweet_posted_at) === Date.parse(report.publishedAt!)
      && retainedOriginalIdentityMatches(snapshot, report)
      && canonicalJson(snapshot.metadata?.interpretation) === canonicalJson(report.interpretation));
    if (matches.length !== 1) throw new Error(`Projection source lineage is missing or ambiguous for report ${report.key}.`);
    return [report.key, matches[0]!] as const;
  }));
  const rows = [...unitRows, ...events.map((event) => retainedEventRow(event, lineage.get(event.report.key)!.snapshot))];
  const snapshots = rows.map((row) => {
    const contributing = row.metadata!.projectionReports as ProjectionReport[];
    const original = lineage.get(contributing[0]!.key)!.snapshot;
    const rawPayload = { derivation: "tweet-projection-v1", reports: contributing,
      sources: contributing.map((report) => lineage.get(report.key)) };
    return { ...row, source: "tweet_projection", source_account: "tweet_projection",
      team_name: original.team_name, team_abbreviation: original.team_abbreviation,
      // Tweet IDs and author fields belong to the retained originals in raw_payload.
      source_handle: null, author_name: null,
      tweet_id: null, tweet_url: null, quoted_tweet_id: null, quoted_tweet_url: null,
      quoted_author_handle: null, quoted_author_name: null, primary_text_source: null,
      raw_payload: rawPayload, metadata: { ...row.metadata, derived: true, sourceAccountKind: "internal_derivation",
        provenanceHash: createHash("sha256").update(projectionProvenanceJson(rawPayload)).digest("hex") },
    };
  });
  const write = await supabase.from("line_source_snapshots").upsert(snapshots, { onConflict: "capture_key", ignoreDuplicates: true });
  if (write.error) throw write.error;
  const readback = await supabase.from("line_source_snapshots").select("*").in("capture_key", snapshots.map((row) => row.capture_key));
  if (readback.error) throw readback.error;
  return snapshots.map((expected) => {
    const retained = readback.data?.filter((row: any) => row.capture_key === expected.capture_key);
    if (retained?.length !== 1) throw new Error(`Projection source readback missing for ${expected.capture_key}.`);
    const actual = retained[0];
    const conflicts = Object.entries(expected).some(([key, value]) => {
      if (key === "updated_at") return false;
      if (key === "raw_payload") return !Array.isArray(actual.raw_payload?.sources)
        || projectionProvenanceJson(actual.raw_payload) !== projectionProvenanceJson(value);
      if (["observed_at", "tweet_posted_at"].includes(key) && value != null) return Date.parse(actual[key]) !== Date.parse(String(value));
      return canonicalJson(actual[key]) !== canonicalJson(value);
    });
    if (conflicts) {
      throw new Error(`Projection source version conflict for ${expected.capture_key}.`);
    }
    // Catalog identity names the derivation; preserve the child's existing reporter attribution.
    const child = rows.find((row) => row.capture_key === expected.capture_key)!;
    const report = (child.metadata!.projectionReports as ProjectionReport[])[0]!;
    const original = lineage.get(report.key)!.snapshot;
    const usesQuote = child.source_key === "validated_events" && original.primary_text_source === "quoted_oembed";
    return { ...actual, source_account: child.source_account, primary_text_source: usesQuote ? "quoted_oembed" : null,
      quoted_tweet_url: usesQuote ? report.originalUrl : null,
      quoted_author_handle: usesQuote && report.originalUrl ? original.quoted_author_handle : null } as ForecastLineSourceRow;
  });
}

/** Only facts published before this report may inform injury history. */
export async function enrichTweetInjuryHistory(supabase: any, sources: ParsedLinesCccSource[]) {
  if (!tweetPipelineFlags().interpretation) return;
  for (const source of sources) {
    const interpretation = source.metadata?.interpretation as TweetInterpretation | undefined;
    if (!interpretation?.events?.length || !source.tweetPostedAt || source.nhlFilterStatus !== "accepted") continue;
    for (const event of interpretation.events.filter((event) => event.kind === "injury")) {
      const { data, error } = await supabase.from("tweet_player_events").select("availability,published_at")
        .eq("player_id", event.playerId).lt("published_at", source.tweetPostedAt)
        .in("availability", ["out", "available"])
        .or("payload->>availabilityScope.is.null,payload->>availabilityScope.neq.game").order("published_at", { ascending: false }).limit(2);
      if (error) throw error;
      const conflictingHistory = data?.length > 1 && data[0].published_at === data[1].published_at && data[0].availability !== data[1].availability;
      if (conflictingHistory && !event.reviewReason) event.reviewReason = "conflicting_history";
      let previous: "injured" | "healthy" | undefined = conflictingHistory ? undefined : data?.[0]?.availability === "out" ? "injured" : data?.[0]?.availability === "available" ? "healthy" : undefined;
      if (!previous && !conflictingHistory) {
        const history = await supabase.from("player_status_history").select("status_state,status_expires_at")
          .eq("player_id", event.playerId).lt("observed_at", source.tweetPostedAt).order("observed_at", { ascending: false }).limit(1);
        if (history.error) throw history.error;
        const status = history.data?.[0];
        if (status?.status_state === "injured" && (!status.status_expires_at || Date.parse(status.status_expires_at) > Date.parse(source.tweetPostedAt))) previous = "injured";
      }
      if (event.reviewReason !== "conflicting_claims") event.state = classifyInjuryEvent(event.evidence.text, previous);
    }
  }
}

export function projectionReportFromSource(source: ParsedLinesCccSource): ProjectionReport | null {
  const interpretation = source.metadata?.interpretation as TweetInterpretation | undefined;
  if (!interpretation || !source.team || source.nhlFilterStatus !== "accepted") return null;
  const text = getPrimaryTextForSource(source);
  const usesOriginal = source.primaryTextSource === "quoted_oembed";
  const originalUrl = usesOriginal
    ? verifiedOriginalTweetUrl(source.quotedTweetUrl ?? null, source.quotedAuthorHandle)
    : verifiedFxSnapshotUrl(source) ?? verifiedOriginalTweetUrl(source.sourceUrl ?? null);
  const publishedAt = source.tweetPostedAt && Number.isFinite(Date.parse(source.tweetPostedAt)) ? source.tweetPostedAt : null;
  const date = publishedAt ? easternReportDate(publishedAt) : source.snapshotDate;
  const originalId = originalUrl?.match(/\/status\/(\d+)/)?.[1];
  const gameId = interpretation.context === "game" && source.snapshotDate === date ? source.gameId ?? null : null;
  const identity: unknown[] = [originalId ?? null, source.team.id, date, text, interpretation];
  // Older workers must still generate their existing immutable keys on retry.
  if (isDatedInterpretationVersion(interpretation.version) && compareInterpretationVersions(interpretation.version, "2026-11-18.1") >= 0) identity.push(gameId);
  const fingerprint = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return {
    key: `${fingerprint}:${source.team.id}:${interpretation.version}`,
    teamId: source.team.id, teamAbbreviation: source.team.abbreviation,
    gameId,
    session: explicitPracticeSession(text), date, publishedAt, originalPublishedAt: usesOriginal || originalUrl ? publishedAt : null,
    receivedAt: source.observedAt ?? publishedAt ?? `${source.snapshotDate}T12:00:00Z`,
    originalUrl, text, interpretation, interpretedAt: new Date().toISOString(),
    provenance: { relayTweetId: source.tweetId ?? null, originalTweetId: originalId ?? null, attributionStatus: originalUrl ? "resolved" : "pending" },
  };
}

/**
 * The reporter a validated goalie/injury row is credited to: the author of the report's verified original post
 * (lowercase handle). Pending attribution and relay accounts give null, which keeps the pipeline fallback. Quote posts
 * stay null here: the forecast capture credits the quoted author and keeps the relay as relaySourceAccount.
 */
export function validatedEventReporter(source: Pick<ParsedLinesCccSource, "quotedAuthorHandle">, report: Pick<ProjectionReport, "originalUrl">): string | null {
  if (source.quotedAuthorHandle) return null;
  const handle = verifiedOriginalTweetUrl(report.originalUrl)?.match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/\d+/i)?.[1] ?? null;
  return handle && !isRelayAccount(handle) ? handle.toLowerCase() : null;
}

type ProtectedGoalieIntakeSnapshot = Pick<ReturnType<typeof toLinesCccRow>, "capture_key" | "tweet_id" | "quoted_tweet_id"
  | "tweet_url" | "source_url" | "quoted_tweet_url" | "quoted_author_handle" | "primary_text_source"
  | "tweet_posted_at" | "observed_at" | "snapshot_date" | "team_id" | "game_id" | "status" | "nhl_filter_status"
  | "raw_text" | "enriched_text" | "quoted_raw_text" | "quoted_enriched_text" | "metadata">;
type RetainedGoalieIntake = { state: "already_retained" | "exact_retry"; snapshot: ProtectedGoalieIntakeSnapshot };

function databaseCode(error: unknown): string | null {
  return error != null && typeof error === "object" && "code" in error ? String(error.code) : null;
}

/** Keep custody tied to the retained physical report, including after a partial-write retry. */
async function acknowledgeProtectedGoalieReports(writer: TweetProjectionWriter, reports: ProjectionReport[]) {
  const candidates = new Map(reports.filter(report => report.gameId && hasProtectedGoalieClaim(report)).map(report => [report.key, report]));
  const keys = [...candidates.keys()];
  for (let offset = 0; offset < keys.length; offset += 25) {
    await writer.acknowledge(keys.slice(offset, offset + 25), rows => rows.filter(row => {
      const requested = candidates.get(row.report_key);
      return requested && canonicalJson({ ...row.payload, interpretedAt: undefined })
        === canonicalJson({ ...requested, interpretedAt: undefined });
    }));
  }
}

function hasProtectedGoalieClaim(report: ProjectionReport) {
  return report.interpretation.events?.some(event => event.goalieNamedBackupPair || event.goalieObservationContinuation) ?? false;
}

const protectedGoalieIntakeFields = "capture_key,tweet_id,quoted_tweet_id,tweet_url,source_url,quoted_tweet_url,quoted_author_handle,primary_text_source,tweet_posted_at,observed_at,snapshot_date,team_id,game_id,status,nhl_filter_status,raw_text,enriched_text,quoted_raw_text,quoted_enriched_text,metadata";

async function retainedClubGoalieIntake(supabase: any, source: ParsedLinesCccSource): Promise<ProtectedGoalieIntakeSnapshot | null> {
  // A retry can occur after the window for creating a new interpretation has closed.
  // Resolve the existing durable intake by its exact queue receipt, without creating a report.
  const native = nativeClubGoalieGraphicInput(source);
  if (!native) return null;
  const { data, error } = await supabase.from("line_source_snapshots").select(protectedGoalieIntakeFields)
    .eq("source_key", "gamedaylines").eq("tweet_id", native.id).limit(2);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("Club goalie intake read was incomplete.");
  if (!data.length) return null;
  const row = data[0] as ProtectedGoalieIntakeSnapshot;
  const metadata = row.metadata;
  const graphic = (metadata?.interpretation as TweetInterpretation | undefined)?.clubGoalieGraphic;
  const provenance = metadata?.sourceProvenance as { originalTweetId?: string; altTexts?: unknown } | undefined;
  const sameReceipt = data.length === 1 && metadata?.iftttEventId === native.eventId
    && provenance?.originalTweetId === native.id && Array.isArray(provenance?.altTexts)
    && canonicalJson(provenance.altTexts) === canonicalJson(native.alts)
    && row.primary_text_source === "ifttt_text" && !row.quoted_tweet_id
    && row.tweet_id === native.id && row.source_url?.toLowerCase() === native.url.toLowerCase()
    && row.status === (row.nhl_filter_status === "accepted" ? "observed" : "rejected") && row.snapshot_date === source.snapshotDate
    && (row.enriched_text ?? row.raw_text) === native.text
    && timestampMicros(row.observed_at ?? "") === timestampMicros(source.observedAt ?? "")
    && timestampMicros(row.tweet_posted_at ?? "") === timestampMicros(source.tweetPostedAt ?? "")
    && (!graphic || graphic.originalId === native.id && graphic.queueReceiptId === native.eventId
      && native.mediaCount === 1 && native.alts.length === 1 && graphic.alt === native.alts[0]);
  if (!sameReceipt) throw new Error("Retained club goalie intake does not match the exact queue receipt.");
  return row;
}

/** Before changing any intake rows, retain the first physical source or authored original. */
export async function retainedProtectedGoalieIntakes(supabase: any, sources: ParsedLinesCccSource[]) {
  const candidates = sources.flatMap(source => {
    const report = projectionReportFromSource(source);
    return report && hasProtectedGoalieClaim(report) ? [{ source, report }] : [];
  });
  const held = new Map<ParsedLinesCccSource, RetainedGoalieIntake>();
  const marked = new Set(candidates.map(({ source }) => source));
  await Promise.all(sources.map(async source => {
    const snapshot = await retainedClubGoalieIntake(supabase, source);
    if (snapshot && !marked.has(source)) held.set(source, { state: "already_retained", snapshot });
  }));
  if (!candidates.length) return held;
  const originals = [...new Set(candidates.map(({ report }) => report.provenance?.originalTweetId).filter((id): id is string => Boolean(id)))];
  const carriers = [...new Set([...originals, ...candidates.map(({ source }) => source.tweetId).filter((id): id is string => Boolean(id))])];
  const bound = 12 * candidates.length;
  const reads = ["line_source_snapshots", "lines_ccc"].flatMap(table =>
    ([["tweet_id", carriers], ["quoted_tweet_id", originals]] as const).map(([column, ids]) =>
      fetchAllSupabasePages<ProtectedGoalieIntakeSnapshot>(({ from, to }) => supabase.from(table).select(protectedGoalieIntakeFields).in(column, ids)
        .order("capture_key").range(from, to), { limit: bound + 1 }).then(rows => {
          if (rows.length > bound) throw new Error("Protected goalie intake history is incomplete.");
          return rows.map(snapshot => ({ table, snapshot }));
        })));
  const snapshots = [...new Map((await Promise.all(reads)).flat().map(entry => [`${entry.table}:${entry.snapshot.capture_key}`, entry.snapshot])).values()];

  for (const { source, report } of candidates) {
    const matches = snapshots.filter(snapshot => snapshot.tweet_id === source.tweetId
      || (Date.parse(snapshot.tweet_posted_at ?? "") === Date.parse(report.originalPublishedAt ?? "")
        && retainedOriginalIdentityMatches(snapshot, report)))
      .map(snapshot => ({ snapshot, receivedAt: timestampMicros(snapshot.observed_at) }))
      .sort((a, b) => {
        if (a.receivedAt === b.receivedAt) return a.snapshot.capture_key.localeCompare(b.snapshot.capture_key);
        if (a.receivedAt === null) return -1;
        if (b.receivedAt === null) return 1;
        return a.receivedAt < b.receivedAt ? -1 : 1;
      });
    const [winner, next] = matches;
    if (!winner) continue;
    const { snapshot, receivedAt } = winner;
    const publishedAt = report.publishedAt == null ? null : timestampMicros(report.publishedAt);
    // Parallel deliveries can already have raw captures. Finish only the unique earliest
    // receipt when all competing captures are the same marked reading from distinct carriers.
    const uniqueFirst = receivedAt !== null && (!next || next.receivedAt !== receivedAt)
      && new Set(matches.map(match => match.snapshot.tweet_id)).size === matches.length;
    const exact = uniqueFirst && publishedAt !== null && snapshot.tweet_id === source.tweetId
      && receivedAt === timestampMicros(report.receivedAt)
      && matches.every(({ snapshot: peer, receivedAt: seen }) => {
        const text = peer.primary_text_source === "quoted_oembed"
          ? peer.quoted_enriched_text ?? peer.quoted_raw_text : peer.enriched_text ?? peer.raw_text;
        return Boolean(peer.tweet_id) && peer.team_id === report.teamId && peer.game_id === report.gameId
          && peer.snapshot_date === report.date && peer.status === "observed" && peer.nhl_filter_status === "accepted"
          && text === report.text && seen !== null && seen >= publishedAt
          && peer.tweet_posted_at != null && timestampMicros(peer.tweet_posted_at) === publishedAt
          && retainedOriginalIdentityMatches(peer, report)
          && canonicalJson(peer.metadata?.interpretation) === canonicalJson(report.interpretation);
      });
    held.set(source, { state: exact ? "exact_retry" : "already_retained", snapshot });
  }
  return held;
}

export async function persistTweetProjectionReports(
  supabase: any,
  sources: ParsedLinesCccSource[],
  writer: TweetProjectionWriter = nativeTweetProjectionWriter,
) {
  if (process.env.TWEET_CLAIMS_MODE === "shadow") {
    await persistTweetClaimSources(supabase, sources);
    return sources;
  }
  if (!tweetPipelineFlags().publishing) return sources;
  const retained = await retainedProtectedGoalieIntakes(supabase, sources);
  sources = sources.filter(source => retained.get(source)?.state !== "already_retained");
  const reports = sources.map(source => {
    const report = projectionReportFromSource(source);
    if (report && hasProtectedGoalieClaim(report) && retained.get(source)?.state !== "exact_retry") {
      throw new Error("Protected goalie report is missing its exact retained intake.");
    }
    return report;
  }).filter((report): report is ProjectionReport => report != null);
  const projectionWriteAt = Date.now();
  const admitted = reports.filter(report => !report.interpretation.clubGoalieGraphic
    || clubGoalieGraphicWindowOpen(report.interpretation.clubGoalieGraphic, projectionWriteAt));
  if (!admitted.length) return sources.filter(source => !(source.metadata?.interpretation as TweetInterpretation | undefined)?.clubGoalieGraphic);
  await writer.append(admitted.map((report) => ({
    report_key: report.key, team_id: report.teamId, game_id: report.gameId, report_date: report.date,
    published_at: report.publishedAt, received_at: report.receivedAt,
    interpretation_version: report.interpretation.version, payload: report,
  })));
  await acknowledgeProtectedGoalieReports(writer, admitted);
  const admittedKeys = new Set(admitted.map(report => report.key));
  sources = sources.filter(source => !(source.metadata?.interpretation as TweetInterpretation | undefined)?.clubGoalieGraphic
    || admittedKeys.has(projectionReportFromSource(source)?.key ?? ""));
  // A historical reparse is never a live forecast update.
  const today = easternReportDate(new Date().toISOString());
  const gameIds = [...new Set(admitted.filter((report) => report.date === today && report.gameId && report.interpretation.context === "game").map((report) => report.gameId!))];
  const stored = gameIds.length ? await fetchTweetProjectionReports(supabase, { date: today, internal: true }) : [];
  const factConflicts = new Set<string>();
  const current = currentProjectionReadings(stored, [], false, factConflicts);
  const historical = new Map(admitted.filter(report => report.date !== today && report.gameId
    && report.interpretation.context === "game" && report.interpretation.events?.some(e => e.kind === "injury" || e.availabilityScope === "game"))
    .map(report => [`${report.date}:${report.teamId}:${report.gameId}`, report]));
  for (const report of historical.values()) {
    const peers = await fetchTweetProjectionReports(supabase, { date: report.date, teamId: report.teamId, gameId: report.gameId!, internal: true });
    currentProjectionReadings(peers, [], false, factConflicts);
  }
  // Both immutable reports are retained. Their disagreement is visible to the reviewer
  // and requires no retry; it must not produce another forecast or availability event.
  const events = admitted.filter((report) => !factConflicts.has(report.key)).flatMap((report) => report.publishedAt ? (report.interpretation.events ?? [])
    // Lineup in/out participation is game-scoped, so the injury prior-status read above never sees it.
    .filter((event) => event.kind === "injury" || event.kind === "participation" && event.availabilityScope === "game").map((event) => ({
      event_key: `${report.key}:${event.playerId}:${event.evidence.start}${event.kind === "injury" ? "" : `:${event.kind}`}`, player_id: event.playerId,
      published_at: report.publishedAt, availability: event.availability, payload: event,
    })) : []);
  if (events.length) {
    const result = await supabase.from("tweet_player_events").upsert(events, { onConflict: "event_key", ignoreDuplicates: true });
    if (result.error) throw result.error;
  }
  for (const gameId of gameIds) {
    const rows = projectedSetsToForecastRows(selectProjectedUnitSets(current.filter(report => report.gameId === gameId)));
    const events = new Map<string, ProjectedEvent>();
    for (const source of sources.filter((source) => source.gameId === gameId && source.nhlFilterStatus === "accepted")) {
      const requested = projectionReportFromSource(source);
      if (!requested?.interpretation.events?.length || requested.interpretation.context !== "game") continue;
      const report = stored.find((report) => report.key === requested.key);
      if (!report) throw new Error(`Retained projection report missing for ${requested.key}.`);
      if (!current.includes(report)) continue;
      if (report.gameId !== requested.gameId || report.text !== requested.text || canonicalJson(report.interpretation) !== canonicalJson(requested.interpretation)
        || (report.provenance?.relayTweetId !== requested.provenance?.relayTweetId
        && (!report.provenance?.originalTweetId || report.originalUrl?.toLowerCase() !== requested.originalUrl?.toLowerCase()
          || Date.parse(report.publishedAt!) !== Date.parse(requested.publishedAt!)))) {
        throw new Error(`Projection source version conflict for ${report.key}.`);
      }
      for (const event of report.interpretation.events ?? []) {
        // The new confirmation is qualified by the selected-game reader and its review lookup.
        if (!event.goalieObservationContinuation && !report.interpretation.clubGoalieGraphic && (event.kind === "injury" || event.kind === "goalie") && (event.teamId == null || event.teamId === report.teamId)) {
          events.set(`${report.key}:${event.kind}`, { report, kind: event.kind });
        }
      }
    }
    if (rows.length || events.size) {
      const retainedRows = await persistProjectionSourceSnapshots(supabase, rows, [...events.values()]);
      await capturePlayerForecastSourceRows({ supabase, rows: retainedRows });
    }
  }
  return sources;
}

function originalPostIdentity(url: string | null): string | null {
  return verifiedOriginalTweetUrl(url)?.match(/\/status\/(\d+)$/)?.[1] ?? null;
}

function publicDisplayIdentity(report: ProjectionReport): string {
  return originalPostIdentity(report.originalUrl) ?? `team:${report.teamId}:text:${report.text}`;
}

type GameEvent = NonNullable<TweetInterpretation["events"]>[number];

function incompatibleGameClaims(a: GameEvent[], b: GameEvent[]): boolean {
  const starting = (event: GameEvent) => event.kind === "goalie" && event.goalieRole !== "backup"
    && ["projected", "likely", "confirmed"].includes(event.state);
  const nonstarter = (event: GameEvent) => event.kind === "goalie" && (event.goalieRole === "backup" || event.state === "ruled_out");
  const starters = (events: GameEvent[]) => new Set(events.filter(starting).map(event => event.playerId));
  const left = starters(a), right = starters(b);
  if (left.size === 1 && right.size === 1 && !right.has([...left][0]!)) return true;
  return a.some(one => b.some(two => {
    if (one.playerId !== two.playerId || (one.effectiveDate && two.effectiveDate && one.effectiveDate !== two.effectiveDate)) return false;
    if (starting(one) && nonstarter(two) || nonstarter(one) && starting(two)) return true;
    return (one.kind === two.kind || one.availabilityScope === "game" && two.availabilityScope === "game")
      && ((one.availability === "out" && two.availability === "available") || (one.availability === "available" && two.availability === "out"));
  }));
}

type ProjectionClock = { created_at?: string | null; goalie_acknowledged_at?: string | null };
type ProjectionVersion = ProjectionClock & { url: string | null; relay: string | null; version: string; protected_goalie?: boolean };

function verifiedGoalieAcknowledgment(clock?: ProjectionClock, interpretedAt?: string): string | null {
  const value = clock?.goalie_acknowledged_at;
  const acknowledged = timestampMicros(value ?? "");
  const stored = timestampMicros(clock?.created_at ?? "");
  const interpreted = interpretedAt == null ? null : timestampMicros(interpretedAt);
  return value && acknowledged != null && stored != null && stored <= acknowledged
    && (interpretedAt == null || (interpreted != null && interpreted <= acknowledged)) ? value : null;
}

// Input is already ordered by receipt of the interpretation, newest first.
// Keep exact copies of the winning revision and binding for downstream lineage.
function currentProjectionReadings(reports: ProjectionReport[], otherVersions: ProjectionVersion[] = [], showDisputedSources = false, factConflicts = new Set<string>()) {
  const headers = reports.map(report => ({ url: report.originalUrl, relay: report.provenance?.relayTweetId ?? null, version: report.interpretation.version }));
  const originals = new Map<string, string>();
  for (const row of [...headers, ...otherVersions]) {
    const id = originalPostIdentity(row.url);
    if (id && row.relay) originals.set(row.relay, id);
  }
  const sourceId = (row: ProjectionVersion) => originalPostIdentity(row.url) ?? (row.relay ? originals.get(row.relay) ?? row.relay : null);
  const newest = new Map<string, string>();
  function remember(identity: string | null, version: string) {
    if (!identity || !isDatedInterpretationVersion(version)) return;
    const prior = newest.get(identity);
    if (!prior || compareInterpretationVersions(version, prior) > 0) newest.set(identity, version);
  }
  const identities = reports.map((report, i) => sourceId(headers[i]!) ?? publicDisplayIdentity(report));
  for (const [i, report] of reports.entries()) remember(identities[i]!, report.interpretation.version);
  for (const row of [...headers, ...otherVersions]) {
    remember(sourceId(row), row.version);
    // A corrected attribution can change the original post as well as the game.
    if (row.relay) remember(`carrier:${row.relay}`, row.version);
  }
  const bindings = new Map<string, number | null>();
  const disputed = new Set<string>();
  const winners = reports.filter((report, i) => {
    const original = identities[i]!;
    const version = newest.get(original);
    const carrierVersion = headers[i]!.relay ? newest.get(`carrier:${headers[i]!.relay}`) : undefined;
    if (version && version !== report.interpretation.version || carrierVersion && carrierVersion !== report.interpretation.version) return false;
    const side = `${report.teamId}:${original}`;
    if (bindings.has(side) && bindings.get(side) !== report.gameId) disputed.add(side);
    bindings.set(side, report.gameId);
    return true;
  });
  const claims = new Map<string, Array<{ report: ProjectionReport; events: GameEvent[] }>>();
  for (const report of winners) {
    const identity = originalPostIdentity(report.originalUrl) ?? report.provenance?.relayTweetId;
    if (!identity || !report.gameId || report.interpretation.context !== "game") continue;
    const events = report.interpretation.events?.filter(e => (e.teamId == null || e.teamId === report.teamId)
      && (!e.effectiveDate || e.effectiveDate === report.date)).map(event => readGoalieWarmup(event, report.text)) ?? [];
    if (!events.length) continue;
    const scope = `${identity}:${report.teamId}:${report.gameId}:${report.interpretation.version}`;
    const peers = claims.get(scope) ?? [];
    for (const prior of peers) if (incompatibleGameClaims(prior.events, events)) {
      factConflicts.add(prior.report.key);
      factConflicts.add(report.key);
    }
    peers.push({report, events});
    claims.set(scope, peers);
  }
  if (!disputed.size && !factConflicts.size) return winners;
  return winners.flatMap(report => {
    const identity = sourceId({ url: report.originalUrl, relay: report.provenance?.relayTweetId ?? null, version: report.interpretation.version }) ?? publicDisplayIdentity(report);
    const disputedBinding = disputed.has(`${report.teamId}:${identity}`);
    if (!disputedBinding && !factConflicts.has(report.key)) return [report];
    if (!showDisputedSources) return [];
    return [{ ...report, gameId: disputedBinding ? null : report.gameId, ...(factConflicts.has(report.key) ? {reviewReason:"conflicting_claims" as const} : {}),
      interpretation: { ...report.interpretation, context: "unknown" as const,
      certainty: "reported" as const, units: [], excludedUnits: [], reportedGoalieDates: undefined, events: [], changes: [], relationships: [], unresolved: [] } }];
  });
}

export async function fetchTweetProjectionReports(supabase: any, args: { teamId?: number; gameId?: number; date: string; internal?: boolean; snapshotTeamIds?: number[];
  games?: ReadonlyArray<Pick<LineGame, "id" | "date" | "homeTeamId" | "awayTeamId">>; selectedGoaliePair?: ProtectedGoalieReadScope & { loadActualStart?: () => Promise<string | null> } }): Promise<ProjectionReport[]> {
  if (!tweetPipelineFlags().publishing) return [];
  // The polling snapshot page reads at most one page of team reports and one of
  // revision headers. An incomplete revision set cannot support a starter label.
  const snapshotTeams = args.snapshotTeamIds;
  const teams = snapshotTeams ?? (args.teamId ? [args.teamId] : []);
  const receiptView = "tweet_projection_reports_with_goalie_receipts";
  const selected = args.selectedGoaliePair;
  const loadRows = (withReceipts: boolean) => fetchAllSupabasePages<ProjectionClock & { payload: ProjectionReport }>(({ from, to }) => {
    const fields = args.internal ? "payload" : withReceipts ? "payload,created_at,goalie_acknowledged_at" : "payload,created_at";
    let query = supabase.from(withReceipts ? receiptView : "tweet_projection_reports").select(fields).eq("report_date", args.date);
    // A newer interpretation can withdraw a game or move the subject to another team.
    // The exact-key archive used by the publisher keeps its original SQL scope.
    if (teams.length === 1) query = query.eq("team_id", teams[0]);
    else if (teams.length) query = query.in("team_id", teams);
    if (args.internal && args.gameId) query = query.eq("game_id", args.gameId);
    return query.order("report_key", { ascending: true }).range(from, to);
  }, snapshotTeams ? { limit: 101 } : undefined);
  let withReceipts = Boolean(selected && !args.internal);
  const rows = await loadRows(withReceipts).catch(error => {
    if (!withReceipts || !["PGRST205", "42P01"].includes(databaseCode(error) ?? "")) throw error;
    withReceipts = false;
    return loadRows(false);
  });
  if (snapshotTeams && rows.length > 100) throw new Error("Game goalie report read is incomplete");
  const readAt = timestampMicros(args.selectedGoaliePair?.asOf ?? new Date().toISOString());
  const recordedByRead = (row: ProjectionClock) => {
    const stored = timestampMicros(row.created_at ?? "");
    return stored == null || readAt == null || stored <= readAt;
  };
  const readableRows = args.internal ? rows : rows.filter(row => {
    if (!row.payload.interpretation.events?.some(event => event.goalieClubMatchup)) return recordedByRead(row);
    const created = timestampMicros(row.created_at ?? "");
    const received = timestampMicros(row.payload.receivedAt);
    const interpreted = timestampMicros(row.payload.interpretedAt ?? "");
    return readAt != null && created != null && received != null && interpreted != null
      && received <= interpreted && interpreted <= readAt && created <= readAt && received <= created;
  });
  const reports = readableRows.map(({ payload }) => payload).sort((a, b) => Date.parse(b.interpretedAt ?? b.receivedAt) - Date.parse(a.interpretedAt ?? a.receivedAt)
    || a.key.localeCompare(b.key));
  // Publication must read the requested exact key and its own retained lineage.
  if (args.internal) return reports;
  // Look up version/lineage only for other teams. Their full interpretations stay in storage.
  const headers = teams.length && reports.some(report => report.originalUrl || report.provenance?.relayTweetId)
    ? await fetchAllSupabasePages<ProjectionVersion>(({ from, to }) => {
        const fields = "url:payload->>originalUrl,relay:payload->provenance->>relayTweetId,version:interpretation_version,created_at";
        let query = supabase.from(withReceipts ? receiptView : "tweet_projection_reports")
          .select(withReceipts ? fields + ",protected_goalie,goalie_acknowledged_at" : fields).eq("report_date", args.date);
        for (const teamId of teams) query = query.neq("team_id", teamId);
        return query.order("report_key").range(from, to);
      }, snapshotTeams ? { limit: 501 } : undefined)
    : [];
  if (snapshotTeams && headers.length > 500) throw new Error("Game goalie report revisions are incomplete");
  // A later team correction must not suppress the original on the former team's earlier view.
  const otherVersions = headers.filter(recordedByRead);
  const physicalClocks = new Map(rows.map(row => [row.payload.key, row]));
  const eligibleClocks = new Map<string, string>();
  const scheduled = timestampMicros(selected?.game.scheduledStart ?? "");
  const visibleRevisions = reports.flatMap(report => {
    if (!hasProtectedGoalieClaim(report)) return [report];
    const interpreted = timestampMicros(report.interpretedAt ?? "");
    const received = timestampMicros(report.receivedAt);
    const clock = physicalClocks.get(report.key);
    const stored = timestampMicros(clock?.created_at ?? "");
    if (readAt == null || interpreted == null || received == null || stored == null
      || interpreted < received || readAt < interpreted || readAt < stored) return [];
    if (!selected) return [report];
    const witness = withReceipts ? verifiedGoalieAcknowledgment(clock, report.interpretedAt) : null;
    const acknowledged = timestampMicros(witness ?? "");
    const graphic = report.interpretation.clubGoalieGraphic;
    if (witness && acknowledged != null && acknowledged <= readAt && scheduled != null && acknowledged < scheduled
      && (!graphic || interpreted <= stored && timestampMicros(graphic.scheduledStart) === scheduled)) {
      eligibleClocks.set(report.key, witness);
      return [report];
    }
    // Do not let an unwitnessed goalie marker hide a timely earlier version.
    // Independent units and ordinary claims in a mixed report still follow their usual path.
    const events = report.interpretation.events?.filter(event => !event.goalieNamedBackupPair && !event.goalieObservationContinuation) ?? [];
    return events.length || report.interpretation.units.length || report.interpretation.reportedGoalieDates?.length
      ? [{ ...report, interpretation: { ...report.interpretation, events } }] : [];
  });
  let readings = currentProjectionReadings(visibleRevisions, otherVersions, true);
  const knownVersions = otherVersions.filter(version => {
    if (version.protected_goalie) {
      const acknowledged = timestampMicros(verifiedGoalieAcknowledgment(version) ?? "");
      return acknowledged != null && readAt != null && acknowledged <= readAt && scheduled != null && acknowledged < scheduled;
    }
    return true;
  });
  if (knownVersions.length !== otherVersions.length) {
    const protectedKeys = new Set(visibleRevisions.filter(hasProtectedGoalieClaim).map(report => report.key));
    if (protectedKeys.size) {
      // Do not let a later cross-team header preempt a protected report at this read.
      // Ordinary report selection retains its existing revision behavior.
      const winningByKey = new Map(readings.filter(report => !protectedKeys.has(report.key)).map(report => [report.key, report]));
      for (const report of currentProjectionReadings(visibleRevisions, knownVersions, true)) {
        if (protectedKeys.has(report.key)) winningByKey.set(report.key, report);
      }
      readings = visibleRevisions.flatMap(report => winningByKey.get(report.key) ?? []);
    }
  }
  const unique = new Map<string, ProjectionReport>();
  const aliasEditions = await readAliasReaderEditions(supabase, "lines", readings.map(report => `report:${report.key}`), new Date().toISOString());
  for (let report of readings) {
    report = applyLegacyAliasEditions(report, aliasEditions.get(`report:${report.key}`) ?? []);
    const bulletin = report.gameId && expectedLineupBulletin(report.text);
    if (bulletin) {
      const game = args.games?.find(item => item.id === report.gameId);
      const opponent = game?.homeTeamId === report.teamId ? game.awayTeamId : game?.awayTeamId === report.teamId ? game.homeTeamId : null;
      // Legacy copies predate the schedule check. Keep them available by date when a game cannot be supported.
      const qualified = game ? opponent && game.date === report.date && expectedLineupFitsGame(bulletin, report.teamId, opponent, game.date)
        : report.interpretation.events?.some(event => event.kind === "participation" && event.state === "projected"
          && event.playerName === bulletin.fullName && event.teamId === report.teamId && event.effectiveDate === report.date
          && event.modality === "tentative" && event.availability === "uncertain" && event.evidence.text === bulletin.evidence.text);
      if (!qualified) report = { ...report, gameId: null, interpretation: { ...report.interpretation, context: "unknown",
        events: [], units: [], changes: [], relationships: [] } };
    }
    if (args.gameId && args.gameId !== report.gameId) continue;
    if (isDisputedRetainedProjectionSubject(report)) continue;
    const side = report.reviewReason === "conflicting_claims" ? report.key : `${report.teamId}:${publicDisplayIdentity(report)}`;
    if (!unique.has(side)) unique.set(side, report);
  }
  const forGame = <T extends { gameId?: number | null }>(rows: T[]) => args.gameId ? rows.filter(report => report.gameId === args.gameId) : rows;
  const visible = [...unique.values()].slice(0, 1000);
  const hasSelectedGoalie = selected?.loadActualStart && visible.some(report => report.gameId === selected.game.id
    && report.date === selected.game.date && hasProtectedGoalieClaim(report));
  const scope = hasSelectedGoalie && selected?.loadActualStart
    ? { ...selected, game: { ...selected.game, actualStart: await selected.loadActualStart() } } : selected;
  const publicReports = visible.map(report => publicProjectionReport(report, scope, eligibleClocks.get(report.key)));
  if (!scope) return forGame(publicReports.map(report => report.interpretation.events?.some(event => event.goalieClubMatchup)
    ? { ...report, interpretation: { ...report.interpretation, events: report.interpretation.events.filter(event => !event.goalieClubMatchup) } }
    : report));
  const eligible = new Set(publicReports.filter(report => hasProtectedGoalieClaim(report) || report.interpretation.events?.some(event => event.goalieClubMatchup))
    .map(report => report.key));
  const held = await withheldProtectedGoalieReports(supabase, visible.filter(report => eligible.has(report.key)), reports, scope);
  return forGame(publicReports.map(report => held.has(report.key) ? {
    ...report,
    ...(report.verifiedClubGoalieGraphic ? { verifiedClubGoalieGraphic: undefined } : {}),
    interpretation: {
      ...report.interpretation,
      events: report.interpretation.events?.filter(event => !event.goalieNamedBackupPair && !event.goalieObservationContinuation && !event.goalieClubMatchup),
    },
  } : report));
}
