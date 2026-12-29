import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (handler: unknown) => handler }));
vi.mock("pages/api/v1/db/tweet-pattern-review", () => ({ syncTweetPatternReviewItems: vi.fn() }));
// The route awaits the alias switch refresh; keep it on the OFF snapshot these cases were written for, with no request.
vi.mock("lib/sources/aliasReview/switches.server", async () => {
  const { ALIAS_SWITCHES_OFF } = await import("lib/sources/aliasReview/flags");
  return { loadAliasSwitches: async () => ALIAS_SWITCHES_OFF };
});

import handler, { persistAutomatedNewsItem } from "pages/api/v1/db/auto-news-feed-items";

import editor from "pages/api/v1/db/news-feed-items";

type Row = Record<string, any>;

/** A small in-memory news_feed_items / news_feed_item_players store that enforces the unique original_tweet_id. */
function fakeDb(items: Row[], players: Row[] = []) {
  const writes: string[] = [];
  const tables: Record<string, Row[]> = { news_feed_items: items, news_feed_item_players: players };
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let op: { kind: "select" | "update" | "insert" | "delete"; payload?: Row | Row[] } = { kind: "select" };
    const rows = () => tables[table]!.filter((row) => filters.every((filter) => filter(row)));
    const conflict = (row: Row, self?: Row) => table === "news_feed_items" && row.original_tweet_id != null
      && tables[table]!.some((other) => other !== self && other.original_tweet_id === row.original_tweet_id);
    const run = () => {
      if (op.kind === "update") {
        writes.push(`${table}.update`);
        for (const row of rows()) {
          if (conflict({ ...row, ...(op.payload as Row) }, row)) return { data: null, error: { code: "23505" } };
          Object.assign(row, op.payload);
        }
        return { data: null, error: null };
      }
      if (op.kind === "insert") {
        writes.push(`${table}.insert`);
        const inserted = (Array.isArray(op.payload) ? op.payload : [op.payload!]).map((row) => ({ id: `new-${tables[table]!.length}`, ...row }));
        if (inserted.some((row) => conflict(row))) return { data: null, error: { code: "23505" } };
        tables[table]!.push(...inserted);
        return { data: inserted, error: null };
      }
      if (op.kind === "delete") {
        writes.push(`${table}.delete`);
        tables[table] = tables[table]!.filter((row) => !filters.every((filter) => filter(row)));
        return { data: null, error: null };
      }
      return { data: rows(), error: null };
    };
    const builder: any = {
      select: () => builder,
      order: () => builder,
      limit: () => builder,
      neq: (column: string, value: unknown) => { filters.push(row => row[column] !== value); return builder; },
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
      update: (payload: Row) => { op = { kind: "update", payload }; return builder; },
      insert: (payload: Row | Row[]) => { op = { kind: "insert", payload }; return builder; },
      delete: () => { op = { kind: "delete" }; return builder; },
      maybeSingle: async () => { const result = run(); return { ...result, data: Array.isArray(result.data) ? result.data[0] ?? null : result.data }; },
      single: async () => { const result = run(); return { ...result, data: Array.isArray(result.data) ? result.data[0] ?? null : result.data }; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return builder;
  };
  return { db: { from }, writes, tables };
}

const ORIGINAL = "2119866822602494164";
const metadata = (generatedAt: string) => ({ automation: { source: "tweet_news_phrase_dictionary", generatedAt, confidence: 0.9 } });
const candidate = (overrides: Row = {}) => ({
  reviewItemId: "review-relay",
  sourceTweetId: "dfo-1",
  sourceUrl: `https://x.com/AGrossNewsday/status/${ORIGINAL}`,
  tweetUrl: `https://x.com/AGrossNewsday/status/${ORIGINAL}`,
  sourceLabel: "DFO",
  sourceAccount: "DFOFantasy",
  teamId: 12,
  teamAbbreviation: "NYI",
  headline: "Ilya Sorokin dictionary review",
  blurb: "Sorokin expected to start.",
  category: "OTHER",
  subcategory: "AMBIGUOUS",
  cardStatus: "draft",
  observedAt: "2026-11-09T19:00:00.000Z",
  publishedAt: null,
  metadata: metadata("2026-11-09T20:00:11.000Z"),
  playerAssignments: [{ playerId: 8478009, playerName: "Ilya Sorokin", teamId: 12 }],
  ...overrides,
}) as any;
const storedCard = (overrides: Row = {}): Row => ({
  id: "card-relay",
  source_review_item_id: "review-relay",
  original_tweet_id: null,
  source_tweet_id: "dfo-1",
  source_url: `https://x.com/AGrossNewsday/status/${ORIGINAL}`,
  tweet_url: `https://x.com/AGrossNewsday/status/${ORIGINAL}`,
  source_label: "DFO",
  source_account: "DFOFantasy",
  team_id: 12,
  team_abbreviation: "NYI",
  headline: "Ilya Sorokin dictionary review",
  blurb: "Sorokin expected to start.",
  category: "OTHER",
  subcategory: "AMBIGUOUS",
  card_status: "draft",
  observed_at: "2026-11-09T19:00:00+00:00",
  published_at: null,
  metadata: metadata("2026-11-09T19:00:11.000Z"),
  ...overrides,
});
const holderCard = (overrides: Row = {}): Row => storedCard({
  id: "card-original", source_review_item_id: "review-original", original_tweet_id: ORIGINAL, source_account: "@AGrossNewsday",
  card_status: "published", headline: "NYI line combination update", ...overrides,
});
const sorokin = { player_id: 8478009, player_name: "Ilya Sorokin", team_id: 12, role: "subject" };
const persist = (db: unknown, existing: Row | null, next = candidate()) =>
  persistAutomatedNewsItem({ supabase: db, existing: existing as any, candidate: next, validTeamIds: new Set([12]), nowIso: "2026-11-09T20:00:11.000Z" });

describe("persistAutomatedNewsItem", () => {
  beforeEach(() => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("builds a dated review batch without loading the current player directory", async () => {
    const text = "UPL will start tonight.";
    const { db, tables, writes } = fakeDb([]);
    tables.tweet_pattern_review_items = [{
      id: "review", review_status: "pending", review_text: "Later wrapper", quoted_text: text,
      parser_filter_status: "accepted", team_id: 7, team_abbreviation: "BUF", metadata: { intakeRosterEvidence: {
        source: "quoted", text, publishedAt: "2026-10-09T19:00:00Z", players: [{ id: 8480045,
          fullName: "Ukko-Pekka Luukkonen", lastName: "Luukkonen", team_id: 7, position: "G", aliases: ["UPL"] }], reviewSpans: [],
      } },
    }];
    tables.teams = [{ id: 7, abbreviation: "BUF", name: "Buffalo Sabres" }];
    const from = vi.spyOn(db, "from");
    const json = vi.fn();
    await handler({ method: "GET", query: { dryRun: "true" }, supabase: db } as any, { json } as any);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ sample: [expect.objectContaining({
      status: "published", players: ["Ukko-Pekka Luukkonen"], subcategory: "CONFIRMED STARTER",
    })] }));
    expect(from.mock.calls.map(([table]) => table).sort()).toEqual(["news_feed_items", "teams", "tweet_pattern_review_items"]);
    expect(writes).toEqual([]);
  });

  const verifiedSkater = (db: unknown, sourceUrl: string | null = `https://x.com/FixtureBeat/status/${ORIGINAL}`) =>
    persistAutomatedNewsItem({
      supabase: db, existing: null, validTeamIds: new Set([12]), nowIso: "2027-01-01T09:00:00Z",
      requireNewSkaterOriginal: true,
      candidate: candidate({
        sourceTweetId: ORIGINAL, sourceUrl, tweetUrl: sourceUrl, sourceAccount: "FixtureBeat",
        headline: "News update", blurb: "Case Birch is questionable.", category: "NEWS UPDATE", subcategory: null,
        cardStatus: "published", publishedAt: "2027-01-01T09:00:00Z",
        playerAssignments: [{ playerId: 9100001, playerName: "Case Birch", teamId: 12 }],
      }),
    });

  it.each([
    ["rule draft", "draft", metadata("2027-01-01T08:00:00Z")],
    ["model draft", "draft", { automation: { source: "tweet_news_model_inference" } }],
    ["manual draft", "draft", null],
    ["published card", "published", metadata("2027-01-01T08:00:00Z")],
    ["archived card", "archived", null],
  ])("a verified skater proposal leaves an existing %s and its players alone", async (_, status, storedMetadata) => {
    const holder = holderCard({ card_status: status, metadata: storedMetadata });
    const { db, tables, writes } = fakeDb([holder], [{ news_item_id: holder.id, player_id: 9100002 }]);
    const before = structuredClone(tables);
    await expect(verifiedSkater(db)).resolves.toEqual({ itemId: holder.id, action: "duplicate_original" });
    expect(writes).toEqual([]);
    expect(tables).toEqual(before);
  });

  it.each([
    { reason: "publishing off", flag: "false", link: `https://x.com/FixtureBeat/status/${ORIGINAL}` },
    { reason: "anonymous permalink", flag: "true", link: `https://twitter.com/i/web/status/${ORIGINAL}` },
    { reason: "missing link", flag: "true", link: null },
  ])("saves the skater proposal as a draft without a verified original ($reason)", async ({ flag, link }) => {
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", flag);
    const { db, tables } = fakeDb([]);
    await verifiedSkater(db, link);
    expect(tables.news_feed_items![0]).toMatchObject({ card_status: "draft", published_at: null });
    expect(tables.news_feed_items![0]!.original_tweet_id ?? null).toBeNull();
  });

  it("keeps the winner and its players when the skater insert loses a race", async () => {
    const { db, writes, tables } = fakeDb([]);
    const from = db.from;
    const winner = holderCard({ card_status: "draft" });
    db.from = (table) => {
      const builder = from(table);
      const insert = builder.insert;
      builder.insert = (value: Row) => {
        if (table === "news_feed_items") tables.news_feed_items!.push(winner);
        return insert(value);
      };
      return builder;
    };
    await expect(verifiedSkater(db)).resolves.toEqual({ itemId: winner.id, action: "duplicate_original" });
    expect(tables.news_feed_items).toEqual([winner]);
    expect(writes).toEqual(["news_feed_items.insert"]);
  });

  it("leaves a relay's own older card alone when another card holds its original (11-09 duplicate key)", async () => {
    const own = storedCard();
    const { db, writes } = fakeDb([own, holderCard()]);
    await expect(persist(db, { ...own, players: [sorokin] })).resolves.toEqual({ itemId: "card-original", action: "duplicate_original" });
    expect(writes).toEqual([]);
    expect(own.original_tweet_id).toBeNull();
  });

  it("treats a duplicate key on update (another run took the original first) as a duplicate, not a failure", async () => {
    const own = storedCard();
    const { db, tables } = fakeDb([own]);
    const holderAppears = db.from;
    let lookups = 0;
    // The first holder lookup sees nothing; the original is taken before the update lands.
    (db as any).from = (table: string) => {
      const builder = holderAppears(table);
      const maybeSingle = builder.maybeSingle;
      builder.maybeSingle = async () => {
        if (table === "news_feed_items" && lookups++ === 0) {
          const result = await maybeSingle();
          tables.news_feed_items!.push(holderCard());
          return result;
        }
        return maybeSingle();
      };
      return builder;
    };
    await expect(persist(db, { ...own, players: [sorokin] })).resolves.toEqual({ itemId: "card-original", action: "duplicate_original" });
  });

  it("writes nothing when the card and its players are unchanged apart from the run clock", async () => {
    const own = storedCard({ original_tweet_id: ORIGINAL });
    const { db, writes } = fakeDb([own], [{ news_item_id: own.id, ...sorokin }]);
    await expect(persist(db, { ...own, players: [sorokin] })).resolves.toEqual({ itemId: own.id, action: "unchanged" });
    expect(writes).toEqual([]);
  });

  it("updates a changed card without rewriting unchanged players", async () => {
    const own = storedCard({ original_tweet_id: ORIGINAL });
    const { db, writes } = fakeDb([own], [{ news_item_id: own.id, ...sorokin }]);
    await expect(persist(db, { ...own, players: [sorokin] }, candidate({ headline: "Sorokin starts" })))
      .resolves.toMatchObject({ action: "updated" });
    expect(writes).toEqual(["news_feed_items.update"]);
  });

  it("rewrites players only when they changed", async () => {
    const own = storedCard({ original_tweet_id: ORIGINAL });
    const { db, writes, tables } = fakeDb([own], [{ news_item_id: own.id, ...sorokin }]);
    const next = candidate({ playerAssignments: [{ playerId: 8478009, playerName: "Ilya Sorokin", teamId: 12 }, { playerId: 1, playerName: "Semyon Varlamov", teamId: 12 }] });
    await expect(persist(db, { ...own, players: [sorokin] }, next)).resolves.toMatchObject({ action: "updated" });
    expect(writes).toEqual(["news_feed_item_players.delete", "news_feed_item_players.insert"]);
    expect(tables.news_feed_item_players).toHaveLength(2);
  });

  it("does not hand a draft original card to a draft relay, but lets a relay publish it", async () => {
    const draftHolder = holderCard({ card_status: "draft" });
    const draft = fakeDb([draftHolder]);
    await expect(persist(draft.db, null)).resolves.toEqual({ itemId: "card-original", action: "duplicate_original" });
    expect(draft.writes).toEqual([]);

    const published = fakeDb([holderCard({ card_status: "draft" })]);
    await expect(persist(published.db, null, candidate({ cardStatus: "published", publishedAt: "2026-11-09T20:00:11.000Z" })))
      .resolves.toEqual({ itemId: "card-original", action: "updated" });
    expect(published.tables.news_feed_items![0]).toMatchObject({ source_review_item_id: "review-relay", card_status: "published" });
  });
});

