import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchNewsFeedItems, isNewsRelayAccount, sanitizePublicNewsText } from "lib/newsFeed";
import { BEAT_REPORTER_REVIEWS } from "lib/lines/beatReporters";
import { buildTweetNewsAutomationCandidate, type TweetNewsAutomationReviewRow } from "lib/sources/tweetNewsAutomation";

import { skaterNotes } from "./questionable";
import { readTweetNewsRosterEvidence } from "lib/sources/tweetNewsRosterEvidence";
import { latestReports, readSkaterNotes, type HistoryCard } from "./availability";
import { memoryDatabase } from "../../__tests__/integration/linesPostPath/memoryDatabase";
import job from "pages/api/v1/db/auto-news-feed-items";
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (fn: unknown) => fn }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (fn: unknown) => fn }));
vi.mock("lib/sources/aliasReview/switches.server", () => ({ loadAliasSwitches: async () => {} }));
vi.mock("lib/sources/tweetNewsInference", () => ({ isTweetNewsInferenceEnabled: () => false, DEFAULT_TWEET_NEWS_INFERENCE_MODEL: "disabled", TWEET_NEWS_INFERENCE_PROMPT_VERSION: "disabled" }));
vi.mock("pages/api/v1/db/tweet-pattern-review", () => ({ syncTweetPatternReviewItems: vi.fn() }));

vi.mock("lib/lines/beatReporters", () => ({ BEAT_REPORTER_REVIEWS: [] }));

const start = "2027-01-01T05:00:00.000Z";
const now = "2027-01-01T19:00:00.000Z";
const directory = ["Sam Birch", "Ben Reed", "Amy Crane", "Jay Finch", "Jo Pine", "Max Brook"].map((fullName, i) => ({
  id: i + 1, fullName, lastName: fullName.split(" ")[1]!, position: ["C", "RW", "LW", "D", "D", "G"][i]!, team_id: 52,
}));
const five = directory.slice(0, 5);

function report(text: string, players = five, kind = "power_play", at = start) {
  const id = String((BigInt(Date.parse(at)) - BigInt(1288834974657)) << BigInt(22));
  const url = "https://x.com/fixturebeat/status/" + id;
  const revision = players.map(p => [p.id, p.fullName, p.lastName, p.team_id, p.position].join(":")).join("|");
  const evidence = players.map(p => ({ start: text.indexOf(p.fullName), end: text.indexOf(p.fullName) + p.fullName.length, text: p.fullName }));
  const unit = { situation: kind === "lineup" ? "es_forward" : "pp", number: 1, complete: true, explicitNumber: true,
    players: players.map(p => ({ playerId: p.id, name: p.fullName })), evidence };
  return {
    id: "fixture", source_account: "FixtureBeat", source_label: "Beat", source_handle: "fixturebeat", author_name: "Beat",
    tweet_id: id, tweet_url: url, source_url: url, source_created_at: now, snapshot_date: "2027-01-01",
    source_table: "lines_ccc", source_row_key: ["2027-01-01", 52, 2026020999, id, "no-quoted-tweet", kind, "accepted"].join(":"),
    team_id: 52, team_abbreviation: "WPG", parser_classification: kind, parser_filter_status: "accepted", parser_filter_reason: null,
    raw_text: text, enriched_text: text, review_text: text, quoted_text: null, review_status: "pending" as const,
    reviewed_category: null, reviewed_subcategory: null, selected_highlights: [], review_assignments: [], notes: null,
    metadata: {
      retainedGameId: 2026020999, primaryTextSource: "oembed",
      intakeRosterEvidence: { source: "wrapper", text, publishedAt: at, players, reviewSpans: [] as {start: number; end: number}[],
        clubFromFullNames: ["power_play", "lineup"].includes(kind) },
      retainedInterpretation: { context: "game", units: ["power_play", "lineup"].includes(kind) ? [unit] : [], unresolved: [],
        identityContext: { basis: "publication_roster", sourcePublishedAt: at, eventRosterRevision: revision }, rosterRevision: revision },
    },
  };
}
const pp = "PP1 tonight:\n" + five.map(p => p.fullName).join(" - ");
function candidate(row: TweetNewsAutomationReviewRow, players = directory, nowIso = now) {
  // Unit-level proposal only. The job tests below enforce the separate author decision.
  return buildTweetNewsAutomationCandidate({ row, players, nowIso, skaterProposals: new Set() });
}
beforeEach(() => {
  vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
  vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  BEAT_REPORTER_REVIEWS.splice(0, Infinity, { handle: "fixturebeat", teamAbbrevs: ["WPG"], verdict: "beat", reviewedAt: start, evidenceCount: 1 });
});
afterEach(() => vi.unstubAllEnvs());

