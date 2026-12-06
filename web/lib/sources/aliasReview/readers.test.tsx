import { createHash } from "node:crypto";
import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NewsCard from "components/NewsFeed/NewsCard";
import { ProjectedLineupsContent } from "components/LineCombinations/ProjectedLineups";
import { fetchNewsFeedItems, getPublicNewsClaimPresentation } from "lib/newsFeed";
import { lineTestDatabase } from "lib/lines/testDatabase";
import { curtisClaim, game0392, game0406, html0392, pbp0392, silberFive, silberPostedAt, silberText, url0392, wshPublicationRoster } from "lib/lines/testPpFixtures";
import { officialPowerPlayEvidence } from "lib/lines/officialPowerPlay";
import { bindInGamePPClaims } from "lib/lines/ppIntake";
import type { LineClaim } from "lib/lines/types";
import { tweetPublicationFromUrl } from "../tweetPublicationTime";
import { interpretTweetUnits } from "../tweetInterpretation";
import type { ProjectionReport } from "../projectedLineups";
import type { OriginalSpan, ReviewDependency, ReviewTarget } from "./contracts";
import type { ReaderEffect } from "./readerEditions";
import { declareAliasReaders, prepareAliasCorrection, verifyAliasReaders } from "./readers";
import projectedHandler from "pages/api/v1/lines/projected";
import { getServerSideProps as getNewsPage } from "pages/news";

const state = vi.hoisted(() => ({ from: null as any }));
vi.mock("lib/supabase/server", () => ({ default: { from: (...params: unknown[]) => state.from(...params) } }));
vi.mock("next/legacy/image", () => ({ default: () => null }));
vi.mock("lib/lines/officialPowerPlay", async load => ({ ...await load<object>(), readOfficialPowerPlay: vi.fn(async () => []) }));

const NEWS_ID = "2020000000000000000";
const NEWS_URL = `https://x.com/FixtureReporter/status/${NEWS_ID}`;
const CORRECTION = "00000000-0000-4000-8000-000000000001";
const REVERSAL = "00000000-0000-4000-8000-000000000002";
const OTHER_CORRECTION = "00000000-0000-4000-8000-000000000003";
const OTHER_REVERSAL = "00000000-0000-4000-8000-000000000004";
const EQUIVALENT_CORRECTION = "00000000-0000-4000-8000-000000000005";
const NOW = "2026-11-26T00:30:00.000Z";
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const playerId = 8479999;
const noNetwork = () => Promise.reject(new Error("No external request in the alias reader fixture"));

function database(tables: Record<string, any[]> = {}) {
  const db = lineTestDatabase({ player_alias_review_reader_editions: [], ...tables });
  state.from = db.from;
  db.rpc.mockImplementation(async (name, { p_dep, p_offset, p_limit }: { p_dep: ReviewDependency; p_offset: number; p_limit: number }) => {
    if (name !== "alias_review_read_dependency") throw new Error(`Unexpected ${name}`);
    const rows = (db.tables[p_dep.table] ?? []).filter(row => Object.entries(p_dep.where).every(([key, value]) => {
      const observed = key === "original_source_identity" ? row.payload?.provenance?.originalTweetId ?? row.payload?.originalUrl?.split("/").at(-1) : row[key];
      return Array.isArray(value) ? value.includes(observed) : value === observed;
    })).map(row => Object.fromEntries(p_dep.columns.filter(column => Object.hasOwn(row, column)).map(column => [column, row[column]])));
    return { data: { rows: rows.slice(p_offset, p_offset + p_limit), total: rows.length, revision: sha(rows) } as any, error: null };
  });
  return db;
}

const original = (body: string, literal: string, id = NEWS_ID, author = "FixtureReporter"): OriginalSpan => {
  const start = body.indexOf(literal);
  return { family: "general", captureKey: `capture:${id}`, originalId: id, carrierId: null, role: "primary", author,
    publishedAt: tweetPublicationFromUrl(`https://x.com/${author}/status/${id}`)!, receivedAt: NOW, revision: NOW,
    body, hash: createHash("sha256").update(body).digest("hex"), start, end: start + literal.length, literal, units: "utf16" };
};

