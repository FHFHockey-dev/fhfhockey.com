// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real cron handler with the AI setting ON. The model library is a stand-in that answers with full confidence.
const ai = vi.hoisted(() => ({ calls: 0, answer: null as unknown }));
vi.mock("ai", () => ({ generateText: async () => { ai.calls += 1; return { output: ai.answer }; }, Output: { object: (value: unknown) => value } }));
vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (handler: unknown) => handler }));
vi.mock("pages/api/v1/db/tweet-pattern-review", () => ({ syncTweetPatternReviewItems: vi.fn() }));
vi.mock("lib/sources/aliasReview/switches.server", async () => {
  const { ALIAS_SWITCHES_OFF } = await import("lib/sources/aliasReview/flags");
  return { loadAliasSwitches: async () => ALIAS_SWITCHES_OFF };
});
import handler from "pages/api/v1/db/auto-news-feed-items";
import editor from "pages/api/v1/db/news-feed-items";

type Row = Record<string, any>;
const url = "https://x.com/GameDayNewsNHL/status/2116970614762172772";
const reviewRow = (text: string, overrides: Row = {}): Row => ({ id: "review", review_status: "pending", review_text: text, raw_text: text, enriched_text: text, quoted_text: null,
  source_account: "GameDayNewsNHL", source_handle: "GameDayNewsNHL", tweet_id: "2116970614762172772", tweet_url: url, source_url: url, source_created_at: "2026-12-20T18:00:00Z",
  parser_filter_status: "accepted", team_id: 7, team_abbreviation: "BUF", review_assignments: [], selected_highlights: [], metadata: {}, ...overrides });

function store(tables: Record<string, Row[]>) {
  let ids = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []); const filters: Array<[string, unknown]> = []; let op: { kind: string; value?: any } | null = null;
    const run = () => {
      const match = () => rows.filter((row) => filters.every(([key, value]) => row[key] === value));
      if (op?.kind === "insert") { const added = [op.value].flat().map((value) => ({ id: `${table}-${++ids}`, ...value })); rows.push(...added); return { data: added, error: null }; }
      if (op?.kind === "update") { const hit = match(); hit.forEach((row) => Object.assign(row, op!.value)); return { data: hit, error: null }; }
      if (op?.kind === "delete") { const hit = new Set(match()); tables[table] = rows.filter((row) => !hit.has(row)); return { data: [], error: null }; }
      return { data: match(), error: null };
    };
    const builder: any = {
      eq: (key: string, value: unknown) => { filters.push([key, value]); return builder; },
      insert: (value: Row) => { op = { kind: "insert", value }; return builder; }, update: (value: Row) => { op = { kind: "update", value }; return builder; }, delete: () => { op = { kind: "delete" }; return builder; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    builder.maybeSingle = builder.single = async () => { const result = run(); return { ...result, data: result.data[0] ?? null }; };
    for (const name of ["select", "order", "limit", "neq", "in", "gte", "is", "not", "range", "or", "lte"]) builder[name] = () => builder;
    return builder;
  };
  return { from };
}
const cron = async (tables: Record<string, Row[]>, query: Row = {}) => {
  const json = vi.fn(); const res: any = { status: () => res, setHeader: () => res, json };
  await handler({ method: "GET", headers: {}, query: { limit: "300", daysBack: "14", perSourceLimit: "500", ...query }, supabase: store(tables) } as any, res);
  return json.mock.calls.at(-1)![0];
};
const UNPLACED = "Sam Example spoke about his ankle today and feels better about where things stand.";
const world = (row: Row, cards: Row[] = []): Record<string, Row[]> => ({ tweet_pattern_review_items: [row], news_feed_items: cards, news_feed_item_players: [], tweet_news_inference_state: [],
  teams: [{ id: 7, abbreviation: "BUF", name: "Buffalo Sabres" }], players: [{ id: 1, fullName: "Sam Example", lastName: "Example", position: "C", team_id: 7 }] });