describe("pending clubless game reports", () => {
  it.each([report(pp), report("Forward lines tonight:\nSam Birch - Ben Reed - Amy Crane", five.slice(0, 3), "lineup")])(
    "lifts only the club hold for $parser_classification at exact equality", row => {
      const held = candidate(row, []);
      expect(held?.cardStatus).toBe("draft");
      const result = candidate(row);
      expect(result?.cardStatus).toBe("published");
      expect(result?.reviewAssignments).toEqual(held?.reviewAssignments);
      expect(result?.playerAssignments).toEqual(held?.playerAssignments);
      expect(row.review_status).toBe("pending");
    });
  it.each([
    ["extra name", pp + "\nTaylor Wind skated too."], ["unknown slot", pp.replace("Jo Pine", "No Name")],
    ["duplicate", pp.replace("Jo Pine", "Ben Reed")], ["goalie without a receipt", pp + "\nMax Brook starts."],
    ["practice", "Morning skate: " + pp], ["recall", pp + "\nSam Birch was recalled."],
    ["scratch", pp + "\nBen Reed is a healthy scratch."],
  ])("holds %s", (_, text) => expect(candidate(report(text!))?.cardStatus).not.toBe("published"));
  it("needs the entire dated unit even when the directory knows the fifth skater", () => {
    expect(candidate(report(pp, five.slice(0, 4)))?.cardStatus).toBe("draft");
    for (const position of ["", "F", "G"]) {
      expect(candidate(report(pp, five.map(p => p.id === 1 ? { ...p, position } : p)))?.cardStatus).toBe("draft");
    }
    expect(candidate(report(pp, five.map(p => p.id === 1 ? { ...p, team_id: 15 } : p)))?.cardStatus).toBe("draft");
    expect(candidate(report(pp), [...directory, { ...five[0]!, id: 42 }])?.cardStatus).toBe("draft");
  });
  it("checks the original, not receipt time or the copied game number", () => {
    const old = "2027-01-01T04:59:59.999Z";
    BEAT_REPORTER_REVIEWS[0]!.reviewedAt = old;
    expect(candidate(report(pp, five, "power_play", old))?.cardStatus).toBe("draft");
    const r = report(pp);
    for (const overrides of [{ source_row_key: "" }, { snapshot_date: null }, { source_handle: "other" }, { tweet_id: "1" },
      { source_url: null }, { source_created_at: null }, { team_abbreviation: "NYI" }, { parser_classification: "injury" },
      { metadata: { ...r.metadata, retainedGameId: 2026020998 } }]) {
      expect(candidate({ ...r, ...overrides })?.cardStatus).not.toBe("published");
    }
    r.metadata.intakeRosterEvidence.reviewSpans.push({ start: 13, end: 17 });
    expect(candidate(r)?.cardStatus).toBe("draft");
    expect(candidate(report(pp), directory, old)?.cardStatus).toBe("draft");
  });
  it("checks recorded positions, every span and the original text including a relay wrapper", () => {
    const row = report(pp);
    row.metadata.retainedInterpretation.rosterRevision = row.metadata.retainedInterpretation.rosterRevision.replace(":C|", ":G|");
    expect(candidate(row)?.cardStatus).toBe("draft");
    const extra = report(pp);
    extra.raw_text += "\nMax Brook starts.";
    expect(candidate(extra)?.cardStatus).toBe("draft");
    const wrong = report(pp);
    wrong.metadata.retainedInterpretation.units[0]!.evidence[1]!.start++;
    expect(candidate(wrong)?.cardStatus).toBe("draft");
  });
  it("needs one checked club at the original millisecond, and publishing enabled", () => {
    const beat = BEAT_REPORTER_REVIEWS[0]!;
    for (const change of [{ reviewedAt: "2027-01-01T05:00:00.001Z" }, { reviewedAt: null }, { teamAbbrevs: ["WPG", "NYI"] },
      { teamAbbrevs: ["NYI"] }, { verdict: "not_beat" }]) {
      BEAT_REPORTER_REVIEWS[0] = Object.assign({}, beat, change);
      expect(candidate(report(pp))?.cardStatus).toBe("draft");
    }
    BEAT_REPORTER_REVIEWS[0] = beat;
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "false");
    expect(candidate(report(pp))?.cardStatus).toBe("draft");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "false");
    expect(candidate(report(pp))?.cardStatus).toBe("draft");
  });
});

