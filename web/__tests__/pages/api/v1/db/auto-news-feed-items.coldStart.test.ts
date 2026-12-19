import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A file of its own: Vitest gives each test file a fresh module graph, so the alias switch snapshot in
// lib/sources/aliasReview/flags starts empty (OFF), exactly as on a freshly promoted or cold-started instance.
const seen = vi.hoisted(() => ({ grouped: [] as boolean[] }));

vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));
vi.mock("lib/cron/withCronJobAudit", () => ({ withCronJobAudit: (handler: unknown) => handler }));
vi.mock("pages/api/v1/db/tweet-pattern-review", () => ({ syncTweetPatternReviewItems: vi.fn() }));
vi.mock("lib/sources/aliasReview/flags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lib/sources/aliasReview/flags")>();
  return {
    ...actual,
    // Record what candidate building reads (tweetPlayerEvents asks this getter for the grouped switch).
    groupedAliasReviewEnabled: () => {
      const grouped = actual.groupedAliasReviewEnabled();
      seen.grouped.push(grouped);
      return grouped;
    },
  };
});

import { registerAliasSwitchLoader } from "lib/sources/aliasReview/flags";
import handler from "pages/api/v1/db/auto-news-feed-items";

type Row = Record<string, unknown>;

/** Read-only table store: every query resolves to the table's rows; the handler runs as a dry run, so nothing writes. */
function readOnlyDb(tables: Record<string, Row[]>) {
  return {
    from: (table: string) => {
      const builder: any = {};
      for (const method of ["select", "order", "limit", "neq", "eq", "in", "gte"]) builder[method] = () => builder;
      builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(resolve);
      return builder;
    },
  };
}

describe("auto-news-feed-items on a cold instance", () => {
  beforeEach(() => {
    seen.grouped.length = 0;
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("does not build candidates until the alias switch refresh has resolved", async () => {
    // The server loader (instrumentation.ts registers it at boot) answers after a database round trip.
    registerAliasSwitchLoader(() => new Promise((resolve) =>
      setTimeout(() => resolve({ grouped: true, writes: false, readerOrigin: null }), 25)));

    const text = "UPL will start tonight.";
    const db = readOnlyDb({
      tweet_pattern_review_items: [{
        id: "review", review_status: "pending", review_text: "Later wrapper", quoted_text: text,
        parser_filter_status: "accepted", team_id: 7, team_abbreviation: "BUF", metadata: { intakeRosterEvidence: {
          source: "quoted", text, publishedAt: "2026-10-09T19:00:00Z", players: [{ id: 8480045,
            fullName: "Ukko-Pekka Luukkonen", lastName: "Luukkonen", team_id: 7, position: "G", aliases: ["UPL"] }], reviewSpans: [],
        } },
      }],
      teams: [{ id: 7, abbreviation: "BUF", name: "Buffalo Sabres" }],
    });
    const json = vi.fn();
    await handler({ method: "GET", query: { dryRun: "true" }, supabase: db } as any, { json } as any);

    expect(json).toHaveBeenCalledWith(expect.objectContaining({ sample: [expect.objectContaining({ status: "published" })] }));
    expect(seen.grouped.length).toBeGreaterThan(0);
    // Every read during candidate building sees the loaded switch, never the cold OFF default.
    expect(seen.grouped).not.toContain(false);
  });
});
