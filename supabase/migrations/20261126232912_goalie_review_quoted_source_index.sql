CREATE INDEX IF NOT EXISTS tweet_pattern_review_items_quoted_source_idx
  ON public.tweet_pattern_review_items (quoted_tweet_id)
  WHERE quoted_tweet_id IS NOT NULL;