describe("a card made by the model", () => {
  const model = (overrides: Row = {}) => candidate({
    category: "INJURY", subcategory: "OUT", headline: "Ilya Sorokin injury update", blurb: "Model text.",
    // What a later mistake in the builder could hand to the writer.
    cardStatus: "published", publishedAt: "2026-11-09T20:00:11.000Z",
    metadata: { automation: { source: "tweet_news_model_inference", model: "openai/gpt-5.4-mini", confidence: 0.99 } }, ...overrides });
  beforeEach(() => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["the model", undefined], ["an unknown source", { automation: { source: "something_new" } }], ["no source", {}],
  ])("is written as a draft when it comes from %s, even if the candidate says published", async (_label, metadata) => {
    const { db, tables } = fakeDb([]);
    await expect(persist(db, null, model(metadata ? { metadata } : {}))).resolves.toMatchObject({ action: "inserted" });
    expect(tables.news_feed_items![0]).toMatchObject({ card_status: "draft", published_at: null, category: "INJURY" });
  });

  it("keeps the model and its confidence on the draft", async () => {
    const { db, tables } = fakeDb([storedCard({ original_tweet_id: ORIGINAL })]);
    await persist(db, tables.news_feed_items![0]!, model());
    expect(tables.news_feed_items![0]).toMatchObject({ card_status: "draft", published_at: null,
      metadata: { automation: { source: "tweet_news_model_inference", model: "openai/gpt-5.4-mini", confidence: 0.99 } } });
  });

  it.each(["published", "archived"])("never changes a card that is already %s", async (card_status) => {
    const own = storedCard({ original_tweet_id: ORIGINAL, card_status, published_at: "2026-11-09T19:00:00+00:00" });
    const { db, writes } = fakeDb([own], [{ news_item_id: own.id, ...sorokin }]);
    await expect(persist(db, { ...own, players: [sorokin] }, model({ playerAssignments: [] }))).resolves.toEqual({ itemId: own.id, action: "unchanged" });
    expect(writes).toEqual([]);
  });

  it("never takes over another post's draft", async () => {
    const { db, writes } = fakeDb([holderCard({ card_status: "draft" })]);
    await expect(persist(db, null, model())).resolves.toEqual({ itemId: "card-original", action: "duplicate_original" });
    expect(writes).toEqual([]);
  });

  it("does not stand in the way of the plain rules publishing the same original", async () => {
    const { db, tables } = fakeDb([holderCard({ card_status: "draft", metadata: model().metadata })]);
    await expect(persist(db, null, candidate({ cardStatus: "published", publishedAt: "2026-11-09T20:00:11.000Z" }))).resolves.toMatchObject({ action: "updated" });
    expect(tables.news_feed_items![0]).toMatchObject({ card_status: "published", metadata: { automation: { source: "tweet_news_phrase_dictionary" } } });
  });
});

describe("editor News writes", () => {
  it.each([null, "existing-card"])("keeps an editor save outside automatic ownership for target %s", async (itemId) => {
    const store = fakeDb(itemId ? [{ id: itemId }] : []);
    const json = vi.fn();
    await editor({ method: "POST", query: {}, supabase: store.db, body: {
      action: "saveCard", itemId, sourceReviewItemId: "review", headline: "Editor headline", category: "SCRATCHES",
      metadata: { ordinaryNewsWriteProtocol: "automatic_linked_v1", goalieWriteProtocol: "automatic", editorialNote: true },
    } } as any, { json } as any);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(store.tables.news_feed_items).toHaveLength(1);
    expect(store.tables.news_feed_items![0]!.metadata).toEqual({ editorialNote: true });
  });
});
