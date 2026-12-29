import { datedSkaterEntries, directSkaterEntry } from "./reportedLineupEntry";
import { reportedScratchOccurrences, selectReportedScratches } from "./reportedScratch";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  matchTweetNewsPhrases,
  buildTweetNewsAmbiguousCandidate,
  buildTweetNewsAutomationCandidate,
  type TweetNewsAutomationPlayer,
  type TweetNewsAutomationReviewRow,
} from "./tweetNewsAutomation";
import {
  normalizeNewsTeamId,
  resolveAutomatedNewsCardStatus,
  sanitizePublicNewsFeedItem,
} from "../newsFeed";
import { buildNewsLineupSnapshot, readNewsLineupPresentation, validatedNewsLineupRows } from "../newsLineupPresentation";
import { interpretTweetUnits } from "./tweetInterpretation";
import { extractTweetPlayerEvents } from "./tweetPlayerEvents";
import { selectClubRosterMoves } from "./reportedClubRosterMoves";
import { pendingNewsAssignments } from "./tweetNewsRosterEvidence";
import { REMAINS_OUT_SINCE } from "./remainsOutStart";

const players: TweetNewsAutomationPlayer[] = [
  { id: 1, fullName: "Andrei Vasilevskiy", position: "G", team_id: 14 },
  { id: 2, fullName: "Victor Hedman", position: "D", team_id: 14 },
  { id: 3, fullName: "Brayden Point", position: "C", team_id: 14 },
  { id: 4, fullName: "Nikita Kucherov", position: "R", team_id: 14 },
  { id: 5, fullName: "Jake Guentzel", position: "L", team_id: 14 },
  { id: 6, fullName: "Cole Caufield", position: "R", team_id: 8 },
  { id: 7, fullName: "Nick Suzuki", position: "C", team_id: 8 },
  { id: 8, fullName: "Juraj Slafkovsky", position: "L", team_id: 8 },
  { id: 9, fullName: "Connor Bedard", position: "C", team_id: 16 },
];

function buildRow(
  overrides: Partial<TweetNewsAutomationReviewRow> = {},
): TweetNewsAutomationReviewRow {
  return {
    id: "review-1",
    source_account: "GameDayNewsNHL",
    source_label: "tweet",
    source_handle: "BeatWriter",
    author_name: "Beat Writer",
    source_created_at: "2026-05-27T12:00:00.000Z",
    tweet_id: "100",
    tweet_url: "https://twitter.com/BeatWriter/status/100",
    source_url: "https://twitter.com/BeatWriter/status/100",
    team_id: 14,
    team_abbreviation: "TBL",
    parser_classification: "injury",
    parser_filter_status: "accepted",
    parser_filter_reason: null,
    review_text: "Victor Hedman will not play tonight.",
    raw_text: null,
    enriched_text: null,
    quoted_text: null,
    review_status: "pending",
    reviewed_category: null,
    reviewed_subcategory: null,
    selected_highlights: null,
    review_assignments: null,
    notes: null,
    metadata: null,
    ...overrides,
  };
}

describe("skaters still out for an activity", () => {
  function candidate(fullName: string, text: string) {
    const player = { id: 101, fullName, lastName: fullName.split(" ")[1]!, team_id: 52, position: "C" };
    const row = buildRow({
      team_id: 52, team_abbreviation: "WPG", source_created_at: REMAINS_OUT_SINCE,
      raw_text: text, review_text: text, quoted_text: null,
      metadata: { intakeRosterEvidence: { source: "wrapper", publishedAt: REMAINS_OUT_SINCE, text, players: [player], reviewSpans: [] } },
    });
    const args = { row, players: [], nowIso: REMAINS_OUT_SINCE };
    return buildTweetNewsAutomationCandidate(args) ?? buildTweetNewsAmbiguousCandidate(args);
  }

  it.each<[string, string]>([
    ["Gabriel Vilardi", "Vilardi is still out for a few more shots after practice."],
    ["Viggo Björck", "Björck is still out for extra reps on the ice."],
    ["Gabriel Vilardi", "Vilardi is still out for the game-day skate, taking shots after the rest of the team left."],
    ["Viggo Björck", "Björck is still out for the game day skate taking extra reps on the ice."],
    ["Gabriel Vilardi", "Vilardi remains out for a game-day skate."],
  ])("keeps %s in draft without an injury label for on-ice activity: %s", (name, text) => {
    expect(candidate(name, text)).toMatchObject({ cardStatus: "draft", reviewAssignments: [] });
  });

  it.each<[string, string]>([
    ["Gabriel Vilardi", "Vilardi is still out for the game."],
    ["Viggo Björck", "Björck is still out for the next game."],
    ["Viggo Björck", "Björck is still out for tonight's game."],
    ["Gabriel Vilardi", "Vilardi remains out for a game."],
  ])("publishes the confirmed absence of %s: %s", (name, text) => {
    expect(candidate(name, text)).toMatchObject({
      cardStatus: "published", category: "INJURY", subcategory: "OUT",
      reviewAssignments: [{ ruleId: "injury-remains-out", playerIds: [101] }],
    });
  });
});

describe("remains out alongside goalie news", () => {
  const goalie = { id: 101, fullName: "Robin Sample", lastName: "Sample", team_id: 15, position: "G" };
  const kyrou = { id: 102, fullName: "Jordan Kyrou", lastName: "Kyrou", team_id: 15, position: "RW" };
  const roy = { id: 103, fullName: "Matt Roy", lastName: "Roy", team_id: 15, position: "D" };

  function candidate(text: string, options: {
    publishedAt?: string;
    labels?: TweetNewsAutomationReviewRow["review_assignments"];
    retainedInterpretation?: Record<string, unknown>;
  } = {}) {
    const publishedAt = options.publishedAt ?? REMAINS_OUT_SINCE;
    const row = buildRow({
      team_id: 15, team_abbreviation: "WSH", source_created_at: publishedAt, parser_classification: "injury",
      raw_text: text, review_text: text, quoted_text: null, review_assignments: options.labels ?? [],
      metadata: { retainedInterpretation: options.retainedInterpretation,
        intakeRosterEvidence: { source: "wrapper", text, publishedAt, players: [goalie, kyrou, roy], reviewSpans: [] } },
    });
    const args = { row, players: [], nowIso: REMAINS_OUT_SINCE };
    return buildTweetNewsAutomationCandidate(args) ?? buildTweetNewsAmbiguousCandidate(args);
  }

  it.each([
    ["Sample is expected to start.", "draft", "EXPECTED STARTER"],
    ["Sample will start.", "published", "CONFIRMED STARTER"],
    ["Sample leads the team out for warmups.", "draft", "EXPECTED STARTER"],
    ["Sample is the first goalie off in warmup.", "draft", "EXPECTED STARTER"],
  ])("keeps the original goalie label and card status for %s", (start, cardStatus, subcategory) => {
    const text = `${start} Kyrou remains out.`;
    const before = candidate(text, { publishedAt: new Date(Date.parse(REMAINS_OUT_SINCE) - 1).toISOString() });
    const result = candidate(text);
    expect(result).toMatchObject({ cardStatus, category: "GOALIE START", subcategory,
      reviewAssignments: [{ category: "GOALIE START", subcategory, playerIds: [goalie.id] }] });
    expect(result?.reviewAssignments).toEqual(before?.reviewAssignments);
  });

  it("preserves a goalie suggestion after another automatic label even without a goalie event", () => {
    const labels = [
      { ruleId: "injury-type-support", category: "INJURY", subcategory: "INJURY TYPE", player: kyrou },
      { ruleId: "goalie-start-expected-warmup", category: "GOALIE START", subcategory: "EXPECTED STARTER", player: goalie },
    ].map(({ ruleId, category, subcategory, player }) => ({
      id: `auto-${ruleId}`, ruleId, category, subcategory, playerIds: [player.id], playerNames: [player.fullName],
      highlightPhrases: [], notes: null,
    }));
    expect(candidate("Kyrou remains out.", { labels })).toMatchObject({ cardStatus: "draft", reviewAssignments: [] });
  });

  it("defers for a goalie event even when no goalie phrase matched", () => {
    expect(candidate("Sample is the backup. Kyrou remains out.")).toMatchObject({ cardStatus: "draft", reviewAssignments: [] });
    const retainedInterpretation = { events: [{ kind: "goalie", playerId: goalie.id, state: "observed" }] };
    expect(candidate("Kyrou remains out.", { retainedInterpretation })).toMatchObject({ cardStatus: "draft", reviewAssignments: [] });
  });

  it.each(["Roy is a game-time decision.", "Sample spoke to reporters."])("labels only Kyrou after %s", (prefix) => {
    expect(candidate(`${prefix} Kyrou remains out.`)).toMatchObject({
      cardStatus: "published", category: "INJURY", subcategory: "OUT",
      reviewAssignments: [{ ruleId: "injury-remains-out", playerIds: [kyrou.id] }],
      playerAssignments: [{ playerId: kyrou.id }],
    });
  });
});

