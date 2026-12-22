import { beforeEach, describe, expect, it, vi } from "vitest";
import { syncTweetPatternReviewItems } from "pages/api/v1/db/tweet-pattern-review";

vi.mock("utils/adminOnlyMiddleware", () => ({ default: (handler: unknown) => handler }));

type Row = Record<string, any>;
let tables: Record<string, Row[]>;
let lookupError: { message: string } | null;
let lookups: string[][];

/** Newest-first reads with a limit, and the review upsert of sync_tweet_review_sources_v1: source columns only, review columns kept. */
const db = {
  rpc: async (name: string, { p_rows }: { p_rows: Row[] }) => {
    expect(name).toBe("sync_tweet_review_sources_v1");
    for (const row of p_rows) {
      const { review_status, review_assignments, notes, reviewed_at, reviewed_category, reviewed_subcategory, selected_highlights, source_priority, ...source } = row;
      const stored = tables.tweet_pattern_review_items!.find((item) => item.dedupe_key === row.dedupe_key);
      if (stored) Object.assign(stored, source);
      else tables.tweet_pattern_review_items!.push({ review_status: "pending", review_assignments: [], notes: null, ...source });
    }
    return { error: null };
  },
  from(table: string) {
    let rows = [...tables[table]!];
    let error: { message: string } | null = null;
    const query: any = {
      select: () => query,
      order: (column: string) => { rows.sort((a, b) => Date.parse(b[column]) - Date.parse(a[column])); return query; },
      limit: (count: number) => { rows = rows.slice(0, count); return query; },
      in: (column: string, values: string[]) => { lookups.push(values); error = lookupError; rows = rows.filter((row) => values.includes(row[column])); return query; },
      not: (column: string, operator: string, list: string) => {
        expect(operator).toBe("in");
        const excluded = list.slice(1, -1).split(",");
        rows = rows.filter((row) => !excluded.includes(row[column]));
        return query;
      },
      then: (resolve: any, reject: any) => Promise.resolve({ data: error ? null : rows, error }).then(resolve, reject),
    };
    return query;
  },
};

const at = (hour: number) => new Date(Date.UTC(2026, 11, 18, hour)).toISOString();
const event = (id: string, hour: number) => ({ id: `event-${id}`, source: "ifttt", source_group: "gdl_suite", source_key: "dfofantasy", source_account: "DFOFantasy", username: "DFOFantasy",
  text: `Post ${id}`, link_to_tweet: `https://x.com/DFOFantasy/status/${id}`, tweet_id: id, tweet_created_at: at(hour), created_at_label: null, processing_status: "processed", received_at: at(hour), raw_payload: {} });
const snapshot = (id: string, hour: number, more: Row = {}) => ({ capture_key: `snapshot-${id}`, source_group: "gdl_suite", source_key: "dfofantasy", source_account: "DFOFantasy", source: "gdl", source_handle: "DFOFantasy",
  observed_at: at(hour), tweet_id: id, tweet_url: `https://x.com/DFOFantasy/status/${id}`, source_url: `https://x.com/DFOFantasy/status/${id}`, team_id: 7, team_abbreviation: "BUF", classification: "injury", nhl_filter_status: "accepted",
  raw_text: `Post ${id}`, enriched_text: `Post ${id}`, raw_payload: {}, primary_text_source: "ifttt_text", status: "observed", interpretation: { version: "1" }, intake_roster_evidence: { players: [] }, ...more });
const review = (id: string) => tables.tweet_pattern_review_items!.find((row) => row.tweet_id === id);
const sync = (perSourceLimit = 2) => syncTweetPatternReviewItems({ supabase: db, perSourceLimit });