describe("unchanged goalie and review boundaries", () => {
  it("preserves the stored starter report, label and pending row without publishing game lines", () => {
    const r = report("Forward lines tonight:\nSam Birch - Ben Reed - Amy Crane\nMax Brook starts in goal.", [...five.slice(0, 3), directory[5]!], "lineup");
    const before = structuredClone(r);
    const result = candidate(r);
    expect(result?.cardStatus).toBe("draft");
    expect(result?.metadata.retainedInterpretation).toEqual(before.metadata.retainedInterpretation);
    expect(result?.reviewAssignments.map(a => [a.category, a.subcategory, a.playerIds])).toEqual([
      ["GOALIE START", "CONFIRMED STARTER", [6]], ["LINE COMBINATION", "FORWARD LINES", [1, 2, 3, 6]],
    ]);
    expect(r).toEqual(before);
  });
  it.each([directory[0]!, directory[5]!])("retains the game-time decision label for $position", p => {
    const r = report(p.fullName + " is a game-time decision with an injury.", [p], "injury");
    const result = candidate(r);
    expect(result?.reviewAssignments.map(a => [a.category, a.subcategory, a.playerIds])).toEqual([["INJURY", "QUESTIONABLE", [p.id]]]);
    if (p.position === "G") expect(result?.cardStatus).toBe("draft");
  });
  it.each([directory[0]!, directory[5]!])("adds no new label to a plain decision for $position", p => {
    const r = report(p.fullName + " is a game-time decision.", [p], "injury");
    expect(candidate(r)?.reviewAssignments ?? []).toEqual([]);
    if (p.position === "G") expect(candidate(r)).toBeNull();
  });
  it("keeps relay and text handling identical for starter posts", () => {
    expect([isNewsRelayAccount("@GameDayGoalies"), isNewsRelayAccount("fixturebeat")]).toEqual([true, false]);
    expect(sanitizePublicNewsText("Max Brook starts. — GameDayGoalies")).toBe("Max Brook starts.");
  });
});

function capture(row: TweetNewsAutomationReviewRow) {
  return {
    capture_key: row.source_row_key, tweet_id: row.tweet_id, source_handle: row.source_handle, tweet_url: row.tweet_url,
    source_url: row.source_url, raw_payload: { linesCccOembed: { wrapper: {
      status: "success", tweetId: row.tweet_id, authorHandle: row.source_handle, sourceTweetUrl: row.source_url,
    } } },
  };
}

it("holds the club line until the original author, capture, post and day independently agree", async () => {
  vi.useFakeTimers().setSystemTime(new Date(now));
  try {
    const named = report(pp);
    const r = { ...named, tweet_url: "https://twitter.com/i/web/status/" + named.tweet_id };
    expect(buildTweetNewsAutomationCandidate({ row: named, players: directory, nowIso: now })?.cardStatus).toBe("draft");
    for (const changes of [
      { source_handle: null }, { source_handle: "fictional" }, { raw_payload: {} },
      { source_url: r.source_url.replace("fixturebeat", "fictional") }, { tweet_id: "1" }, {},
    ]) {
      const db = reviews([r]);
      db.tables.lines_ccc = [{ ...capture(r), ...changes }];
      await runJob(db);
      const card = db.tables.news_feed_items![0]!;
      expect(card.card_status).toBe(Object.keys(changes).length ? "draft" : "published");
      expect(card.metadata).not.toHaveProperty("raw_payload");
      expect(card.metadata).not.toHaveProperty("snapshot_date");
    }
    for (const change of [
      { snapshot_date: null }, { snapshot_date: "2027-01-02" }, { source_table: "lines_ccc_ifttt_events" },
      { source_url: null }, { tweet_url: r.tweet_url + "0" }, { tweet_url: r.tweet_url + "/photo/1" },
      { tweet_url: named.source_url.replace("fixturebeat", "other") }, { source_url: r.tweet_url },
    ]) {
      const db = reviews([{ ...r, ...change }]);
      const spy = vi.spyOn(db, "from");
      await runJob(db);
      expect(spy.mock.calls.filter(([name]) => ["lines_ccc", "line_source_snapshots"].includes(name))).toEqual([]);
      expect(db.tables.news_feed_items![0]?.card_status).not.toBe("published");
    }
  } finally { vi.useRealTimers(); }
});