describe("tweet news automation", () => {
  it("preserves serving starter publication and holds unknown or protected review custody", () => {
    const text = "Lightning Starting Goalie: Andrei Vasilevskiy";
    const url = "https://x.com/TBLightning/status/2127076000000000000";
    const raw = buildRow({
      source_handle: "CcCMiddleton", source_account: "CcCMiddleton", tweet_id: "2127076000000000000",
      source_url: "https://x.com/CcCMiddleton/status/2127076000000000000", review_text: text,
      quoted_tweet_url: null, quoted_text: null, parser_classification: "goalie_start",
    });
    for (const row of [raw, { ...raw, source_account: "tweet_projection", source_handle: null, source_url: null, tweet_url: null }]) {
      expect(buildTweetNewsAutomationCandidate({ row, players })).toMatchObject({
        category: "GOALIE START", subcategory: "CONFIRMED STARTER", cardStatus: "published",
      });
    }
    const eligible = {
      ...raw, source_handle: "TBLightning", source_url: url, tweet_url: url,
      created_at: "2026-11-30T16:10:04.000000Z", updated_at: "2026-11-30T16:10:04.000000Z",
    };
    expect(buildTweetNewsAutomationCandidate({ row: eligible, players })).toMatchObject({ cardStatus: "published", sourceUrl: url });
    const changed = { ...eligible, updated_at: "2026-11-30T16:10:04.000001Z" };
    for (const row of [changed, { ...eligible, metadata: { goalieNewsReviewCustody: "protected_decision" } }]) {
      expect(buildTweetNewsAutomationCandidate({ row, players })).toBeNull();
      expect(buildTweetNewsAmbiguousCandidate({ row, players })).toBeNull();
    }
    expect(buildTweetNewsAutomationCandidate({ row: { ...changed, metadata: { goalieNewsReviewCustody: "source_only" } }, players }))
      .toMatchObject({ cardStatus: "published", sourceUrl: url });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("labels attributed skater warmups independently of a game and preserves other sessions and editor choices", () => {
    const body = "\n\nGuentzel-Point-Kucherov\nHedman-McDonagh";
    const units = [{ situation: "es_forward", complete: true }, { situation: "es_defense", complete: true }];
    const rowFor = (heading: string, retained = units, context = "warmup") => buildRow({
      review_text: heading + body, parser_classification: "lineup",
      metadata: { retainedInterpretation: { lineContext: { context }, units: retained } },
    });
    const label = (row: TweetNewsAutomationReviewRow) => buildTweetNewsAutomationCandidate({row,players})?.subcategory;
    const from = "RT @reporter: a look at the #Bolts lines and D pairings from warmups:";
    const away = "Lightning warm-up line rushes 11/19 @ #GoAvsGo:";
    for (const heading of [from, away]) expect(label(rowFor(heading))).toBe("WARMUP LINES");
    for (const row of [rowFor(from, []), rowFor(from, units, "practice"), rowFor(from.replace("Bolts","Sabres")),
      rowFor(away.replace("#GoAvsGo", "New York")), rowFor(away.replace("#GoAvsGo", "#GoBolts")),
      rowFor("I think the Lightning warm-up line rushes 11/19 @ #GoAvsGo:"),
      rowFor("Lightning lines from warmups yesterday:"), rowFor("Lightning practice lines before warmups:"),
      rowFor(from, units.slice(0,1))]) expect(label(row)).not.toBe("WARMUP LINES");
    for (const heading of ["Lightning lines during warmups against the Capitals:", "Lightning warmup lines:",
      "#Bolts lines/pairs per warmups."]) expect(label(rowFor(heading))).toBe("WARMUP LINES");
    const note = "Lightning lines in warmup: Point returns";
    const withNames = rowFor(note);
    const interpreted = withNames.metadata!.retainedInterpretation as {units: unknown[]};
    interpreted.units = [{situation:"es_forward",complete:true,players:[{name:"Brayden Point"}]},units[1]];
    expect(label(withNames)).toBe("WARMUP LINES");
    expect(label(rowFor(note))).not.toBe("WARMUP LINES");
    expect(label(rowFor("Lightning lines during warmups against the Rangers tomorrow:"))).not.toBe("WARMUP LINES");
    const editor = rowFor(from);
    editor.review_status = "reviewed";
    editor.review_assignments = [{ id: "saved", category: "LINE COMBINATION", subcategory: "PRACTICE LINES",
      playerIds: [], playerNames: [], highlightPhrases: [], notes: null }];
    expect(label(editor)).toBe("PRACTICE LINES");
  });


  it("uses the evidenced warmup label when the same original also matches generic line rushes", () => {
    const lineup = "\n\nGuentzel-Point-Kucherov\nHedman-McDonagh";
    const candidate = (heading: string) => buildTweetNewsAutomationCandidate({
      row: buildRow({ review_text: heading + lineup, parser_classification: "lineup" }), players });
    expect(candidate("Lightning line rushes in warmup vs. Bruins:")?.subcategory).toBe("WARMUP LINES");
    expect(candidate("Lightning line rushes:")?.subcategory).toBe("FORWARD LINES");
  });

  it("separates Winnipeg's retroactive IR placement from the player recalled from Manitoba", () => {
    const id = "2122708840634581339", url = "https://x.com/WpgJetsPR/status/" + id;
    const text = "RT @WpgJetsPR: TRANSACTIONS: The #NHLJets have recalled forward Danny Zhilkin from the Manitoba Moose (AHL). The Jets also placed forward Isak Rosén on injured reserve retroactive to Nov. 12.";
    const roster = { text, source: "wrapper" as const, publishedAt: "2026-11-17T15:10:00Z", reviewSpans: [], players: [
      { id: 8482765, team_id: 52, fullName: "Isak Rosen", lastName: "Rosen", position: "F" },
      { id: 8483526, team_id: 52, fullName: "Danil Zhilkin", lastName: "Zhilkin", position: "F" }] };
    const row = buildRow({ tweet_id: id, source_url: url, tweet_url: url, team_id: 52, team_abbreviation: "WPG",
      source_handle: "WpgJetsPR", review_text: text, raw_text: text, metadata: { intakeRosterEvidence: roster } });
    expect(buildTweetNewsAutomationCandidate({ row, players: [] })).toMatchObject({ category: "INJURY", cardStatus: "published",
      playerAssignments: [{ playerId: 8482765 }], reviewAssignments: [{ ruleId: "club-ir-placement", playerIds: [8482765] }] });
    const [move] = selectClubRosterMoves(roster, 52, url, id);
    expect(move).toMatchObject({ move: "placed_on_ir", retroactive: "Nov. 12", subject: { text: "Isak Rosén" } });
    expect(text.slice(move!.subject.start, move!.subject.end)).toBe("Isak Rosén");
    expect(selectClubRosterMoves({ ...roster, players: [...roster.players, { ...roster.players[0]!, id: 999 }] }, 52, url, id)).toEqual([]);
    expect(selectClubRosterMoves({ ...roster, text: text.replace("The Jets also", "The Ducks also") }, 52, url, id)).toEqual([]);
    expect(selectClubRosterMoves({ ...roster, reviewSpans: [move!.subject] }, 52, url, id)).toEqual([]);
    expect(selectClubRosterMoves({ ...roster, publishedAt: "2026-11-17T15:11:00Z" }, 52, url, id)).toEqual([]);
    expect(selectClubRosterMoves(roster, 52, url.replace("WpgJetsPR", "Other"), id)).toEqual([]);
    expect(buildTweetNewsAutomationCandidate({ row: { ...row, review_status: "ignored" }, players: [] })).toBeNull();
  });

  it("withholds automated roster labels after an edit to an attached suggestion with the same ID", () => {
    const assignment = { id: "auto-club-ir-placement", ruleId: "club-ir-placement", playerIds: [8482765], notes: "Original" };
    const metadata = { automation: { rosterReportAssignments: [assignment] } };
    const check = (current: unknown[], status = "pending") => pendingNewsAssignments(metadata, { review_status: status, review_assignments: current });
    expect(check([{ notes: "Original", ruleId: assignment.ruleId, playerIds: [8482765], id: assignment.id }])).toBe(true);
    expect(check([{ ...assignment, playerIds: [8483526] }])).toBe(false);
    expect(check([{ ...assignment, notes: "Reviewer correction" }])).toBe(false);
    expect(check([assignment], "reviewed")).toBe(false);
    expect(pendingNewsAssignments(null, { review_status: "pending", review_assignments: [assignment] })).toBe(false);
  });

  it("requires a dated club byline for a first-person recall and keeps different full names distinct", () => {
    const id = "2124207149450686645", url = "https://x.com/AnaheimDucks/status/" + id;
    const text = "Roster Move: We have recalled Nico Myatovic from the @SDGullsAHL and placed Beckett Sennecke on IR with an upper-body injury.";
    const roster = { source: "wrapper" as const, text, publishedAt: "2026-11-21T18:23:44Z", reviewSpans: [],
      players: [{ id: 8484201, fullName: "Nico Myatovic", lastName: "Myatovic", team_id: 24, position: "L" },
        { id: 8484762, fullName: "Beckett Sennecke", lastName: "Sennecke", team_id: 24, position: "R" }] };
    expect(selectClubRosterMoves(roster, 24, url, id).map(m => [m.playerId, m.move]))
      .toEqual([[8484201, "recalled"], [8484762, "placed_on_ir"]]);
    expect(selectClubRosterMoves(roster, 24, url.replace("AnaheimDucks", "Reporter"), id)).toEqual([]);
    const wrong = { ...roster, text: text.replace("Nico Myatovic", "Another Myatovic") };
    expect(selectClubRosterMoves(wrong, 24, url, id).map(m => m.playerId)).toEqual([8484762]);
  });

  it("binds consecutive New Jersey transaction sentences to their separate named subjects", () => {
    const id = "2121312309528453495", url = "https://x.com/JamesNicholsNHL/status/" + id;
    const text = "The #NJDevils have placed Johnathan Kovacevic in IR. \n\nThey’ve recalled Anton Silaev.";
    const roster = { text, source: "wrapper" as const, publishedAt: "2026-11-13T18:40:41Z", reviewSpans: [], players: [
      { id: 8480192, fullName: "Johnathan Kovacevic", lastName: "Kovacevic", team_id: 1, position: "D" },
      { id: 8484987, fullName: "Anton Silaev", lastName: "Silaev", team_id: 1, position: "D" },
    ] };
    const read = (value: string) => selectClubRosterMoves({ ...roster, text: value }, 1, url, id);
    const moves = read(text);
    expect(moves.map(m => [m.playerId, m.move])).toEqual([[8480192, "placed_on_ir"], [8484987, "recalled"]]);
    for (const m of moves) {
      expect(text.slice(m.subject.start, m.subject.end)).toBe(m.subject.text);
      expect(text.slice(m.evidence.start, m.evidence.end)).toBe(m.evidence.text);
    }
    expect(read(text.replace("They’ve", "They have"))).toEqual(expect.arrayContaining([expect.objectContaining({ move: "recalled" })]));
    for (const changed of [text.replace("They’ve", "The #Canucks have"), text.replace("have placed", "may place"),
      text.replace("in IR.", "in IR?"), text.replace("Silaev.", "Silaev from Utica if healthy."), text.replace("#NJDevils", "#Canucks")]) {
      expect(read(changed)).toEqual([]);
    }
    expect(read(text.replace("Anton Silaev", "Another Silaev")).map(m => m.playerId)).toEqual([8480192]);
  });

  it("separates the Tampa recall from the injured player named in the same sentence", () => {
    const id = "2120174470593970413", url = "https://x.com/Erik_Erlendsson/status/" + id;
    const text = "With Brayden Point expected to miss some time, #GoBolts have placed Point on injured reserve and recalled C Sam O'Reilly";
    const roster = { text, source: "wrapper" as const, publishedAt: "2026-11-10T15:19:19Z", reviewSpans: [], players: [
      { id: 8478010, fullName: "Brayden Point", lastName: "Point", team_id: 14, position: "C" },
      { id: 8484770, fullName: "Sam O'Reilly", lastName: "O'Reilly", team_id: 14, position: "R" },
    ] };
    expect(selectClubRosterMoves(roster, 14, url, id).map(m => [m.playerId, m.move])).toEqual([
      [8478010, "placed_on_ir"], [8484770, "recalled"],
    ]);
    const mismatch = text.replace("placed Point", "placed Smith");
    expect(selectClubRosterMoves({ ...roster, text: mismatch }, 14, url, id).map(m => m.playerId)).toEqual([8484770]);
    expect(selectClubRosterMoves({ ...roster, text: text.replace("have placed", "may place") }, 14, url, id)).toEqual([]);
  });

  it("keeps a reported waiver destination separate from the player's dated source roster", () => {
    const id = "2120236759145750689", url = "https://x.com/mnwildPR/status/" + id;
    const text = "The #mnwild has activated defenseman Jared Spurgeon from Injured Reserve and reassigned forward Tyler Pitlick to the @IAWild. Defenseman Cameron Crotty has been claimed off waivers by the Vancouver Canucks.";
    const roster = { text, source: "wrapper" as const, publishedAt: "2026-11-10T19:26:50Z", reviewSpans: [], players: [
      { id: 8474716, fullName: "Jared Spurgeon", lastName: "Spurgeon", team_id: 30, position: "D" },
      { id: 8475752, fullName: "Tyler Pitlick", lastName: "Pitlick", team_id: 30, position: "F" },
      { id: 8480075, fullName: "Cameron Crotty", lastName: "Crotty", team_id: 30, position: "D" },
    ] };
    const moves = selectClubRosterMoves(roster, 30, url, id);
    expect(moves.map(move => move.move)).toEqual(["activated_off_ir", "reassigned", "claimed_off_waivers"]);
    expect(moves[2]).toMatchObject({ playerId: 8480075, teamId: 30, reportedDestination: { teamId: 23, name: "Vancouver Canucks" } });
    expect(selectClubRosterMoves({ ...roster, text: text.replace("Vancouver Canucks", "unidentified club") }, 30, url, id))
      .toEqual(moves.slice(0, 2));
  });

  it("leaves a relay's Avery Hayes correction in review without tagging the roster's Travis Hayes", () => {
    const id = "2123813937988964613", url = "https://x.com/NHL_Rosters/status/" + id;
    const text = "Pittsburgh has placed Nick Robertson on IR and recalled Avery Hayes from Wilkes-Barre/Scranton. #LetsGoPens";
    const row = buildRow({ tweet_id: id, tweet_url: url, source_url: url, source_handle: "NHL_Rosters",
      review_text: text, raw_text: text, team_id: 5, metadata: { intakeRosterEvidence: { text, source: "wrapper",
        publishedAt: "2026-11-20T16:21:16Z", reviewSpans: [], players: [
          { id: 8485581, fullName: "Travis Hayes", lastName: "Hayes", team_id: 5, position: "R" }] } } });
    expect(buildTweetNewsAutomationCandidate({ row, players: [] })).toBeNull();
    expect(buildTweetNewsAmbiguousCandidate({ row, players: [] })).toMatchObject({ cardStatus: "draft", playerAssignments: [],
      reviewAssignments: [], metadata: { automation: { ambiguityReason: "missing_required_evidence", dictionaryGap: false } } });
  });
  it.each(["Andrei Vasilevskiy will start if healthy.", "Andrei Vasilevskiy first off, but not confirmed.", "Victor Hedman has not been ruled out tonight.", "Andrei Vasilevskiy will start tonight?", "Connor Bedard could return fully healthy and ready for training camp.", "Connor Bedard is not fully healthy and ready for training camp."])("keeps uncertain claims out of confirmed automated news: %s", (text) => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const candidate = buildTweetNewsAutomationCandidate({ row: buildRow({ review_text: text }), players });
    if (candidate?.subcategory === "CONFIRMED STARTER" || candidate?.subcategory === "OUT" || candidate?.subcategory === "FULLY HEALTHY") expect(candidate.cardStatus).not.toBe("published");
  });
  it("assigns a retained quote's initials to its publication roster despite a later trade", () => {
    const text = "VH will not play tonight.";
    const admitted = { ...players[1]!, lastName: "Hedman", aliases: ["VH"] };
    const row = buildRow({ team_id: null, team_abbreviation: null, review_text: "Another player will start.",
      quoted_text: text, metadata: { intakeRosterEvidence: { source: "quoted", text, publishedAt: "2026-05-26T15:00:00Z",
        players: [admitted], reviewSpans: [] } } });
    const current = [{ ...admitted, team_id: 8, aliases: [] }, { ...players[0]!, aliases: ["VH"] }];
    const candidate = buildTweetNewsAutomationCandidate({ row, players: current });
    expect(candidate).toMatchObject({ blurb: text, cardStatus: "published", category: "INJURY",
      playerAssignments: [{ playerId: 2, playerName: "Victor Hedman", teamId: 14 }] });
    expect(candidate?.metadata).not.toHaveProperty("intakeRosterEvidence");
    const stored = { ...candidate!.reviewAssignments[0]!, playerNames: ["Later player"], playerIds: [300] };
    const pending = { ...row, review_assignments: [stored] };
    expect(buildTweetNewsAutomationCandidate({ row: pending, players: current })?.playerAssignments).toEqual(candidate!.playerAssignments);
    expect(buildTweetNewsAutomationCandidate({ row: { ...pending, review_status: "reviewed" }, players: current })?.playerAssignments[0]?.playerId).toBe(300);
    const changed = { ...row, quoted_text: "Victor Hedman will not play tonight." };
    expect(buildTweetNewsAutomationCandidate({ row: changed, players: current })).toBeNull();
    expect(buildTweetNewsAmbiguousCandidate({ row: changed, players: current })).toMatchObject({ cardStatus: "draft", playerAssignments: [] });
  });

  it("keeps a review-only subject's predicate off a separate exact mention", () => {
    const text = "Victor Hedman spoke. VH will not play tonight. Andrei Vasilevskiy will start.";
    const start = text.indexOf("VH");
    const row = buildRow({ enriched_text: text, metadata: { intakeRosterEvidence: { source: "wrapper", text,
      publishedAt: "2026-05-26T15:00:00Z", reviewSpans: [{ start, end: start + 2 }],
      players: [{ ...players[1]!, lastName: "Hedman", aliases: ["VH"] }, { ...players[0]!, lastName: "Vasilevskiy" }] } } });
    const candidate = buildTweetNewsAutomationCandidate({ row, players });
    expect(candidate?.reviewAssignments.some(assignment => assignment.subcategory === "OUT")).toBe(false);
    expect(candidate).toMatchObject({ cardStatus: "published", subcategory: "CONFIRMED STARTER", playerAssignments: [{ playerId: 1, teamId: 14 }] });
    expect(candidate?.reviewAssignments.find(assignment => assignment.subcategory === "CONFIRMED STARTER")?.playerIds).toEqual([1]);
  });

  it("keeps an independent signing and leaves a reviewed signing unresolved", () => {
    const text = "Victor Hedman spoke. VH signed yesterday. Brayden Point signed today.";
    const start = text.indexOf("VH");
    const row = buildRow({ enriched_text: text, metadata: { intakeRosterEvidence: { source: "wrapper", text,
      publishedAt: "2026-05-26T15:00:00Z", reviewSpans: [{ start, end: start + 2 }],
      players: [{ ...players[1]!, lastName: "Hedman" }, { ...players[2]!, lastName: "Point" }] } } });
    expect(buildTweetNewsAutomationCandidate({ row, players })).toMatchObject({ category: "SIGNING", cardStatus: "published",
      playerAssignments: [{ playerId: 3, teamId: 14 }] });
  });

  it("publishes high-confidence injury cards with player evidence", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow(),
      players,
      nowIso: "2026-05-27T13:00:00.000Z",
    });

    expect(candidate).toMatchObject({
      cardStatus: "published",
      category: "INJURY",
      subcategory: "OUT",
      headline: "Victor Hedman injury update",
      sourceAccount: "@BeatWriter",
      sourceLabel: "Beat Writer",
      sourceUrl: "https://twitter.com/BeatWriter/status/100",
      playerAssignments: [{ playerId: 2, playerName: "Victor Hedman" }],
    });
  });
  it("retains affirmative fully healthy publication with interpreted subject evidence", () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const candidate = buildTweetNewsAutomationCandidate({ row: buildRow({ team_id: 16, team_abbreviation: "CHI", review_text: "Connor Bedard is fully healthy and ready for training camp." }), players });
    expect(candidate).toMatchObject({ category: "RETURN", subcategory: "FULLY HEALTHY", cardStatus: "published" });
  });

  it("keeps review-gated expected goalie starts as drafts", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "goalie_start",
        review_text: "Andrei Vasilevskiy leads the team out for warmups.",
      }),
      players,
      nowIso: "2026-05-27T13:00:00.000Z",
    });

    expect(candidate).toMatchObject({
      cardStatus: "draft",
      category: "GOALIE START",
      subcategory: "EXPECTED STARTER",
      playerAssignments: [{ playerId: 1, playerName: "Andrei Vasilevskiy" }],
    });
  });

  it("publishes structured line-combination cards with team evidence", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: 8,
        team_abbreviation: "MTL",
        parser_classification: "lineup",
        review_text:
          "Canadiens line rushes\nCole Caufield-Nick Suzuki-Juraj Slafkovsky",
      }),
      players,
      nowIso: "2026-05-27T13:00:00.000Z",
    });

    expect(candidate).toMatchObject({
      cardStatus: "published",
      category: "LINE COMBINATION",
      headline: "MTL line combination update",
    });
    expect(candidate?.metadata.lineupCard).toMatchObject({
      forwards: [["Cole Caufield", "Nick Suzuki", "Juraj Slafkovsky"]],
    });
  });

  it("does not create cards for excluded non-NHL tweets", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        review_text:
          "AHL Wolves lines\nAHL Wolves Starting Goalie: Cayden Primeau",
      }),
      players,
      nowIso: "2026-05-27T13:00:00.000Z",
    });

    expect(candidate).toBeNull();
  });

  it("keeps NHL events when a later sentence only mentions minor-league history", () => {
    const retirement = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text:
          "Noah Philp announced his retirement. He previously played in the WHL.",
      }),
      players: [
        ...players,
        { id: 10, fullName: "Luke Philp", position: "C", team_id: 22 },
      ],
    });
    const signing = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text:
          "The Avalanche sign Georgii Merkulov to a one-year deal. He scored 15 goals in the AHL last season.",
      }),
      players,
    });

    expect(retirement).toMatchObject({
      cardStatus: "published",
      category: "RETIREMENT",
      playerAssignments: [],
    });
    expect(signing).toMatchObject({
      cardStatus: "published",
      category: "SIGNING",
    });
  });

  it("does not create news cards for top-performer stat recaps", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text:
          "NHL goalie top performers: Andrei Vasilevskiy 32 saves, 1 goal against.",
      }),
      players,
      nowIso: "2026-05-27T13:00:00.000Z",
    });

    expect(candidate).toBeNull();
  });

  it("flags dictionary misses as ambiguous draft candidates", () => {
    const candidate = buildTweetNewsAmbiguousCandidate({
      row: buildRow({
        review_text: "Victor Hedman participated in optional work.",
      }),
      players,
      nowIso: "2026-05-27T13:00:00.000Z",
    });

    expect(candidate).toMatchObject({
      cardStatus: "draft",
      category: "OTHER",
      subcategory: "AMBIGUOUS",
      playerAssignments: [{ playerId: 2, playerName: "Victor Hedman" }],
    });
    expect(candidate?.metadata.automation).toMatchObject({
      ambiguityReason: "no_dictionary_match",
      dictionaryGap: true,
      autoPublish: false,
    });
  });

  it("flags phrase hits with missing evidence for dictionary analysis", () => {
    const candidate = buildTweetNewsAmbiguousCandidate({
      row: buildRow({
        team_id: null,
        team_abbreviation: null,
        review_text: "Starting goalie: Mystery Netminder",
      }),
      players,
      nowIso: "2026-05-27T13:00:00.000Z",
    });

    expect(candidate).toMatchObject({
      cardStatus: "draft",
      category: "OTHER",
      subcategory: "AMBIGUOUS",
    });
    expect(candidate?.metadata.automation).toMatchObject({
      ambiguityReason: "missing_required_evidence",
      missingRequiredEvidence: ["team", "goalie"],
    });
  });

  it("nulls stale team ids before automated news writes", () => {
    const validTeamIds = new Set([8, 14]);

    expect(normalizeNewsTeamId(14, validTeamIds)).toBe(14);
    expect(normalizeNewsTeamId(59, validTeamIds)).toBeNull();
    expect(normalizeNewsTeamId(null, validTeamIds)).toBeNull();
  });

  it("publishes official signings even before destination-roster data catches up", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: 5,
        team_abbreviation: "PIT",
        parser_classification: "other",
        review_text:
          "Nick Robertson and Pittsburgh have a settlement: 2 x $3.25M for him.",
      }),
      players,
      nowIso: "2026-07-14T15:00:00.000Z",
    });

    expect(candidate).toMatchObject({
      cardStatus: "published",
      category: "SIGNING",
      subcategory: "OFFICIAL SIGNING",
      headline: "PIT signing",
    });
  });

  it("publishes extension negotiations as news updates instead of official signings", () => {
    const mintyukov = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: 24,
        team_abbreviation: "ANA",
        parser_classification: "other",
        review_text:
          "Hearing Pavel Mintyukov and the Anaheim Ducks are getting an extension done. It will be in the Brandt Clarke range.",
      }),
      players,
    });
    const hischier = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: 1,
        team_abbreviation: "NJD",
        parser_classification: "other",
        review_text:
          "Sources say language and details are being worked on, C Hischier and the Devils are closing in on a 5 Yr Contract Extension just shy of $12M AAV.",
      }),
      players,
    });

    expect(mintyukov).toMatchObject({
      cardStatus: "published",
      category: "NEWS UPDATE",
      subcategory: "CONTRACT NEGOTIATION",
      headline: "ANA news update",
    });
    expect(hischier).toMatchObject({
      cardStatus: "published",
      category: "NEWS UPDATE",
      subcategory: "CONTRACT NEGOTIATION",
      headline: "NJD news update",
    });
  });

  it("publishes specific injury reports while marking them as unconfirmed", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: 29,
        team_abbreviation: "CBJ",
        parser_classification: "other",
        review_text:
          "There is a report out of Sweden that Isac Lundestrom has torn his Achilles. The Blue Jackets are aware but are awaiting more information.",
      }),
      players,
    });

    expect(candidate).toMatchObject({
      cardStatus: "published",
      category: "REPORTED INJURY",
      subcategory: "AWAITING OFFICIAL CONFIRMATION",
      headline: "CBJ reported injury",
    });
  });

  it("publishes identified projected-return timelines", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: 16,
        team_abbreviation: "CHI",
        parser_classification: "other",
        review_text: "Connor Bedard's recovery puts a return around late October-ish.",
      }),
      players,
    });

    expect(candidate).toMatchObject({
      cardStatus: "published",
      category: "RETURN",
      subcategory: "PROJECTED RETURN",
      headline: "Connor Bedard return update",
    });
  });

  it("publishes completed trades but not trade-talk updates", () => {
    const completed = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text:
          "We have acquired Zac Funk in exchange for forward Tyler Kopff.",
      }),
      players,
      nowIso: "2026-07-14T15:00:00.000Z",
    });
    const rumor = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text: "There is no update on Connor Hellebuyck trade talks.",
      }),
      players,
      nowIso: "2026-07-14T15:00:00.000Z",
    });

    expect(completed).toMatchObject({
      cardStatus: "published",
      category: "TRADE",
      subcategory: "COMPLETED TRADE",
    });
    expect(rumor).toBeNull();
  });

  it("falls back to global exact player matching for destination-team news", () => {
    const candidate = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: 8,
        team_abbreviation: "MTL",
        review_text: "Victor Hedman will not play tonight.",
      }),
      players,
      nowIso: "2026-07-14T15:00:00.000Z",
    });

    expect(candidate).toMatchObject({
      cardStatus: "published",
      playerAssignments: [{ playerId: 2, playerName: "Victor Hedman" }],
    });
  });

  it("never downgrades an already published or archived card", () => {
    expect(
      resolveAutomatedNewsCardStatus({
        existingStatus: "published",
        candidateStatus: "draft",
      }),
    ).toBe("published");
    expect(
      resolveAutomatedNewsCardStatus({
        existingStatus: "archived",
        candidateStatus: "published",
      }),
    ).toBe("archived");
    expect(
      resolveAutomatedNewsCardStatus({
        existingStatus: "draft",
        candidateStatus: "published",
      }),
    ).toBe("published");
  });

  it("publishes completed offer sheets and player-specific arbitration filings", () => {
    const offerSheet = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text: "The Ducks have matched the Leo Carlsson offer sheet.",
      }),
      players,
    });
    const arbitration = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text: "Braden Schneider has filed for arbitration.",
      }),
      players,
    });

    expect(offerSheet).toMatchObject({
      cardStatus: "published",
      category: "TRANSACTION",
      subcategory: "OFFER SHEET",
    });
    expect(arbitration).toMatchObject({
      cardStatus: "published",
      category: "TRANSACTION",
      subcategory: "ARBITRATION",
    });
  });

  it("publishes explicit surgery and absence timeline updates", () => {
    const surgery = buildTweetNewsAutomationCandidate({
      row: buildRow({
        review_text: "The team confirms Jett Luchanko is having core surgery.",
      }),
      players,
    });
    const timeline = buildTweetNewsAutomationCandidate({
      row: buildRow({
        review_text: "Connor Bedard will miss at least the first month.",
      }),
      players,
    });

    expect(surgery).toMatchObject({
      cardStatus: "published",
      category: "INJURY",
      subcategory: "SURGERY / REHAB",
    });
    expect(timeline).toMatchObject({
      cardStatus: "published",
      category: "INJURY",
      subcategory: "OUT",
    });
  });

  it("publishes completed surgery, active contract talks, and camp-ready returns", () => {
    const surgery = buildTweetNewsAutomationCandidate({
      row: buildRow({
        review_text: "Connor Bedard had wrist surgery and is expected back in November.",
      }),
      players,
    });
    const contractTalks = buildTweetNewsAutomationCandidate({
      row: buildRow({
        review_text:
          "Brayden Point and the Lightning are still in talks on a contract ahead of arbitration.",
      }),
      players,
    });
    const campReady = buildTweetNewsAutomationCandidate({
      row: buildRow({
        team_id: null,
        team_abbreviation: null,
        review_text:
          "Nikita Grebenkin is fully healthy and ready to go for training camp.",
      }),
      players,
    });

    expect(surgery).toMatchObject({
      cardStatus: "published",
      category: "INJURY",
      subcategory: "SURGERY / REHAB",
    });
    expect(contractTalks).toMatchObject({
      cardStatus: "published",
      category: "NEWS UPDATE",
      subcategory: "CONTRACT NEGOTIATION",
    });
    expect(campReady).toMatchObject({
      cardStatus: "published",
      category: "RETURN",
      subcategory: "FULLY HEALTHY",
    });
  });

  it("excludes historical position and goalie usage recaps", () => {
    expect(
      buildTweetNewsAutomationCandidate({
        row: buildRow({
          review_text:
            "Krebs played 82 games for Buffalo, lining up 49 times at LW and 29 times at C.",
        }),
        players,
      }),
    ).toBeNull();
    expect(
      buildTweetNewsAutomationCandidate({
        row: buildRow({
          review_text:
            "Silovs played 39 games in goal for Pittsburgh, starting 38 times.",
        }),
        players,
      }),
    ).toBeNull();
  });

  it("classifies concise free-agent terms and concrete deployment updates", () => {
    const signing = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text: "Corey Perry 1 x $1M — Los Angeles.",
      }),
      players,
    });
    const deployment = buildTweetNewsAutomationCandidate({
      row: buildRow({
        parser_classification: "other",
        review_text: "The tentative plan is to play him on the wing.",
      }),
      players,
    });

    expect(signing).toMatchObject({ cardStatus: "published", category: "SIGNING" });
    expect(deployment).toMatchObject({
      cardStatus: "published",
      category: "LINE CHANGE",
      subcategory: "PROJECTED ROLE",
    });
  });

  it("excludes roundup links and generic arbitration explainers", () => {
    expect(
      buildTweetNewsAutomationCandidate({
        row: buildRow({ review_text: "Recap of Day 2 of Free Agency https://example.com" }),
        players,
      }),
    ).toBeNull();
    expect(
      buildTweetNewsAutomationCandidate({
        row: buildRow({
          review_text: "The deadline for players to file for arbitration is tomorrow at 5pm ET.",
        }),
        players,
      }),
    ).toBeNull();
  });
});