describe("news cron with the AI setting on", () => {
  beforeEach(() => {
    ai.calls = 0;
    ai.answer = { decision: "publish", category: "LINE CHANGE", subcategory: "PROJECTED ROLE", verificationState: "official", teamAbbreviation: "BUF",
      subjects: [{ playerId: 1, playerName: "Sam Example" }], summary: "Sam Example says his ankle feels better.", confidence: 1,
      evidence: [{ sourceId: "wrapper", excerpt: "Sam Example spoke about his ankle today" }], rationaleCode: "explicit_event" };
    vi.stubEnv("TWEET_NEWS_INFERENCE_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true"); vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("saves a fully confident answer as a draft, with what the reviewer needs", async () => {
    const tables = world(reviewRow(UNPLACED));
    const body = await cron(tables);
    expect(ai.calls).toBe(1);
    expect(tables.news_feed_items).toHaveLength(1);
    expect(tables.news_feed_items![0]).toMatchObject({ card_status: "draft", published_at: null, category: "LINE CHANGE", source_tweet_id: "2116970614762172772",
      metadata: { automation: { source: "tweet_news_model_inference", model: "openai/gpt-5.4-mini", confidence: 1, autoPublish: false, passedChecks: true,
        evidence: [{ sourceId: "wrapper", excerpt: "Sam Example spoke about his ankle today" }] } } });
    expect(body.summary).toMatchObject({ publishedCount: 0, draftCount: 1, inference: { attempted: 1, published: 0, review: 1, errors: 0 } });
    expect(tables.tweet_news_inference_state![0]).toMatchObject({ status: "review" });
  });

  it("does not copy the model's labels onto the review row, where they would read as a reviewer's", async () => {
    const tables = world(reviewRow(UNPLACED));
    await cron(tables);
    expect(tables.tweet_pattern_review_items![0]!.review_assignments).toEqual([]);
  });

  it("stays an AI draft on every later run, including a reprocess", async () => {
    const tables = world(reviewRow(UNPLACED));
    await cron(tables); await cron(tables);
    expect(ai.calls).toBe(1);
    expect(tables.news_feed_items![0]).toMatchObject({ card_status: "draft", metadata: { automation: { source: "tweet_news_model_inference" } } });
    await cron(tables, { reprocess: "true" });
    expect(tables.news_feed_items![0]).toMatchObject({ card_status: "draft", published_at: null });
  });

  it("lets a person publish the draft, and later runs leave it alone", async () => {
    const tables = world(reviewRow(UNPLACED));
    await cron(tables);
    const card = tables.news_feed_items![0]!; const json = vi.fn(); const res: any = { status: () => res, setHeader: () => res, json };
    await editor({ method: "POST", query: {}, supabase: store(tables), body: { itemId: card.id, sourceReviewItemId: "review", headline: "Checked by a person", blurb: "Text", category: "LINE CHANGE", cardStatus: "published" } } as any, res);
    expect(card).toMatchObject({ card_status: "published", headline: "Checked by a person" });
    await cron(tables); await cron(tables, { reprocess: "true" });
    expect(card).toMatchObject({ card_status: "published" });
    expect(card.metadata.automation?.source).not.toBe("tweet_news_model_inference");
  });

  it("publishes a post the plain rules place, without asking the model", async () => {
    const text = "UPL will start tonight.";
    const goalie = { id: 8480045, fullName: "Ukko-Pekka Luukkonen", lastName: "Luukkonen", team_id: 7, position: "G", aliases: ["UPL"] };
    const row = reviewRow("Later wrapper", { quoted_text: text, metadata: { intakeRosterEvidence: { source: "quoted", text, publishedAt: "2026-12-20T18:00:00Z", players: [goalie], reviewSpans: [] } } });
    const fresh = world(row); await cron(fresh);
    expect(ai.calls).toBe(0);
    expect(fresh.news_feed_items![0]).toMatchObject({ card_status: "published", published_at: expect.any(String), subcategory: "CONFIRMED STARTER" });

    // The rules place it later, after the model had drafted it: the rules still publish.
    const drafted = world(row, [{ id: "ai-draft", source_review_item_id: "review", original_tweet_id: null, card_status: "draft", published_at: null, headline: "AI", metadata: { automation: { source: "tweet_news_model_inference" } } }]);
    await cron(drafted);
    expect(drafted.news_feed_items![0]).toMatchObject({ id: "ai-draft", card_status: "published", subcategory: "CONFIRMED STARTER", metadata: { automation: { source: "tweet_news_phrase_dictionary" } } });
  });
});
