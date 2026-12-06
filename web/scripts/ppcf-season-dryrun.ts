/**
 * DRAFT (2026-12-06), not runnable as is. The dry-run result in tasks/TASKS/lines-pp-carry-forward is stale:
 * 7b9493a91 added a time-bound no-cue path. No backfill is decided. Do not run it without a new approved plan: it
 * reads the PRODUCTION database with the service-role key.
 *
 * PPCF season dry run (read-only). Replays retained Lines sources and stored claims against the live PP carry-forward
 * intake rules (commit c33bcedf) and reports what a backfill would bind and carry. It never writes: the Supabase client
 * is wrapped so any insert/upsert/update/delete/rpc throws, and NHL reads are paced, cached on disk, and limited to games
 * of a candidate claim.
 *
 * Run from web/:
 *   NODE_PATH=. npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' \
 *     scripts/ppcf-season-dryrun.ts --cache <dir> --out <file.json> [--through 2026-11-25]
 *
 * Eligibility comes only from the live functions: hasPenaltyCuePhrase / readPenaltyClue (ppClue), qualifiesForPPCorroboration
 * / corroborateInGamePP (ppCorroboration), officialPowerPlayEvidence (officialPowerPlay), reconcilePP + sameScheduleIdentity.
 * The per-gate breakdown of a non-qualifying claim is for the report only; the decision is qualifiesForPPCorroboration's.
 */
import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import { hasPenaltyCuePhrase, readPenaltyClue } from "lib/lines/ppClue";
import { corroborateInGamePP, qualifiesForPPCorroboration } from "lib/lines/ppCorroboration";
import { officialPowerPlayEvidence, type OfficialPowerPlayEvidence, type PlayByPlay } from "lib/lines/officialPowerPlay";
import { instant, type LineClaim, type LineGame } from "lib/lines/types";
import { bindInGamePPClaims } from "lib/lines/ppIntake";
import { reconcilePP } from "lib/lines/reconcile";
import { getPrimaryTextForSource, type ParsedLinesCccSource } from "lib/sources/linesCccIngestion";
import { projectionReportFromSource } from "lib/sources/tweetProjectionStorage";