describe("News lineup cards render validated interpreter units only", () => {
  // Retained FxTwitter post (Zach Cavanagh, tweet 2122126809533923555): ANA warm-up 11/15 vs CGY.
  const text = `RT @ZachCav: Anaheim Ducks warm-up line rushes 11/15 vs. #Flames:

Caulfield-Carlsson-Gauthier
Malott-Granlund-Sennecke
Moore-Washe-Killorn
Nesterenko-McQueen-Terry

LaCombe-Helleson
Hinds-Luneau
Mintyukov-Warren

Husso | Dostál

Scratches: Colangelo, Vatrano, Mitchell`;
  // Fixture roster: Ian Moore is rostered as D, as he was for this game.
  const rows: Array<[string, string]> = [["Judd Caulfield", "R"], ["Leo Carlsson", "C"], ["Cutter Gauthier", "L"], ["Jeffrey Malott", "L"],
    ["Mikael Granlund", "C"], ["Beckett Sennecke", "R"], ["Ian Moore", "D"], ["Tim Washe", "C"], ["Alex Killorn", "L"], ["Nikita Nesterenko", "C"],
    ["Jack McQueen", "C"], ["Troy Terry", "R"], ["Jackson LaCombe", "D"], ["Drew Helleson", "D"], ["Tyson Hinds", "D"], ["Tristan Luneau", "D"],
    ["Pavel Mintyukov", "D"], ["Noah Warren", "D"], ["Ville Husso", "G"], ["Lukas Dostál", "G"], ["Sam Colangelo", "R"], ["Frank Vatrano", "R"], ["Ian Mitchell", "D"]];
  const ANA = 24, GAME = 2026020328;
  const roster = rows.map(([fullName, position], index) => ({ playerId: 9000 + index, fullName, lastName: fullName.split(" ").pop()!, position, teamId: ANA }));
  const automationPlayers = roster.map((player) => ({ id: player.playerId, fullName: player.fullName, position: player.position, team_id: ANA }));
  const retainedInterpretation = () => ({ ...interpretTweetUnits(text, roster), events: extractTweetPlayerEvents({ text, players: roster, publishedAt: "2026-11-16T03:40:00Z" }) });
  const ducksRow = (metadata: Record<string, unknown>) => buildRow({ team_id: ANA, team_abbreviation: "ANA", parser_classification: "lineup",
    tweet_id: "2122126809533923555", review_text: text, metadata });
  const publicLineup = (metadata: Record<string, unknown>, teamId: number | null = ANA) => {
    const item = sanitizePublicNewsFeedItem({ id: "card", headline: "ANA line combination update", blurb: text, team_id: teamId,
      source_url: "https://x.com/ZachCav/status/2122126809533923555", metadata } as any);
    return readNewsLineupPresentation({ metadata: item.metadata, subcategory: "FORWARD LINES", teamId });
  };
  const tiles = (lineup: ReturnType<typeof readNewsLineupPresentation>) => lineup.rows.map((row) => [row.label, row.players.join("-")]);

  it("new card: shows the verified Ducks units with F3 as a reported 'D listed at F' line, both listed goalies, no headline, scratches in their own row", () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const candidate = buildTweetNewsAutomationCandidate({ row: ducksRow({ retainedInterpretation: retainedInterpretation(), retainedGameId: GAME }),
      players: automationPlayers, nowIso: "2026-11-16T03:45:00.000Z" });
    expect(candidate?.category).toBe("LINE COMBINATION");
    const lineup = publicLineup(candidate!.metadata);
    expect(tiles(lineup)).toEqual([
      ["F1", "Judd Caulfield-Leo Carlsson-Cutter Gauthier"], ["F2", "Jeffrey Malott-Mikael Granlund-Beckett Sennecke"],
      ["F3", "Ian Moore-Tim Washe-Alex Killorn"], ["F4", "Nikita Nesterenko-Jack McQueen-Troy Terry"],
      ["D1", "Jackson LaCombe-Drew Helleson"], ["D2", "Tyson Hinds-Tristan Luneau"], ["D3", "Pavel Mintyukov-Noah Warren"],
      ["G1", "Ville Husso"], ["G2", "Lukas Dostál"], ["Scratch", "Sam Colangelo-Frank Vatrano-Ian Mitchell"],
    ]);
    expect(lineup.rows.find((row) => row.label === "Scratch")!.kind).toBe("scratch");
    // Moore is rostered D: the post lists him at F. That is reported, not a roster change or proof he played there.
    expect(lineup.rows.find((row) => row.label === "F3")!.notes).toEqual(["D listed at F", null, null]);
    expect(lineup.rows.filter((row) => row.label !== "F3").every((row) => !row.notes)).toBe(true);
    expect(lineup.notice).toBeNull();
    expect(lineup.context).toBe("Warm-up snapshot · reported");
    expect(lineup.startingGoalie).toBeNull();
    expect(JSON.stringify(lineup.rows)).not.toMatch(/ZachCav|warm|Husso \||Scratches:/);
  });

  it("shows a pipe goalie pair in either order as two listed goalies with no starter badge", () => {
    for (const [line, expected] of [["Husso | Dostál", ["Ville Husso", "Lukas Dostál"]], ["Dostál | Husso", ["Lukas Dostál", "Ville Husso"]]] as const) {
      const body = text.replace("Husso | Dostál", line);
      const lineup = validatedNewsLineupRows(buildNewsLineupSnapshot({ interpretation: { ...interpretTweetUnits(body, roster),
        events: extractTweetPlayerEvents({ text: body, players: roster, publishedAt: null }) }, teamId: ANA, gameId: GAME, sourceTweetId: "p" }), ANA)!;
      expect(lineup.rows.filter((row) => row.kind === "goalie").map((row) => [row.label, row.players[0]])).toEqual([["G1", expected[0]], ["G2", expected[1]]]);
      expect(lineup.startingGoalie).toBeNull();
    }
  });

  it("leaves a malformed 'D listed at F' lookalike out and marks the card partial", () => {
    const f3 = (forwardRow: string, extraPair = "") => {
      const body = text.replace("Moore-Washe-Killorn", forwardRow).replace("Mintyukov-Warren", `Mintyukov-Warren${extraPair}`);
      return validatedNewsLineupRows(buildNewsLineupSnapshot({ interpretation: interpretTweetUnits(body, roster), teamId: ANA, gameId: GAME, sourceTweetId: "x" }), ANA)!;
    };
    const lacks = (lineup: ReturnType<typeof f3>, label: string) => {
      expect(lineup.rows.some((row) => row.label === label && row.kind === "forward")).toBe(false);
      expect(lineup.partial).toBe(true);
    };
    lacks(f3("Moore-Washe-Killorn", "\nMoore-Hinds"), "F3"); // also listed in a defense pair: role is ambiguous
    lacks(f3("Moore-Mintyukov-Killorn"), "F3"); // two rostered D in one forward row
    lacks(f3("Moore-Washe-Husso"), "F3"); // a goalie in the row
    lacks(f3("Moore-Washe-Nobody"), "F3"); // an unresolved name
    expect(f3("Moore-Washe").rows.some((row) => row.players.includes("Ian Moore"))).toBe(false); // short row
  });

  it("existing card: never renders the stored text-split lineupCard, even beside retained units without a game binding", () => {
    // The saved shape of the published card: text-split lineupCard plus the row's retained interpretation, no newsLineup.
    const saved = { lineupCard: { forwards: [["Caulfield", "Carlsson", "Gauthier"]], defensePairs: [["RT @ZachCav: Anaheim Ducks warm", "up line rushes 11/15 vs. #Flames:"]],
      goalies: ["Husso | Dostál", "Scratches: Colangelo, Vatrano, Mitchell"], startingGoalie: "Husso | Dostál" }, retainedInterpretation: retainedInterpretation() };
    const lineup = publicLineup(saved);
    expect(lineup.rows).toEqual([]);
    expect(lineup.notice).toBe("Structured lineup unavailable for this report. See the source report.");
    // A game post whose snapshot carries no NHL game id stays source-only too.
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const unbound = buildTweetNewsAutomationCandidate({ row: ducksRow({ retainedInterpretation: retainedInterpretation() }), players: automationPlayers });
    expect(publicLineup(unbound!.metadata).rows).toEqual([]);
  });

  it("wrong team: an AHL lineup or another team's card shows no tiles (Ontario→COL, Hallander/PHI shapes)", () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const candidate = buildTweetNewsAutomationCandidate({ row: ducksRow({ retainedInterpretation: retainedInterpretation(), retainedGameId: GAME }),
      players: automationPlayers });
    // The same snapshot shown on a card for a different team (COL = 21, PHI = 4) never validates.
    expect(publicLineup(candidate!.metadata, 21).rows).toEqual([]);
    expect(publicLineup(candidate!.metadata, 4).rows).toEqual([]);
    // Synthetic Ontario Reign lines interpreted against Colorado's roster: no AHL name resolves, so no unit passes.
    const colorado = [{ playerId: 1, fullName: "Nathan MacKinnon", lastName: "MacKinnon", position: "C", teamId: 21 }];
    const ontario = buildNewsLineupSnapshot({ interpretation: interpretTweetUnits("Reign lines\nTurcotte-Lambos-Fagemo\nSpence-Clarke", colorado),
      teamId: 21, gameId: GAME, sourceTweetId: "ontario" });
    expect(publicLineup({ newsLineup: ontario }, 21).rows).toEqual([]);
  });

  it("labels a starter only from an explicit claim, never from goalie order", () => {
    const goalies = [{ playerId: 1, fullName: "Ville Husso", lastName: "Husso", position: "G", teamId: ANA },
      { playerId: 2, fullName: "Lukas Dostál", lastName: "Dostál", position: "G", teamId: ANA }];
    const snapshot = (body: string) => {
      const interpretation = { ...interpretTweetUnits(body, goalies), events: extractTweetPlayerEvents({ text: body, players: goalies, publishedAt: null }) };
      return buildNewsLineupSnapshot({ interpretation, teamId: ANA, gameId: GAME, sourceTweetId: "g" });
    };
    const ordered = validatedNewsLineupRows(snapshot("Ducks lines tonight\nG: Husso\nG: Dostál"), ANA)!;
    expect(ordered.rows.map((row) => [row.label, row.players[0]])).toEqual([["G1", "Ville Husso"], ["G2", "Lukas Dostál"]]);
    expect(ordered.startingGoalie).toBeNull();
    const explicit = validatedNewsLineupRows(snapshot("Ducks lines tonight\nG: Husso\nG: Dostál\nHusso gets the start tonight."), ANA)!;
    expect(explicit.rows.filter((row) => row.kind === "goalie")).toHaveLength(2);
    expect(explicit.startingGoalie).toBe("Ville Husso");
  });
});