describe("review sync keeps the parsed version of a post", () => {
  beforeEach(() => {
    tables = { lines_ccc: [], line_source_snapshots: [], lines_ccc_ifttt_events: [], line_source_ifttt_events: [], tweet_pattern_review_items: [] };
    lookupError = null;
    lookups = [];
  });

  it("does not replace a parsed post with its raw version once the parsed one is too old to load", async () => {
    tables.line_source_ifttt_events = [event("1", 1)];
    tables.line_source_snapshots = [snapshot("1", 1)];
    await sync();
    const parsed = structuredClone(review("1"));
    expect(parsed).toMatchObject({ source_table: "line_source_snapshots", team_id: 7, parser_filter_status: "accepted", metadata: { intakeRosterEvidence: { players: [] } } });

    // One post with several parsed rows pushes the first out of the parsed window, while its raw version is still loaded.
    tables.line_source_ifttt_events.push(event("2", 2));
    tables.line_source_snapshots.push(snapshot("2", 2), snapshot("2", 3, { capture_key: "snapshot-2b" }));
    await sync();
    expect(review("1")).toEqual(parsed);
    expect(review("2")).toMatchObject({ source_table: "line_source_snapshots", team_id: 7 });
  });

  it("does the same for CCC posts", async () => {
    tables.tweet_pattern_review_items = [{ dedupe_key: "cccmiddleton:9", tweet_id: "9", source_table: "lines_ccc", team_id: 22, parser_filter_status: "accepted" }];
    tables.lines_ccc_ifttt_events = [{ ...event("9", 1), source_key: undefined, source_account: "CcCMiddleton", username: "CcCMiddleton" }];
    await sync();
    expect(review("9")).toMatchObject({ source_table: "lines_ccc", team_id: 22, parser_filter_status: "accepted" });
  });

  it("still stores and refreshes a post that has no parsed version", async () => {
    tables.line_source_ifttt_events = [{ ...event("1", 1), processing_status: "pending" }];
    await sync();
    expect(review("1")).toMatchObject({ source_table: "line_source_ifttt_events", parser_filter_status: "pending" });
    tables.line_source_ifttt_events[0]!.processing_status = "failed";
    await sync();
    expect(review("1")).toMatchObject({ source_table: "line_source_ifttt_events", parser_filter_status: "failed" });
  });

  it("still replaces a raw version with the parsed one, and a parse with its correction", async () => {
    tables.line_source_ifttt_events = [event("1", 1)];
    await sync();
    tables.line_source_snapshots = [snapshot("1", 1)];
    await sync();
    expect(review("1")).toMatchObject({ source_table: "line_source_snapshots", team_id: 7 });
    Object.assign(tables.line_source_snapshots[0]!, { team_id: 9, team_abbreviation: "OTT", classification: "lineup" });
    await sync();
    expect(review("1")).toMatchObject({ team_id: 9, parser_classification: "lineup" });
  });

  it("leaves a reviewed post and a person's edits as they are", async () => {
    tables.tweet_pattern_review_items = [{ dedupe_key: "dfofantasy:1", tweet_id: "1", source_table: "line_source_snapshots", team_id: 7, parser_filter_status: "accepted",
      review_status: "reviewed", review_assignments: [{ category: "INJURY" }], notes: "checked" }];
    const before = structuredClone(tables.tweet_pattern_review_items);
    tables.line_source_ifttt_events = [event("1", 1)];
    await sync();
    expect(tables.tweet_pattern_review_items).toEqual(before);
  });

  it("writes nothing when it cannot tell which posts are parsed", async () => {
    tables.line_source_ifttt_events = [event("1", 1)];
    lookupError = { message: "timeout" };
    await expect(sync()).rejects.toMatchObject({ message: "timeout" });
    expect(tables.tweet_pattern_review_items).toEqual([]);
  });

  it("looks up only posts loaded without their parsed version, 100 at a time", async () => {
    tables.line_source_snapshots = [snapshot("1000", 1)];
    tables.line_source_ifttt_events = [event("1000", 1), ...Array.from({ length: 230 }, (_, index) => event(String(2000 + index), 1))];
    await sync(500);
    expect(lookups.map((keys) => keys.length)).toEqual([100, 100, 30]);
    expect(lookups.flat()).not.toContain("dfofantasy:1000");
    lookups = [];
    tables.line_source_ifttt_events = [event("1000", 1)];
    await sync(500);
    expect(lookups).toEqual([]);
  });
});