async function target(db: ReturnType<typeof database>, source: OriginalSpan, id = playerId): Promise<ReviewTarget> {
  return { key: "mention", queueId: null, revision: NOW, classification: "eligible", reason: "Synthetic identity approval", original: source,
    teamId: 6, role: "skater", guards: [], readers: await declareAliasReaders(db, source, id) };
}

function append(db: ReturnType<typeof database>, effects: ReaderEffect[], id = CORRECTION, supersedes: string | null = null, createdAt = "2026-11-26T00:29:00.000Z") {
  db.tables.player_alias_review_reader_editions!.push(...effects.map(effect => ({ correction_id: id, surface: effect.surface, reader_key: effect.key,
    before: effect.before, after: effect.after, created_at: createdAt, supersedes_correction_id: supersedes })));
}

async function readProjected(query: URLSearchParams) {
  const response = { code: 200, body: undefined as any, headers: {} as Record<string, string>,
    status(code: number) { this.code = code; return this; }, json(body: unknown) { this.body = body; },
    setHeader(name: string, value: string) { this.headers[name] = value; }, end() {} };
  await projectedHandler({ method: "GET", query: Object.fromEntries(query) } as any, response as any);
  expect(response.code).toBe(200);
  expect(response.headers["Cache-Control"]).toMatch(/public, s-maxage=/);
  return response.body;
}

function privateNews() {
  const source = original("Mittelstat will not play tonight.", "Mittelstat");
  const row = { id: "review", source_row_key: source.captureKey, tweet_id: source.originalId, tweet_url: NEWS_URL, source_url: NEWS_URL,
    source_created_at: source.publishedAt, created_at: NOW, updated_at: NOW, source_label: "Original Reporter", source_account: "FixtureReporter", source_handle: "FixtureReporter",
    team_id: 6, team_abbreviation: "BOS", raw_text: source.body, enriched_text: source.body, review_text: source.body,
    review_status: "pending", parser_filter_status: "accepted", metadata: {} };
  const draft = { id: "draft-card", source_review_item_id: row.id, source_tweet_id: source.originalId, source_url: NEWS_URL, tweet_url: NEWS_URL,
    source_account: "FixtureReporter", source_label: "Original Reporter", team_id: 6, team_abbreviation: "BOS", headline: "Boston injury report",
    blurb: source.body, category: "INJURY", subcategory: "OUT", card_status: "draft", published_at: null, observed_at: source.publishedAt, created_at: NOW, updated_at: NOW,
    metadata: { ordinaryNewsWriteProtocol: "automatic_linked_v1", interpretation: { version: "retained", events: [], unresolved: [{ start: 0, end: 10, text: "Mittelstat" }] } } };
  const control = { ...draft, id: "visible-control", source_review_item_id: null, source_tweet_id: "control", headline: "Published control", blurb: "Visible report",
    card_status: "published", published_at: NOW, metadata: {} };
  const db = database({ players: [{ id: playerId, fullName: "Casey Mittelstadt", lastName: "Mittelstadt", position: "C" }],
    tweet_pattern_review_items: [row], news_feed_items: [draft, control] });
  return { db, source, draft };
}

beforeEach(() => {
  vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
  vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
  vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "false");
  vi.stubGlobal("fetch", vi.fn(noNetwork));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); cleanup(); });

