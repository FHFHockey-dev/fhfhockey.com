// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { isSerializableProps } from "next/dist/lib/is-serializable-props";

// A card with no reported scratches; the real fetchNewsFeedItems runs against this stub.
const rows = vi.hoisted(() => [{
  id: "news-1", source_review_item_id: null, source_tweet_id: "100",
  source_url: "https://x.com/NHL_Rosters/status/100", tweet_url: "https://x.com/NHL_Rosters/status/100",
  source_label: "NHL_Rosters", source_account: "NHL_Rosters", team_id: 1, team_abbreviation: "CHI",
  headline: "Roster update", blurb: "Connor Bedard is day-to-day.", category: "TRADE", subcategory: null,
  card_status: "published", observed_at: "2026-12-06T12:00:00.000Z", published_at: "2026-12-06T12:01:00.000Z",
  metadata: {}, created_at: "2026-12-06T12:01:00.000Z", updated_at: "2026-12-06T12:01:00.000Z",
}]);
vi.mock("lib/supabase/server", () => {
  const query = (table: string): any => new Proxy({}, {
    get: (_, key) => key === "then"
      ? (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === "news_feed_items" ? rows : [], error: null }).then(resolve)
      : () => query(table),
  });
  return { default: { from: (table: string) => query(table) } };
});
vi.mock("components/NewsFeed/NewsCard", () => ({ default: () => null }));
vi.mock("components/Layout/Container", () => ({ default: () => null }));

import { getServerSideProps } from "../../pages/news/index";

describe("/news SSR props", () => {
  it("serialize when a card has no reported scratches", async () => {
    const result: any = await getServerSideProps({} as any);
    expect(result.props.items).toHaveLength(1);
    expect(result.props.items[0]).not.toHaveProperty("reported_scratches");
    expect(isSerializableProps("/news", "getServerSideProps", result.props)).toBe(true);
  });
});
