import { buildSourceFeed, publicClaim } from "./service";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lineTestDatabase } from "./testDatabase";
vi.mock("lib/sources/tweetProjectionStorage", () => ({ projectionReportFromSource: (source: any) => structuredClone(source.metadata.testReport) }));
vi.mock("./gameState", async (load) => ({ ...await load<object>(), observeLineGame: async (game: any) => game }));
import { decideBinding, decideContext, produceLineEvidence } from "./decisions";
import { authorityTier, authorityWeight, RELAY_ACCOUNTS, RELAY_ONLY_WEIGHT, sourceAttribution, TEAM_ACCOUNTS } from "./authority";
import clubLedger from "./fixtures/clubHandles.ledger.json";
import { teamsInfo } from "lib/teamsInfo";
import { readReviewedDecision } from "./trainerDecisions";
import { detectTweetLineContext, extractTweetUnitChanges, interpretTweetUnits, lineupChangeEvents } from "lib/sources/tweetInterpretation";
import { activeLineClaims, eligibleClaim } from "./reconcile";
import { processLineSnapshotEvidence } from "./processor";
import type { LineGame } from "./types";
import { bindLineGame } from "./binding";

const now = "2026-11-06T18:00:00Z";
const BUF = 7, BOS = 6;
const game: LineGame = { id: 2026020100, date: "2026-11-06", homeTeamId: BUF, awayTeamId: BOS, homeAbbreviation: "BUF", awayAbbreviation: "BOS",
  scheduledStart: "2026-11-07T00:00:00Z", phase: "unknown", actualStart: null, observedAt: null, stateSource: null, scheduleIdentity: "2026020100:2026-11-07T00:00:00Z:OK", replacesGameId: null };
const SABRES = "Kuluch and Krebs are now on the No. 2 power play unit for McLeod and Doan";
const players = [{ id: 101, fullName: "Jiri Kulich", lastName: "Kulich" }, { id: 102, fullName: "Josh Krebs", lastName: "Krebs" },
  { id: 103, fullName: "Ryan McLeod", lastName: "McLeod" }, { id: 104, fullName: "Josh Doan", lastName: "Doan" }];
const slot = (id: number, name: string) => ({ playerId: id, name });
const key = (version: 1 | 2, text: string, expected: Record<string, unknown>) => ({ version, verdict: "wrong", labeledAt: "2026-11-06T12:00:00Z", labeler: "TJ", tweetId: "900",
  textSha256: createHash("sha256").update(text).digest("hex"), input: { text, handles: [], publishedAt: null, hasMedia: false }, parsed: { ...emptyExtraction, powerPlay: [], offPowerPlay: [] },
  expected: { ...emptyExtraction, powerPlay: [], offPowerPlay: [], ...expected } });
const sabresV2 = () => key(2, SABRES, { context: "practice", scope: "change", game: null,
  powerPlaySwaps: [{ unit: 2, in: [slot(101, "Kuluch"), slot(102, "Krebs")], out: [slot(103, "McLeod"), slot(104, "Doan")] }] });
const emptyExtraction = { type: "line_combination", category: "LINE COMBINATION", subcategory: "POWER PLAY", players: [], forwards: [], defensePairs: [], goalies: [], extras: [], extraForwards: [], extraDefensemen: [] };

function database(extra: Record<string, any[]> = {}) {
  return lineTestDatabase({
    games: [{ id: game.id, date: game.date, startTime: game.scheduledStart, homeTeamId: BUF, awayTeamId: BOS, home: { abbreviation: "BUF" }, away: { abbreviation: "BOS" } }],
    line_game_state_observations: [], rosters: players.map((player) => ({ playerId: player.id, teamId: BUF, created_at: "2025-07-01T00:00:00Z", ended_at: null })),
    players: players.map((player) => ({ ...player, position: "C" })), lineup_player_name_aliases: [], tweet_pattern_review_items: [], ...extra,
  });
}
function source(text: string, overrides: Record<string, any> = {}) {
  return { team: { id: BUF, abbreviation: "BUF" }, observedAt: "2026-11-06T17:01:00Z", tweetPostedAt: "2026-11-06T17:00:00Z", tweetId: "900", sourceUrl: "https://x.com/pham1717/status/900",
    rawText: text, nhlFilterStatus: "accepted", rawPayload: {}, ...overrides,
    metadata: { publicationTimeBasis: "provider_timestamp", ...overrides.metadata,
      testReport: { key: `report:${text}`, teamId: BUF, teamAbbreviation: "BUF", gameId: null, session: null, date: game.date, receivedAt: "2026-11-06T17:01:00Z", interpretedAt: "2026-11-06T17:02:00Z",
        publishedAt: "2026-11-06T17:00:00Z", originalPublishedAt: "2026-11-06T17:00:00Z", originalUrl: "https://x.com/pham1717/status/900", text,
        provenance: { relayTweetId: "900", originalTweetId: "900", attributionStatus: "resolved" },
        interpretation: { version: "test", units: [], relationships: [], unresolved: [], certainty: "reported", context: "unknown" }, ...overrides.report } } } as any;
}
beforeEach(() => vi.stubEnv("LINES_OBSERVATIONS_ENABLED", "true"));
afterEach(() => vi.unstubAllEnvs());

