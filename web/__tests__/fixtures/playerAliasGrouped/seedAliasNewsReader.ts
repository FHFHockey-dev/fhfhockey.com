import type { Client } from "pg";
import type { TweetPlayerEvent } from "lib/sources/tweetPlayerEvents";

export const QUALIFICATION_SOURCE_AUTHOR = "FixtureReporter";

/** Independently seed the native reader's physical edition and its unaffected claims. */
export async function seedAliasNewsReader(client: Pick<Client, "query">, args: {
  key: string; captureKey: string; originalId: string; author?: string; publishedAt: string; body: string;
  literal: string; start: number; teamId?: number; cardStatus?: "published" | "draft";
  carrierId?: string | null; category?: string; subcategory?: string;
}) {
  const author = args.author ?? QUALIFICATION_SOURCE_AUTHOR;
  const url = `https://x.com/${author}/status/${args.originalId}`;
  const teamId = args.teamId ?? 6;
  const status = args.cardStatus ?? "published";
  const quote = args.carrierId != null && args.carrierId !== args.originalId;
  const sourceId = quote ? args.carrierId : args.originalId;
  const sourceMetadata = {
    ...(quote ? { primaryTextSource: "quoted_oembed", originalPrimaryTextSource: "quoted_oembed",
      quotedTweetId: args.originalId, quotedTweetUrl: url, quotedAuthorHandle: author, quotedAuthorName: author } : {}),
    intakeRosterEvidence: { source: quote ? "quoted" : "wrapper", text: args.body, publishedAt: args.publishedAt,
      players: [{ id: 8477956, fullName: "David Pastrnak", lastName: "Pastrnak", position: "RW", team_id: teamId },
        { id: 8480280, fullName: "Jeremy Swayman", lastName: "Swayman", position: "G", team_id: teamId }],
      reviewSpans: [{ start: args.start, end: args.start + args.literal.length }] },
  };
  const rows = await client.query<{ id: string }>(`insert into public.tweet_pattern_review_items
    (source_table,source_row_key,source_key,source_handle,source_account,source_label,author_name,source_created_at,
      tweet_id,tweet_url,source_url,quoted_tweet_id,quoted_tweet_url,team_id,team_abbreviation,parser_filter_status,
      review_text,raw_text,enriched_text,quoted_text,review_status,metadata)
    values ('line_source_snapshots',$1,$2,$3,$3,$3,$3,$4,$5,$6,$6,$7,$8,$9,'BOS','accepted',$10,$11,$11,$12,'pending',$13)
    returning id`, [args.captureKey, args.key, author, args.publishedAt, sourceId, url,
    quote ? args.originalId : null, quote ? url : null, teamId, args.body, quote ? "Relay of the credited report." : args.body,
    quote ? args.body : null, sourceMetadata]);
  const reviewId = rows.rows[0]!.id;
  const common = { teamId, timeline: null, timelines: [], times: { observation: args.publishedAt, reference: null, applicability: "unresolved" as const } };
  const events: TweetPlayerEvent[] = [];
  const starters = /\bSwayman (?:starts|will start in net)\./g.exec(args.body);
  if (starters) events.push({ ...common, playerId: 8480280, playerName: "Jeremy Swayman", kind: "goalie", state: "confirmed", goalieRole: "starter",
    modality: "affirmative", availability: "unknown", evidence: { start: starters.index, end: starters.index + starters[0].length, text: starters[0] } });
  const past = /(?:David )?Pastrnak(?:'s earlier injury is a separate report| says the injury was not a groin injury, which is what he dealt with last year)\./g.exec(args.body);
  if (past) events.push({ ...common, playerId: 8477956, playerName: "David Pastrnak", kind: "injury", state: "unknown", modality: "affirmative", availability: "unknown",
    evidence: { start: past.index, end: past.index + past[0].length, text: past[0] } });
  const metadata = { ...sourceMetadata, fixtureKey: args.key, ordinaryNewsWriteProtocol: "automatic_linked_v1",
    interpretation: { version: "retained-fixture", events, unresolved: [] } };
  const cards = await client.query<{ id: string }>(`insert into public.news_feed_items
    (source_review_item_id,source_tweet_id,original_tweet_id,source_url,tweet_url,source_label,source_account,team_id,
      team_abbreviation,headline,blurb,category,subcategory,card_status,observed_at,published_at,metadata)
    values ($1,$2,$3,$4,$4,$5,$5,$6,'BOS',$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
  [reviewId, sourceId, args.originalId, url, author, teamId, args.key, args.body, args.category ?? "RETURN",
    args.subcategory ?? "RETURNING", status, args.publishedAt, status === "published" ? args.publishedAt : null, metadata]);
  const cardId = cards.rows[0]!.id;
  await client.query(`insert into public.news_feed_item_players(news_item_id,player_id,player_name,team_id,role)
    values ($1,null,$2,$3,'subject')`, [cardId, args.literal, teamId]);
  for (const event of events) {
    await client.query(`insert into public.news_feed_item_players(news_item_id,player_id,player_name,team_id,role)
      values ($1,$2,$3,$4,'subject')`, [cardId, event.playerId, event.playerName, teamId]);
  }
  return { cardId, reviewId, url, key: args.key };
}
