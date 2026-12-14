create table public.line_source_snapshots (
  capture_key text primary key, source text, tweet_id text, tweet_url text, source_url text, source_handle text, quoted_tweet_id text,
  quoted_tweet_url text, quoted_author_handle text, primary_text_source text, raw_text text, enriched_text text, quoted_raw_text text, quoted_enriched_text text,
  detected_league text, nhl_filter_status text, tweet_posted_at timestamptz, observed_at timestamptz, metadata jsonb default '{}', raw_payload jsonb default '{}',
  updated_at timestamptz, snapshot_date date, team_id bigint, game_id bigint, team_abbreviation text, classification text,
  matched_player_ids bigint[], injured_player_ids bigint[], pp_1_player_ids bigint[], pp_2_player_ids bigint[]
);
create table public.lines_ccc (like public.line_source_snapshots including all);
create table public.line_source_ifttt_events (id uuid primary key, source text, source_key text, tweet_id text, username text, text text,
  link_to_tweet text, tweet_created_at timestamptz, received_at timestamptz, updated_at timestamptz, raw_payload jsonb);
create table public.lines_ccc_ifttt_events (like public.line_source_ifttt_events including all);
create table public.fhfh_player_identity_aliases (id bigint primary key, fhfh_player_id bigint, alias text, normalized_alias text, verification_status text, updated_at timestamptz);
create table public.fhfh_player_identities (id bigint primary key, nhl_player_id bigint, canonical_name text, verification_status text, verified_at timestamptz, updated_at timestamptz);
grant select,insert,update,delete on all tables in schema public to service_role;