describe("pregame line rushes", () => {
  // Henkel 2131533391258370173, Dec 11. The name spans below come from the ordinary unit parser.
  const rosterText = "\nSvechnikov-Aho-Carrier\nHall-Stankoven-Blake\nMartinook-Staal-Jarvis\nRobinson-Jankowski-Kotkaniemi"
    + "\nSlavin-Chatfield\nMiller-Walker\nGostisbehere-Nikishin\nBussi";
  const ids = [8480830, 8478427, 8477478, 8475791, 8482702, 8482809, 8476921, 8473533, 8482093,
    8480762, 8476873, 8480829, 8476958, 8478970, 8480817, 8480336, 8476906, 8482100, 8483548];
  const roster = rosterText.trim().split(/[-\n]/).map((name, i) => ({ playerId: ids[i]!, teamId: 12,
    fullName: name, lastName: name, position: i < 12 ? "C" : i < 18 ? "D" : "G" }));
  const match: LineGame = { ...game, id: 2026020512, homeTeamId: 12, homeAbbreviation: "CAR", awayTeamId: 2, awayAbbreviation: "NYI",
    date: "2026-12-11", scheduledStart: "2026-12-12T00:00:00Z", phase: "pregame", scheduleIdentity: "2026020512:2026-12-12T00:00:00Z:OK" };
  const posted = "2026-12-11T23:35:37.000Z", seen = "2026-12-11T23:38:16.290568Z", read = "2026-12-11T23:39:31.584Z";
  const id = "2131533391258370173", url = "https://x.com/RyanHenkel_/status/" + id;
  function rush(title = "Canes vs. Isles line rushes:", body = rosterText) {
    const text = title + body;
    return source(text, { team: { id: 12, abbreviation: "CAR" }, snapshotDate: match.date, gameId: match.id,
      sourceHandle: "GameDayLines", sourceUrl: url, tweetId: id, tweetPostedAt: posted, observedAt: read,
      metadata: { sourceProvenance: { provider: "fxtwitter", postKind: "repost", originalAuthor: "RyanHenkel_", originalTweetId: id,
        relayAccount: "GameDayLines", publishedAt: posted, publicationTimeBasis: "provider_timestamp", timestampIsOriginal: true,
        ingestedAt: seen, ingestedAtBasis: "first_seen_at" } },
      report: { teamId: 12, teamAbbreviation: "CAR", date: match.date, gameId: match.id, originalUrl: url, originalPublishedAt: posted,
        publishedAt: posted, receivedAt: seen, interpretedAt: read, provenance: { originalTweetId: id },
        interpretation: interpretTweetUnits(text, roster) } });
  }
  function units(input = rush(), games = [match]) {
    return produceLineEvidence(input, input.metadata.testReport, games).context.claimEvidence!;
  }
  it("links only the seven reported Henkel skater units, preserving the source span and unconfirmed listing", () => {
    const claims = units();
    expect(Object.values(claims)).toHaveLength(8);
    const skaters = Object.entries(claims).filter(([key]) => key.startsWith("es_"));
    expect(skaters).toHaveLength(7);
    for (const [, value] of skaters) expect(value).toMatchObject({ date: match.date, opponentId: 2, specificity: "game",
      certainty: "reported", phase: "pregame", decisionEvidence: { binding: [{ start: 0, end: 27, text: "Canes vs. Isles line rushes" }] } });
    expect(claims["goalie:1:main"]).toMatchObject({ certainty: "reported", decisionEvidence: { binding: [] } });
    expect(claims["goalie:1:main"]!.confirmationEvidence).toBeUndefined();
  });
  it("holds different, ambiguous or practice opponents, extra prose, and a mismatched repost", () => {
    for (const title of ["Canes vs. Bruins line rushes:", "Canes vs. New York line rushes:", "Isles vs. Canes line rushes:",
      "Canes vs. Isles practice line rushes:", "Canes line rushes:", "RT @Other: Canes vs. Isles line rushes:"]) {
      expect(units(rush(title))["es_forward:1:main"]!.decisionEvidence!.binding).toEqual([]);
    }
    expect(units(rush(undefined, rosterText + "\nLast week's combinations."))["es_forward:1:main"]!.decisionEvidence!.binding).toEqual([]);
    expect(units(rush(), [match, { ...match, id: 9 }])["es_forward:1:main"]!.decisionEvidence!.binding).toEqual([]);
  });
  it("requires an original clock, ordered pregame arrival and interpretation, and an open game", () => {
    const hold = (input: ReturnType<typeof rush>, games = [match]) =>
      expect(units(input, games)["es_forward:1:main"]!.decisionEvidence!.binding).toEqual([]);
    const input = rush();
    for (const change of [{ postKind: "repost_wrapper" }, { postKind: "quote" }, { originalTweetId: null },
      { timestampIsOriginal: false }, { ingestedAt: match.scheduledStart }]) {
      hold({ ...input, metadata: { ...input.metadata, sourceProvenance: { ...input.metadata.sourceProvenance, ...change } } });
    }
    hold({ ...input, observedAt: match.scheduledStart });
    hold(input, [{ ...match, phase: "live" }]);
    hold(input, [{ ...match, actualStart: seen }]);
    const late = rush();
    late.metadata.testReport.interpretedAt = match.scheduledStart;
    hold(late);
    const retimed = rush();
    retimed.metadata.sourceProvenance.publishedAt = retimed.tweetPostedAt = retimed.metadata.testReport.publishedAt = retimed.metadata.testReport.originalPublishedAt = "2026-12-11T23:38:00Z";
    hold(retimed);
  });
  it("keeps all eight slots on one revision and honors an exact practice ruling through redelivery", async () => {
    const input = rush("RT @RyanHenkel_: Canes vs. Isles line rushes:");
    const db = database({
      games: [{ ...match, startTime: match.scheduledStart }],
      line_game_state_observations: [{ game_id: match.id, observed_at: read, payload: { ...match, observedAt: read, stateSource: "fixture" } }],
      rosters: roster.map(p => ({ playerId: p.playerId, teamId: 12, created_at: "2026-09-01T00:00:00Z", ended_at: null })),
      players: roster.map(p => ({ ...p, id: p.playerId })),
    });
    const claims = () => activeLineClaims(db.tables.line_claim_revisions!.map(row => row.payload));
    await processLineSnapshotEvidence(db, [input], [12], read);
    expect(claims()).toHaveLength(8);
    expect(claims().filter(eligibleClaim)).toHaveLength(7);
    expect(claims().every(c => c.version.includes("-line-date.2026-12-12.1:"))).toBe(true);
    const answerKey = { ...key(2, "Canes vs. Isles line rushes:" + rosterText, { context: "practice", game: null }), tweetId: id };
    db.tables.tweet_pattern_review_items = [{ id: "practice", tweet_id: id, metadata: { answerKey } }];
    await processLineSnapshotEvidence(db, [input], [12], "2026-12-11T23:40:00Z");
    db.tables.tweet_pattern_review_items = [];
    await processLineSnapshotEvidence(db, [input], [12], "2026-12-11T23:41:00Z");
    expect(db.tables.line_claim_revisions).toHaveLength(16);
    expect(claims()).toHaveLength(8);
    expect(claims().every(c => c.context === "practice" && c.gameId === null)).toBe(true);
  });
});

describe("context and binding spans", () => {
  it("reads practice, in-game and warmup only from words, practice first", () => {
    expect(decideContext("Lines at practice today: A-B-C")).toMatchObject({ context: "practice", phase: "pregame" });
    expect(decideContext("Second period: A moved up with B and C")).toMatchObject({ context: "game", phase: "in_game" });
    expect(decideContext("Practice notes: in-game they tried A-B-C")).toMatchObject({ context: "practice", phase: "pregame" });
    expect(decideContext("Warmup lines: A-B-C").context).toBe("warmup");
    // No cue: context stays null; "practice" is never invented.
    expect(decideContext(SABRES)).toMatchObject({ context: null, phase: "unknown", spans: [] });
  });
  it("binds from opponent + date or a relative day, never from nothing", () => {
    expect(decideBinding("Sabres vs Bruins on Nov. 6: lines", BUF, [game]).fields).toEqual({ opponentId: BOS, date: "2026-11-06" });
    expect(decideBinding("Lines tonight", BUF, [game]).fields).toMatchObject({ relative: "tonight", timezone: "America/New_York" });
    expect(decideBinding(SABRES, BUF, [game])).toMatchObject({ fields: {}, spans: [] });
  });
});