it("restricts a confirmed scratch to the reported player and respects a reviewed assignment", () => {
  const text = "Looks like Zack MacEwen will play tonight. Brendan Brisson is not taking part in warmups and will be scratched.";
  const players = [{ id: 8479772, team_id: 10, fullName: "Zack MacEwen", lastName: "MacEwen" },
    { id: 8482153, team_id: 10, fullName: "Brendan Brisson", lastName: "Brisson" }];
  const row = buildRow({ raw_text: text, review_text: text, team_id: 10, metadata: { intakeRosterEvidence: {
    source: "wrapper", text, publishedAt: "2026-11-12T23:31:02Z", players, reviewSpans: [] } } });
  const candidate = buildTweetNewsAutomationCandidate({ row, players: [] });
  expect(candidate?.reviewAssignments.find(a => a.ruleId === "scratches-confirmed")?.playerIds).toEqual([8482153]);
  const verdict = { id: "reviewer", category: "OTHER", subcategory: null, playerIds: [], playerNames: [], highlightPhrases: [], notes: "Source only" };
  expect(buildTweetNewsAutomationCandidate({ row: { ...row, review_status: "reviewed", review_assignments: [verdict] }, players: [] })
    ?.reviewAssignments).toMatchObject([{ id: "reviewer", notes: "Source only", playerIds: [] }]);
  const mentions = reportedScratchOccurrences(text);
  expect(selectReportedScratches(mentions, [...players, { ...players[1]!, id: 999 }], 10)).toEqual([]);
  expect(selectReportedScratches(mentions, players, 21)).toEqual([]);
  expect(selectReportedScratches(mentions, players, 10, [mentions[0]!.subject])).toEqual([]);
  for (const prefix of ["Yesterday:\n", "If today's line rushes mean anything, ", "Looks like "])
    expect(reportedScratchOccurrences(prefix + "Brendan Brisson is a healthy scratch.")).toEqual([]);
});

