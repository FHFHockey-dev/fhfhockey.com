import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isNewsRelayAccount, sanitizePublicNewsText } from "lib/newsFeed";
import { BEAT_REPORTER_REVIEWS } from "lib/lines/beatReporters";
import { buildTweetNewsAutomationCandidate, type TweetNewsAutomationReviewRow } from "lib/sources/tweetNewsAutomation";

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