describe("pregame substitutions with a prior practice citation", () => {
  const heading = "Pyotr Kochetkov is expected to start for the #Canes today in Helsinki.";
  const omission = "Based on yesterday's practice, Eric Robinson may be the odd man out";
  const swap = "Alexander Nikishin slots in for Juuso Välimäki";
  const text = [heading, omission + ".", swap + "."].join("\n\n");
  const span = (part: string) => ({ start: text.indexOf(part), end: text.indexOf(part) + part.length, text: part });
  const interpretation = {
    version: "test", units: [], relationships: [], unresolved: [], context: "practice", lineContext: detectTweetLineContext(text),
    events: [{ kind: "goalie", goalieRole: "starter", state: "projected", teamId: 12, playerName: "Pyotr Kochetkov", evidence: span(heading) },
      { kind: "participation", modality: "tentative", availability: "uncertain", teamId: 12, evidence: span(omission) }],
    changes: [{ kind: "in_for", situation: "lineup", unresolved: [], evidence: span(swap),
      playersIn: [{ playerId: 8482100, evidence: span("Alexander Nikishin") }],
      playersOut: [{ playerId: 8479976, evidence: span("Juuso Välimäki") }] }],
  };
  const bulletin = source(text, { team: { id: 12, abbreviation: "CAR" }, snapshotDate: game.date,
    sourceHandle: "pham1717", report: { interpretation, teamId: 12 } });
  const scheduled: LineGame = { ...game, homeTeamId: 12, awayTeamId: 55, phase: "pregame", venueLocation: "Helsinki",
    scheduledStart: "2026-11-06T18:00:00Z", venueUTCOffset: "+02:00", observedAt: "2026-11-06T16:57:00Z",
    stateSource: `https://api-web.nhle.com/v1/gamecenter/${game.id}/landing` };

  it("dates the swap from the original starter heading and keeps the practice reference with the omission", () => {
    const result = produceLineEvidence(bulletin, bulletin.metadata.testReport, [scheduled]);
    expect(result.contextDecision).toMatchObject({ context: "game", phase: "pregame", spans: [span(heading), span(swap)] });
    expect(result.binding).toMatchObject({ fields: { date: game.date, opponentId: 55 }, spans: [span(heading)] });
  });

  it("lets a later reviewed practice decision retire the already bound automatic report", async () => {
    const db = database({ games: [{ id: scheduled.id, date: scheduled.date, startTime: scheduled.scheduledStart, homeTeamId: 12, awayTeamId: 55,
      home: { abbreviation: "CAR" }, away: { abbreviation: "SEA" } }], line_game_state_observations: [
      { game_id: scheduled.id, observed_at: scheduled.observedAt, payload: scheduled }] });
    const report = { ...bulletin.metadata.testReport, interpretation: { ...interpretation, version: "2026-11-25.16-line-date.2026-11-18.1" } };
    const input = { ...bulletin, metadata: { ...bulletin.metadata, testReport: report } };
    const feed = () => buildSourceFeed(db.tables.line_claim_revisions!.map(row => row.payload), scheduled, now);
    await processLineSnapshotEvidence(db, [input], [12], now);
    expect(feed()[0]).toMatchObject({context: "game", binding: {status: "bound", gameId: scheduled.id}});
    const answerKey = { ...key(2, text, { context: "practice" }), labeledAt: "2026-11-06T17:10:00Z" };
    db.tables.tweet_pattern_review_items!.push({ id: "r-bulletin", tweet_id: "900", metadata: { answerKey } });
    await processLineSnapshotEvidence(db, [input], [12], now);
    expect(feed()[0]).toMatchObject({context: "practice", binding: {status: "unresolved", gameId: null}});
    expect(db.tables.tweet_pattern_review_items![0]!.metadata.answerKey).toEqual(answerKey);
    const reviewed = db.tables.line_claim_revisions!.map(row => row.payload).find(claim => claim.decisionEvidence?.bulletinReviewedAt);
    const published = publicClaim(reviewed);
    expect(published.decisionEvidence).not.toHaveProperty("bulletinReviewedAt");
    expect(published.decisionEvidence?.sourceReferences.some(ref => ref.startsWith("trainer:"))).toBe(false);
    const row = db.tables.tweet_pattern_review_items![0]!;
    row.metadata.answerKey = { ...key(2, text, { context: "game", game: { gameId: scheduled.id, date: scheduled.date, opponentTeamId: 55 } }), labeledAt: "2026-11-06T17:20:00Z" };
    await processLineSnapshotEvidence(db, [input], [12], now);
    expect(feed()[0]).toMatchObject({context: "game", binding: {status: "bound", gameId: scheduled.id}});
    row.metadata.answerKey = { ...answerKey, labeledAt: "2026-11-06T17:30:00Z" };
    await processLineSnapshotEvidence(db, [input], [12], now);
    expect(feed()[0]).toMatchObject({context: "practice", binding: {status: "unresolved", gameId: null}});
    const savedRows = db.tables.line_claim_revisions!.length;
    await processLineSnapshotEvidence(db, [input], [12], now);
    expect(db.tables.line_claim_revisions!.length).toBe(savedRows);
    expect(feed()[0]).toMatchObject({context: "practice", binding: {status: "unresolved", gameId: null}});
  });

  it("preserves a reviewed decision and withholds binding on a conflicting or unavailable schedule", () => {
    const report = bulletin.metadata.testReport;
    expect(produceLineEvidence(bulletin, report, [scheduled], false).contextDecision.context).toBe("practice");
    for (const games of [[], [scheduled, { ...scheduled, id: 123 }],
      [{ ...scheduled, venueLocation: "Stockholm" }], [{ ...scheduled, venueUTCOffset: undefined }],
      [{ ...scheduled, phase: "postponed" as const }], [{ ...scheduled, scheduledStart: bulletin.observedAt }],
      [{ ...scheduled, observedAt: "2026-11-06T17:01:01Z" }]]) {
      expect(produceLineEvidence(bulletin, report, games).binding.fields).toEqual({});
    }
    expect(produceLineEvidence({ ...bulletin, gameId: 123 }, report, [scheduled]).binding.fields).toEqual({});
    expect(produceLineEvidence({ ...bulletin, team: { ...bulletin.team, abbreviation: "BOS" } }, report, [scheduled]).contextDecision.context).toBe("practice");
  });
});

