import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (handler: unknown) => handler }));
vi.mock("pages/api/v1/db/tweet-pattern-review", () => ({ syncTweetPatternReviewItems: vi.fn() }));

import handler, { orderNewsOriginalCorrections, persistAutomatedNewsItem } from "pages/api/v1/db/auto-news-feed-items";
import editor from "pages/api/v1/db/news-feed-items";

vi.mock("lib/sources/automaticNewsWriter", () => ({ writeStarterNews: vi.fn(), writeOrdinaryNews: vi.fn() }));
vi.mock("lib/sources/goalieEditorPersistence", async load => ({
  ...await load<typeof import("lib/sources/goalieEditorPersistence")>(),
  writeLinkedEditorNews: vi.fn(),
}));
import { writeStarterNews, writeOrdinaryNews } from "lib/sources/automaticNewsWriter";
import { writeLinkedEditorNews } from "lib/sources/goalieEditorPersistence";

type Row = Record<string, any>;

beforeEach(() => { vi.clearAllMocks(); });

/** A small in-memory news_feed_items / news_feed_item_players store that enforces the unique original_tweet_id. */
function fakeDb(items: Row[], players: Row[] = []) {
  const writes: string[] = [];
  const tables: Record<string, Row[]> = { news_feed_items: items, news_feed_item_players: players };
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let returning = false;
    const field = (row: Row, column: string) => column === "metadata->>answerKey" ? row.metadata?.answerKey ?? null : row[column];
    let op: { kind: "select" | "update" | "insert" | "delete"; payload?: Row | Row[] } = { kind: "select" };
    const rows = () => tables[table]!.filter((row) => filters.every((filter) => filter(row)));
    const conflict = (row: Row, self?: Row) => table === "news_feed_items" && row.original_tweet_id != null
      && tables[table]!.some((other) => other !== self && other.original_tweet_id === row.original_tweet_id);
    const run = () => {
      if (op.kind === "update") {
        writes.push(`${table}.update`);
        const matching = rows();
        for (const row of matching) {
          if (conflict({ ...row, ...(op.payload as Row) }, row)) return { data: null, error: { code: "23505" } };
          Object.assign(row, op.payload);
        }
        return { data: returning ? structuredClone(matching) : null, error: null };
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
      return { data: structuredClone(rows()), error: null };
    };
    const builder: any = {
      select: () => { returning = true; return builder; },
      order: () => builder,
      limit: () => builder,
      neq: (column: string, value: unknown) => { filters.push(row => row[column] !== value); return builder; },
      eq: (column: string, value: unknown) => {
        filters.push(row => value === "[]" && Array.isArray(field(row, column)) ? field(row, column).length === 0 : field(row, column) === value);
        return builder;
      },
      is: (column: string, value: unknown) => { filters.push(row => field(row, column) === value); return builder; },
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
  const rpc = vi.fn(() => { throw new Error("The legacy News RPC was called."); });
  return { db: { from, rpc }, writes, tables };
}

it("orders a correction of an existing card before the insertion of the original it wrongly holds", () => {
  const earlier = "2121293761414398150", later = "2121297579862618392";
  const card = (id: string) => candidate({ reviewItemId: id, sourceTweetId: id, sourceUrl: `https://x.com/PensInsideScoop/status/${id}` });
  const legacy = storedCard({ source_review_item_id: later, original_tweet_id: earlier });
  const entries = [earlier,later].map(id => ({ row: { id }, candidate: card(id) }));
  expect(orderNewsOriginalCorrections(entries, new Map([[later,legacy]])).map(entry => entry.row.id)).toEqual([later,earlier]);
  expect(orderNewsOriginalCorrections(entries, new Map())).toEqual(entries);
});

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
  reviewAssignments: [],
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
  metadata: { ...metadata("2026-11-09T19:00:11.000Z"), ordinaryNewsWriteProtocol: "automatic_linked_v1" },
  updated_at: "2026-11-09T19:00:11.000Z",
  ...overrides,
});
const holderCard = (overrides: Row = {}): Row => storedCard({
  id: "card-original", source_review_item_id: "review-original", original_tweet_id: ORIGINAL, source_account: "@AGrossNewsday",
  card_status: "published", headline: "NYI line combination update", ...overrides,
});
const machineReview = {
  id: "review-relay", updated_at: "2026-11-09T19:00:11.000Z", source_row_key: "native-receipt",
  review_status: "pending", metadata: { goalieNewsReviewCustody: "source_only" },
  reviewed_at: null, reviewed_category: null, reviewed_subcategory: null, notes: null,
  review_assignments: [], selected_highlights: [], source_created_at: "2026-11-09T19:00:00.000Z", team_id: 12,
  team_abbreviation: "NYI", review_text: "Sorokin expected to start.", raw_text: "Sorokin expected to start.",
  enriched_text: null, quoted_text: null,
} as const;
const persist = (db: unknown, existing: Row | null, next = candidate(), review: Row = machineReview, attachAssignments = false) =>
  persistAutomatedNewsItem({
    supabase: db, existing: existing as any, candidate: next, review: review as any, attachAssignments,
    validTeamIds: new Set([12]), nowIso: "2026-11-09T20:00:11.000Z",
  });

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
      source_handle: "BuffaloSabres", quoted_tweet_url: "https://x.com/BuffaloSabres/status/2119866822602494164",
      source_url: "https://x.com/BuffaloSabres/status/2119866822602494164",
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


  it.each([true,false])("sends confirmed-starter suggestions through the atomic writer when enabled %s", async (attach) => {
    const text = "Laurent Brossoit confirmed as the Anaheim Ducks starting goalie tonight in Edmonton, per @AlexisDownie_ on @DucksStream.";
    const player = { id: 8476316, fullName: "Laurent Brossoit", lastName: "Brossoit", team_id: 24, position: "G" };
    const source = "https://x.com/ZachCav/status/2118502417490907295";
    const row = { id: "review", review_status: "pending", review_text: text, enriched_text: text, raw_text: text,
      source_account: "ZachCav", source_handle: "ZachCav", source_url: source, tweet_url: source, tweet_id: "2118502417490907295",
      parser_filter_status: "accepted", team_id: 24, team_abbreviation: "ANA", updated_at: "2026-11-06T01:32:07.000Z",
      reviewed_at: null, reviewed_category: null, reviewed_subcategory: null, notes: null, review_assignments: [], selected_highlights: [],
      metadata: { intakeRosterEvidence: { source: "wrapper", text, publishedAt: "2026-11-06T00:35:10Z", players: [player], reviewSpans: [] } },
    };
    const store = fakeDb([]);
    store.tables.tweet_pattern_review_items = [row];
    store.tables.teams = [{ id: 24, abbreviation: "ANA", name: "Anaheim Ducks" }];
    vi.mocked(writeStarterNews).mockResolvedValueOnce({ itemId: "starter", action: "inserted", assignmentsSynced: attach ? 1 : 0 });
    const json = vi.fn();
    await handler({ method: "POST", query: { skipReviewSync: "true", skipAssignmentSync: attach ? "false" : "true" }, supabase: store.db } as any, { json } as any);
    expect(writeStarterNews).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      p_expected_review: expect.objectContaining({ automatic_review_assignments: attach ? [
        expect.objectContaining({ id: "auto-goalie-start-confirmed" }),
      ] : [] }),
    }));
    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      summary: expect.objectContaining({ assignmentsSynced: attach ? 1 : 0 }),
    }));
    expect(store.writes).toEqual([]);
  });

  it("leaves a relay's own older card alone when another card holds its original (11-09 duplicate key)", async () => {
    const own = storedCard();
    const { db, writes } = fakeDb([own, holderCard()]);
    await expect(persist(db, own)).resolves.toEqual({ itemId: "card-original", action: "duplicate_original" });
    expect(writes).toEqual([]);
    expect(own.original_tweet_id).toBeNull();
  });

  it("lets PostgreSQL recheck the exact holder and bridge projection without a separate write", async () => {
    const own = storedCard({ original_tweet_id: ORIGINAL });
    const { db, writes } = fakeDb([own]);
    vi.mocked(writeOrdinaryNews).mockResolvedValueOnce({ itemId: own.id, action: "unchanged" });
    await expect(persist(db, own)).resolves.toMatchObject({ itemId: own.id, action: "unchanged" });
    expect(writeOrdinaryNews).toHaveBeenCalledWith(expect.objectContaining({
      p_expected_review: machineReview,
      p_expected_existing: expect.objectContaining({ id: own.id, metadata: own.metadata, updated_at: own.updated_at, card_status: "draft" }),
      p_players: [{ player_id: 8478009, player_name: "Ilya Sorokin", team_id: 12 }],
      p_review_assignments: [],
    }));
    expect(writes).toEqual([]);
  });

  it("credits two independently reported originals separately on the automated path", async () => {
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const earlier = "2121293761414398150", later = "2121297579862618392";
    const url = (id: string) => `https://x.com/PensInsideScoop/status/${id}`;
    const { db, writes } = fakeDb([]);
    vi.mocked(writeOrdinaryNews).mockResolvedValue({ itemId: "written", action: "inserted" });
    for (const id of [earlier, later]) {
      await expect(persist(db, null, candidate({ reviewItemId: id, sourceTweetId: id, sourceUrl: url(id), tweetUrl: url(id) })))
        .resolves.toMatchObject({ action: "inserted" });
    }
    const cards = vi.mocked(writeOrdinaryNews).mock.calls.map(([args]) => (args as { p_card: Row; p_expected_existing: unknown }));
    expect(cards.map(call => call.p_card.original_tweet_id)).toEqual([earlier, later]);
    expect(cards.map(call => call.p_card.source_url)).toEqual([url(earlier), url(later)]);
    expect(cards.map(call => call.p_expected_existing)).toEqual([null, null]);
    expect(writes).toEqual([]);
  });

  it("leaves a protected card that holds the wrong original unchanged and returns it for review", async () => {
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    const earlier = "2121293761414398150", later = "2121297579862618392";
    const url = (id: string) => `https://x.com/PensInsideScoop/status/${id}`;
    // No automatic-writer marker: the card may carry an editor's decision, so automation must not rewrite it.
    const legacy = storedCard({ source_review_item_id: later, original_tweet_id: earlier, metadata: {} });
    const { db, writes } = fakeDb([legacy]);
    await expect(persist(db, legacy, candidate({ reviewItemId: later, sourceTweetId: later, sourceUrl: url(later), tweetUrl: url(later) })))
      .resolves.toMatchObject({ itemId: legacy.id, action: "protected_existing" });
    expect(writeOrdinaryNews).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("leaves a holder that appeared during the write to the transaction, with no suggestion write", async () => {
    const own = storedCard();
    const { db, writes } = fakeDb([own]);
    vi.mocked(writeOrdinaryNews).mockResolvedValueOnce({ itemId: "card-original", action: "duplicate_original" });
    await expect(persist(db, own)).resolves.toMatchObject({ action: "duplicate_original" });
    expect(writeOrdinaryNews).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ p_expected_existing: expect.objectContaining({id: own.id}) }));
    expect(writes).toEqual([]);
  });

  it("only asks PostgreSQL to take over a proven machine draft when the new candidate is public", async () => {
    const machineHolder = holderCard({ card_status: "draft" });
    const draft = fakeDb([machineHolder]);
    await expect(persist(draft.db, null)).resolves.toMatchObject({ itemId: "card-original", action: "duplicate_original" });
    expect(draft.db.rpc).not.toHaveBeenCalled();
    const published = fakeDb([machineHolder]);
    vi.mocked(writeOrdinaryNews).mockResolvedValueOnce({ itemId: machineHolder.id, action: "updated" });
    const next = candidate({ cardStatus: "published", publishedAt: "2026-11-09T20:00:11.000Z" });
    await expect(persist(published.db, null, next)).resolves.toMatchObject({ itemId: machineHolder.id, action: "updated" });
    expect(writeOrdinaryNews).toHaveBeenCalledWith(expect.objectContaining({
      p_expected_existing: expect.objectContaining({ id: machineHolder.id, source_review_item_id: "review-original" }),
      p_card: expect.objectContaining({ source_review_item_id: "review-relay", card_status: "published" }),
    }));
    expect(published.writes).toEqual([]);

    const legacy = fakeDb([holderCard({ card_status: "draft", metadata: metadata("2026-11-09T19:00:11.000Z") })]);
    await expect(persist(legacy.db, null, next)).resolves.toMatchObject({ itemId: "card-original", action: "duplicate_original" });
    expect(legacy.db.rpc).not.toHaveBeenCalled();
  });

  it("holds existing human-looking or unknown cards and unmarked pending reviews", async () => {
    const manual = storedCard({ metadata: { manual: true } });
    const { db, writes } = fakeDb([manual]);
    await expect(persist(db, manual)).resolves.toMatchObject({ action: "protected_existing" });
    await expect(persist(db, null, candidate(), { ...machineReview, metadata: {} })).resolves.toMatchObject({ action: "protected_review" });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("sends requested assignment suggestions inside the same transaction and holds if the routine is missing", async () => {
    const { db, writes } = fakeDb([]);
    const suggestions = [{ id: "auto-test", ruleId: "test", highlightPhrases: ["expected to start"] }];
    vi.mocked(writeOrdinaryNews).mockResolvedValueOnce({ itemId: null, action: "protected_review" });
    await expect(persist(db, null, candidate({ reviewAssignments: suggestions }), machineReview, true)).resolves.toMatchObject({ action: "protected_review" });
    expect(writeOrdinaryNews).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ p_review_assignments: suggestions }));
    expect(writes).toEqual([]);
  });
});