config({ path: ".env.local" });
const arg = (name: string, fallback?: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const CACHE = arg("cache")!;
const OUT = arg("out")!;
const THROUGH = arg("through", "2026-11-25")!;
if (!CACHE || !OUT) throw new Error("--cache and --out are required");
mkdirSync(CACHE, { recursive: true });

// ---------- read-only Supabase ----------
const raw = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
const WRITE = new Set(["insert", "upsert", "update", "delete"]);
const supabase = new Proxy(raw, {
  get(target, prop) {
    if (prop === "rpc") return () => { throw new Error("dry run: rpc blocked"); };
    if (prop !== "from") return (target as any)[prop];
    return (table: string) => new Proxy(target.from(table), { get(builder, method) {
      if (WRITE.has(String(method))) return () => { throw new Error(`dry run: ${String(method)} on ${table} blocked`); };
      const value = (builder as any)[method];
      return typeof value === "function" ? value.bind(builder) : value;
    } });
  },
}) as typeof raw;

const PAGE = 1000, PAUSE_MS = 750;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const queryLog: { label: string; page: number; rows: number }[] = [];
/** Sequential pages of at most 1,000 rows, with a pause between queries. */
async function pages<T>(label: string, build: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; ; page++) {
    const { data, error } = await build(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    queryLog.push({ label, page, rows: data?.length ?? 0 });
    out.push(...(data ?? []));
    await sleep(PAUSE_MS);
    if (!data || data.length < PAGE) return out;
  }
}

// ---------- paced, cached NHL reads ----------
const fetchLog: { url: string; cached: boolean; status: number | null }[] = [];
let lastFetch = 0;
async function nhl(url: string, kind: "json" | "text"): Promise<any> {
  const file = join(CACHE, url.replace(/^https?:\/\//, "").replace(/[^A-Za-z0-9._-]/g, "_"));
  if (existsSync(file)) { fetchLog.push({ url, cached: true, status: 200 }); const body = readFileSync(file, "utf8"); return kind === "json" ? JSON.parse(body) : body; }
  const wait = lastFetch + 2000 - Date.now();
  if (wait > 0) await sleep(wait);
  lastFetch = Date.now();
  const response = await fetch(url, { headers: { "user-agent": "fhfh-ppcf-dryrun" } });
  fetchLog.push({ url, cached: false, status: response.status });
  if (!response.ok) return null;
  const body = await response.text();
  writeFileSync(file, body);
  return kind === "json" ? JSON.parse(body) : body;
}
const evidenceByGame = new Map<number, OfficialPowerPlayEvidence | null>();
async function gameEvidence(game: LineGame): Promise<OfficialPowerPlayEvidence | null> {
  if (evidenceByGame.has(game.id)) return evidenceByGame.get(game.id)!;
  const id = String(game.id), season = id.slice(0, 4);
  const htmlUrl = `https://www.nhl.com/scores/htmlreports/${season}${Number(season) + 1}/PL${id.slice(4)}.HTM`;
  const pbp = await nhl(`https://api-web.nhle.com/v1/gamecenter/${game.id}/play-by-play`, "json") as PlayByPlay | null;
  const html = pbp ? await nhl(htmlUrl, "text") as string | null : null;
  const evidence = pbp && html ? officialPowerPlayEvidence(game, pbp, html, htmlUrl) : null;
  evidenceByGame.set(game.id, evidence);
  return evidence;
}

// ---------- helpers ----------
type Unit = { situation?: string; number?: number | null; explicitNumber?: boolean; group?: string | null; complete?: boolean; players?: { playerId: number; name: string }[] };
const numberedFive = (unit: Unit) => unit.situation === "pp" && unit.explicitNumber === true && (unit.number === 1 || unit.number === 2)
  && unit.group == null && (unit.players?.length ?? 0) === 5;
const PP_LIST = /\bPP\s*[12]\s*[:\-)]/i;
const tally = (map: Record<string, number>, key: string) => { map[key] = (map[key] ?? 0) + 1; };
/** Report-only: which qualifiesForPPCorroboration conditions a claim misses (the decision itself is the live function's). */
function gatesMissed(claim: LineClaim): string[] {
  const unit = claim.unit, out: string[] = [];
  if (claim.kind !== "pp") out.push("kind_not_pp");
  if (claim.phase !== "in_game") out.push(`phase_${claim.phase}`);
  if (claim.binding.status !== "unresolved" || claim.gameId != null) out.push("already_bound_or_ambiguous");
  if (claim.identityStatus !== "resolved_at_event") out.push("identity_unresolved");
  if (!unit || unit.situation !== "pp") out.push("no_pp_unit");
  else {
    if (!unit.explicitNumber || (unit.number !== 1 && unit.number !== 2)) out.push("no_explicit_unit_number");
    if (unit.group != null) out.push("grouped_unit");
    if (unit.players.length !== 5) out.push(`players_${unit.players.length}`);
  }
  if (instant(claim.time.originalPublishedAt) == null) out.push("original_time_unverified");
  if (claim.publicationEvidence?.includes("relay_own_post_clock")) out.push("relay_own_post_clock");
  if (claim.provenance?.attributionStatus === "pending") out.push("attribution_pending");
  return out;
}

async function main() {
  // A. Season start: the first regular-season game.
  const first = await pages<any>("games:first_regular_season", (from, to) => supabase.from("games").select("id,date,startTime")
    .eq("id", 2026020001).order("id").range(from, to));
  const seasonStart: string = first[0]?.startTime ?? first[0]?.date;
  if (!seasonStart) throw new Error("no 2026020001 game row");
  const seasonDate = String(seasonStart).slice(0, 10);
  const end = new Date(Date.parse(`${THROUGH}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10); // ET evening of THROUGH is UTC next day

  // B. Retained sources, chronological by original publication.
  const rows = await pages<any>("line_source_snapshots:season", (from, to) => supabase.from("line_source_snapshots")
    .select("capture_key,snapshot_date,observed_at,tweet_posted_at,game_id,team_id,team_abbreviation,source_url,tweet_id,tweet_url,quoted_tweet_id,quoted_tweet_url,quoted_author_handle,primary_text_source,classification,nhl_filter_status,raw_text,enriched_text,quoted_raw_text,quoted_enriched_text,interpretation:metadata->interpretation,publicationTimeBasis:metadata->>publicationTimeBasis")
    .gte("tweet_posted_at", seasonStart).lt("tweet_posted_at", `${end}T09:00:00Z`).eq("nhl_filter_status", "accepted").not("team_id", "is", null)
    .order("tweet_posted_at").order("capture_key").range(from, to));
  const sourceBuckets: Record<string, number> = {};
  const sourceLists: Record<string, any[]> = { candidates: [], interpretation_gap_with_cue: [] };
  for (const row of rows) {
    const source: ParsedLinesCccSource = { snapshotDate: row.snapshot_date, observedAt: row.observed_at, tweetPostedAt: row.tweet_posted_at, gameId: row.game_id,
      team: { id: row.team_id, abbreviation: row.team_abbreviation } as any, sourceUrl: row.source_url, tweetId: row.tweet_id, tweetUrl: row.tweet_url,
      quotedTweetId: row.quoted_tweet_id, quotedTweetUrl: row.quoted_tweet_url, quotedAuthorHandle: row.quoted_author_handle, primaryTextSource: row.primary_text_source,
      classification: row.classification, nhlFilterStatus: row.nhl_filter_status, rawText: row.raw_text, enrichedText: row.enriched_text,
      quotedRawText: row.quoted_raw_text, quotedEnrichedText: row.quoted_enriched_text, metadata: { interpretation: row.interpretation, publicationTimeBasis: row.publicationTimeBasis } };
    const report = projectionReportFromSource(source);
    const text = report?.text ?? getPrimaryTextForSource(source);
    const units: Unit[] = row.interpretation?.units ?? [];
    const five = units.filter(numberedFive);
    const listed = PP_LIST.test(text);
    if (!report) { if (five.length || listed) tally(sourceBuckets, "withheld:no_projection_report"); continue; }
    if (!five.length) {
      if (!listed && !units.some((unit) => unit.situation === "pp")) continue;
      const cue = hasPenaltyCuePhrase(text);
      tally(sourceBuckets, `withheld:interpretation_no_numbered_five${cue ? "+cue" : ""}`);
      if (cue) sourceLists.interpretation_gap_with_cue!.push({ capture_key: row.capture_key, teamId: row.team_id, team: row.team_abbreviation, posted: row.tweet_posted_at, observed: row.observed_at,
        url: report.originalUrl ?? row.source_url, originalIdentity: report.provenance?.originalTweetId ?? null, text });
      continue;
    }
    tally(sourceBuckets, "pp_numbered_five_sources");
    if (!["provider_timestamp", "x_api_timestamp", "x_api"].includes(String(row.publicationTimeBasis ?? ""))) tally(sourceBuckets, "info:numbered_five_untrusted_publication_basis");
    if (!hasPenaltyCuePhrase(text)) { tally(sourceBuckets, "withheld:no_penalty_cue_phrase"); continue; }
    tally(sourceBuckets, "candidate:numbered_five+cue");
    sourceLists.candidates!.push({ capture_key: row.capture_key, teamId: row.team_id, team: row.team_abbreviation, posted: row.tweet_posted_at, observed: row.observed_at,
      url: report.originalUrl ?? row.source_url, text, units: five });
  }

  // B1. Archive census (scripts/ppcf-archive-pp-census.ts): covered, cue-phrase numbered-PP originals not already listed.
  const censusFile = arg("census");
  if (censusFile) {
    const census = JSON.parse(readFileSync(censusFile, "utf8"));
    const listed = new Set(sourceLists.interpretation_gap_with_cue!.map((item) => item.originalIdentity));
    for (const report of census.reports) {
      if (!report.cue || report.coverage !== "covered" || listed.has(report.original) || report.teamIds.length !== 1) continue;
      sourceLists.interpretation_gap_with_cue!.push({ capture_key: report.key, teamId: report.teamIds[0], team: String(report.teamIds[0]), posted: report.publishedAt,
        observed: report.firstRetained, url: `https://x.com/i/status/${report.original}`, originalIdentity: report.original, text: String(report.text).replace(/&amp;/g, "&"), fromCensus: true });
    }
  }

  // B2. Coverage: retained projection reports (one row per interpretation version), same numbered-five + cue test on the report text.
  const reports = await pages<any>("tweet_projection_reports:season", (from, to) => supabase.from("tweet_projection_reports")
    .select("report_key,team_id,published_at,text:payload->>text,originalUrl:payload->>originalUrl,units:payload->interpretation->units")
    .gte("published_at", seasonStart).lt("published_at", `${end}T09:00:00Z`).order("published_at").order("report_key").range(from, to));
  const reportBuckets: Record<string, number> = {};
  const reportCandidates: any[] = [];
  for (const report of reports) {
    const units: Unit[] = report.units ?? [];
    const five = units.some(numberedFive), cue = hasPenaltyCuePhrase(report.text ?? "");
    if (five) tally(reportBuckets, cue ? "numbered_five+cue" : "numbered_five:no_penalty_cue_phrase");
    else if (cue && (PP_LIST.test(report.text ?? "") || units.some((unit) => unit.situation === "pp"))) tally(reportBuckets, "no_numbered_five+cue");
    if (cue && (five || PP_LIST.test(report.text ?? ""))) reportCandidates.push({ report_key: report.report_key, team: report.team_id, published: report.published_at, url: report.originalUrl, numberedFive: five, text: report.text });
  }

  // C. Stored claims (all PP claims) and what is already present.
  const claimRows = await pages<{ claim_id: string; payload: LineClaim }>("line_claim_revisions:kind=pp", (from, to) => supabase.from("line_claim_revisions")
    .select("claim_id,payload").eq("payload->>kind", "pp").order("claim_id").range(from, to));
  const claims = claimRows.map((row) => row.payload).sort((a, b) => (instant(a.time.originalPublishedAt) ?? 0) - (instant(b.time.originalPublishedAt) ?? 0) || a.id.localeCompare(b.id));
  const claimBuckets: Record<string, number> = {};
  const claimDetails: any[] = [];
  const results: any[] = [];
  for (const claim of claims) {
    const alreadyBound = claim.binding.status === "bound" && claim.binding.evidence.some((item) => item.startsWith("nhl_penalty:"));
    if (alreadyBound) { tally(claimBuckets, "already_present:bound_pp_claim"); continue; }
    if (!qualifiesForPPCorroboration(claim)) {
      const gates = gatesMissed(claim);
      tally(claimBuckets, "withheld:not_qualifying");
      for (const gate of gates) tally(claimBuckets, `  gate:${gate}`);
      if (claim.phase === "in_game") claimDetails.push({ id: claim.id, team: claim.teamId, url: claim.sourceUrl, published: claim.time.originalPublishedAt, gates, text: claim.text });
      continue;
    }
    if (!hasPenaltyCuePhrase(claim.text)) { tally(claimBuckets, "withheld:no_penalty_cue_phrase"); continue; }
    // A qualifying target: corroborate against the team's games that day (stored games rows, final), paced NHL evidence.
    const day = claim.time.originalPublishedAt!.slice(0, 10);
    const prev = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const gameRows = await pages<any>(`games:team=${claim.teamId}`, (from, to) => supabase.from("games").select("id,date,startTime,homeTeamId,awayTeamId")
      .or(`homeTeamId.eq.${claim.teamId},awayTeamId.eq.${claim.teamId}`).gte("date", prev).lte("date", day).order("id").range(from, to));
    const games: LineGame[] = gameRows.map((g) => ({ id: g.id, date: g.date, homeTeamId: g.homeTeamId, awayTeamId: g.awayTeamId, homeAbbreviation: "", awayAbbreviation: "",
      scheduledStart: g.startTime, phase: "final", actualStart: null, observedAt: null, stateSource: null, scheduleIdentity: `${g.id}:${g.startTime}:OK`, replacesGameId: null }));
    for (const game of games) await gameEvidence(game);
    const result = corroborateInGamePP(claim, games, (id) => evidenceByGame.get(id) ?? null, (id) => readPenaltyClue(claim.text, evidenceByGame.get(id)?.roster ?? []));
    tally(claimBuckets, result.status === "bound" ? "would_write:bound_claim_revision" : `withheld:${result.evidence[0]}`);
    results.push({ claimId: claim.id, teamId: claim.teamId, url: claim.sourceUrl, published: claim.time.originalPublishedAt, unit: claim.unit?.number,
      players: claim.unit?.players.map((player) => player.name), result });
  }
  const decisions = await pages<any>("line_pp_decisions:carried", (from, to) => supabase.from("line_pp_decisions")
    .select("decision_id,game_id,team_id,unit_number,designation:payload->selection->>designation").eq("payload->selection->>designation", "carried").order("decision_id").range(from, to));

  // E. HYPOTHETICAL (not would-write): sources whose stored interpretation has no numbered five but whose text has a cue.
  // Assumes a re-interpretation resolves each "PPn:" name list to the team's play-by-play roster (unique surname, or
  // initial + surname). Then the live binder (bindInGamePPClaims, read = paced cache) and reconcilePP for the next game.
  const hypothetical: any[] = [];
  for (const source of sourceLists.interpretation_gap_with_cue!) {
    const day = new Date(Date.parse(source.posted) - 5 * 3_600_000).toISOString().slice(0, 10); // ET game day
    const gameRows = await pages<any>(`games:team=${source.teamId}:window`, (from, to) => supabase.from("games").select("id,date,startTime,homeTeamId,awayTeamId")
      .or(`homeTeamId.eq.${source.teamId},awayTeamId.eq.${source.teamId}`).gte("date", new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10))
      .lte("date", new Date(Date.parse(`${day}T00:00:00Z`) + 21 * 86_400_000).toISOString().slice(0, 10)).order("date").order("id").range(from, to));
    const asState = (g: any): LineGame => ({ id: g.id, date: g.date, homeTeamId: g.homeTeamId, awayTeamId: g.awayTeamId, homeAbbreviation: "", awayAbbreviation: "",
      scheduledStart: g.startTime, phase: "final", actualStart: null, observedAt: null, stateSource: null,
      // The NHL state form ("Z"), as a stored claim identity is written at intake.
      scheduleIdentity: `${g.id}:${new Date(g.startTime).toISOString().replace(".000Z", "Z")}:OK`, replacesGameId: null });
    const asRead = (g: any): LineGame => ({ ...asState(g), phase: "scheduled", scheduleIdentity: `${g.id}:${g.startTime}:OK` }); // fetchLineGames form
    const sameDay = gameRows.filter((g) => g.date === day);
    const observed = sameDay.map(asState);
    const entry: any = { source, gameDay: day, sameDayGames: sameDay.map((g) => g.id), units: [] as any[] };
    for (const game of observed) await gameEvidence(game);
    const evidence = observed.length === 1 ? evidenceByGame.get(observed[0]!.id) ?? null : null;
    const roster = (evidence?.roster ?? []).filter((player) => player.teamId === source.teamId);
    const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
    const resolve = (name: string) => {
      const match = fold(name).match(/^(?:([a-z])\.\s*)?([a-z' -]+)$/);
      if (!match) return null;
      const hits = roster.filter((player) => fold(player.name).split(/\s+/).at(-1) === match[2]!.trim() && (!match[1] || fold(player.name).startsWith(match[1])));
      return hits.length === 1 ? { playerId: hits[0]!.playerId, name: hits[0]!.name } : null;
    };
    const claims: LineClaim[] = [];
    for (const line of String(source.text).split("\n")) {
      const heading = line.match(/^\s*PP\s*([12])\s*(?::|\bis\b)\s*(.+)$/i);
      if (!heading) continue;
      const names = heading[2]!.split(/,|&|\band\b/).map((name) => name.trim()).filter(Boolean);
      const players = names.map(resolve);
      const unitEntry: any = { number: Number(heading[1]), names, resolved: players.every(Boolean) && players.length === 5 };
      entry.units.push(unitEntry);
      if (!unitEntry.resolved) { unitEntry.result = "hypothetical_names_unresolved"; continue; }
      const id = `hypothetical:${source.capture_key}:pp${heading[1]}`;
      claims.push({ id, captureId: source.capture_key, version: "hypothetical", originalIdentity: source.originalIdentity,
        provenance: { relayTweetId: null, originalTweetId: source.originalIdentity, attributionStatus: "resolved" }, publicationEvidence: ["publication_basis:provider_timestamp"],
        teamId: source.teamId, gameId: null, binding: { status: "unresolved", evidence: [], resolverVersion: "hypothetical", scheduleIdentity: null },
        kind: "pp", phase: "in_game", unit: { situation: "pp", number: Number(heading[1]), explicitNumber: true, complete: true, group: null, players: players as any, evidence: [] } as any,
        relationship: null, text: source.text, sourceUrl: source.url, author: null,
        time: { originalPublishedAt: new Date(source.posted).toISOString(), relayPublishedAt: null, ingestedAt: source.observed, interpretedAt: source.observed,
          effectiveAt: new Date(source.posted).toISOString(), effectiveUntil: null, rawDisplay: null, timezone: null, precision: "instant", basis: "verified_original_publication" },
        explicit: false, authority: 1, certainty: "reported", confirmationEvidence: [], specificity: "game", identityStatus: "resolved_at_event", identityEvidence: [],
        accepted: true, reviewReasons: ["no_game_binding_evidence", "binding_decision_unverified"], supersedes: [], retracts: [], relationAuthority: "original_author", context: "game" });
    }
    if (claims.length) {
      const bound = await bindInGamePPClaims(supabase, claims, { teamId: source.teamId, observed, now: source.observed, since: day,
        read: async (game) => evidenceByGame.get(game.id) ?? null });
      for (const claim of bound) {
        const unitEntry = entry.units.find((unit: any) => unit.number === claim.unit!.number);
        const result = corroborateInGamePP(claims.find((c) => c.unit!.number === claim.unit!.number)!, observed, (id) => evidenceByGame.get(id) ?? null,
          (id) => readPenaltyClue(source.text, evidenceByGame.get(id)?.roster ?? []));
        unitEntry.players = claim.unit!.players.map((player) => player.name);
        unitEntry.result = result.status === "bound" ? "bound" : result.evidence[0];
        unitEntry.bindingEvidence = claim.binding.evidence;
        unitEntry.reviewReasons = claim.reviewReasons;
        if (claim.binding.status !== "bound") continue;
        // Next team game after the origin; carry read in the fetchLineGames identity form ("+00:00"), one hour before puck drop.
        const origin = gameRows.find((g) => g.id === claim.gameId)!;
        const next = gameRows.find((g) => g.date > origin.date);
        if (!next) { unitEntry.nextGame = null; continue; }
        const readGames = gameRows.filter((g) => g.date <= next.date).map(asRead);
        const decisions = reconcilePP({ game: readGames.find((g) => g.id === next.id)!, teamId: source.teamId, games: readGames, claims: [claim],
          now: new Date(Date.parse(next.startTime) - 3_600_000).toISOString(), carryForward: true });
        const decision = decisions.find((item) => item.unitNumber === claim.unit!.number)!;
        unitEntry.nextGame = { id: next.id, date: next.date, startTime: next.startTime, alreadyPlayed: Date.parse(next.startTime) < Date.parse(`${THROUGH}T23:59:59Z`) && next.date <= THROUGH,
          designation: decision.selection?.designation ?? null, reason: decision.reason };
      }
    }
    hypothetical.push(entry);
  }

  const out = { reportRows: reports.length, reportBuckets, reportCandidates, hypothetical, generatedAt: new Date().toISOString(), seasonStart, through: THROUGH, sourceRows: rows.length, sourceBuckets, sourceLists,
    storedPPClaims: claims.length, claimBuckets, inGameClaimDetails: claimDetails, corroborations: results,
    alreadyPresent: { boundPPClaims: claimBuckets["already_present:bound_pp_claim"] ?? 0, carriedDecisions: decisions.length, carriedDecisionRows: decisions },
    queryLog, fetchLog, fetchCounts: { network: fetchLog.filter((item) => !item.cached).length, cached: fetchLog.filter((item) => item.cached).length } };
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ ...out, sourceLists: { candidates: sourceLists.candidates!.length, interpretation_gap_with_cue: sourceLists.interpretation_gap_with_cue!.length },
    inGameClaimDetails: claimDetails.length, queryLog: queryLog.length, fetchLog: fetchLog.length, alreadyPresent: { ...out.alreadyPresent, carriedDecisionRows: undefined } }, null, 2));
}
main().catch((error) => { console.error(error); process.exit(1); });
