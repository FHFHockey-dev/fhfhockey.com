import { createHash } from "node:crypto";
import { refreshAliasSwitches } from "./flags";
import { fetchNewsFeedItems, getPublicNewsClaimPresentation, sanitizePublicNewsFeedItem, NEWS_PAGE_FEED_LIMIT, type NewsFeedItem, type NewsFeedItemPlayer, type NewsFeedItemRow } from "lib/newsFeed";
import { timestampMicros } from "lib/projections/evidenceTime";
import { corroborateInGamePP } from "lib/lines/ppCorroboration";
import { readPenaltyClue } from "lib/lines/ppClue";
import type { OfficialPowerPlayEvidence } from "lib/lines/officialPowerPlay";
import { eligibleClaim, reconcilePP } from "lib/lines/reconcile";
import { LINE_SELECTOR_VERSION, lineSnapshotFlags, sameScheduleIdentity, unitKey, type GameLinesResponse, type LineClaim, type LineGame, type PPDecision } from "lib/lines/types";
import type { PlayerIdentity } from "../playerIdentity";
import { publicProjectionReport, selectProjectedUnitSets, verifiedOriginalTweetUrl, type ProjectedUnitSet, type ProjectionReport } from "../projectedLineups";
import { detectTweetLineContext, interpretTweetUnits, TWEET_INTERPRETATION_VERSION, tweetPipelineFlags, type EvidenceSpan, type TweetInterpretation, type TweetUnit } from "../tweetInterpretation";
import { buildTweetNewsAutomationCandidate, type TweetNewsAutomationReviewRow } from "../tweetNewsAutomation";
import { readTweetNewsRosterEvidence } from "../tweetNewsRosterEvidence";
import { extractTweetPlayerEvents, type TweetPlayerEvent } from "../tweetPlayerEvents";
import { tweetPublicationFromUrl } from "../tweetPublicationTime";
import type { OriginalSpan, ReaderExpectation, ReaderWitness, ReviewDependency, ReviewGuard, ReviewTarget } from "./contracts";
import { readReviewRows, ReviewError } from "./dependencies";
import { applyNewsAliasEditions, NEWS_CARD_COLUMNS, NEWS_LINK_COLUMNS, NEWS_REVIEW_COLUMNS, newsAliasBaseline,
  readAliasReaderEditions, sameReaderFields, type NewsSubjectChange, type ReaderEffect } from "./readerEditions";

const NEWS_POLICY = "tweet-news-admission/alias-review-v1";
const LINES_POLICY = `projected-lines/alias-review-v1:${TWEET_INTERPRETATION_VERSION}:${LINE_SELECTOR_VERSION}`;
const PREVIEW_CORRECTION = "preview";
const PROJECTION_COLUMNS = ["report_key", "team_id", "game_id", "report_date", "published_at", "received_at", "interpretation_version", "payload", "created_at"];
type NewsReview = TweetNewsAutomationReviewRow & { source_row_key: string; quoted_tweet_id: string | null };
type MaybeUndo = ReviewTarget & { priorCorrection?: string };
type SnapshotView = { gameId: number; opponentId: number; scheduleIdentity: string; designation: string; entryId: string | null; ppId: string | null;
  beforeUnit: TweetUnit | null; opponentUnit: ReturnType<typeof shownUnit> };
type GameScheduleRow = { id: number; date: string; startTime: string | null; homeTeamId: number; awayTeamId: number };

type LinesRead = GameLinesResponse | { enabled: boolean; reports: ProjectionReport[]; sets: ProjectedUnitSet[];
  navigation?: { selectedGameId: number }; reportScope?: { requestedDate: string; fallback: boolean } };
export type AliasReaderTransport = { projected: (query: URLSearchParams) => Promise<LinesRead> };

function unavailable(reason: string): never { throw new ReviewError(409, reason); }
function literalOf(original: OriginalSpan) { return { start: original.start, end: original.end, text: original.literal }; }
function sameTime(a: string | null | undefined, b: string | null | undefined) {
  const t = timestampMicros(a ?? "");
  return t !== null && t === timestampMicros(b ?? "");
}

/** Parse the same source with exactly one identity substitution and restore every source offset. */
function storedParserInput(original: OriginalSpan, player: PlayerIdentity) {
  const parsed = original.body.slice(0, original.start) + player.fullName + original.body.slice(original.end);
  const replacedEnd = original.start + player.fullName.length;
  const delta = replacedEnd - original.end;
  const asRetained = (span: EvidenceSpan): EvidenceSpan => {
    const start = span.start <= original.start ? span.start : span.start >= replacedEnd ? span.start - delta : original.start;
    const end = span.end <= original.start ? span.end : span.end >= replacedEnd ? span.end - delta : original.end;
    return { ...span, start, end, text: original.body.slice(start, end) };
  };
  return { parsed, asRetained };
}

function originalUrl(original: OriginalSpan) { return `https://x.com/${original.author.replace(/^@/, "")}/status/${original.originalId}`; }
function sourceMatches(report: ProjectionReport, original: OriginalSpan) {
  const url = verifiedOriginalTweetUrl(report.originalUrl);
  return report.text === original.body && url?.toLowerCase() === originalUrl(original).toLowerCase() && sameTime(report.originalPublishedAt, original.publishedAt);
}

function exactReview(review: NewsReview, original: OriginalSpan) {
  if (review.source_row_key !== original.captureKey && (original.role === "quote" ? review.quoted_tweet_id : review.tweet_id) !== original.originalId) return false;
  const variants = original.role === "quote" ? [review.quoted_text] : [review.enriched_text, review.raw_text, review.review_text];
  return variants.some(text => text === original.body || text?.trim() === original.body);
}