describe("linked manual News save custody", () => {
  it.each([null, "machine-card"])("uses the authoritative linked route for target %s and strips caller ownership", async (itemId) => {
    const store = fakeDb([]);
    vi.mocked(writeLinkedEditorNews).mockResolvedValueOnce({ action: "saved", itemId: itemId ?? "card-new" });
    const body = { action: "saveCard", itemId, sourceReviewItemId: "review-relay", headline: "Editorial headline", category: "SCRATCHES",
      cardStatus: "published", metadata: { ordinaryNewsWriteProtocol: "automatic_linked_v1", editorialNote: true }, playerAssignments: [] };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    await editor({ method: "POST", query: {}, body, supabase: store.db } as any, res as any);
    expect(writeLinkedEditorNews).toHaveBeenCalledExactlyOnceWith(itemId ? "manual_linked_existing" : "manual_linked",
      expect.objectContaining({ ...(itemId ? { target_item_id: itemId } : {}), metadata: { editorialNote: true } }), []);
    expect(store.writes).toEqual([]);
  });

  it("holds a linked save if the authority routine is unavailable", async () => {
    const store = fakeDb([]);
    vi.mocked(writeLinkedEditorNews).mockRejectedValueOnce(Object.assign(new Error("Undefined routine"), { code: "42883" }));
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    await editor({ method: "POST", query: {}, supabase: store.db, body: {
      action: "saveCard", sourceReviewItemId: "review-relay", headline: "Editor", category: "SCRATCHES",
    } } as any, res as any);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(store.writes).toEqual([]);
  });
});