it("keeps a standalone skater entry distinct from a teammate's injury, a hedge and a substitution", () => {
  const text = "Erik Gudbranson is in. Ryan Lomberg is out so #CBJ going 11-7 tonight.";
  const name = "Erik Gudbranson", team = 29;
  const expectEntry = (body: string) => directSkaterEntry(body, name, team);
  expect(expectEntry(text)).toMatchObject({ subjectSpan: { text: name }, predicateSpan: { text: "is in" } });
  expect(directSkaterEntry(text, "Ryan Lomberg", team)).toBeNull();
  for (const changed of [text.replace("CBJ", "ANA"), text.replace("is in.", "is in for someone."),
    "Yesterday: " + text, "If these lines hold, " + text, text + " He is out."]) expect(expectEntry(changed)).toBeNull();
  const player = { playerId: 8475790, fullName: name, lastName: "Gudbranson", teamId: team, position: "D" };
  const at = "2026-11-17T23:10:00Z", roster = [{ id: player.playerId, fullName: name, team_id: team, position: "D" }];
  const read = (publicationRoster: boolean) => extractTweetPlayerEvents({ text, players: [player], publishedAt: at, publicationRoster });
  expect(read(false).some(event => event.state === "will_play")).toBe(false);
  const events = read(true);
  expect(datedSkaterEntries(text, events, team, at, roster, [])).toMatchObject([{ playerId: player.playerId, playerName: name }]);
  expect(datedSkaterEntries(text, events, team, at, [...roster, { ...roster[0]!, id: 999 }], [])).toEqual([]);
  expect(datedSkaterEntries(text, events, team, at, roster, [{ start: 0, end: 4 }])).toEqual([]);
});