describe("guarded stored-input News reader editions", () => {
  it("binds a withheld correction to the normal News feed and exact NewsCard wording", async () => {
    const { db, source, draft } = privateNews();
    const approved = await target(db, source);
    expect(approved.readers.map(reader => reader.outcome)).toEqual(["withheld", "not_applicable"]);
    const { effects } = await prepareAliasCorrection(db, approved, playerId);
    expect(effects).toHaveLength(1);
    expect((await verifyAliasReaders(db, approved, CORRECTION, playerId))[0]).toMatchObject({ state: "stale", changes: 0 });
    append(db, effects);
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
    db.from.mockClear();
    const [legacyDraft] = await fetchNewsFeedItems({ supabase: db, status: "draft", reviewItemId: "review" });
    expect(legacyDraft?.alias_correction_ids).toBeUndefined();
    expect(db.from.mock.calls.some(([name]) => name === "player_alias_review_reader_editions")).toBe(false);
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    const verified = await verifyAliasReaders(db, approved, CORRECTION, playerId);
    expect(verified.map(receipt => [receipt.state, receipt.changes])).toEqual([["verified", 0], ["verified", 0]]);
    expect(db.tables.news_feed_items![0]).toEqual(draft);
    const published = await fetchNewsFeedItems({ supabase: db, status: "published", limit: 150 });
    expect(published.map(item => item.id)).toEqual(["visible-control"]);
    const [corrected] = await fetchNewsFeedItems({ supabase: db, status: "draft", reviewItemId: "review" });
    expect(getPublicNewsClaimPresentation(corrected!).claims[0]).toMatchObject({ playerId, playerName: "Casey Mittelstadt", availability: "out" });
    render(<NewsCard item={corrected!} />);
    expect(screen.getByRole("heading", { name: "Casey Mittelstadt" })).toBeTruthy();
    const undo = { ...approved, priorCorrection: CORRECTION };
    append(db, (await prepareAliasCorrection(db, undo, playerId)).effects, REVERSAL, CORRECTION);
    expect((await verifyAliasReaders(db, undo, REVERSAL, playerId))[0]).toMatchObject({ state: "verified", changes: 0 });
  });

  it("holds a later editorial revision even when the displayed text is unchanged", async () => {
    const { db, source } = privateNews();
    const approved = await target(db, source);
    append(db, (await prepareAliasCorrection(db, approved, playerId)).effects);
    db.tables.news_feed_items![0].updated_at = "2026-11-26T00:30:00.000001Z";
    expect((await verifyAliasReaders(db, approved, CORRECTION, playerId))[0]).toMatchObject({ state: "conflict", changes: 0 });
    const [card] = await fetchNewsFeedItems({ supabase: db, status: "draft", reviewItemId: "review" });
    expect(card?.alias_correction_ids).toBeUndefined();
  });

  it("verifies the same published NewsCard fields in a later edition only with the original correction lineage", async () => {
    const { db } = privateNews();
    const body = "Mittelstadt may return tomorrow.\nDavid Pastrnak may return tomorrow.";
    const source = original(body, "Mittelstadt");
    const secondary = original(body, "David Pastrnak");
    const secondPlayer = 8477956;
    db.tables.players!.push({ id: secondPlayer, fullName: "David Pastrnak", lastName: "Pastrnak", position: "R" });
    const review = db.tables.tweet_pattern_review_items![0];
    Object.assign(review, { raw_text: body, enriched_text: body, review_text: body });
    const row = db.tables.news_feed_items![0];
    Object.assign(row, { blurb: body, category: "RETURN", subcategory: "RETURNING", card_status: "published", published_at: source.publishedAt });
    row.metadata.interpretation.unresolved = [];
    const approved = await target(db, source);
    const separatelyApproved = await target(db, secondary, secondPlayer);
    const first = (await prepareAliasCorrection(db, approved, playerId)).effects;
    const second = (await prepareAliasCorrection(db, separatelyApproved, secondPlayer)).effects;
    append(db, first);
    const originalWitness = (await verifyAliasReaders(db, approved, CORRECTION, playerId))[0];
    expect(originalWitness).toMatchObject({ state: "verified", changes: 1, revision: CORRECTION });
    append(db, second, OTHER_CORRECTION, null, "2026-11-26T00:29:01.000Z");
    expect((await verifyAliasReaders(db, approved, CORRECTION, playerId))[0]).toMatchObject({ state: "conflict", changes: 0 });

    const undoSecond = (await prepareAliasCorrection(db, { ...separatelyApproved, priorCorrection: OTHER_CORRECTION }, secondPlayer)).effects;
    append(db, undoSecond, OTHER_REVERSAL, OTHER_CORRECTION, "2026-11-26T00:29:02.000Z");
    const laterWitness = (await verifyAliasReaders(db, approved, CORRECTION, playerId))[0];
    expect(laterWitness).toMatchObject({ state: "verified", changes: 1, revision: `${CORRECTION}:${OTHER_REVERSAL}` });
    expect(laterWitness?.observed.fields).toEqual(originalWitness?.observed.fields);
    const page = await getNewsPage({} as Parameters<typeof getNewsPage>[0]);
    if (!("props" in page)) throw new Error("The ordinary News page did not return its feed.");
    const laterCard = (await page.props).items.find(item => item.id === row.id)!;
    expect(laterCard.alias_correction_ids).toEqual([CORRECTION, OTHER_REVERSAL]);
    render(<NewsCard item={laterCard} />);
    expect(screen.getByRole("heading", { name: "Casey Mittelstadt" })).toBeTruthy();

    const undoFirst = (await prepareAliasCorrection(db, { ...approved, priorCorrection: CORRECTION }, playerId)).effects;
    append(db, undoFirst, REVERSAL, CORRECTION, "2026-11-26T00:29:03.000Z");
    const equivalent = (await prepareAliasCorrection(db, approved, playerId)).effects;
    append(db, equivalent, EQUIVALENT_CORRECTION, null, "2026-11-26T00:29:04.000Z");
    const unwitnessed = (await verifyAliasReaders(db, approved, CORRECTION, playerId))[0];
    expect(unwitnessed).toMatchObject({ state: "stale", changes: 0, observed: { edition: [OTHER_REVERSAL, REVERSAL, EQUIVALENT_CORRECTION] } });
    expect(unwitnessed?.observed.fields).toEqual(originalWitness?.observed.fields);
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("keeps the retained Silber pair open when the released capture has no selected slot dependency", async () => {
  vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "true");
  vi.stubEnv("LINES_OBSERVATIONS_ENABLED", "true");
  vi.stubEnv("LINES_PP_CARRY_FORWARD_ENABLED", "true");
  const db = database({ players: wshPublicationRoster.map(player => ({ id: player.playerId, ...player })),
    tweet_projection_reports: [], line_claim_revisions: [], line_source_captures: [] });
  for (const [index, literal] of ["Strome", "Wilson"].entries()) {
    const source = original(silberText, literal, "2125747628642336776", "sammisilber");
    expect(source.publishedAt.slice(0, 19)).toBe(silberPostedAt.slice(0, 19));
    source.publishedAt = silberPostedAt;
    await expect(target(db, source, silberFive[index])).rejects.toThrow(/complete slot evidence/);
  }
  expect(db.tables.player_alias_review_reader_editions).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it("verifies a later compatible Legacy selection through the canonical projected route and requires selected-set lineage", async () => {
  const active = wshPublicationRoster.filter(player => player.teamId === 15 && player.lastName !== "Protas");
  const source = original("Projected WSH power play tonight\nPP1: Strome, Wilson, Sourdif, Chychrun, Ovechkin\nPP2: Roy, Miroshnichenko, Beauvillier, McIlrath, Leonard",
    "Strome", "2125747628642336876", "SyntheticBeat");
  source.receivedAt = "2026-11-26T00:26:00.000Z";
  const secondary = { ...original(source.body, "Roy", source.originalId, source.author), receivedAt: source.receivedAt };
  const secondPlayer = active.find(player => player.lastName === "Roy")!;
  const reading = interpretTweetUnits(source.body, active);
  const stalePlayers = [active.find(player => player.lastName === "Dubois")!, active.find(player => player.lastName === "Fehérváry")!];
  for (const [index, unit] of reading.units.entries()) {
    const old = stalePlayers[index]!;
    unit.players[0] = { playerId: old.playerId, name: old.fullName };
  }
  const report: ProjectionReport = { key: "retained-synthetic", teamId: 15, teamAbbreviation: "WSH", gameId: game0392.id, date: game0392.date, session: null,
    publishedAt: source.publishedAt, originalPublishedAt: source.publishedAt, receivedAt: source.receivedAt, interpretedAt: source.receivedAt,
    originalUrl: `https://x.com/${source.author}/status/${source.originalId}`, text: source.body,
    provenance: { originalTweetId: source.originalId, relayTweetId: null, attributionStatus: "resolved" },
    interpretation: reading };
  const db = database({ players: active.map(player => ({ id: player.playerId, fullName: player.fullName, lastName: player.lastName, position: player.position })),
    rosters: active.map(player => ({ playerId: player.playerId, teamId: 15, seasonId: 20262027, created_at: "2026-09-01T00:00:00Z", ended_at: null })),
    games: [{ id: game0392.id, date: game0392.date, startTime: game0392.scheduledStart, homeTeamId: 15, awayTeamId: 4 }],
    tweet_projection_reports: [{ report_key: report.key, team_id: report.teamId, game_id: report.gameId, report_date: report.date, payload: report, created_at: source.receivedAt }],
    tweet_projection_reports_with_goalie_receipts: [{ report_key: report.key, team_id: report.teamId, game_id: report.gameId, report_date: report.date, payload: report, created_at: source.receivedAt }],
  });
  const query = new URLSearchParams({ view: "game", gameId: String(game0392.id) });
  const stale = await readProjected(query);
  const approved = await target(db, source, silberFive[0]);
  const separatelyApproved = await target(db, secondary, secondPlayer.playerId);
  const { effects } = await prepareAliasCorrection(db, approved, silberFive[0]);
  expect(effects).toHaveLength(1);
  append(db, effects);
  vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
  db.from.mockClear();
  expect(await readProjected(query)).toEqual(stale);
  expect(db.from.mock.calls.some(([name]) => name === "player_alias_review_reader_editions")).toBe(false);
  vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
  expect((await verifyAliasReaders(db, approved, CORRECTION, silberFive[0], { projected: async () => stale }))[1]).toMatchObject({ state: "stale", changes: 0 });
  const fresh = await readProjected(query);
  expect(fresh.sets[0].units.find((unit: { number: number }) => unit.number === 1).players.map((player: { playerId: number }) => player.playerId)).toEqual(silberFive);
  append(db, (await prepareAliasCorrection(db, separatelyApproved, secondPlayer.playerId)).effects, OTHER_CORRECTION, null, "2026-11-26T00:29:01.000Z");
  const compensated = (await prepareAliasCorrection(db, { ...separatelyApproved, priorCorrection: OTHER_CORRECTION }, secondPlayer.playerId)).effects;
  append(db, compensated, OTHER_REVERSAL, OTHER_CORRECTION, "2026-11-26T00:29:02.000Z");
  const later = await readProjected(query);
  expect(later.sets[0].units).toEqual(fresh.sets[0].units);
  expect(later.sets[0].reports[0].aliasCorrectionIds).toEqual([CORRECTION, OTHER_REVERSAL]);
  render(<ProjectedLineupsContent data={later} />);
  expect(screen.getByText(/Dylan Strome — Tom Wilson — Justin Sourdif/)).toBeTruthy();

  const missingSelectionLineage = structuredClone(later);
  missingSelectionLineage.sets[0].reports = missingSelectionLineage.sets[0].reports.map((source: ProjectionReport) =>
    ({ ...source, aliasCorrectionIds: [OTHER_REVERSAL] }));
  const without = (await verifyAliasReaders(db, approved, CORRECTION, silberFive[0], { projected: async () => missingSelectionLineage }))[1];
  expect(without).toMatchObject({ state: "stale", changes: 0, observed: { edition: [CORRECTION, OTHER_REVERSAL], selectedEdition: [OTHER_REVERSAL] } });
  expect(without?.observed.unit).toEqual(later.sets[0].units.find((unit: { number: number }) => unit.number === 1));

  const changedDisplayClock = structuredClone(later);
  changedDisplayClock.sets[0].publishedAt = "2026-11-26T00:25:04.000Z";
  expect((await verifyAliasReaders(db, approved, CORRECTION, silberFive[0], { projected: async () => changedDisplayClock }))[1]).toMatchObject({
    state: "conflict", changes: 0, observed: { selectedEdition: [CORRECTION, OTHER_REVERSAL], setPublishedAt: changedDisplayClock.sets[0].publishedAt },
  });

  expect(db.tables.tweet_projection_reports![0].payload).toEqual(report);
  expect(fetch).not.toHaveBeenCalled();
  vi.stubEnv("PLAYER_ALIAS_PROJECTED_READER_ORIGIN", "https://fixture-projected.invalid");
  const readThroughFetch = vi.fn(async (url: URL) => {
    expect(url.toString()).toBe(`https://fixture-projected.invalid/api/v1/lines/projected?${query}`);
    return { ok: true, json: () => readProjected(url.searchParams) };
  });
  const timeout = vi.fn(() => new AbortController().signal);
  vi.stubGlobal("AbortSignal", { timeout });
  vi.stubGlobal("fetch", readThroughFetch);
  const verified = (await verifyAliasReaders(db, approved, CORRECTION, silberFive[0]))[1];
  expect(verified, verified?.reason).toMatchObject({ state: "verified", changes: 1,
    revision: `${report.key}:${CORRECTION}:${OTHER_REVERSAL}` });
  expect(readThroughFetch).toHaveBeenCalledTimes(1);
  expect(timeout).toHaveBeenCalledWith(5000);
  vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "false");
  expect((await verifyAliasReaders(db, approved, CORRECTION, silberFive[0]))[1]).toMatchObject({ state: "conflict", changes: 0 });
  expect(readThroughFetch).toHaveBeenCalledTimes(1);
});

it.each([["Strome", 0], ["Wilson", 1]] as const)("requires retained NHL evidence before correcting the synthetic stale Silber %s slot and its carried 0406 view", async (literal, slot) => {
  vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "true");
  vi.stubEnv("LINES_OBSERVATIONS_ENABLED", "true");
  vi.stubEnv("LINES_PP_CARRY_FORWARD_ENABLED", "true");
  const source = original(silberText, literal, "2125747628642336776", "sammisilber");
  source.publishedAt = silberPostedAt;
  source.receivedAt = "2026-11-26T00:26:00.000Z";
  const active = wshPublicationRoster.filter(player => player.teamId === 15);
  const native = interpretTweetUnits(source.body, active).units.find(unit => unit.situation === "pp" && unit.number === 1)!;
  expect(native.players.map(player => player.playerId)).toEqual(silberFive);
  const wrong = active.find(player => player.lastName === "Roy")!;
  const claim: LineClaim = { ...curtisClaim, id: "fixture-snapshot", captureId: "fixture-bound", teamId: 15, gameId: game0392.id, phase: "in_game",
    context: "game", specificity: "game", author: source.author, originalAuthor: source.author, originalIdentity: source.originalId,
    sourceUrl: `https://x.com/${source.author}/status/${source.originalId}`, text: source.body,
    provenance: { originalTweetId: source.originalId, relayTweetId: null, attributionStatus: "resolved" },
    time: { ...curtisClaim.time, originalPublishedAt: source.publishedAt, effectiveAt: source.publishedAt, ingestedAt: source.receivedAt,
      interpretedAt: source.receivedAt },
    binding: { status: "bound", evidence: ["nhl_pp_on_ice:124"], resolverVersion: "fixture", scheduleIdentity: game0392.scheduleIdentity },
    unit: { ...native, players: native.players.map((player, index) => index === slot ? { playerId: wrong.playerId, name: wrong.fullName } : player) },
    accepted: true, explicit: true, identityStatus: "resolved_at_event", reviewReasons: [], supersedes: [], retracts: [] };
  const db = database({ players: active.map(player => ({ id: player.playerId, fullName: player.fullName, lastName: player.lastName, position: player.position })),
    rosters: active.map(player => ({ playerId: player.playerId, teamId: 15, seasonId: 20262027, created_at: "2026-09-01T00:00:00Z", ended_at: null })),
    games: [game0392, game0406].map(game => ({ id: game.id, date: game.date, startTime: game.scheduledStart, homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId })),
    line_game_state_observations: [game0392, { ...game0406, observedAt: game0392.observedAt, stateSource: "fixture" }].map(game =>
      ({ game_id: game.id, observed_at: game.observedAt, schedule_identity: game.scheduleIdentity, state_id: `fixture-state:${game.id}`, payload: game })),
    line_source_captures: [{ capture_id: claim.captureId, original_identity: source.originalId, team_id: 15, captured_at: source.receivedAt }],
    line_claim_revisions: [{ claim_id: claim.id, capture_id: claim.captureId, team_id: 15, game_id: game0392.id, interpreted_at: source.receivedAt, payload: claim }],
  });
  const query = new URLSearchParams({ view: "game", gameId: String(game0392.id) });
  const stale = await readProjected(query);
  const approvedPlayer = silberFive[slot];
  await expect(target(db, source, approvedPlayer)).rejects.toThrow(/retained official on-ice corroboration/);
  const official = officialPowerPlayEvidence(game0392, pbp0392, html0392, url0392);
  const unbound: LineClaim = { ...claim, gameId: null, unit: native, binding: { status: "unresolved", evidence: [], resolverVersion: "fixture", scheduleIdentity: null } };
  const intake = { teamId: 15, observed: [game0392], now: game0392.observedAt!, since: "2026-11-25T00:00:00.000Z",
    read: async () => official };
  vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
  const legacy = await bindInGamePPClaims(db, [unbound], intake);
  expect(db.tables.line_alias_pp_corroboration).toBeUndefined();
  vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
  expect(await bindInGamePPClaims(db, [unbound], intake)).toEqual(legacy);
  expect(legacy[0]?.binding.status).toBe("bound");
  await bindInGamePPClaims(db, [unbound], intake);
  expect(db.tables.line_alias_pp_corroboration).toMatchObject([{ game_id: game0392.id, schedule_identity: game0392.scheduleIdentity,
    observed_at: game0392.observedAt, payload: { evidence: official } }]);
  const approved = await target(db, source, approvedPlayer);
  expect(approved.readers[1]?.expected.snapshotViews).toMatchObject([{ gameId: 2026020392 }, { gameId: 2026020406, designation: "carried" }]);
  append(db, (await prepareAliasCorrection(db, approved, approvedPlayer)).effects);
  vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
  db.from.mockClear();
  expect(await readProjected(query)).toEqual(stale);
  expect(db.from.mock.calls.some(([name]) => name === "player_alias_review_reader_editions")).toBe(false);
  vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
  expect((await verifyAliasReaders(db, approved, CORRECTION, approvedPlayer, { projected: async () => stale }))[1]).toMatchObject({ state: "stale", changes: 0 });
  expect((await verifyAliasReaders(db, approved, CORRECTION, approvedPlayer, { projected: readProjected }))[1]).toMatchObject({ state: "verified", changes: 1 });
  const current = await readProjected(query);
  const pp1 = current.teams.find((side: { teamId: number }) => side.teamId === 15).ppDefaults[0];
  expect(pp1.selection.unit.players.map((player: { playerId: number }) => player.playerId)).toEqual(silberFive);
  expect(current.teams.find((side: { teamId: number }) => side.teamId === 4)).toEqual(stale.teams.find((side: { teamId: number }) => side.teamId === 4));
  const next = await readProjected(new URLSearchParams({ view: "game", gameId: "2026020406" }));
  const carried = next.teams.find((side: { teamId: number }) => side.teamId === 15).ppDefaults[0].selection;
  expect(carried).toMatchObject({ designation: "carried", originGameId: 2026020392, claims: [{ sourceUrl: `https://x.com/${source.author}/status/${source.originalId}`, aliasCorrectionIds: [CORRECTION] }] });
  expect(db.tables.line_claim_revisions![0].payload).toEqual(claim);

  const laterTime = "2026-11-26T00:30:05.000Z";
  vi.setSystemTime(laterTime);
  const witnessed = (await verifyAliasReaders(db, approved, CORRECTION, approvedPlayer, { projected: readProjected }))[1];
  expect(witnessed).toMatchObject({ state: "verified", changes: 1, observed: { views: [
    { gameId: 2026020392, edition: [CORRECTION], readerEdition: { decidedAt: laterTime } },
    { gameId: 2026020406, edition: [CORRECTION], readerEdition: { decidedAt: laterTime } },
  ] } });
  const withoutLineage = async (exactGame: URLSearchParams) => {
    const edition = await readProjected(exactGame);
    if (exactGame.get("gameId") === "2026020406") {
      const pp1 = edition.teams.find((side: { teamId: number }) => side.teamId === 15).ppDefaults[0];
      pp1.selection.claims = pp1.selection.claims.map((selected: LineClaim) => ({ ...selected, aliasCorrectionIds: undefined }));
    }
    return edition;
  };
  const unwitnessed = (await verifyAliasReaders(db, approved, CORRECTION, approvedPlayer, { projected: withoutLineage }))[1];
  expect(unwitnessed).toMatchObject({ state: "stale", changes: 0, observed: { gameId: 2026020406, unit: carried.unit, edition: [] } });

  db.tables.line_pp_decisions = [{ game_id: game0406.id, team_id: 15, unit_number: 1, revision: 1, decision_id: "manual-later",
    payload: { id: "manual-later", revision: 1, unitNumber: 1 } }];
  const superseded = await readProjected(new URLSearchParams({ view: "game", gameId: "2026020406" }));
  const later = superseded.teams.find((side: { teamId: number }) => side.teamId === 15).ppDefaults[0].selection;
  expect(later.claims[0].aliasCorrectionIds).toBeUndefined();
  expect((await verifyAliasReaders(db, approved, CORRECTION, approvedPlayer, { projected: readProjected }))[1]).toMatchObject({ state: "conflict", changes: 0 });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  "🏒 Swayman starts. Pastrnak's earlier injury is a separate report.\nBoston's Mittelstadt may return tomorrow.",
  "David Pastrnak says the injury was not a groin injury, which is what he dealt with last year.Marco Sturm says he’s hoping Pastrnak and Mittelstadt play tomorrow.Swayman will start in net.#NHLBruins",
])("keeps the oracle wording tentative in the ordinary News feed for %s", async (body) => {
  const { db } = privateNews();
  const source = original(body, "Mittelstadt");
  const protectedPlayers = [{ id: 8477956, fullName: "David Pastrnak", lastName: "Pastrnak", position: "RW", team_id: 6 },
    { id: 8480280, fullName: "Jeremy Swayman", lastName: "Swayman", position: "G", team_id: 6 }];
  const review = db.tables.tweet_pattern_review_items![0];
  Object.assign(review, { raw_text: body, enriched_text: body, review_text: body,
    metadata: { intakeRosterEvidence: { source: "wrapper", text: body, publishedAt: source.publishedAt, players: protectedPlayers,
      reviewSpans: [{ start: source.start, end: source.end }] } } });
  const card = db.tables.news_feed_items![0];
  Object.assign(card, { blurb: body, category: "RETURN", subcategory: "RETURNING", card_status: "published", published_at: source.publishedAt });
  card.metadata.interpretation.unresolved = [];
  const [before] = await fetchNewsFeedItems({ supabase: db, status: "published", reviewItemId: review.id });
  const approved = await target(db, source);
  append(db, (await prepareAliasCorrection(db, approved, playerId)).effects);
  const [after] = await fetchNewsFeedItems({ supabase: db, status: "published", reviewItemId: review.id });
  expect(getPublicNewsClaimPresentation(after!).claims[0]).toMatchObject({ playerId, state: "possible_return", modality: "tentative", availability: "uncertain" });
  expect(after?.blurb).toBe(before?.blurb);
  expect(after?.source_attribution).toEqual(before?.source_attribution);
  expect((await verifyAliasReaders(db, approved, CORRECTION, playerId)).map(receipt => receipt.state)).toEqual(["verified", "verified"]);
});