function stableLinkId(card: string, original: OriginalSpan) {
  const hash = createHash("sha256").update(`${card}:${original.hash}:${original.start}:${original.end}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function eventForCorrection(original: OriginalSpan, player: PlayerIdentity, players: PlayerIdentity[]): TweetPlayerEvent | null {
  const { parsed, asRetained } = storedParserInput(original, player);
  const events = extractTweetPlayerEvents({ text: parsed, players, publishedAt: original.publishedAt, includeClaimAnchors: true });
  const exact = events.filter(event => event.playerId === player.playerId && event.claimAnchor?.subjectSpan.start === original.start
    && event.claimAnchor.subjectSpan.end === original.start + player.fullName.length);
  if (!exact.length) return null;
  if (exact.length !== 1) unavailable("News extraction has multiple claims for the approved span.");
  const event = exact[0]!;
  if (event.kind === "goalie" || event.translatedEvidence || event.reviewReason || !event.claimAnchor) {
    unavailable("The News subject depends on a protected or multi-source claim.");
  }
  return { ...event, resolutionBasis: "alias", evidence: asRetained(event.evidence),
    claimAnchor: { subjectSpan: asRetained(event.claimAnchor.subjectSpan), predicateSpan: asRetained(event.claimAnchor.predicateSpan) } };
}

function lineUnitForCorrection(original: OriginalSpan, player: PlayerIdentity, roster: PlayerIdentity[]) {
  const { parsed, asRetained } = storedParserInput(original, player);
  const parsedReading = interpretTweetUnits(parsed, roster);
  const units = parsedReading.units.filter(unit => unit.evidence.some((span, i) => span.start === original.start &&
    span.end === original.start + player.fullName.length && unit.players[i]?.playerId === player.playerId));
  if (units.length > 1) unavailable("The approved Lines span maps to multiple slots.");
  const unit = units[0];
  return unit ? { ...unit, evidence: unit.evidence.map(asRetained) } : null;
}

function exactSlot(unit: TweetUnit | null | undefined, original: OriginalSpan) {
  return unit?.evidence.findIndex(span => sameReaderFields(span, literalOf(original))) ?? -1;
}

function shownUnit(unit: TweetUnit | null | undefined) {
  if (!unit) return null;
  const { situation, number, explicitNumber, players, group, complete, listing } = unit;
  return { situation, number, explicitNumber, players, group, complete, listing };
}

const GAME_COLUMNS = ["id", "date", "startTime", "homeTeamId", "awayTeamId"];
function retainedSchedule(row: GameScheduleRow, states: Array<{ game_id: number; observed_at: string; payload: LineGame }>): LineGame {
  const scheduleIdentity = `${row.id}:${row.startTime ?? row.date}:OK`;
  const state = states.filter(state => state.game_id === row.id && sameScheduleIdentity(state.payload.scheduleIdentity, scheduleIdentity))
    .sort((a, b) => b.observed_at.localeCompare(a.observed_at))[0]?.payload;
  return state ?? { id: row.id, date: row.date, homeTeamId: row.homeTeamId, awayTeamId: row.awayTeamId,
    scheduledStart: row.startTime, scheduleIdentity, homeAbbreviation: "", awayAbbreviation: "", phase: "unknown", actualStart: null,
    observedAt: null, stateSource: null, replacesGameId: null };
}

function afterDates(date: string, days: number) {
  const day = Date.parse(`${date}T00:00:00Z`);
  return Array.from({ length: days }, (_, index) => new Date(day + (index + 1) * 86400_000).toISOString().slice(0, 10));
}

function cardFields(item: NewsFeedItem) {
  return { id: item.id, status: item.card_status, headline: item.headline, blurb: item.blurb, category: item.category, subcategory: item.subcategory,
    teamId: item.team_id, observedAt: item.observed_at, publishedAt: item.published_at, sourcePostedAt: item.source_posted_at,
    credit: item.source_attribution,
    players: item.players.map(({ player_id, player_name, team_id, role }) => ({ player_id, player_name, team_id, role }))
      .sort((a, b) => (a.player_id ?? -1) - (b.player_id ?? -1) || a.role.localeCompare(b.role) || a.player_name.localeCompare(b.player_name)),
    claims: getPublicNewsClaimPresentation(item).claims };
}

async function declareNews(args: { read: (dependency: ReviewDependency) => Promise<any[]>; db: any; original: OriginalSpan; player: PlayerIdentity }): Promise<ReaderExpectation> {
  const { read, original, player, db } = args;
  const ids = [...new Set([original.originalId, ...original.carrierId ? [original.carrierId] : []])];
  const reviews = (await Promise.all([read({ table: "tweet_pattern_review_items", where: { tweet_id: ids }, columns: NEWS_REVIEW_COLUMNS }),
    read({ table: "tweet_pattern_review_items", where: { quoted_tweet_id: original.originalId }, columns: NEWS_REVIEW_COLUMNS })])).flat() as NewsReview[];
  const exact = [...new Map(reviews.filter(review => exactReview(review, original)).map(row => [row.id, row])).values()];
  const reviewIds = exact.map(row => row.id);
  const keyedCards = (await Promise.all([
    read({ table: "news_feed_items", where: { original_tweet_id: original.originalId }, columns: NEWS_CARD_COLUMNS }),
    read({ table: "news_feed_items", where: { source_tweet_id: ids }, columns: NEWS_CARD_COLUMNS }),
    ...(reviewIds.length ? [read({ table: "news_feed_items", where: { source_review_item_id: reviewIds }, columns: NEWS_CARD_COLUMNS })] : []),
  ])).flat() as NewsFeedItemRow[];
  const cards = [...new Map(keyedCards.map(row => [row.id, row])).values()];
  if (reviews.length && !exact.length) unavailable("A News review exists but its exact source edition cannot be established.");
  if (cards.length > 1 || exact.length > 1) unavailable("Multiple News editions require editorial reconciliation.");
  const card = cards[0];
  const review = exact[0];
  const retained = review ? readTweetNewsRosterEvidence(review) : null;
  const newsTeam = retained?.players.find(row => row.id === player.playerId)?.team_id ?? review?.team_id ?? null;
  const newsPlayer = { ...player, teamId: newsTeam };
  const roster: PlayerIdentity[] = (retained?.players ?? []).filter(row => row.id !== player.playerId).map(row => ({
    playerId: row.id, fullName: row.fullName, lastName: row.lastName ?? row.fullName.split(" ").at(-1)!, position: row.position, teamId: row.team_id, aliases: row.aliases,
  }));
  if (newsTeam != null) roster.push(newsPlayer);
  const typed = review && newsTeam != null ? eventForCorrection(original, newsPlayer, roster) : null;
  const retainedReading = review?.metadata?.retainedInterpretation as Partial<TweetInterpretation> | undefined;
  const parserInput = storedParserInput(original, newsPlayer).parsed;
  const admissionSource = (text: string | null) => text === original.body ? parserInput : text;
  const delta = parserInput.length - original.body.length;
  const admittedReview = review && typed ? { ...review,
    ...(original.role === "quote" ? { quoted_text: admissionSource(review.quoted_text) } : {
      raw_text: admissionSource(review.raw_text), enriched_text: admissionSource(review.enriched_text),
    }), review_text: admissionSource(review.review_text), metadata: {
      ...review.metadata,
      intakeRosterEvidence: retained?.publishedAt && retained.text === original.body ? { ...retained, text: parserInput,
        reviewSpans: retained.reviewSpans.filter(span => span.start !== original.start || span.end !== original.end)
          .map(span => ({ start: span.start >= original.end ? span.start + delta : span.start, end: span.end >= original.end ? span.end + delta : span.end })),
      } : review.metadata?.intakeRosterEvidence,
      retainedInterpretation: { ...retainedReading, version: retainedReading?.version ?? TWEET_INTERPRETATION_VERSION,
        units: retainedReading?.units ?? [], unresolved: [], events: [typed] },
    },
  } : review;
  const candidate = admittedReview ? buildTweetNewsAutomationCandidate({ row: admittedReview,
    players: roster.map(row => ({ id: row.playerId, fullName: row.fullName, lastName: row.lastName, position: row.position ?? null, team_id: row.teamId ?? null })),
    nowIso: original.receivedAt ?? original.publishedAt }) : null;
  // An existing return card may already have editorial authority to retain a tentative report
  // even when the autonomous dictionary would not produce a new card for those words.
  const tentativeReturn = card?.category === "RETURN" && ["RETURNING", "PROJECTED RETURN"].includes(card.subcategory ?? "")
    && typed?.kind === "injury" && typed.state === "possible_return" && typed.modality === "tentative" && typed.availability === "uncertain";
  const rule = tentativeReturn ? "existing-tentative-return" : (candidate?.metadata.automation as { primaryRuleId?: string } | undefined)?.primaryRuleId ?? null;
  const policy = `${NEWS_POLICY}:${tweetPipelineFlags().publishing}:${rule ?? "no-admission"}`;
  if (!card) {
    if (candidate) unavailable("News admits this original but the target card edition is unavailable.");
    return { surface: "news", key: `source:${original.originalId}`, policy, outcome: "not_applicable", guards: [],
      baseline: { reviews: reviewIds, cards: [] }, expected: { audience: "published", reason: review ? `News admission has no matching rule (${review.parser_filter_status ?? "unclassified"}).` : "Exact original and carrier have no News review or card dependency." } };
  }
  if (!review || review.id !== card.source_review_item_id || !typed) unavailable("The existing News card has no qualified exact typed subject.");
  if (!candidate && !tentativeReturn) unavailable("The existing News card has no current automatic admission.");
  if (card.metadata?.ordinaryNewsWriteProtocol !== "automatic_linked_v1" || review.review_status !== "pending" || card.card_status === "archived"
    || (!tentativeReturn && (card.category !== candidate?.category || card.subcategory !== candidate.subcategory)))
    unavailable("The existing News card is protected by editorial state or its admission changed.");
  const links = await read({ table: "news_feed_item_players", where: { news_item_id: card.id }, columns: NEWS_LINK_COLUMNS }) as NewsFeedItemPlayer[];
  const interpretation = card.metadata?.interpretation as Partial<TweetInterpretation> | undefined;
  const oldEvents = (interpretation?.events ?? []).filter(event => sameReaderFields(event.claimAnchor?.subjectSpan, literalOf(original)));
  if (oldEvents.length > 1 || interpretation?.events?.some(event => !event.claimAnchor && event.evidence.start <= original.start && event.evidence.end >= original.end))
    unavailable("News lacks a unique retained subject anchor for this correction.");
  const old = oldEvents[0] ?? null;
  if (old && (old.kind !== typed.kind || old.state !== typed.state || old.modality !== typed.modality || old.availability !== typed.availability))
    unavailable("News admission would change the substance of the retained claim.");
  const oldLinks = links.filter(link => old ? link.player_id === old.playerId : link.player_id == null && link.player_name === original.literal);
  if (oldLinks.length > 1 || (old && old.playerId !== player.playerId && interpretation?.events?.some(event => event !== old && event.playerId === old.playerId)))
    unavailable("An existing News player link is shared with another retained claim.");
  const link = oldLinks[0] ?? null;
  const corrected: NewsSubjectChange = { eventBefore: old,
    eventAfter: old ? { ...old, playerId: typed.playerId, playerName: typed.playerName, teamId: typed.teamId, resolutionBasis: "alias", uniqueInitials: undefined } : typed,
    linkBefore: link,
    linkAfter: { ...link, id: link?.id ?? stableLinkId(card.id, original), news_item_id: card.id, player_id: player.playerId,
      player_name: player.fullName, team_id: newsTeam, role: link?.role ?? "subject" }, clearSpan: literalOf(original) };
  const before = { card: newsAliasBaseline(card, links), review };
  const after = { subject: corrected };
  const edition = applyNewsAliasEditions(card, links, review, [{ correction_id: PREVIEW_CORRECTION, reader_key: card.id,
    before, after, supersedes_correction_id: null, created_at: original.receivedAt ?? original.publishedAt }]);
  const publicFields = (row: NewsFeedItemRow, players: NewsFeedItemPlayer[], proof?: typeof edition) => {
    const rendered = sanitizePublicNewsFeedItem({ ...row, players, alias_correction_ids: proof?.correctionIds, alias_reviewed_subjects: proof?.subjects }, review);
    rendered.source_posted_at = tweetPublicationFromUrl(rendered.source_url);
    return cardFields(rendered);
  };
  const beforeFields = publicFields(card, links);
  const expectedFields = publicFields(edition.row, edition.players, edition);
  if (!expectedFields.claims.some(event => event.playerId === player.playerId && sameReaderFields(event.claimAnchor?.subjectSpan, literalOf(original))))
    unavailable("The normal NewsCard policy does not show the exact corrected claim.");
  const currentItems = await fetchNewsFeedItems({ supabase: db, status: "published", limit: NEWS_PAGE_FEED_LIMIT });
  const control = card.card_status === "draft" ? currentItems.find(item => item.id !== card.id)?.id ?? null : null;
  if (card.card_status === "draft" && !control) unavailable("A healthy published News control is unavailable.");
  if (card.card_status === "published" && !currentItems.some(item => item.id === card.id)) unavailable("The target is outside the ordinary published News feed.");
  const already = old?.playerId === player.playerId && link?.player_id === player.playerId &&
    beforeFields.claims.some(claim => claim.playerId === player.playerId && sameReaderFields(claim.claimAnchor?.subjectSpan, literalOf(original)));
  return { surface: "news", key: card.id, policy, guards: [],
    outcome: card.card_status === "draft" ? "withheld" : already ? "already_correct" : "change",
    baseline: before, expected: { audience: card.card_status === "draft" ? "authorized draft and published" : "published",
      reason: card.card_status === "draft" ? "The existing editorial draft remains withheld." : "The News card retains its editorial edition and source credit.",
      reviewId: review.id, control, fields: already ? beforeFields : expectedFields, beforeFields, after: already ? null : after } };
}

async function declareLines(args: { read: (dependency: ReviewDependency) => Promise<any[]>; original: OriginalSpan; player: PlayerIdentity }): Promise<ReaderExpectation> {
  const { read, original, player } = args;
  const flags = lineSnapshotFlags();
  const mode = flags.entryServing ? "snapshots" : "legacy";
  const policy = `${LINES_POLICY}:${mode}:${flags.observations}:${flags.carryForward}:${tweetPipelineFlags().publishing}`;
  const [captures, storedReports] = await Promise.all([
    read({ table: "line_source_captures", where: { original_identity: [original.originalId, originalUrl(original)] }, columns: ["capture_id", "team_id", "original_identity", "captured_at", "payload"] }),
    read({ table: "tweet_projection_reports", where: { original_source_identity: original.originalId }, columns: PROJECTION_COLUMNS }),
  ]);
  const sourceReports = storedReports.map(row => row.payload as ProjectionReport).filter(report => sourceMatches(report, original));
  const sourceClaims = (captures.length ? await read({ table: "line_claim_revisions", where: { capture_id: captures.map(row => row.capture_id) },
    columns: ["claim_id", "capture_id", "team_id", "game_id", "interpretation_version", "interpreted_at", "payload"] }) : [])
    .map(row => row.payload as LineClaim).filter(claim => claim.text === original.body && sameTime(claim.time.originalPublishedAt, original.publishedAt));
  const reportSlot = sourceReports.some(report => report.interpretation.units.some(unit => exactSlot(unit, original) >= 0));
  const claimSlot = sourceClaims.some(claim => exactSlot(claim.unit, original) >= 0);
  const reading = detectTweetLineContext(original.body);
  const possibleUnit = /\b(?:power[ -]?play|pp[12]?|pk[12]?|d[ -]pairs?|line combinations?|forward lines?|lines today|rushes|lineup)\b|\s[-—–|/]\s/iu.test(original.body)
    || reading.phase === "in_game" || reportSlot || claimSlot || sourceReports.some(report => report.interpretation.unresolved
      .some(span => span.start <= original.start && span.end >= original.end && span.situation != null));
  if (!possibleUnit) return { surface: "lines", key: `source:${original.originalId}`, policy, outcome: "not_applicable", guards: [],
    baseline: { mode, captures: captures.map(row => row.capture_id), reports: sourceReports.map(report => report.key) },
    expected: { audience: "public", mode, reason: "Exact retained capture and report lookup found no applicable unit for this prose claim." } };
  if (!original.receivedAt || timestampMicros(original.receivedAt) === null) unavailable("The exact Lines source receipt clock is unavailable.");
  const involved = new Set([...sourceReports.map(report => report.teamId), ...sourceClaims.map(claim => claim.teamId)]);
  if (involved.size !== 1) unavailable("Lines needs one exact retained club and complete slot evidence.");
  const teamId = [...involved][0]!;
  const memberships = await read({ table: "rosters", where: { teamId }, columns: ["playerId", "teamId", "seasonId", "created_at", "ended_at"] });
  const publication = timestampMicros(original.publishedAt)!;
  const dated = [...new Set(memberships.filter(row => {
    const start = timestampMicros(row.created_at), end = row.ended_at === null ? null : timestampMicros(row.ended_at);
    return start !== null && start <= publication && (row.ended_at === null || end !== null && publication < end);
  }).map(row => row.playerId as number))];
  if (!dated.includes(player.playerId)) unavailable("Lines cannot establish the approved player's publication-time club membership.");
  const rows = await read({ table: "players", where: { id: dated }, columns: ["id", "fullName", "lastName", "position"] });
  if (rows.length !== dated.length) unavailable("Lines publication roster is incomplete.");
  const roster = rows.map(row => ({ playerId: row.id, fullName: row.fullName, lastName: row.lastName, position: row.position, teamId }));
  const unit = lineUnitForCorrection(original, { ...player, teamId }, roster);
  if (!unit?.complete || !["es_forward", "es_defense", "pp", "pk"].includes(unit.situation)) unavailable("The complete, exact Lines unit remains unproven.");
  const slot = exactSlot(unit, original);
  if (slot < 0) unavailable("Lines parsing produced no anchored approved slot.");
  const claims = sourceClaims.filter(claim => claim.unit && unitKey(claim.unit) === unitKey(unit));
  const reports = sourceReports.filter(report => report.gameId != null && !report.reviewReason);
  const claim = claims.length === 1 ? claims[0] : null;
  const report = reports.length === 1 ? reports[0] : null;
  const gameId = mode === "snapshots" ? claim?.gameId : report?.gameId;
  if (!gameId) unavailable("Lines has no single verified game and source edition for the slot.");
  const games = await read({ table: "games", where: { id: gameId }, columns: GAME_COLUMNS }) as GameScheduleRow[];
  const game = games[0]!;
  if (games.length !== 1 || ![game.homeTeamId, game.awayTeamId].includes(teamId)) unavailable("Lines game assignment has changed.");
  const oldUnit = mode === "snapshots" ? claim!.unit : report!.interpretation.units.find(candidate => unitKey(candidate) === unitKey(unit)) ?? null;
  if (oldUnit?.players.some((prior, index) => oldUnit.evidence[index] && !sameReaderFields(oldUnit.evidence[index], literalOf(original))
    && !unit.players.some((p, i) => p.playerId === prior.playerId && sameReaderFields(unit.evidence[i], oldUnit.evidence[index]))))
    unavailable("Lines correction would change a different retained slot.");
  const correct = oldUnit?.complete && oldUnit.players[exactSlot(oldUnit, original)]?.playerId === player.playerId;
  const scope = { gameId, teamId, opponentId: teamId === game.homeTeamId ? game.awayTeamId : game.homeTeamId, date: game.date, mode };
  const baseline: Record<string, unknown> = { game, unit: oldUnit };
  let key: string;
  let after: Record<string, unknown>;
  let snapshotViews: SnapshotView[] | undefined;
  if (mode === "snapshots") {
    const current = claim!;
    if (!flags.observations || unit.situation !== "pp" || !eligibleClaim(current) || current.phase !== "in_game" || !current.unit?.explicitNumber)
      unavailable("The Snapshot slot lacks admitted, dated in-game PP evidence or is protected by its entry policy.");
    const needsOfficial = !correct && current.binding.evidence.some(evidence => evidence.startsWith("nhl_pp_on_ice:") || evidence.startsWith("nhl_pp_faceoff:"));
    const receipts = needsOfficial ? await read({ table: "line_alias_pp_corroboration", where: { game_id: gameId }, columns: ["id", "game_id", "schedule_identity", "observed_at", "payload"] }) : [];
    let corrected: LineClaim = { ...current, unit };
    if (needsOfficial) {
      const fresh = receipts.filter(row => sameScheduleIdentity(row.schedule_identity, current.binding.scheduleIdentity))
        .sort((a, b) => b.observed_at.localeCompare(a.observed_at))[0];
      const tested = fresh?.payload as { game: LineGame; evidence: OfficialPowerPlayEvidence } | undefined;
      if (!tested?.game || !tested.evidence) unavailable("The corrected five need their own retained official on-ice corroboration.");
      const binding = corroborateInGamePP({ ...corrected, gameId: null, binding: { ...current.binding, status: "unresolved" } },
        [tested.game], id => id === gameId ? tested.evidence : null, readPenaltyClue(original.body, tested.evidence.roster));
      if (binding.status !== "bound" || binding.gameId !== gameId || !sameScheduleIdentity(binding.scheduleIdentity, current.binding.scheduleIdentity)) {
        unavailable("The exact retained NHL evidence does not corroborate the corrected five for this game.");
      }
      corrected = { ...corrected, binding: { ...current.binding, evidence: [...binding.evidence, ...binding.metadata ?? []] } };
    }
    const laterGames = flags.carryForward ? await read({ table: "games", where: { date: afterDates(game.date, 7) }, columns: GAME_COLUMNS }) as GameScheduleRow[] : [];
    const next = laterGames.filter(row => [row.homeTeamId, row.awayTeamId].includes(teamId))
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)[0];
    const selectedGames = next ? [game, next] : [game];
    const gameIds = selectedGames.map(row => row.id);
    const sideIds = [...new Set(selectedGames.flatMap(row => [row.homeTeamId, row.awayTeamId]))];
    const [entries, decisions, gameClaims, states] = await Promise.all([
      read({ table: "line_entry_revisions", where: { game_id: gameIds, team_id: sideIds }, columns: ["entry_id", "game_id", "team_id", "revision", "previous_id", "created_at", "payload"] }),
      read({ table: "line_pp_decisions", where: { game_id: gameIds, team_id: sideIds }, columns: ["decision_id", "game_id", "team_id", "unit_number", "revision", "replaces_id", "decided_at", "payload"] }),
      read({ table: "line_claim_revisions", where: { game_id: gameIds, team_id: sideIds }, columns: ["claim_id", "capture_id", "game_id", "interpretation_version", "interpreted_at", "payload"] }),
      read({ table: "line_game_state_observations", where: { game_id: gameIds }, columns: ["state_id", "game_id", "observed_at", "schedule_identity", "payload"] }),
    ]);
    const retainedClaims = gameClaims.map(row => row.payload as LineClaim);
    const newer = retainedClaims.some(other => other.gameId === gameId && other.id !== current.id && other.teamId === teamId &&
      other.unit && unitKey(other.unit) === unitKey(unit) && eligibleClaim(other) && Date.parse(other.time.originalPublishedAt ?? "") >= Date.parse(original.publishedAt));
    if (newer) unavailable("A newer or competing Snapshot report protects the selected slot.");
    const snapshotGames = selectedGames.map(row => retainedSchedule(row, states));
    const rosterIntervals = memberships.map(row => ({ playerId: row.playerId, teamId: row.teamId, from: row.created_at, until: row.ended_at,
      evidenceId: `roster:${row.playerId}:${row.teamId}:${row.created_at}:${row.ended_at ?? "open"}` }));
    const now = new Date().toISOString();
    const select = (candidate: LineGame, side: number, claims: LineClaim[]) => {
      const previous = decisions.filter(row => row.game_id === candidate.id && row.team_id === side).map(row => row.payload as PPDecision)
        .sort((a, b) => b.revision - a.revision);
      return reconcilePP({ game: candidate, teamId: side, games: snapshotGames, claims, previous, now,
        carryForward: flags.carryForward, memberships: rosterIntervals }).find(decision => decision.unitNumber === unit.number)?.selection;
    };
    const correctedClaims = retainedClaims.map(other => other.id === current.id ? corrected : other);
    snapshotViews = snapshotGames.flatMap(candidate => {
      if (candidate.phase === "postponed") return [];
      const selected = select(candidate, teamId, correctedClaims);
      if (!selected?.claims.some(value => value.id === current.id) || !sameReaderFields(shownUnit(selected.unit), shownUnit(unit))) return [];
      const opponent = candidate.homeTeamId === teamId ? candidate.awayTeamId : candidate.homeTeamId;
      return [{ gameId: candidate.id, opponentId: opponent, scheduleIdentity: candidate.scheduleIdentity, designation: selected.designation,
        entryId: entries.filter(row => row.game_id === candidate.id && row.team_id === teamId).sort((a, b) => b.revision - a.revision)[0]?.entry_id ?? null,
        ppId: decisions.filter(row => row.game_id === candidate.id && row.team_id === teamId && row.unit_number === unit.number)
          .sort((a, b) => b.revision - a.revision)[0]?.decision_id ?? null,
        beforeUnit: select(candidate, teamId, retainedClaims)?.unit ?? null, opponentUnit: shownUnit(select(candidate, opponent, retainedClaims)?.unit) }];
    });
    if (!snapshotViews.some(view => view.gameId === gameId)) unavailable("The ordinary Snapshot selector does not admit the corrected complete slot.");
    Object.assign(baseline, { claim: current, views: snapshotViews, entries: entries.map(row => row.entry_id), decisions: decisions.map(row => row.decision_id) });
    key = `claim:${current.id}`;
    after = { claim: corrected };
  } else {
    const current = report!;
    if (!tweetPipelineFlags().publishing || current.date !== game.date || current.session) unavailable("Legacy Lines has no enabled exact-game projection for this slot.");
    const competitorRows = await read({ table: "tweet_projection_reports", where: { game_id: gameId }, columns: PROJECTION_COLUMNS });
    const all = competitorRows.map(row => row.payload as ProjectionReport).filter(other => other.gameId === gameId && other.date === game.date);
    const corrected = { ...current, interpretation: { ...current.interpretation, units: [...current.interpretation.units.filter(candidate => unitKey(candidate) !== unitKey(unit)), unit] } };
    const sets = selectProjectedUnitSets(all.map(other => publicProjectionReport(other.key === current.key ? corrected : other)));
    const selected = sets.find(set => set.reports.some(item => item.key === current.key) && set.units.some(shown => sameReaderFields(shownUnit(shown), shownUnit(unit))));
    if (!selected) unavailable("The ordinary Legacy selector does not admit the corrected complete slot.");
    const beforeSet = selectProjectedUnitSets(all.map(other => publicProjectionReport(other)))
      .find(set => set.key === selected.key && set.reports.some(item => item.key === current.key));
    Object.assign(baseline, { report: current, set: selected.key, setPublishedAt: selected.publishedAt,
      beforeSetPublishedAt: beforeSet?.publishedAt ?? null, beforeShownUnit: beforeSet?.units.find(shown => unitKey(shown) === unitKey(unit)) ?? null });
    key = `report:${current.key}`;
    after = { unit: { unitBefore: oldUnit, unitAfter: unit, clearSpan: literalOf(original) } };
  }
  return { surface: "lines", key, policy, guards: [], outcome: correct ? "already_correct" : "change", baseline,
    expected: { ...scope, audience: "public", reason: "The public selector must serve the exact corrected slot and original source clocks.",
      unit, sourceUrl: originalUrl(original), publishedAt: original.publishedAt, receivedAt: original.receivedAt,
      ...(snapshotViews ? { snapshotViews } : {}), after: correct ? null : after } };
}

export async function declareAliasReaders(db: any, original: OriginalSpan, playerId: number): Promise<ReaderExpectation[]> {
  if (!Number.isSafeInteger(original.start) || original.start < 0 || !Number.isSafeInteger(original.end) || original.end <= original.start
    || original.end > original.body.length || original.units !== "utf16" || original.body.slice(original.start, original.end) !== original.literal
    || timestampMicros(original.publishedAt) === null || createHash("sha256").update(original.body).digest("hex") !== original.hash) {
    unavailable("The original's exact reader span is unavailable.");
  }
  const { rows, guard } = await readReviewRows(db, { table: "players", where: { id: playerId }, columns: ["id", "fullName", "lastName", "position"] });
  const row = rows[0];
  if (rows.length !== 1 || !row?.fullName || !row.lastName) unavailable("The selected identity is unavailable to reader admission.");
  const player: PlayerIdentity = { playerId, fullName: row.fullName, lastName: row.lastName, position: row.position };
  const declare = async (fn: (args: { read: (dependency: ReviewDependency) => Promise<any[]>; db: any; original: OriginalSpan; player: PlayerIdentity }) => Promise<ReaderExpectation>) => {
    const guards: ReviewGuard[] = [guard];
    const read = async (dependency: ReviewDependency) => {
      const result = await readReviewRows(db, dependency);
      guards.push(result.guard);
      return result.rows;
    };
    const expectation = await fn({ read, db, original, player });
    return { ...expectation, guards: guards.sort((a, b) => a.table.localeCompare(b.table) || JSON.stringify(a.where).localeCompare(JSON.stringify(b.where))) };
  };
  return Promise.all([declare(declareNews), declare(declareLines)]);
}

async function recheckReaders(db: any, target: ReviewTarget, playerId: number) {
  if (!target.original || target.readers.length !== 2 || new Set(target.readers.map(reader => reader.surface)).size !== 2) {
    unavailable("The decision does not contain both exact reader contracts.");
  }
  const current = await declareAliasReaders(db, target.original, playerId);
  const priorFor = (reader: ReaderExpectation) => target.readers.find(prior => prior.surface === reader.surface);
  if (!current.every(reader => {
    const prior = priorFor(reader);
    if (!prior) return false;
    const { control: _currentControl, ...currentExpected } = reader.expected;
    const { control: _priorControl, ...priorExpected } = prior.expected;
    return sameReaderFields({ ...reader, expected: currentExpected }, { ...prior, expected: priorExpected, guards: prior.guards.filter(guard => guard.table !== "player_alias_review_reader_editions") });
  })) {
    unavailable("Reader admission, selection or editorial revision changed. Refresh the preview.");
  }
  return target.readers;
}

export async function prepareAliasCorrection(db: any, target: MaybeUndo, playerId: number): Promise<{ effects: ReaderEffect[] }> {
  const readers = await recheckReaders(db, target, playerId);
  const changed = readers.flatMap(reader => {
    const after = reader.expected.after as Record<string, unknown> | null | undefined;
    return after ? [{ surface: reader.surface, key: reader.key, before: reader.baseline, after }] : [];
  });
  const effects = !target.priorCorrection ? changed : await Promise.all(changed.map(async effect => {
    const current = (await readAliasReaderEditions(db, effect.surface, [effect.key])).get(effect.key) ?? [];
    if (!current.some(edition => edition.correction_id === target.priorCorrection && sameReaderFields(edition.before, effect.before)
      && sameReaderFields(edition.after, effect.after))) unavailable("The original reader effect no longer owns this edition.");
    return { ...effect, after: {} };
  }));
  return { effects };
}

const canonicalLines: AliasReaderTransport = {
  async projected(query) {
    const configured = (await refreshAliasSwitches()).readerOrigin;
    if (!configured) throw new Error("The ordinary cached projected Lines origin is unavailable.");
    const origin = new URL(configured);
    if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
      throw new Error("Invalid projected Lines origin.");
    }
    const response = await fetch(new URL(`/api/v1/lines/projected?${query}`, origin), {
      redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Ordinary projected Lines returned ${response.status}.`);
    return response.json();
  },
};