describe("original-author attribution", () => {
  it("takes the FxTwitter original author, never the relaying account", () => {
    const fx = source(SABRES, { sourceHandle: "GameDayLines", rawPayload: { provider: "fxtwitter", fx: { id: "900", author: { screen_name: "pham1717" }, reposted_by: { screen_name: "GameDayLines" }, repost_wrapper_id: "555" } } });
    expect(sourceAttribution(fx, SABRES)).toMatchObject({ originalAuthor: "pham1717", relayAccount: "gamedaylines", originalTweetId: "900", relayTweetId: "555", timestampIsOriginal: true });
    const ifttt = source(`RT @pham1717: ${SABRES}`, { tweetId: "555", sourceHandle: "GameDayLines" });
    expect(sourceAttribution(ifttt, ifttt.rawText)).toMatchObject({ originalAuthor: "pham1717", relayAccount: "gamedaylines", originalTweetId: null, relayTweetId: "555", timestampIsOriginal: false });
  });
  it("tiers by the approved seed: team > beat > aggregator; FHFHockey aggregator; relays never confer a tier", () => {
    expect(authorityTier("FHFHockey")).toBe("aggregator");
    expect(authorityTier("@BuffaloSabres")).toBe("team");
    for (const relay of RELAY_ACCOUNTS) expect(authorityTier(relay)).toBe("unknown");
    expect(authorityTier("pham1717")).toBe("beat");
    expect(authorityTier("someunlistedfan")).toBe("unknown");
    expect([authorityWeight("team"), authorityWeight("beat"), authorityWeight("aggregator"), authorityWeight("excluded")]).toEqual([3, 2, 1, 0]);
  });
});