describe("mixed goalie continuation and scratch custody", () => {
  const publishedAt = "2026-11-09T00:29:47.000Z";
  const starter = "Laurent Brossoit leads the Ducks out for warmups. He starts tonight against the Penguins.";
  const backup = "Ville Husso is the backup.";
  const scratch = "Lukáš Dostál is a healthy scratch.";
  const original = [starter, backup, scratch, "#FlyTogether"].join(" ");
  const scratchFirst = [scratch, starter, backup, "#FlyTogether"].join(" ");
  const players: TweetNewsAutomationPlayer[] = [
    {id: 8476316, fullName: "Laurent Brossoit", lastName: "Brossoit", position: "G", team_id: 24},
    {id: 8478024, fullName: "Ville Husso", lastName: "Husso", position: "G", team_id: 24},
    {id: 8480843, fullName: "Lukas Dostal", lastName: "Dostal", position: "G", team_id: 24},
  ];
  const row = (text: string, source: "wrapper" | "quoted" = "wrapper") => buildRow({
    source_handle: "Derek_Lee27", source_account: "DFOFantasy", tweet_id: "2119588224440107263",
    source_url: "https://x.com/Derek_Lee27/status/2119588224440107263",
    team_id: 24, team_abbreviation: "ANA", parser_classification: "goalie_start",
    raw_text: source === "wrapper" ? text : "Laurent Brossoit will start on Sunday.",
    quoted_text: source === "quoted" ? text : null,
    review_text: text, source_created_at: "2026-11-09T00:32:03.432492Z",
    metadata: { intakeRosterEvidence: { text, source, publishedAt, players, reviewSpans: [] } },
  });
  const held = (review: TweetNewsAutomationReviewRow) => {
    const before = structuredClone(review);
    expect(buildTweetNewsAutomationCandidate({row: review, players})).toBeNull();
    expect(buildTweetNewsAmbiguousCandidate({row: review, players})).toBeNull();
    expect(review).toEqual(before);
  };

  it("keeps both clause orders and direct or quoted native copies in the existing review", () => {
    for(const body of [original, scratchFirst]) {
      for(const source of ["wrapper", "quoted"] as const) held(row(body, source));
    }
  });

  it("keeps the derived caption/quote review private, with or without eligible byline evidence", () => {
    for(const body of [original, scratchFirst]) {
      const projection = row(body, "quoted");
      held({...projection, source_account: "tweet_projection", tweet_id: null, metadata: {},
        review_text: `Wrapper text\n${projection.raw_text}\n\nQuoted text\n${body}`});
      held({...projection, source_url: null, metadata: {}});
    }
  });

  it("holds contradictory and unresolved scratch names without assigning the starter", () => {
    held(row(original.replace("Lukáš Dostál", "Laurent Brossoit")));
    held(row(original.replace("Lukáš Dostál", "Unsure who")));
    held(row(original.replace("is a healthy scratch.", "might be a healthy scratch?")));
  });

  it("honors a retained typed starter when the lexical capitalization or metadata differs", () => {
    const text = original.replace("Laurent Brossoit", "laurent brossoit");
    const review = row(text);
    // Older retained rows can contain this marker even though the serving parser no longer creates it.
    const typed = [{ playerId: 8476316, teamId: 24, kind: "goalie", goalieRole: "starter",
      goalieObservationContinuation: true, state: "confirmed", modality: "affirmative",
      evidence: { text: "laurent brossoit" } }];
    for (const name of ["retainedInterpretation", "interpretation"]) {
      held({...review, metadata: {[name]: {events: typed}}});
    }
  });

  it("retains ignored and requeued choices and does not route editor-saved claims back through automation", () => {
    const saved = row(original);
    held({...saved, review_status: "ignored", notes: "Hold source"});
    held({...saved, created_at: "2026-11-09T00:32:03.432492Z", updated_at: "2026-11-09T00:33:00Z",
      metadata: {...saved.metadata, goalieNewsReviewCustody: "protected_decision"}});
    held({...saved, review_status: "reviewed", review_assignments: [{
      id: "editor", category: "SCRATCHES", subcategory: "CONFIRMED SCRATCH", playerIds: [8480843],
      playerNames: ["Lukas Dostal"], highlightPhrases: [scratch], notes: "Exact retained scratch",
    }]});
  });

  it("keeps three exact rostered goalie roles for review without adding an automatic scratch card", () => {
    const observation = "Laurent Brossoit leads the Ducks onto the ice for warm-ups against the Pittsburgh Penguins.";
    const backup = "Ville Husso is the back-up.";
    const scratch = "Lukáš Dostál is scratched.";
    for (const roles of [[observation, backup, scratch], [scratch, backup, observation]]) {
      const native = roles.join("\n\n") + "\n\n@SportingTrib | #FlyTogether";
      held(row(native));
      held(row(native, "quoted"));
      const directUrl = "https://x.com/ZachCav/status/2119588249777913867";
      held({...row("RT @ZachCav: " + native), source_handle: "ZachCav", source_account: "GameDayGoalies",
        source_url: directUrl, tweet_url: directUrl, tweet_id: "2119588249777913867"});
    }
  });

  it("keeps the new hold confined to complete same-club observed roles", () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const observation = "Laurent Brossoit leads the Ducks onto the ice for warm-ups against the Pittsburgh Penguins.";
    const backup = "Ville Husso is the back-up.";
    const scratch = "Lukáš Dostál is scratched.";
    const body = [observation, backup, scratch].join(" ");
    const valid = row(body);
    const automation = (candidate: TweetNewsAutomationReviewRow) => buildTweetNewsAutomationCandidate({row: candidate, players});
    const ineligible = [
      row([observation, scratch].join(" ")),
      row([backup, scratch].join(" ")),
      row(body.replace("the Ducks onto", "the Kings onto")),
      row(body.replace("Ville Husso", "Laurent Brossoit")),
      row(body + " Jacob Trouba is back in the lineup."),
      {...valid, metadata: {intakeRosterEvidence: {...(valid.metadata!.intakeRosterEvidence as object),
        players: players.map(player => player.id === 8478024 ? {...player, team_id: 5} : player)}}},
    ];
    for (const other of ineligible) expect(automation(other)?.category).toBe("SCRATCHES");
    // Decision, Nov. 27: when the dated roster evidence does not contain the scratched player, his identity is not
    // established. The report stays in review and no scratch card is produced. (This row previously expected a card.)
    const unidentified = {...valid, metadata: {intakeRosterEvidence: {...(valid.metadata!.intakeRosterEvidence as object), players: players.slice(0, 2)}}};
    expect(automation(unidentified)?.category).not.toBe("SCRATCHES");
    expect(automation(unidentified)?.cardStatus).not.toBe("published");
    held(row(body.replace("is scratched", "is not a healthy scratch")));
  });

  it("leaves standalone scratches and observation-only mixed reports on the existing automation policy", () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    for (const text of [scratch, `Laurent Brossoit leads the Ducks out for warmups. ${scratch}`]) {
      const playerScope = row(text);
      playerScope.metadata = {intakeRosterEvidence: {
        text, source: "wrapper", publishedAt, players: players.filter(player => player.id === 8480843), reviewSpans: [],
      }};
      const result = buildTweetNewsAutomationCandidate({row: playerScope, players});
      expect(result?.cardStatus).toBe("published");
      expect(result?.category).toBe("SCRATCHES");
      expect(result?.playerAssignments.map(player => player.playerId)).toEqual([8480843]);
    }
  });
});