it("keeps the goalie review and card intact when a separate verified power play needs the directory", async () => {
  vi.useFakeTimers().setSystemTime(new Date(now));
  try {
    const goalie = { ...report("Max Brook is expected to start.", [directory[5]!], "goalie_start"), id: "goalie" };
    const unit = report(pp, five, "power_play", "2027-01-01T12:00:00.000Z");
    const alone = reviews([goalie]);
    await runJob(alone);
    const original = alone.tables.tweet_pattern_review_items![0]!;
    expect(original.review_assignments).toMatchObject([
      { category: "GOALIE START", subcategory: "EXPECTED STARTER", playerIds: [directory[5]!.id] },
    ]);
    expect(alone.tables.news_feed_items![0]).toMatchObject({ card_status: "draft", source_review_item_id: goalie.id });

    const together = reviews([goalie, unit]);
    // The added directory deliberately lacks the goalie. His dated receipt must still decide.
    together.tables.players = five;
    const fromTable = together.from;
    const keys: string[][] = [];
    const from = vi.spyOn(together, "from").mockImplementation(table => {
      const query = fromTable(table);
      if (table === "lines_ccc") {
        const filter = query.in;
        query.in = (column: string, values: string[]) => {
          if (column === "capture_key") keys.push(values);
          return filter(column, values);
        };
      }
      return query;
    });
    const summary = await runJob(together);
    expect(summary).toMatchObject({ rowsLoaded: 2, publishedCount: 1, draftCount: 1 });
    expect(together.tables.tweet_pattern_review_items![0]).toEqual(original);
    expect(together.tables.news_feed_items![0]).toEqual(alone.tables.news_feed_items![0]);
    expect(together.tables.news_feed_items![1]).toMatchObject({
      card_status: "published", original_tweet_id: unit.tweet_id, source_review_item_id: unit.id,
      metadata: { skaterAvailabilityV1: expect.arrayContaining([expect.objectContaining({ cue: "power_play" })]) },
    });
    expect(keys).toEqual([[unit.source_row_key]]);
    expect(from.mock.calls.filter(([table]) => table === "lines_ccc")).toHaveLength(1);
    expect(from.mock.calls.filter(([table]) => table === "players")).toHaveLength(1);
    expect(from.mock.calls.filter(([table]) => table === "line_source_snapshots")).toHaveLength(0);
    expect(together.tables).not.toHaveProperty("forge_roster_events");
  } finally { vi.useRealTimers(); }
});