export async function verifyAliasReaders(db: any, target: MaybeUndo, correctionId: string, playerId: number,
  transport: AliasReaderTransport = canonicalLines): Promise<ReaderWitness[]> {
  const make = (reader: ReaderExpectation, state: ReaderWitness["state"], reason: string,
    observed: Record<string, unknown> = {}, revision: string | null = null): ReaderWitness => ({
    surface: reader.surface, key: reader.key, state, correctionId, revision, reason, observed,
    changes: state === "verified" && reader.outcome === "change" && !target.priorCorrection ? 1 : 0,
  });
  let readers: ReaderExpectation[];
  try { readers = await recheckReaders(db, target, playerId); }
  catch (error) {
    return target.readers.map(reader => make(reader, error instanceof ReviewError && error.status === 409 ? "conflict" : "unavailable",
      error instanceof Error ? error.message : "Reader contract is unavailable."));
  }
  return Promise.all(readers.map(async reader => {
    const expected = reader.expected;
    const requiresCorrection = expected.after != null;
    const matchedGuard = reader.guards.map(guard => guard.revision).join(":");
    try {
      if (reader.outcome === "not_applicable") {
        return make(reader, "verified", String(expected.reason), { policy: reader.policy, frontier: matchedGuard }, matchedGuard);
      }
      if (reader.surface === "news") {
        const published = await fetchNewsFeedItems({ supabase: db, status: "published", limit: NEWS_PAGE_FEED_LIMIT });
        const withheld = reader.outcome === "withheld";
        if (withheld && (!published.some(item => item.id === expected.control) || published.some(item => item.id === reader.key))) {
          return make(reader, "unavailable", "The healthy published control or exclusion is unavailable.");
        }
        const feed = withheld ? await fetchNewsFeedItems({ supabase: db, status: "draft", reviewItemId: String(expected.reviewId), limit: 25 }) : published;
        const card = feed.find(item => item.id === reader.key);
        if (!card) return make(reader, "unavailable", "The declared News card was absent from its reader.");
        const observed = { fields: cardFields(card), edition: card.alias_correction_ids ?? [], ...(withheld ? { control: expected.control } : {}) };
        const version = card.alias_correction_ids?.join(":") || card.updated_at;
        if (requiresCorrection && !card.alias_correction_ids?.includes(correctionId)) return make(reader, "stale", "The News reader has no lineage to this correction.", observed, version);
        const fields = target.priorCorrection && requiresCorrection ? expected.beforeFields : expected.fields;
        if (!sameReaderFields(observed.fields, fields) || (target.priorCorrection && observed.edition.includes(target.priorCorrection)))
          return make(reader, "conflict", "News fields differ from the approved card or credit.", observed, version);
        return make(reader, "verified", withheld ? "The authorized draft was corrected and excluded from the healthy published feed." : "The published NewsCard fields and lineage match.", observed, version);
      }
      const correctedUnit = expected.unit as TweetUnit;
      const readGame = (gameId: unknown) => transport.projected(new URLSearchParams({ view: "game", gameId: String(gameId) }));
      if (expected.mode === "snapshots") {
        const views = expected.snapshotViews as SnapshotView[];
        const observations: Array<Record<string, unknown>> = [];
        const revisions: string[] = [];
        for (const view of views) {
          const served = await readGame(view.gameId);
          if (!served?.enabled) return make(reader, "unavailable", "The ordinary Snapshot reader is unavailable.");
          if (!("mode" in served) || served.status !== "ready" || served.game?.id !== view.gameId || !sameScheduleIdentity(served.game.scheduleIdentity, view.scheduleIdentity)) {
            return make(reader, "conflict", "The Snapshot reader selected a different mode or game.");
          }
          const team = served.teams.find(team => team.teamId === expected.teamId);
          const opponent = served.teams.find(team => team.teamId === view.opponentId);
          if (!team || !opponent) return make(reader, "unavailable", "The exact game sides were unavailable to the Snapshot reader.");
          const decision = team.ppDefaults.find(result => result.unitNumber === correctedUnit.number);
          const selected = decision?.selection;
          const opponentUnit = shownUnit(opponent.ppDefaults.find(result => result.unitNumber === correctedUnit.number)?.selection?.unit);
          const source = selected?.claims.find(claim => claim.id === reader.key.slice("claim:".length) || claim.aliasCorrectionIds?.includes(correctionId));
          const observed = { gameId: view.gameId, unit: selected?.unit ?? null, designation: selected?.designation,
            originGameId: selected?.originGameId, source: source?.sourceUrl ?? null, publishedAt: source?.time.originalPublishedAt ?? null,
            receivedAt: source?.time.ingestedAt ?? null, edition: source?.aliasCorrectionIds ?? [], opponentId: opponent.teamId, opponentUnit,
            readerEdition: decision ? { id: decision.id, decidedAt: decision.decidedAt } : null };
          if (requiresCorrection && !source?.aliasCorrectionIds?.includes(correctionId)) return make(reader, "stale", "The selected Snapshot slot has no lineage to this correction.", observed, source?.id ?? null);
          const unit = target.priorCorrection && requiresCorrection ? view.beforeUnit : correctedUnit;
          if (!decision || !source || (target.priorCorrection && source.aliasCorrectionIds?.includes(target.priorCorrection))
            || !sameReaderFields(shownUnit(selected?.unit), shownUnit(unit)) || !sameReaderFields(opponentUnit, view.opponentUnit)
            || selected?.originGameId !== expected.gameId || selected?.designation !== view.designation || source.sourceUrl !== expected.sourceUrl
            || !sameTime(source.time.originalPublishedAt, String(expected.publishedAt)) || !sameTime(source.time.ingestedAt, expected.receivedAt as string | null)) {
            return make(reader, "conflict", "Snapshot slot, original source, clocks or opposing side differ.", observed, source?.id ?? null);
          }
          observations.push(observed);
          revisions.push(`${decision.id}:${source.id}`);
        }
        return make(reader, "verified", "The ordinary Snapshot selector served the approved PP slot in every declared game.", { views: observations }, revisions.join(":"));
      }
      const served = await readGame(expected.gameId);
      if (!served?.enabled) return make(reader, "unavailable", "The ordinary Legacy Lines reader is unavailable.");
      if ("mode" in served) return make(reader, "conflict", "The Legacy reader selected a different mode.");
      const compensating = Boolean(target.priorCorrection && requiresCorrection);
      const unit = (compensating ? reader.baseline.beforeShownUnit : correctedUnit) as TweetUnit | null;
      if (expected.mode !== "legacy" || served.navigation?.selectedGameId !== expected.gameId || served.reportScope?.fallback) {
        return make(reader, "conflict", "The Legacy reader selected a different mode or game.");
      }
      const report = served.reports.find(item => `report:${item.key}` === reader.key && item.teamId === expected.teamId);
      const set = served.sets.find(item => item.key === reader.baseline.set && item.reports.some(item => item.key === report?.key));
      const selectedReport = set?.reports.find(item => item.key === report?.key && item.teamId === expected.teamId);
      const shown = set?.units.find(shown => unitKey(shown) === unitKey(correctedUnit));
      const observed = { unit: shown ?? null, source: report?.originalUrl ?? null,
        edition: report?.aliasCorrectionIds ?? [], selectedEdition: selectedReport?.aliasCorrectionIds ?? [],
        publishedAt: report?.originalPublishedAt ?? null, receivedAt: report?.receivedAt ?? null, setPublishedAt: set?.publishedAt ?? null };
      const version = report ? [report.key, ...(unit ? observed.selectedEdition : observed.edition)].join(":") : null;
      if (requiresCorrection && (!observed.edition.includes(correctionId) || unit && !observed.selectedEdition.includes(correctionId))) {
        return make(reader, "stale", "The selected Legacy slot and report do not both carry this correction.", observed, version);
      }
      const expectedSetClock = compensating ? reader.baseline.beforeSetPublishedAt : reader.baseline.setPublishedAt;
      const sources = [report, selectedReport].filter((source): source is ProjectionReport => Boolean(source));
      if (!report || unit && (!selectedReport || !sameTime(set?.publishedAt, expectedSetClock as string))
        || (target.priorCorrection && [observed.edition, observed.selectedEdition].some(ids => ids.includes(target.priorCorrection!)))
        || !sameReaderFields(shownUnit(shown), shownUnit(unit))
        || sources.some(source => source.originalUrl !== expected.sourceUrl || !sameTime(source.originalPublishedAt, String(expected.publishedAt))
          || !sameTime(source.receivedAt, expected.receivedAt as string | null))) {
        return make(reader, "conflict", "Legacy slot, original source or clocks differ.", observed, version);
      }
      return make(reader, "verified", "The ordinary Legacy selector served the approved slot.", observed, version);
    } catch (error) {
      return make(reader, "unavailable", error instanceof Error ? error.message : "Reader unavailable.");
    }
  }));
}