it("labels reported warmups and morning practice using their own session", () => {
  const read = (text: string) => matchTweetNewsPhrases(text).find(rule => rule.ruleId === "line-combination-practice-warmup")?.subcategory;
  expect(read("#RedWings lines in warmups before facing Canucks:")).toBe("WARMUP LINES");
  expect(read("#RedWings practice lines from morning skate")).toBe("PRACTICE LINES");
});

describe("automatic links need a mention in the credited text", () => {
  const at = "2026-05-26T15:00:00Z";
  const text = "RT @BeatWriter: PP1) Hedman, Point, Kucherov, Guentzel";
  const named = players.slice(1, 5).map(player => ({ ...player, lastName: player.fullName.split(" ").at(-1)! }));
  const goalie = { ...players[0]!, lastName: "Vasilevskiy" };
  const row = (body: string, receipt: TweetNewsAutomationPlayer[], extra: Record<string, unknown> = {}, reviewSpans: { start: number; end: number }[] = []) =>
    buildRow({ parser_classification: "power_play", raw_text: body, enriched_text: body, review_text: body,
      metadata: { intakeRosterEvidence: { source: "wrapper", text: body, publishedAt: at, reviewSpans, players: receipt }, ...extra } });
  const linked = (candidate: TweetNewsAutomationReviewRow) => buildTweetNewsAutomationCandidate({ row: candidate, players })?.playerAssignments.map(link => link.playerId);

  it("does not link a receipt player the credited text never names, with or without a unit borrowed from another report", () => {
    expect(linked(row(text, named))).toEqual([2, 3, 4, 5]);
    expect(linked(row(text, [...named, goalie]))).toEqual([2, 3, 4, 5]);
    const borrowed = { retainedInterpretation: { units: [{ situation: "es_defense", number: 1, complete: true,
      players: [{ playerId: 1, name: "Andrei Vasilevskiy" }, { playerId: 2, name: "Victor Hedman" }] }] } };
    expect(linked(row(text, [...named, goalie], borrowed))).toEqual([2, 3, 4, 5]);
    // A shared surname written once settles nobody. The full name links its owner; a receipt-only namesake never rides along.
    const brother = { id: 90, fullName: "Other Hedman", lastName: "Hedman", position: "D", team_id: 14 };
    expect(linked(row(text, [...named, brother]))).toEqual([3, 4, 5]);
    expect(linked(row(text + "\nVictor Hedman skated first.", [...named, brother]))).toEqual([2, 3, 4, 5]);
    // Repetition is not a second player: the same surname twice may be one man named twice.
    expect(linked(row(text + "\nHedman - Point", [...named, brother]))).toEqual([3, 4, 5]);
    // Distinct initials settle each namesake; one initial settles only its owner.
    expect(linked(row(text.replace("Hedman", "V. Hedman"), [...named, brother]))).toEqual([2, 3, 4, 5]);
    expect(linked(row(text.replace("Hedman", "V. Hedman") + "\nO. Hedman - Point", [...named, brother]))).toEqual([2, 3, 4, 5, 90]);
    // Full names settle both.
    expect(linked(row(text + "\nVictor Hedman and Other Hedman skated first.", [...named, brother]))).toEqual([2, 3, 4, 5, 90]);
    // An ordinary word in lower case is not a name.
    const power = { id: 91, fullName: "Owen Power", lastName: "Power", position: "D", team_id: 14 };
    expect(linked(row(text + "\n\nMore power to them.", [...named, power]))).toEqual([2, 3, 4, 5]);
  });

  it("links a player the credited text names in its own admitted sentence, and not one under review", () => {
    const body = text + "\n\nAndrei Vasilevskiy was evaluated separately after practice.";
    expect(linked(row(body, [...named, goalie]))).toEqual([2, 3, 4, 5, 1]);
    const start = body.indexOf("Andrei Vasilevskiy");
    expect(linked(row(body, [...named, goalie], {}, [{ start, end: start + 18 }]))).toEqual([2, 3, 4, 5]);
    // With a name under review, a lower-case ordinary word in an admitted line is still not a name.
    const power = { id: 91, fullName: "Owen Power", lastName: "Power", position: "D", team_id: 14 };
    const wordy = text + ", more power to them.\n\nAndrei Vasilevskiy was evaluated separately after practice.";
    const at = wordy.indexOf("Andrei Vasilevskiy");
    expect(linked(row(wordy, [...named, goalie, power], {}, [{ start: at, end: at + 18 }]))).toEqual([2, 3, 4, 5]);
  });

  it("applies the same rule to the private draft for a report no rule matches", () => {
    const body = "Hedman and Point were chatting by the bench.";
    const draft = buildTweetNewsAmbiguousCandidate({ row: row(body, [...named.slice(0, 2), goalie]), players });
    expect(draft).toMatchObject({ cardStatus: "draft", subcategory: "AMBIGUOUS" });
    expect(draft?.playerAssignments.map(link => link.playerId)).toEqual([2, 3]);
    // A name under review does not link; the teammate named beside it still does.
    const held = buildTweetNewsAmbiguousCandidate({ row: row(body, [...named.slice(0, 2), goalie], {}, [{ start: 0, end: 6 }]), players });
    expect(held?.playerAssignments.map(link => link.playerId)).toEqual([3]);
  });

  it("links namesakes on the private draft only through slots the source's own text proves", () => {
    // The Boston shape: one namesake is a forward in a forward line, the other a defenceman in a defence pair.
    const forward = { id: 90, fullName: "Other Hedman", lastName: "Hedman", position: "C", team_id: 14 };
    const body = "Seen at the rink:\nHedman - Point - Kucherov\nHedman - Guentzel";
    const span = (word: string, from = 0) => { const start = body.indexOf(word, from); return { start, end: start + word.length, text: word }; };
    const second = body.lastIndexOf("Hedman");
    const units = (complete: boolean) => ({ retainedInterpretation: { units: [
      { situation: "es_forward", number: 1, complete: true, players: [{ playerId: 90, name: "Other Hedman" }, { playerId: 3, name: "Brayden Point" }, { playerId: 4, name: "Nikita Kucherov" }],
        evidence: [span("Hedman"), span("Point"), span("Kucherov")] },
      { situation: "es_defense", number: 1, complete, players: [{ playerId: 2, name: "Victor Hedman" }, { playerId: 5, name: "Jake Guentzel" }], evidence: [span("Hedman", second), span("Guentzel")] }] } });
    const draft = (extra: Record<string, unknown>, held: { start: number; end: number }[] = [], other = forward) =>
      buildTweetNewsAmbiguousCandidate({ row: row(body, [...named, other], extra, held), players })?.playerAssignments.map(link => link.playerId);
    expect(buildTweetNewsAmbiguousCandidate({ row: row(body, [...named, forward], units(true)), players })).toMatchObject({ cardStatus: "draft", subcategory: "AMBIGUOUS" });
    // The forward line names the forward and the defence pair names the defenceman.
    expect(draft(units(true))).toEqual([2, 3, 4, 5, 90]);
    // No slots: the surname twice is repetition, and neither namesake links.
    expect(draft({})).toEqual([3, 4, 5]);
    // An incomplete slot, or one whose name is under review, supports nobody.
    expect(draft(units(false))).toEqual([3, 4, 5, 90]);
    expect(draft(units(true), [{ start: second, end: second + 6 }])).toEqual([3, 4, 5, 90]);
    // Two defencemen with the same surname: the printed word cannot say which is which, so neither links.
    expect(draft(units(true), [], { ...forward, position: "D" })).toEqual([3, 4, 5]);
  });

  it("keeps a subject named in the admitted heading when a name in a lineup row is under review", () => {
    // Retained original 2123450762999013829 (JamesonCoop, Nov. 19): heading, first line and the line under review.
    const body = "RT @JamesonCoop: #FlaPanthers practice lines w/ M. Tkachuk and Bennett not skating.\n\nVerhaeghe - Barkov - Reinhart\nImama - Schwindt - Hathaway";
    const florida: TweetNewsAutomationPlayer[] = [[8477935, "Sam Bennett", "C"], [8479314, "Matthew Tkachuk", "R"], [8480801, "Brady Tkachuk", "L"],
      [8477409, "Carter Verhaeghe", "L"], [8477493, "Aleksander Barkov", "C"], [8477933, "Sam Reinhart", "R"], [8480185, "Eetu Luostarinen", "C"]]
      .map(([id, fullName, position]) => ({ id: id as number, fullName: fullName as string, lastName: (fullName as string).split(" ").at(-1)!, position: position as string, team_id: 13 }));
    const start = body.indexOf("Schwindt");
    const candidate = buildTweetNewsAutomationCandidate({ players: florida, row: { ...row(body, florida, {}, [{ start, end: start + 8 }]),
      team_id: 13, team_abbreviation: "FLA", parser_classification: "practice_lines" } });
    // Bennett is the one name the heading settles. Neither Tkachuk is chosen, and Luostarinen is on the receipt only.
    expect(candidate?.playerAssignments.map(link => link.playerId)).toEqual([8477935]);
  });
});