it("requests the directory for a viable club unit or the original missing-receipt fallback only", async () => {
  vi.useFakeTimers().setSystemTime(new Date(now));
  try {
    const unit = report(pp);
    const mixed = report(pp + "\nMax Brook starts.", [...five, directory[5]!]);
    const unknown = report(pp, five.map(p => p.id === 1 ? { ...p, position: "" } : p));
    const reads = async (row: TweetNewsAutomationReviewRow) => {
      const db = reviews([row]);
      const spy = vi.spyOn(db, "from");
      await runJob(db);
      return spy.mock.calls.map(([name]) => name);
    };
    for (const row of [
      mixed, unknown, report(pp + "\nMax Brook starts."), { ...unit, parser_classification: "goalie_start" },
      { ...unit, snapshot_date: "2027-01-02" }, { ...unit, source_created_at: "2027-01-01T04:59:59.999Z" },
      report(pp, five, "power_play", "2027-01-01T04:59:59.999Z"),
    ]) {
      const tables = await reads(row);
      expect(tables).not.toContain("players");
      expect(tables).not.toContain("lines_ccc");
      expect(tables).not.toContain("line_source_snapshots");
    }
    expect((await reads(unit)).filter(name => name === "players")).toHaveLength(1);
    expect((await reads({ ...unit, metadata: null })).filter(name => name === "players")).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

function reviews(rows: TweetNewsAutomationReviewRow[]) {
  return memoryDatabase({
    teams: [{ id: 52, name: "Fixture", abbreviation: "WPG" }], players: directory,
    rosters: directory.map(p => ({ playerId: p.id, teamId: 52, is_current: true, seasonId: 20262027 })),
    tweet_pattern_review_items: rows, news_feed_items: [], news_feed_item_players: [], lines_ccc: rows.map(capture),
  });
}
async function runJob(supabase: ReturnType<typeof reviews>) {
  const json = vi.fn();
  await job({ method: "POST", query: { skipReviewSync: "1", limit: "300", daysBack: "14" }, supabase } as never, { json } as never);
  expect(json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  return json.mock.calls[0]![0].summary;
}

it("the 14-day job admits the cutoff, never replays older drafts, and leaves labels pending on repeat", async () => {
  vi.useFakeTimers().setSystemTime(new Date(now));
  try {
    const rows = Array.from({ length: 301 }, (_, i) => ({
      ...report(pp, five, "power_play", new Date(Date.parse(start) - i).toISOString()), id: String(i),
      source_created_at: new Date(Date.parse(now) - i).toISOString(),
    }));
    BEAT_REPORTER_REVIEWS[0]!.reviewedAt = "2026-12-01T00:00:00.000Z";
    const db = reviews(rows);
    db.tables.news_feed_items!.push({ id: "older", card_status: "draft", source_review_item_id: "1",
      metadata: { automation: { source: "tweet_news_phrase_dictionary" } } });
    await runJob(db);
    const cards = db.tables.news_feed_items!;
    expect(cards).toHaveLength(300);
    expect(cards.filter(c => c.card_status === "published").map(c => c.source_review_item_id)).toEqual(["0"]);
    expect(cards.find(c => c.id === "older")?.card_status).toBe("draft");
    expect(db.tables.tweet_pattern_review_items!.every(r => r.review_status === "pending")).toBe(true);
    const before = structuredClone(db.tables.tweet_pattern_review_items);
    await runJob(db);
    expect(db.tables.tweet_pattern_review_items).toEqual(before);
    expect(cards.filter(c => c.card_status === "published")).toHaveLength(1);
    expect(db.tables).not.toHaveProperty("forge_roster_events");
  } finally { vi.useRealTimers(); }
});

function update(text: string, indexes = [0], at = start) {
  return report(text, indexes.map(i => directory[i]!), "injury", at);
}
const birch = "Sam Birch";
const later = "2027-01-01T12:00:00.000Z";
function notes(row: TweetNewsAutomationReviewRow) {
  return candidate(row)?.metadata.skaterAvailabilityV1;
}

describe("skater updates", () => {
  it("publishes matching originals from both tables and holds only the table missing its proof", async () => {
    vi.useFakeTimers().setSystemTime(new Date(now));
    try {
      const first = update("Sam Birch is questionable tonight.");
      const second = update("Ben Reed is questionable tonight.", [1], later);
      const other = { ...second, id: "second", source_table: "line_source_snapshots", source_row_key: "fixture:" + second.source_row_key };
      for (const missing of ["lines_ccc", "line_source_snapshots", "neither"]) {
        const db = reviews([first, other]);
        db.tables.lines_ccc = missing === "lines_ccc" ? [] : [capture(first)];
        db.tables.line_source_snapshots = missing === "line_source_snapshots" ? [] : [capture(other)];
        const spy = vi.spyOn(db, "from");
        await runJob(db);
        for (const row of [first, other]) {
          expect(spy.mock.calls.filter(([table]) => table === row.source_table)).toHaveLength(1);
          const card = db.tables.news_feed_items!.find(c => c.source_review_item_id === row.id)!;
          expect(card.card_status).toBe(row.source_table === missing ? "draft" : "published");
          expect(Boolean(card.metadata.skaterAvailabilityV1)).toBe(row.source_table !== missing);
        }
      }
    } finally { vi.useRealTimers(); }
  });
  it("does not query captures for goalies, mixed subjects, unknown positions, raw events or pre-start originals", async () => {
    vi.useFakeTimers().setSystemTime(new Date(now));
    try {
      const unknown = update("Sam Birch is questionable tonight.");
      unknown.metadata.intakeRosterEvidence.players = [{ ...directory[0]!, position: "" }];
      for (const row of [
        update("Max Brook is a game-time decision with an injury.", [5]),
        update("Sam Birch and Max Brook are questionable.", [0, 5]), unknown,
        { ...update("Sam Birch is questionable."), source_table: "line_source_ifttt_events" },
        update("Sam Birch is questionable.", [0], "2027-01-01T04:59:59.999Z"),
      ]) {
        const db = reviews([row]);
        const spy = vi.spyOn(db, "from");
        await runJob(db);
        expect(spy.mock.calls.filter(([name]) => ["lines_ccc", "line_source_snapshots"].includes(name))).toEqual([]);
        expect(db.tables.news_feed_items!.some(c => c.metadata.skaterAvailabilityV1)).toBe(false);
      }
    } finally { vi.useRealTimers(); }
  });
  it.each([report(pp), update("Sam Birch is questionable tonight.")])(
    "holds a repeated $parser_classification original across review IDs and preserves a prior publication", async row => {
      vi.useFakeTimers().setSystemTime(new Date(now));
      try {
        const other = { ...row, id: "other", source_table: "line_source_snapshots", source_row_key: "fixture:" + row.source_row_key };
        for (const selected of [[row, other], [other, row]]) {
          const db = reviews(selected);
          db.tables.lines_ccc = [capture(row)];
          db.tables.line_source_snapshots = [capture(other)];
          const spy = vi.spyOn(db, "from");
          await runJob(db);
          expect(db.tables.news_feed_items!.some(item => item.card_status === "published")).toBe(false);
          expect(spy.mock.calls.filter(([table]) => ["players", "lines_ccc", "line_source_snapshots"].includes(table))).toEqual([]);
        }

        const db = reviews([row]);
        expect((await runJob(db)).publishedCount).toBe(1);
        const before = structuredClone(db.tables);
        vi.advanceTimersByTime(60_000);
        expect(await runJob(db)).toMatchObject({ insertedCount: 0, updatedCount: 0, assignmentsSynced: 0 });
        expect(db.tables).toEqual(before);

        db.tables.tweet_pattern_review_items = [other];
        db.tables.line_source_snapshots = [capture(other)];
        const prior = structuredClone(db.tables);
        expect(await runJob(db)).toMatchObject({ duplicateOriginalCount: 1, publishedCount: 0, assignmentsSynced: 0 });
        expect(db.tables).toEqual(prior);
      } finally { vi.useRealTimers(); }
    },
  );
  it("keeps provisional skater updates out of ordinary builds and prior drafts out of the author lookup", async () => {
    vi.useFakeTimers().setSystemTime(new Date(now));
    try {
      const row = update("Sam Birch is questionable tonight.");
      expect(buildTweetNewsAutomationCandidate({ row, players: directory, nowIso: now })?.cardStatus).not.toBe("published");
      const db = reviews([row]);
      db.tables.news_feed_items!.push({ id: "earlier", source_review_item_id: row.id, card_status: "draft",
        metadata: { automation: { source: "tweet_news_phrase_dictionary" } } });
      const spy = vi.spyOn(db, "from");
      await runJob(db);
      expect(spy.mock.calls.filter(([name]) => ["lines_ccc", "line_source_snapshots"].includes(name))).toEqual([]);
      expect(db.tables.news_feed_items![0]!.card_status).toBe("draft");
    } finally { vi.useRealTimers(); }
  });
  it.each([
    ["is a game-time decision", "decision"], ["is questionable", "questionable"],
    ["is an option tonight", "option"], ["is back at practice", "practice"],
  ])("publishes %s as an unlinked report with the original time", (phrase, cue) => {
    const row = update(birch + " " + phrase + ".");
    const card = candidate(row);
    expect(card).toMatchObject({ category: "NEWS UPDATE", subcategory: null, playerAssignments: [], reviewAssignments: [], cardStatus: "published" });
    expect(card?.metadata.skaterAvailabilityV1).toEqual([expect.objectContaining({
      playerId: 1, name: birch, position: "C", teamId: 52, club: "WPG", cue, author: "fixturebeat",
      publishedAt: start, url: row.source_url, id: row.tweet_id, gameId: 2026020999, endRule: "game",
    })]);
    expect(card?.metadata).not.toHaveProperty("interpretation");
  });
  it("retains the existing day-to-day card, label and player", () => {
    const card = candidate(update(birch + " is day-to-day."));
    expect(card).toMatchObject({ category: "INJURY", subcategory: "DAY TO DAY", cardStatus: "published" });
    expect(card?.playerAssignments.map(p => p.playerId)).toEqual([1]);
    expect(card?.reviewAssignments.map(r => r.subcategory)).toEqual(["DAY TO DAY"]);
    expect(card?.metadata.skaterAvailabilityV1).toMatchObject([{ cue: "day_to_day" }]);
  });
  it("only links and labels the confirmed skater in a mixed report", () => {
    const r = update("Sam Birch remains out. Ben Reed and Amy Crane are questionable.", [0, 1, 2]);
    const card = candidate(r);
    expect(card?.playerAssignments.map(p => p.playerId)).toEqual([1]);
    expect(card?.reviewAssignments.map(a => [a.subcategory, a.playerIds])).toEqual([["OUT", [1]]]);
    expect(notes(r)).toMatchObject([{ playerId: 1, cue: "out" }, { playerId: 2, cue: "questionable" }, { playerId: 3, cue: "questionable" }]);
  });
  it("holds goalie, ambiguous, speculative, contradictory, stale and unverified text", () => {
    for (const r of [
      update("Max Brook is questionable.", [5]), update("Sam Birch and Max Brook are questionable.", [0, 5]),
      update("Sam Birch is questionable. Max Brook starts."), update("Sam Birch might be an option tonight."),
      update("Sam Birch is still out there."), update("Sam Birch is not questionable."),
      update("Sam Birch is questionable. Sam Birch is back at practice."),
      update("Sam Birch is questionable.", [0], "2027-01-01T04:59:59.999Z"),
      { ...update("Sam Birch is questionable."), source_handle: "other" },
    ]) {
      expect(notes(r)).toBeUndefined();
      expect(candidate(r)?.category).not.toBe("NEWS UPDATE");
    }
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "false");
    expect(candidate(update("Sam Birch is questionable."))).toBeNull();
  });
  it("stores a verified game unit as Back evidence with no change to its card", () => {
    const row = report(pp);
    expect(candidate(row)?.category).toBe("LINE COMBINATION");
    expect(notes(row)).toMatchObject(five.map(p => ({ playerId: p.id, cue: "power_play" })));
    const practice = report("Practice lines:\nSam Birch - Ben Reed - Amy Crane", five.slice(0, 3), "practice_lines");
    expect(notes(practice)).toBeUndefined();
  });
  it("uses the original before the relay clock and keeps unbound news historical", () => {
    const r = update("Sam Birch is an option tonight.");
    const unbound = { ...r, source_row_key: r.source_row_key.replace(":2026020999:", ":no-game:"), metadata: { ...r.metadata, retainedGameId: null } };
    expect(notes(unbound)).toMatchObject([{ endRule: "historical", gameId: null, publishedAt: start }]);
    const old = update("Sam Birch is questionable.", [0], "2027-01-01T04:59:59.999Z");
    const quoted = { ...r, source_url: old.source_url, quoted_text: old.enriched_text, quoted_tweet_url: old.source_url,
      raw_text: "", enriched_text: "", source_row_key: r.source_row_key.replace("no-quoted-tweet", old.tweet_id),
      metadata: { ...old.metadata, primaryTextSource: "quoted_oembed", quotedTweetId: old.tweet_id,
        quotedAuthorHandle: "fixturebeat", intakeRosterEvidence: { ...old.metadata.intakeRosterEvidence, source: "quoted" } } };
    expect(notes(quoted)).toBeUndefined();
  });
  it("persists no tentative highlights, links, event, review or model call", async () => {
    vi.useFakeTimers().setSystemTime(new Date(now));
    try {
      const row = update("Sam Birch is back at practice.", [0], later);
      const db = reviews([row]);
      const summary = await runJob(db);
      expect(summary.inference.attempted).toBe(0);
      expect(db.tables.tweet_pattern_review_items).toEqual([row]);
      expect(db.tables.news_feed_items).toMatchObject([{ card_status: "published", category: "NEWS UPDATE",
        metadata: { skaterAvailabilityV1: [{ cue: "practice" }] } }]);
      expect(db.tables.news_feed_item_players).toEqual([]);
      expect(db.tables).not.toHaveProperty("forge_roster_events");
    } finally { vi.useRealTimers(); }
  });
});

function published(row: TweetNewsAutomationReviewRow, key: string, at = now) {
  return { id: key, published_at: at, updated_at: at, notes: readSkaterNotes(notes(row)) };
}
describe("published history at the read cutoff", () => {
  it("uses distinct originals and proves the preceding state before promoting practice", () => {
    const practice = update("Sam Birch is back at practice.", [0], later);
    const out = update("Sam Birch remains out.");
    const back = update("Sam Birch returns to the lineup.");
    const previous = published(out, "301");
    const cue = published(practice, "1");
    expect(cue.notes[0]?.cue).toBe("practice");
    expect(previous.notes[0]?.cue).toBe("out");
    expect(published(back, "301").notes[0]?.cue).toBe("return");
    const state = (others: HistoryCard[], count: number | null = 1 + others.length, cap = 150) =>
      latestReports([cue, ...others], now, count, cap).find(n => n.id === practice.tweet_id)?.status;
    expect(state([previous])).toBe("Questionable");
    expect(state([previous, { ...previous, id: "duplicate" }])).toBe("Questionable");
    expect(state([published(back, "301")])).toBeUndefined();
    expect(state([])).toBeUndefined();
    expect(state([previous], 3)).toBeUndefined();
    expect(state([previous], null)).toBeUndefined();
    expect(state([previous], 2, 2)).toBeUndefined();
    expect(state([{ ...previous, updated_at: "2027-01-01T19:00:00.001Z" }])).toBeUndefined();
    expect(state([{ ...previous, published_at: null }])).toBeUndefined();
    expect(state([{ ...previous, notes: previous.notes.map(n => ({ ...n, gameId: 8 })) }])).toBeUndefined();
    const newerBack = published(update("Sam Birch returns to the lineup.", [0], "2027-01-01T08:00:00.000Z"), "302", "2027-01-01T09:00:00.000Z");
    expect(state([newerBack, previous])).toBeUndefined();
    expect(state([previous, published(back, "conflict")])).toBeUndefined();
  });
  it("rejects an entire malformed, goalie, revoked, conflicting or relabelled note", () => {
    const list = readSkaterNotes(notes(update("Sam Birch is questionable.")));
    expect(list).toHaveLength(1);
    for (const change of [{ position: "G" }, { gameId: -1 }, { club: "NYI" }, { cue: "out" }, { disputed: true },
      { revoked: true }, { author: "other" }, { publishedAt: later }, { url: "https://example.invalid" }]) {
      expect(readSkaterNotes([{ ...list[0], ...change }])).toEqual([]);
    }
  });
});

it("the actual job sees the same 300 reviews while News alone sees an earlier published Out, Back or incomplete history", async () => {
  vi.useFakeTimers().setSystemTime(new Date(now));
  try {
    const practice = { ...update("Sam Birch is back at practice.", [0], later), id: "1" };
    const batch = [practice, ...Array.from({ length: 299 }, (_, i) => ({
      ...update("Sam Birch.", [0], new Date(Date.parse(later) - i - 1).toISOString()), id: String(2 + i),
      source_created_at: new Date(Date.parse(now) - i - 1).toISOString(),
    }))];
    const old = { ...update("Sam Birch remains out."), id: "301", source_created_at: "2027-01-01T06:00:00.000Z" };
    const db = reviews([...batch, old]);
    await runJob(db);
    expect(db.tables.news_feed_items!.some(item => item.source_review_item_id === "301")).toBe(false);
    const stored = db.tables.news_feed_items!.find(item => item.source_review_item_id === "1")!;
    expect(stored.metadata.skaterAvailabilityV1[0].cue).toBe("practice");
    const prior = { ...stored, id: "prior", source_review_item_id: "301", source_url: old.source_url,
      tweet_url: old.source_url, source_tweet_id: old.tweet_id, category: "INJURY", subcategory: "OUT",
      blurb: old.raw_text, metadata: { skaterAvailabilityV1: notes(old) } };
    db.tables.news_feed_items!.push(prior);
    const read = async (count: number | null) => {
      const supabase = { from(table: string) {
        const q = db.from(table);
        if (table === "news_feed_items") {
          const then = q.then;
          q.then = (ok: (r: object) => void, fail: unknown) => then((r: object) => ok({ ...r, count }), fail);
        }
        return q;
      } };
      const cards = await fetchNewsFeedItems({ supabase, status: "published", limit: 150 });
      return cards.find(card => card.source_review_item_id === "1");
    };
    expect((await read(2))?.skater_updates).toEqual([{ name: birch, questionable: true }]);
    expect((await read(null))?.skater_updates).toEqual([{ name: birch, questionable: false }]);
    expect((await read(151))?.skater_updates).toEqual([{ name: birch, questionable: false }]);
    prior.metadata.skaterAvailabilityV1 = notes(update("Sam Birch returns to the lineup."));
    expect((await read(2))?.skater_updates).toEqual([{ name: birch, questionable: false }]);
    expect(stored.metadata.skaterAvailabilityV1[0].cue).toBe("practice");
    expect((await read(2))?.metadata).not.toHaveProperty("skaterAvailabilityV1");
  } finally { vi.useRealTimers(); }
});

it("only positive out and return clauses can change the game state", () => {
  expect(notes(update("Sam Birch is ruled out."))).toMatchObject([{ cue: "out" }]);
  expect(notes(update("Sam Birch returns to the lineup."))).toMatchObject([{ cue: "return" }]);
  expect(notes(update("Sam Birch will not play tonight."))).toMatchObject([{ cue: "out" }]);
  expect(notes(update("Sam Birch is still out there."))).toBeUndefined();
  const row = update("Sam Birch is on IR.");
  expect(skaterNotes(row, readTweetNewsRosterEvidence(row)!, row.source_url, now, [])).toMatchObject([{ cue: "ir" }]);
  expect(notes(update("Sam Birch is questionable for tomorrow."))).toBeUndefined();
});
it("ties at the preceding original and at the latest original are not broken by the card order", () => {
  const earlier = published(update("Sam Birch remains out."), "1");
  const cue = published(update("Sam Birch is back at practice.", [0], later), "2");
  const tied = (card: HistoryCard) => ({ ...card, id: "3", notes: card.notes.map(n => ({ ...n, id: String(BigInt(n.id) + BigInt(1)) })) });
  expect(latestReports([earlier, tied(earlier), cue], now, 3, 150)).toEqual([]);
  expect(latestReports([earlier, cue, tied(cue)], now, 3, 150)).toEqual([]);
});