describe("decision producer through the processor", () => {
  const warmup = "Sabres lines in warmups before facing Bruins:\nKulich-Krebs-McLeod";
  function warmupSource(text = warmup, observedAt = "2026-11-06T23:58:00Z") {
    const forward = { situation: "es_forward", number: 1, explicitNumber: false, complete: true, group: null,
      players: players.slice(0, 3).map(player => ({ playerId: player.id, name: player.lastName })), evidence: players.slice(0, 3).map(player => {
        const start = text.indexOf(player.lastName);
        return { start, end: start + player.lastName.length, text: player.lastName };
      }) };
    return source(text, { sourceHandle: "pham1717", gameId: game.id, snapshotDate: game.date, tweetPostedAt: "2026-11-06T23:55:00Z", observedAt,
      report: { gameId: game.id, date: game.date, receivedAt: observedAt, interpretedAt: observedAt,
        publishedAt: "2026-11-06T23:55:00Z", originalPublishedAt: "2026-11-06T23:55:00Z",
        interpretation: { version: "test", units: [forward], relationships: [], unresolved: [], certainty: "reported", context: "game" } } });
  }
  it("binds a source-verified structured warmup to the matching pregame team-local date and no other game", async () => {
    const input = warmupSource();
    const prior = { ...game, id: 2026020098, date: "2026-11-02", scheduledStart: "2026-11-03T00:00:00Z" };
    const after = { ...game, id: 2026020104, date: "2026-11-08", scheduledStart: "2026-11-09T00:00:00Z" };
    const decision = produceLineEvidence(input, input.metadata.testReport, [prior, game, after]).context.claimEvidence!["es_forward:1:main"]!;
    expect(decision).toMatchObject({ opponentId: BOS, date: game.date, phase: "pregame", certainty: "reported",
      decisionEvidence: { binding: [{ text: "lines in warmups before facing Bruins" }] } });

    const db = database();
    await processLineSnapshotEvidence(db, [input], [BUF], "2026-11-06T23:59:00Z");
    expect(db.tables.line_claim_revisions![0]!.payload).toMatchObject({ gameId: game.id, context: "warmup",
      binding: { status: "bound" }, kind: "entry" });
  });
  it("binds a named away warmup only at the unique home opponent", () => {
    const roadGame = { ...game, homeTeamId: BOS, homeAbbreviation: "BOS", awayTeamId: BUF, awayAbbreviation: "BUF" };
    function binding(label: string, matchup: LineGame) {
      const source = warmupSource(warmup.replace("before facing Bruins", "at " + label));
      const receipt = produceLineEvidence(source, source.metadata.testReport, [matchup]);
      return receipt.context.claimEvidence!["es_forward:1:main"]!.decisionEvidence?.binding;
    }
    for (const label of ["Bruins", "Boston"]) {
      expect(binding(label, roadGame)).toContainEqual(expect.objectContaining({ text: "lines in warmups at " + label }));
      expect(binding(label, game)).toEqual([]);
    }
    for (const label of ["practice", "home", "New York", "Sabres", "Rangers practice"]) {
      expect(binding(label, roadGame)).toEqual([]);
    }
  });
  it("binds both named clubs in a quoted warmup heading and keeps the atom's printed evidence span", () => {
    for (const heading of ["Sabres lines in warmups vs Bruins:", "#Sabres line rushes in warmup vs. Boston",
        "Sabres warmup lines versus #NHLBruins @reporter:"]) {
      const input = warmupSource(warmup.replace("Sabres lines in warmups before facing Bruins:", heading));
      const decision = produceLineEvidence(input, input.metadata.testReport, [game]).context.claimEvidence!["es_forward:1:main"]!;
      const [span] = decision.decisionEvidence!.binding;
      expect(span).toBeDefined();
      expect(input.metadata.testReport.text.slice(span!.start, span!.end)).toBe(span!.text);
      expect(decision.opponentId).toBe(BOS);
    }
  });
  it("withholds opponent-free warmups, prose, a second opponent and a mismatched schedule", () => {
    for (const heading of ["Sabres lines in warmups:", "Sabres plan for warmups vs Bruins:", "Sabres lines in warmups vs Sabres:",
        "Sabres lines in warmups vs Bruins or Leafs:", "Sabres lines in warmups vs New York:", "Sabres lines in warmups vs Ducks:",
        "Sabres lines in warmups vs Bruins tomorrow:", "Sabres lines in warmups vs Bruins?"]) {
      const input = warmupSource(warmup.replace("Sabres lines in warmups before facing Bruins:", heading));
      const decision = produceLineEvidence(input, input.metadata.testReport, [game]).context.claimEvidence!["es_forward:1:main"]!;
      expect(decision.decisionEvidence!.sourceReferences).not.toContain("warmup_matchup_at_publication");
    }
  });
  it("holds late arrivals, date or team conflicts, unknown clocks and non-unique matchups", () => {
    const check = (input: ReturnType<typeof warmupSource>, games = [game]) =>
      produceLineEvidence(input, input.metadata.testReport, games).context.claimEvidence!["es_forward:1:main"]!.decisionEvidence?.binding;
    const input = warmupSource();
    expect(check(warmupSource(warmup, "2026-11-07T00:01:00Z"))).toEqual([]);
    expect(check(input, [{ ...game, actualStart: "2026-11-06T23:57:00Z" }])).toEqual([]);
    expect(check(input, [game, { ...game, id: 2026020101 }])).toEqual([]);
    expect(check(input, [{ ...game, date: "2026-11-07" }])).toEqual([]);
    expect(check(warmupSource(warmup.replace("Sabres", "Red Wings")))).toEqual([]);
    expect(check(warmupSource(warmup + "\nThose were yesterday."))).not.toContainEqual(expect.objectContaining({text: "lines in warmups before facing Bruins"}));
    expect(check({ ...input, metadata: { ...input.metadata, publicationTimeBasis: "tweet_id_or_unknown" } })).toEqual([]);
  });
  it("lets a trainer veto the inferred warmup game binding", async () => {
    const answerKey = key(2, warmup, { context: "practice" });
    const db = database({ tweet_pattern_review_items: [{ id: "r-warmup", tweet_id: "900", metadata: { answerKey } }] });
    await processLineSnapshotEvidence(db, [warmupSource()], [BUF], "2026-11-06T23:59:00Z");
    const claim = db.tables.line_claim_revisions![0]!.payload;
    expect(claim).toMatchObject({ gameId: null, context: "practice", binding: { status: "unresolved" } });
    expect(claim.decisionEvidence.binding).toEqual([]);
  });
  it("keeps a timestamp-only tweet unbound even with a trusted provider clock", async () => {
    const db = database();
    await processLineSnapshotEvidence(db, [source("Power play units: Thompson Tuch Dahlin Benson Quinn")], [BUF], now);
    const claim = db.tables.line_claim_revisions?.[0]?.payload;
    // No units parsed → no claims; the producer still writes nothing it cannot support.
    expect(claim).toBeUndefined();
    const withUnit = source("Power play units: Kulich Krebs McLeod Doan Quinn", { report: { interpretation: { version: "test", unresolved: [], certainty: "reported", context: "unknown", relationships: [],
      units: [{ situation: "pp", number: 1, explicitNumber: true, complete: true, group: null, players: players.map((player) => ({ playerId: player.id, name: player.lastName })), evidence: players.map((player) => {
        const start = "Power play units: Kulich Krebs McLeod Doan Quinn".indexOf(player.lastName); return { start, end: start + player.lastName.length, text: player.lastName }; }) }] } } });
    await processLineSnapshotEvidence(db, [withUnit], [BUF], now);
    const bound = db.tables.line_claim_revisions![0]!.payload;
    expect(bound.time.originalPublishedAt).toBe("2026-11-06T17:00:00Z");
    expect(bound.gameId).toBeNull(); expect(bound.binding.evidence).toContain("no_game_binding_evidence");
    expect(bound.reviewReasons).toContain("binding_decision_unverified");
  });
  it("Sabres PP2 swap: the reviewed v2 key makes it a practice-context pp claim, never an IGA, Kuluch unresolved without an approved alias", async () => {
    const answerKey = sabresV2();
    const db = database({ tweet_pattern_review_items: [{ id: "r1", tweet_id: "900", quoted_tweet_id: null, metadata: { answerKey } }] });
    await processLineSnapshotEvidence(db, [source(SABRES)], [BUF], now);
    const claims = db.tables.line_claim_revisions!.map((row) => row.payload);
    expect(claims).toHaveLength(1);
    const swap = claims[0]!;
    expect(swap).toMatchObject({ kind: "pp", context: "practice", phase: "pregame", relationAuthority: "reviewed", gameId: null });
    expect(swap.kind).not.toBe("iga");
    expect(swap.ppSwap).toMatchObject({ unitNumber: 2, playersOut: [103, 104] });
    expect(swap.reviewReasons).toContain("identity:Kuluch:missing_player");
    expect(swap.identityStatus).toBe("unresolved");
  });
  it("Sabres swap resolves Kuluch only through an approved alias (v1 key: partial PP2 plus offPowerPlay)", async () => {
    const answerKey = key(1, SABRES, { powerPlay: [[], [slot(101, "Kuluch"), slot(102, "Krebs")]], offPowerPlay: [slot(103, "McLeod"), slot(104, "Doan")] });
    const db = database({ tweet_pattern_review_items: [{ id: "r1", tweet_id: "900", quoted_tweet_id: null, metadata: { answerKey } }],
      lineup_player_name_aliases: [{ alias: "Kuluch", player_id: 101, created_at: "2026-11-01T00:00:00Z" }] });
    await processLineSnapshotEvidence(db, [source(SABRES)], [BUF], now);
    const swap = db.tables.line_claim_revisions![0]!.payload;
    expect(swap.ppSwap).toMatchObject({ unitNumber: 2, playersIn: [101, 102], playersOut: [103, 104], source: "trainer:r1" });
    expect(swap.ppSwap.names["101"]).toBe("Jiri Kulich");
    expect(swap.identityStatus).toBe("resolved_at_event");
    expect(swap.reviewReasons.some((reason: string) => reason.startsWith("identity:"))).toBe(false);
    const prospective = database({ tweet_pattern_review_items: [{ id: "r1", tweet_id: "900", quoted_tweet_id: null, metadata: { answerKey } }],
      lineup_player_name_aliases: [{ alias: "Kuluch", player_id: 101, team_id: BUF, position_group: "D",
        created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", source: "prospective_review" }] });
    await processLineSnapshotEvidence(prospective, [source(SABRES)], [BUF], now);
    const held = prospective.tables.line_claim_revisions![0]!.payload;
    expect(held.identityStatus).toBe("unresolved");
    expect(held.reviewReasons).toContain("identity:Kuluch:missing_player");
  });
  it("ignores an answer key whose text hash does not match", async () => {
    const answerKey = { ...sabresV2(), textSha256: "0".repeat(64) };
    const db = database({ tweet_pattern_review_items: [{ id: "r1", tweet_id: "900", quoted_tweet_id: null, metadata: { answerKey } }] });
    await processLineSnapshotEvidence(db, [source(SABRES)], [BUF], now);
    expect(db.tables.line_claim_revisions ?? []).toHaveLength(0);
  });
  it("rewrites relay provenance to the original so the IFTTT wrapper and the FxTwitter original share one identity", async () => {
    const db = database();
    const unit = (text: string) => ({ interpretation: { version: "test", unresolved: [], certainty: "reported", context: "unknown", relationships: [],
      units: [{ situation: "pp", number: 1, explicitNumber: true, complete: true, group: null, players: players.map((player) => ({ playerId: player.id, name: player.lastName })),
        evidence: players.map((player) => { const start = text.indexOf(player.lastName); return { start, end: start + player.lastName.length, text: player.lastName }; }) }] } });
    const text = "PP1 tonight: Kulich Krebs McLeod Doan";
    const fx = source(text, { tweetId: "900", sourceHandle: "GameDayLines", rawPayload: { provider: "fxtwitter", fx: { id: "900", author: { screen_name: "pham1717" }, reposted_by: { screen_name: "GameDayLines" }, repost_wrapper_id: "555" } }, report: unit(text) });
    await processLineSnapshotEvidence(db, [fx], [BUF], now);
    const claim = db.tables.line_claim_revisions![0]!.payload;
    expect(claim.provenance).toEqual({ relayTweetId: "555", originalTweetId: "900", attributionStatus: "resolved" });
    expect(claim).toMatchObject({ originalAuthor: "pham1717", relayAccount: "gamedaylines", authorityTier: "beat", gameId: game.id });
  });
  it("Sabres PP2 from the parser's pp_replace change: no context invented, Kuluch unresolved, resolved only by an approved alias", async () => {
    const at = (word: string) => { const start = SABRES.indexOf(word); return { start, end: start + word.length, text: word }; };
    const change = { kind: "pp_replace", scope: "partial", situation: "pp", number: 2, explicitNumber: true, numberEvidence: at("No. 2"),
      playersIn: [{ playerId: 102, name: "Josh Krebs", evidence: at("Krebs") }], playersOut: [{ playerId: 103, name: "Ryan McLeod", evidence: at("McLeod") }, { playerId: 104, name: "Josh Doan", evidence: at("Doan") }],
      unresolved: [{ ...at("Kuluch"), side: "in", reason: "missing_player", candidates: [] }], evidence: { start: 0, end: SABRES.length, text: SABRES } };
    const input = () => source(SABRES, { report: { interpretation: { version: "test", units: [], relationships: [], unresolved: [], certainty: "reported", context: "unknown", changes: [change] } } });
    const db = database();
    await processLineSnapshotEvidence(db, [input()], [BUF], now);
    const swap = db.tables.line_claim_revisions![0]!.payload;
    // No practice cue in the text: no context is invented, phase stays unresolved, so it is never selectable on its own.
    expect(swap).toMatchObject({ kind: "pp", phase: "unknown", gameId: null }); expect(swap.context).toBeUndefined();
    expect(swap.ppSwap).toMatchObject({ unitNumber: 2, playersOut: [103, 104], source: "parser:pp_replace" });
    expect(swap.reviewReasons).toEqual(expect.arrayContaining(["identity:Kuluch:missing_player", "claim_phase_unresolved", "binding_decision_unverified"]));
    const aliased = database({ lineup_player_name_aliases: [{ alias: "Kuluch", player_id: 101, created_at: "2026-11-01T00:00:00Z" }] });
    await processLineSnapshotEvidence(aliased, [input()], [BUF], now);
    const resolved = aliased.tables.line_claim_revisions![0]!.payload;
    expect(resolved.ppSwap).toMatchObject({ playersIn: [101, 102], playersOut: [103, 104] });
    expect(resolved.reviewReasons.some((reason: string) => reason.startsWith("identity:"))).toBe(false);
  });
  const roster = players.map((player) => ({ playerId: player.id, fullName: player.fullName, lastName: player.lastName, position: "C" }));
  const changeReport = (text: string) => ({ interpretation: { version: "test", units: [], relationships: [], unresolved: [], certainty: "reported", context: "unknown", changes: extractTweetUnitChanges(text, roster) } });
  it("an in-game 'X in for Y' becomes an IGA swap claim with no line number and no destination for the player out", async () => {
    const text = "Second period: Krebs in for Doan";
    const db = database();
    await processLineSnapshotEvidence(db, [source(text, { report: changeReport(text) })], [BUF], now);
    const rows = db.tables.line_claim_revisions!.map((row: any) => row.payload);
    expect(rows).toHaveLength(1);
    const claim = rows[0]!;
    expect(claim).toMatchObject({ kind: "iga", phase: "in_game", context: "game", unit: null, identityStatus: "resolved_at_event" });
    // Exact shape: the players and the words, no line number, unit or destination.
    expect(claim.relationship).toEqual({ kind: "substitution", playerIds: [102, 104], evidence: { start: 15, end: 32, text: "Krebs in for Doan" } });
    expect(claim.lineupChange).toEqual({ kind: "in_for", playersIn: [102], playersOut: [104], source: "parser:in_for", names: { 102: "Josh Krebs", 104: "Josh Doan" } });
    expect(claim.ppSwap).toBeUndefined();
    expect(claim.reviewReasons).not.toContain("incomplete_replacement");
    // Nothing is placed into a line: the entry lineup gets no unit from a swap.
    expect(db.tables.line_entry_revisions!.every((row: any) => row.payload.units.length === 0)).toBe(true);
  });
  it("a pregame IN/OUT list is an entry-phase change, never an IGA, and keeps unresolved names out of the ids", async () => {
    const text = "Lineup changes vs. BOS:\n\nIN - Josh Krebs\nOUT - Kuluch";
    const db = database();
    await processLineSnapshotEvidence(db, [source(text, { report: changeReport(text) })], [BUF], now);
    const claim = db.tables.line_claim_revisions!.map((row: any) => row.payload).find((row: any) => row.lineupChange)!;
    expect(claim.kind).not.toBe("iga"); expect(claim.unit).toBeNull();
    expect(claim.lineupChange).toMatchObject({ kind: "lineup_in_out", playersIn: [102], playersOut: [] });
    expect(claim.identityStatus).toBe("unresolved");
  });
  it("lineup changes give game-scoped participation events; PP changes give none", () => {
    const text = "#GoHabsGo lineup changes vs. TOR on Saturday: \n\nIN - Josh Krebs\nOUT - Josh Doan (personal)";
    const events = lineupChangeEvents(text, extractTweetUnitChanges(text, roster));
    expect(events).toMatchObject([
      { playerId: 102, kind: "participation", state: "observed", availability: "available", availabilityScope: "game", modality: "affirmative", evidence: { text: "IN - Josh Krebs" } },
      { playerId: 104, kind: "participation", availability: "out", availabilityScope: "game", evidence: { text: "OUT - Josh Doan (personal)" } }]);
    for (const event of events) expect(text.slice(event.evidence.start, event.evidence.end)).toBe(event.evidence.text);
    expect(lineupChangeEvents("Krebs draws in tonight", extractTweetUnitChanges("Krebs draws into the lineup tonight", roster))).toHaveLength(1);
    expect(lineupChangeEvents(SABRES, extractTweetUnitChanges(SABRES, roster))).toEqual([]);
  });
  it("prefers Lane D's sourceProvenance and its first-sighting clock", async () => {
    const text = "PP1 tonight: Kulich Krebs McLeod Doan";
    const units = { interpretation: { version: "test", unresolved: [], certainty: "reported", context: "unknown", relationships: [],
      units: [{ situation: "pp", number: 1, explicitNumber: true, complete: true, group: null, players: players.map((player) => ({ playerId: player.id, name: player.lastName })),
        evidence: players.map((player) => { const start = text.indexOf(player.lastName); return { start, end: start + player.lastName.length, text: player.lastName }; }) }] } };
    const input = source(text, { sourceHandle: "GameDayLines", report: units, metadata: { sourceProvenance: { provider: "fxtwitter", postKind: "repost", originalAuthor: "pham1717", relayAccount: "GameDayLines",
      originalTweetId: "900", relayTweetId: "555", timestampIsOriginal: true, publicationTimeBasis: "provider_timestamp", ingestedAt: "2026-11-06T17:00:30Z", ingestedAtBasis: "first_seen_at" } } });
    expect(sourceAttribution(input, text)).toMatchObject({ originalAuthor: "pham1717", relayAccount: "gamedaylines", originalTweetId: "900", relayTweetId: "555", timestampIsOriginal: true });
    const db = database();
    await processLineSnapshotEvidence(db, [input], [BUF], now);
    const claim = db.tables.line_claim_revisions![0]!.payload;
    expect(claim.time.ingestedAt).toBe("2026-11-06T17:00:30Z");
    expect(claim.provenance).toEqual({ relayTweetId: "555", originalTweetId: "900", attributionStatus: "resolved" });
  });
});

describe("trainer answer key versions", () => {
  it("reads v2 context, game binding and powerPlaySwaps from the expected extraction", () => {
    const decision = readReviewedDecision("r2", { answerKey: { ...sabresV2(), expected: { ...sabresV2().expected, game: { gameId: null, opponentTeamId: BOS, date: "2026-11-06" } } } });
    expect(decision).toMatchObject({ version: 2, context: "practice", scope: "change", binding: { gameId: null, opponentId: BOS, date: "2026-11-06" } });
    expect(decision!.swaps).toEqual([{ unitNumber: 2, playersIn: [slot(101, "Kuluch"), slot(102, "Krebs")], playersOut: [slot(103, "McLeod"), slot(104, "Doan")] }]);
  });
  it("ignores unknown versions and a timestamp-only v2 binding", () => {
    expect(readReviewedDecision("r3", { answerKey: { ...sabresV2(), version: 3 } })).toBeNull();
    expect(readReviewedDecision("r4", { answerKey: key(2, SABRES, { game: { gameId: null, opponentTeamId: null, date: "2026-11-06" } }) })!.binding).toBeNull();
  });
  it("uses the parser's own context cues when the interpretation carries them", () => {
    expect(decideContext("Second period: Point up with Hagel", detectTweetLineContext("Second period: Point up with Hagel"))).toMatchObject({ context: "game", phase: "in_game" });
  });
  it("binds a reviewed v2 key through bindLineGame from opponent + date", async () => {
    const answerKey = { ...sabresV2(), expected: { ...sabresV2().expected, game: { gameId: null, opponentTeamId: BOS, date: game.date } } };
    const db = database({ tweet_pattern_review_items: [{ id: "r1", tweet_id: "900", quoted_tweet_id: null, metadata: { answerKey } }] });
    await processLineSnapshotEvidence(db, [source(SABRES)], [BUF], now);
    const swap = db.tables.line_claim_revisions![0]!.payload;
    expect(swap).toMatchObject({ gameId: game.id, context: "practice" }); expect(swap.binding.evidence).toContain(`opponent_date:${BOS}:${game.date}`);
  });
  it("maps a unit's source marker to certainty, with the marker as confirmation evidence", () => {
    const text = "PP1 tonight: Kulich Krebs McLeod Doan ✅";
    const unit = { situation: "pp", number: 1, explicitNumber: true, complete: true, group: null, players: [], evidence: [], sourceMarker: { certainty: "confirmed", evidence: { start: text.indexOf("✅"), end: text.indexOf("✅") + 1, text: "✅" } } };
    const produced = produceLineEvidence(source(text), { ...source(text).metadata.testReport, interpretation: { ...source(text).metadata.testReport.interpretation, units: [unit] } }, [game]);
    expect(Object.values(produced.context.claimEvidence!)[0]).toMatchObject({ certainty: "confirmed", confirmationEvidence: ["source_marker:✅"] });
  });
});

describe("relay sourcing rule (TJ, 2026-11-06)", () => {
  const text = "PP1 tonight: Kulich Krebs McLeod Doan ✅";
  const unitReport = () => ({ interpretation: { version: "test", unresolved: [], certainty: "reported", context: "unknown", relationships: [],
    units: [{ situation: "pp", number: 1, explicitNumber: true, complete: true, group: null, players: players.map((player) => ({ playerId: player.id, name: player.lastName })),
      evidence: players.map((player) => { const start = text.indexOf(player.lastName); return { start, end: start + player.lastName.length, text: player.lastName }; }),
      sourceMarker: { certainty: "confirmed", evidence: { start: text.indexOf("✅"), end: text.indexOf("✅") + 1, text: "✅" } } }] } });
  const post = (handle: string, extra: Record<string, any> = {}) => source(text, { tweetId: "700", sourceHandle: handle, sourceUrl: `https://x.com/${handle}/status/700`, ...extra,
    report: { ...unitReport(), originalUrl: `https://x.com/${handle}/status/700`, provenance: { relayTweetId: "700", originalTweetId: "700", attributionStatus: "resolved" } },
    metadata: { sourceProvenance: { provider: "fxtwitter", postKind: extra.quote ? "quote" : "post", originalAuthor: handle, relayAccount: null, originalTweetId: "700", relayTweetId: null,
      quotedTweetId: extra.quote?.id ?? null, quotedAuthor: extra.quote?.author ?? null, timestampIsOriginal: true, publicationTimeBasis: "provider_timestamp", ingestedAt: null, ingestedAtBasis: "received_at" } } });
  it("a relay-only post: unknown tier, null author, lowest weight, never confirmation, still usable evidence", async () => {
    expect(sourceAttribution(post("GameDayLines"), text)).toMatchObject({ originalAuthor: null, relayAccount: "gamedaylines", relayOnly: true, originalTweetId: null, relayTweetId: "700" });
    const db = database();
    await processLineSnapshotEvidence(db, [post("GameDayLines")], [BUF], now);
    const claim = db.tables.line_claim_revisions![0]!.payload;
    expect(claim).toMatchObject({ originalAuthor: null, author: null, authorityTier: "unknown", authority: RELAY_ONLY_WEIGHT, certainty: "reported", confirmationEvidence: [], gameId: game.id });
    expect(claim.provenance).toMatchObject({ originalTweetId: null, attributionStatus: "pending" });
    expect(claim.reviewReasons).not.toContain("original_provenance_unverified");
  });
  it("a relay quoting a beat reporter: beat tier and the beat author", () => {
    // pham1717 is a TJ-reviewed BUF beat reporter (beatReporters.ts).
    const attribution = sourceAttribution(post("CcCMiddleton", { quote: { id: "800", author: "pham1717" } }), text);
    expect(attribution).toMatchObject({ originalAuthor: "pham1717", relayAccount: "cccmiddleton", originalTweetId: "800", relayTweetId: "700", relayOnly: false });
    expect(authorityTier(attribution.originalAuthor)).toBe("beat");
  });
  it("an FHFHockey post counts at aggregator weight but does not confirm unless it quotes an original", async () => {
    const db = database();
    await processLineSnapshotEvidence(db, [post("FHFHockey")], [BUF], now);
    const own = db.tables.line_claim_revisions![0]!.payload;
    expect(own).toMatchObject({ originalAuthor: "fhfhockey", authorityTier: "aggregator", authority: 1, certainty: "reported", gameId: game.id });
    expect(own.reviewReasons).not.toContain("author_excluded");
    const quoting = database();
    await processLineSnapshotEvidence(quoting, [post("FHFHockey", { quote: { id: "800", author: "BuffaloSabres" } })], [BUF], now);
    expect(quoting.tables.line_claim_revisions![0]!.payload.certainty).toBe("confirmed");
  });
});

describe("club handles (ledger, checked live 2026-11-07)", () => {
  it("has exactly one live official account per club, matching the ledger", () => {
    const teams = clubLedger.teams as Record<string, { handle: string; screenName: string; userId: string; name: string }>;
    expect(Object.keys(teams).sort()).toEqual(Object.keys(teamsInfo).sort());
    expect([...TEAM_ACCOUNTS].sort()).toEqual(Object.values(teams).map((team) => team.handle).sort());
    for (const [abbreviation, team] of Object.entries(teams)) {
      expect(team.screenName.toLowerCase(), abbreviation).toBe(team.handle);
      expect(team.userId, abbreviation).toMatch(/^\d+$/);
      expect(authorityTier(team.screenName), abbreviation).toBe("team");
    }
    // Seed handles that were wrong: not found, or an unofficial lookalike.
    for (const handle of ["mnwild", "nhlcanes"]) expect(authorityTier(handle)).toBe("unknown");
  });
});

describe("beat reporters in the authority seed (TJ-reviewed list)", () => {
  it("ranks beat reporters as beat, club and team-run accounts as team, media outlets as beat", () => {
    expect(authorityTier("amandacstein")).toBe("beat");
    expect(authorityTier("@AmandaCStein")).toBe("beat");
    expect(authorityTier("NJDevils")).toBe("team");
    expect(authorityTier("PenguinsPR")).toBe("team");
    expect(authorityTier("tsn1200")).toBe("beat");
    expect(authorityTier("chgo_blackhawks")).toBe("beat");
    expect(authorityWeight(authorityTier("amandacstein"))).toBeGreaterThan(authorityWeight("unknown"));
    // Relays never gain a tier from any list.
    for (const relay of RELAY_ACCOUNTS) expect(authorityTier(relay)).toBe("unknown");
  });
});

describe("native relay quote publication", () => {
  const carrierId = "2121034003314810881", originalId = "2121033710149521799";
  const carrierUrl = `https://x.com/GameDayLines/status/${carrierId}`, originalUrl = `https://x.com/InStilettos_NHL/status/${originalId}`;
  const originalAt = "2026-11-13T00:13:38.000Z", relayAt = "2026-11-13T00:14:47.000Z", seenAt = "2026-11-13T00:16:14.910297Z";
  const words = "PP1: L. Hughes & J. Hughes", wrapper = "Devils units";
  function fixture() {
    return { team: { id: 1 }, primaryTextSource: "quoted_oembed", rawText: `${wrapper} ${originalUrl}`, quotedRawText: words, quotedEnrichedText: words,
      sourceHandle: "GameDayLines", tweetId: carrierId, tweetPostedAt: originalAt, observedAt: "2026-11-13T00:16:15.000Z",
      quotedTweetId: originalId, quotedAuthorHandle: "InStilettos_NHL", quotedTweetUrl: originalUrl,
      metadata: { providerPostUrl: carrierUrl, quotedRetrievalStatus: "fxtwitter_payload", wrapperPostedAt: relayAt, publicationTimeBasis: "provider_timestamp",
        sourceProvenance: { provider: "fxtwitter", postKind: "quote", originalAuthor: "GameDayLines", originalTweetId: carrierId,
          quotedTweetId: originalId, quotedAuthor: "InStilettos_NHL", timestampIsOriginal: true } },
      rawPayload: { provider: "fxtwitter", first_seen_at: seenAt,
        quote: {id:originalId,url:originalUrl,author_handle:"InStilettos_NHL",text:words,created_at:originalAt},
        fx: {id:carrierId,url:carrierUrl,author:{screen_name:"GameDayLines"},raw_text:{text:wrapper},created_timestamp:1794528887,
          quote:{id:originalId,url:originalUrl,author:{screen_name:"InStilettos_NHL"},raw_text:{text:"PP1: L. Hughes &amp; J. Hughes"},created_timestamp:1794528818}}} };
  }
  const read = (s: ReturnType<typeof fixture>, text = words) => produceLineEvidence(s as any, {
    text, teamId:1, originalUrl, provenance:{originalTweetId:originalId,relayTweetId:carrierId}, interpretation:{units:[]}
  } as any, []).context.publication;
  it("retains the reporter's provider clock, the separate carrier clock and both source identities", () => {
    expect(read(fixture())).toMatchObject({originalIdentity:originalId,originalPublishedAt:originalAt,relayPublishedAt:relayAt,
      originalAuthor:"InStilettos_NHL",evidence:[`fxtwitter:quoted_status:${originalId}`,`fxtwitter:carrier_status:${carrierId}`]});
  });
  it("requires agreement across the native statuses, selected text, clocks, author, and first sighting", () => {
    for (const change of [
      s=>s.rawPayload.fx.quote.id=carrierId, s=>s.rawPayload.fx.quote.created_timestamp++, s=>s.rawPayload.fx.created_timestamp++,
      s=>s.rawPayload.quote.created_at=relayAt, s=>s.rawPayload.quote.created_at="2026-11-13T00:13:38.500Z",
      s=>s.rawPayload.fx.quote.author.screen_name="otherReporter",
      s=>s.rawPayload.fx.quote.url=carrierUrl, s=>s.quotedTweetUrl=carrierUrl, s=>s.rawPayload.quote.text=wrapper,
      s=>s.rawPayload.fx.quote.raw_text.text=words.replace("&","&amp;amp;"), s=>s.rawText=wrapper,
      s=>s.rawPayload.first_seen_at=originalAt, s=>s.observedAt="2026-11-13T00:16:14.910296Z", s=>s.tweetPostedAt=relayAt,
      s=>s.metadata.quotedRetrievalStatus="oembed_success", s=>s.primaryTextSource="ifttt_text", s=>s.rawPayload.provider="ifttt",
    ] as Array<(s: ReturnType<typeof fixture>)=>unknown>) {
      const source=fixture(); change(source); expect(read(source)).toBeUndefined();
    }
    expect(read(fixture(), wrapper)).toBeUndefined();
  });
});

it("binds Utah's relative day on Mountain time across midnight", () => {
  const UTA = 68;
  const utah = (id: number, date: string): LineGame => ({ ...game, id, date, homeTeamId: UTA, awayTeamId: BOS, homeAbbreviation: "UTA", scheduleIdentity: String(id) });
  const games = [utah(1, "2026-11-12"), utah(2, "2026-11-13"), utah(3, "2026-11-14")];
  const bound = (text: string, originalPublishedAt: string) => {
    const { fields } = decideBinding(text, UTA, games);
    expect(fields.timezone).toBe("America/Denver");
    return bindLineGame({ teamId: UTA, ...fields, originalPublishedAt }, games).gameId;
  };
  expect(bound("Lines tonight", "2026-11-13T06:30:00Z")).toBe(1);
  expect(bound("Lines tomorrow", "2026-11-13T06:30:00Z")).toBe(2);
  expect(bound("Lines tonight", "2026-11-13T07:30:00Z")).toBe(2);
  expect(bound("Lines tomorrow", "2026-11-13T07:30:00Z")).toBe(3);
});