describe("a lineup report that states no session", () => {
  // Retained original 2124348484228886595 (Adamkblat, Nov. 21): no session or game is stated.
  const VAN = 23, id = "2124348484228886595", url = `https://x.com/Adamkblat/status/${id}`;
  const body = "RT @Adamkblat: #Canucks look to have switched up their defence pairs to:\nOleksiak-Hronek\nBuium-Willander\nPettersson-Schenn";
  const span = (word: string) => ({ start: body.indexOf(word), end: body.indexOf(word) + word.length, text: word });
  const pair = (number: number, a: [number, string, string], b: [number, string, string]) => ({ situation: "es_defense", number, explicitNumber: false, group: null, complete: true,
    players: [{ playerId: a[0], name: a[1] }, { playerId: b[0], name: b[1] }], evidence: [span(a[2]), span(b[2])] });
  const rosterRevision = "8476467:Jamie Oleksiak:Oleksiak:23:D|8479425:Filip Hronek:Hronek:23:D|8484798:Zeev Buium:Buium:23:D|8484240:Tom Willander:Willander:23:D|8474568:Luke Schenn:Schenn:23:D|8480012:Elias Pettersson:Pettersson:23:C|8483678:Elias Pettersson:Pettersson:23:D";
  const interpretation = () => ({ version: "2026-11-26.1", context: "unknown", certainty: "reported", lineContext: { context: null, phase: "unknown", evidence: [] }, rosterRevision, events: [],
    units: [pair(1, [8476467, "Jamie Oleksiak", "Oleksiak"], [8479425, "Filip Hronek", "Hronek"]), pair(2, [8484798, "Zeev Buium", "Buium"], [8484240, "Tom Willander", "Willander"])],
    unresolved: [{ ...span("Pettersson"), number: 3, situation: "es_defense", candidates: [], reason: "missing_player" }] });
  const receipt: TweetNewsAutomationPlayer[] = [[8474568, "Luke Schenn"], [8476467, "Jamie Oleksiak"], [8479425, "Filip Hronek"], [8484240, "Tom Willander"], [8484798, "Zeev Buium"]]
    .map(([playerId, fullName]) => ({ id: playerId as number, fullName: fullName as string, lastName: (fullName as string).split(" ").at(-1)!, position: "D", team_id: VAN }));
  const held = span("Pettersson");
  const row = (retained: unknown = interpretation(), overrides: Partial<TweetNewsAutomationReviewRow> = {}) => buildRow({ tweet_id: id, tweet_url: url, source_url: url,
    source_handle: "Adamkblat", team_id: VAN, team_abbreviation: "VAN", parser_classification: "lineup", raw_text: body, enriched_text: body, review_text: body,
    metadata: { retainedGameId: null, retainedInterpretation: retained,
      intakeRosterEvidence: { source: "wrapper", text: body, publishedAt: "2026-11-22T03:45:21.000Z", players: receipt, reviewSpans: [{ start: held.start, end: held.end }] } }, ...overrides });
  const build = (candidate: TweetNewsAutomationReviewRow) => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    try { return buildTweetNewsAutomationCandidate({ row: candidate, players: receipt, nowIso: "2026-11-22T03:48:15.000Z" })!; } finally { vi.unstubAllEnvs(); }
  };
  const shown = (card: ReturnType<typeof build>, sourceUrl: string | null = card.sourceUrl) =>
    readNewsLineupPresentation({ metadata: card.metadata, subcategory: card.subcategory, teamId: VAN, sourceUrl });
  const tiles = (lineup: ReturnType<typeof shown>) => lineup.rows.map(line => [line.label, line.players.join("-")]);

  it("shows the two complete pairs as reported with the session unspecified, and links exactly their four players", () => {
    const card = build(row());
    expect(card).toMatchObject({ cardStatus: "published", subcategory: "DEFENSE PAIRS", sourceUrl: url, observedAt: "2026-05-27T12:00:00.000Z" });
    const lineup = shown(card);
    expect(tiles(lineup)).toEqual([["D1", "Jamie Oleksiak-Filip Hronek"], ["D2", "Zeev Buium-Tom Willander"]]);
    expect(lineup.context).toBe("Reported · session unspecified");
    expect(lineup.startingGoalie).toBeNull();
    // The third pair stays unresolved: the card says it is partial, and neither Pettersson nor Schenn is linked.
    expect(lineup.notice).toMatch(/^Partial snapshot/);
    expect(card.playerAssignments.map(link => link.playerId).sort()).toEqual([8476467, 8479425, 8484240, 8484798]);
    // No game is bound and no phase is inferred.
    const snapshot = card.metadata.newsLineup as { binding: { gameId: number | null }; interpretation: { context: string; lineContext: { context: unknown; phase: string } } };
    expect(snapshot.binding.gameId).toBeNull();
    expect(snapshot.interpretation).toMatchObject({ context: "unknown", lineContext: { context: null, phase: "unknown" } });
  });

  it("does not promote a card that was a draft", () => {
    const draft = build(row(interpretation(), { metadata: { ...row().metadata, intakeRosterEvidence: { ...(row().metadata!.intakeRosterEvidence as object), clubFromFullNames: true } } }));
    expect(draft.cardStatus).toBe("draft");
    expect(draft.publishedAt).toBeNull();
  });

  it("shows nothing when the snapshot is bound to a different post than the one credited", () => {
    const card = build(row());
    expect(shown(card, "https://x.com/GameDayLines/status/999").rows).toEqual([]);
    expect(shown(card, null).rows).toEqual([]);
    expect(shown(card, null).notice).toBe("Structured lineup unavailable for this report. See the source report.");
    // A card credited to another post takes no slot link from this snapshot.
    const other = "https://x.com/GameDayLines/status/999";
    const relayed = build(row(interpretation(), { tweet_id: "999", source_url: other, tweet_url: other, source_handle: "GameDayLines" }));
    // The relay's post is not the report's author, so the card carries no credited post at all: nothing shows or links.
    expect(relayed.sourceUrl).toBeNull();
    expect(shown(relayed).rows).toEqual([]);
    expect(relayed.playerAssignments).toEqual([]);
    // Presented against the original's address, the relay-bound snapshot still shows nothing.
    expect(shown(relayed, url).rows).toEqual([]);
    // A pair carried in from another report: its offsets do not hold the credited text, so it is neither shown nor linked.
    const borrowed = interpretation();
    borrowed.units.push({ ...pair(3, [8474568, "Luke Schenn", "Schenn"], [8484240, "Tom Willander", "Willander"]),
      evidence: [{ start: 400, end: 406, text: "Schenn" }, { start: 407, end: 416, text: "Willander" }] });
    borrowed.unresolved = [];
    const mixed = build(row(borrowed));
    expect(tiles(shown(mixed))).toEqual([["D1", "Jamie Oleksiak-Filip Hronek"], ["D2", "Zeev Buium-Tom Willander"]]);
    expect(shown(mixed).notice).toMatch(/^Partial snapshot/);
    expect(mixed.playerAssignments.map(link => link.playerId).sort()).toEqual([8476467, 8479425, 8484240, 8484798]);
    // A pair whose printed name is under review is not source-verified either.
    const disputed = interpretation();
    disputed.units.push(pair(3, [8483678, "Elias Pettersson", "Pettersson"], [8474568, "Luke Schenn", "Schenn"]));
    disputed.unresolved = [];
    expect(tiles(shown(build(row(disputed))))).toEqual([["D1", "Jamie Oleksiak-Filip Hronek"], ["D2", "Zeev Buium-Tom Willander"]]);
    expect(validatedNewsLineupRows(card.metadata.newsLineup, VAN)).toBeNull();
    expect(validatedNewsLineupRows(card.metadata.newsLineup, VAN, "999")).toBeNull();
  });

  it("needs each slot's own printed name to be the exact player stored in that slot", () => {
    const links = (card: ReturnType<typeof build>) => card.playerAssignments.map(link => link.playerId).sort();
    const second = [["D2", "Zeev Buium-Tom Willander"]], valid = [8484240, 8484798];
    // The first span still reads "Oleksiak" in the credited text, but the stored slot is another receipt player.
    const mismatched = interpretation();
    mismatched.units[0]!.players[0] = { playerId: 8474568, name: "Luke Schenn" };
    expect(tiles(shown(build(row(mismatched))))).toEqual(second);
    expect(links(build(row(mismatched)))).toEqual(valid);
    expect(shown(build(row(mismatched))).notice).toMatch(/^Partial snapshot/);
    // The right id under another player's name is no better.
    const renamed = interpretation();
    renamed.units[0]!.players[0] = { playerId: 8476467, name: "Luke Schenn" };
    expect(tiles(shown(build(row(renamed))))).toEqual(second);
    // Two slots swapped against their printed order.
    const swapped = interpretation();
    swapped.units[0]!.players.reverse();
    expect(tiles(shown(build(row(swapped))))).toEqual(second);
    expect(links(build(row(swapped)))).toEqual(valid);
    // One span reused for both slots of a pair, and one span reused by a second pair: every unit that shares it fails.
    const reused = interpretation();
    reused.units[0]!.evidence[1] = reused.units[0]!.evidence[0]!;
    expect(tiles(shown(build(row(reused))))).toEqual(second);
    const shared = interpretation();
    shared.units.push({ ...pair(3, [8476467, "Jamie Oleksiak", "Oleksiak"], [8474568, "Luke Schenn", "Schenn"]) });
    shared.unresolved = [];
    expect(tiles(shown(build(row(shared))))).toEqual(second);
    expect(links(build(row(shared)))).toEqual(valid);
    // A span whose offsets do not hold its text in the credited report.
    const shifted = interpretation();
    shifted.units[0]!.evidence[0] = { ...shifted.units[0]!.evidence[0]!, start: 0, end: 8 };
    expect(tiles(shown(build(row(shifted))))).toEqual(second);
    // Namesakes with the same full name are never told apart: with both Petterssons on the receipt and the name not
    // under review, the third pair still does not show.
    const petterssons = [...receipt, { id: 8480012, fullName: "Elias Pettersson", lastName: "Pettersson", position: "C", team_id: VAN },
      { id: 8483678, fullName: "Elias Pettersson", lastName: "Pettersson", position: "D", team_id: VAN }];
    const third = interpretation();
    third.units.push(pair(3, [8483678, "Elias Pettersson", "Pettersson"], [8474568, "Luke Schenn", "Schenn"]));
    third.unresolved = [];
    const open = row(third);
    (open.metadata!.intakeRosterEvidence as { players: unknown; reviewSpans: unknown }).players = petterssons;
    (open.metadata!.intakeRosterEvidence as { reviewSpans: unknown }).reviewSpans = [];
    expect(tiles(shown(build(open)))).toEqual([["D1", "Jamie Oleksiak-Filip Hronek"], ["D2", "Zeev Buium-Tom Willander"]]);
  });

  it("shows nothing when no row qualifies", () => {
    const none = interpretation();
    none.units = none.units.map(unit => ({ ...unit, complete: false }));
    const unqualified = build(row(none));
    expect(shown(unqualified).rows).toEqual([]);
    expect(shown(unqualified).notice).toBe("Structured lineup unavailable for this report. See the source report.");
    expect(unqualified.playerAssignments).toEqual([]);
    // A power-play unit or a goalie in a session-unspecified report is not an even-strength row.
    const mixed = interpretation();
    mixed.units = [{ ...mixed.units[0]!, situation: "pp" }, { ...mixed.units[1]!, evidence: [] }];
    mixed.unresolved = [];
    expect(validatedNewsLineupRows(build(row(mixed)).metadata.newsLineup, VAN, id)).toBeNull();
    // A reported power play keeps its own display: session-unspecified rows never displace it.
    const pp = [{ number: 1, players: [{ name: "Filip Hronek" }] }] as never;
    const withPP = readNewsLineupPresentation({ metadata: build(row()).metadata, subcategory: "POWER PLAY", teamId: VAN, sourceUrl: url, reportedUnboundPP: pp });
    expect(withPP.rows.map(line => line.kind)).toEqual(["pp"]);
    expect(withPP.context).toBe("Session unspecified · reported");
    // A stated session is untouched by this path: a practice report still shows as a practice snapshot.
    const practice = { ...interpretation(), context: "practice" };
    expect(shown(build(row(practice))).context).toBe("Practice snapshot");
  });
});

