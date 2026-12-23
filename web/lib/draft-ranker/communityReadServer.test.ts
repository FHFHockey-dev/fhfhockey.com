import { describe, expect, it, vi } from "vitest";

vi.mock("lib/supabase/server", () => ({ default: {} }));

import { loadCommunityDraftRankings } from "./communityReadServer";

const stored = (id: number, market_rank: number | null, prior_state: string) => ({
  fhfh_player_id: id, model_rank: id, public_rank: null, market_rank, prior_state,
  evidence_state: "emerging", confidence_label: "limited",
});

/** Each table answers its queries in order, whatever the filters. */
function clientWith(tables: Record<string, unknown[]>) {
  return {
    from: (table: string) => {
      const builder: any = new Proxy({}, {
        get: (_target, key) =>
          key === "then"
            ? (resolve: (value: unknown) => unknown) =>
                Promise.resolve({ data: tables[table].shift(), error: null }).then(resolve)
            : () => builder,
      });
      return builder;
    },
  };
}

describe("Community rankings reader", () => {
  it("does not call a player undrafted because the pick is missing, even on rows already stored that way", async () => {
    const result = await loadCommunityDraftRankings({
      client: clientWith({
        draft_ranker_community_snapshots: [{ id: "snapshot-1", metadata: {} }],
        draft_ranker_community_player_results: [
          [],
          [stored(1, 12.5, "market_ranked"), stored(2, null, "previously_undrafted")],
        ],
        fhfh_player_identities: [[{ id: 1, canonical_name: "Known" }, { id: 2, canonical_name: "Missing" }]],
      }),
      query: { page: 1, limit: 50 } as never,
    });
    expect(result.emerging.map((row) => [row.playerId, row.previousYahooAdp])).toEqual([[1, 12.5], [2, null]]);
    expect(JSON.stringify(result)).not.toMatch(/undrafted/i);
  });
});
