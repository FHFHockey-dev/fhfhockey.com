import { withGoalieWriter } from "./goalieWriterConnection";

type EditorNewsPlayer = {
  player_id: number | null;
  player_name: string;
  team_id: number | null;
};

type EditorNewsResult = { action?: string; itemId?: string };

export function writeLinkedEditorNews(
  mode: "manual_linked" | "manual_linked_existing",
  card: object,
  players: EditorNewsPlayer[],
): Promise<EditorNewsResult | null> {
  return withGoalieWriter("editor", async (client) => {
    const { rows } = await client.query<{ result: EditorNewsResult | null }>(
      "SELECT fhfh_goalie_epoch_v1.write_editor($1::text, NULL::jsonb, $2::jsonb, $3::jsonb) AS result",
      [mode, JSON.stringify(card), JSON.stringify(players)],
    );
    return rows[0]?.result ?? null;
  });
}

export function writeUnlinkedEditorNews(
  itemId: string | null,
  card: object,
  players: EditorNewsPlayer[],
  now: string,
): Promise<string | null> {
  return withGoalieWriter("editor", async (client) => {
    const cardJson = JSON.stringify(card);
    const saved = itemId
      ? await client.query<{ id: string }>(`
          UPDATE public.news_feed_items AS item
             SET (source_tweet_id, source_url, tweet_url, source_label, source_account, team_id,
                  team_abbreviation, headline, blurb, category, subcategory, card_status,
                  observed_at, published_at, metadata, updated_at) =
                 (proposed.source_tweet_id, proposed.source_url, proposed.tweet_url, proposed.source_label,
                  proposed.source_account, proposed.team_id, proposed.team_abbreviation, proposed.headline,
                  proposed.blurb, proposed.category, proposed.subcategory, proposed.card_status,
                  proposed.observed_at, proposed.published_at, proposed.metadata, proposed.updated_at)
            FROM jsonb_populate_record(NULL::public.news_feed_items, $2::jsonb) AS proposed
           WHERE item.id = $1::uuid AND item.source_review_item_id IS NULL
         RETURNING item.id
        `, [itemId, cardJson])
      : await client.query<{ id: string }>(`
          INSERT INTO public.news_feed_items
            (source_tweet_id, source_url, tweet_url, source_label, source_account, team_id,
             team_abbreviation, headline, blurb, category, subcategory, card_status,
             observed_at, published_at, metadata, updated_at, created_at)
          SELECT source_tweet_id, source_url, tweet_url, source_label, source_account, team_id,
                 team_abbreviation, headline, blurb, category, subcategory, card_status,
                 observed_at, published_at, metadata, updated_at, $2::timestamptz
            FROM jsonb_populate_record(NULL::public.news_feed_items, $1::jsonb)
          RETURNING id
        `, [cardJson, now]);

    const savedItemId = saved.rows[0]?.id;
    if (!savedItemId) return null;

    await client.query("DELETE FROM public.news_feed_item_players WHERE news_item_id = $1::uuid", [savedItemId]);
    if (players.length > 0) {
      await client.query(`
        INSERT INTO public.news_feed_item_players
          (news_item_id, player_id, player_name, team_id, role, created_at, updated_at)
        SELECT $1::uuid, player_id, player_name, team_id, 'subject', $3::timestamptz, $3::timestamptz
          FROM jsonb_populate_recordset(NULL::public.news_feed_item_players, $2::jsonb)
      `, [savedItemId, JSON.stringify(players), now]);
    }
    return savedItemId;
  });
}
