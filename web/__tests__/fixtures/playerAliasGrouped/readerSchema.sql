-- Reader-owned dependencies for the isolated grouped-review fixture. Apply after schema.sql,
-- before the feature migrations so the migration attaches the ordinary writer fences.
alter table public.games
  add column date date, add column "startTime" timestamptz,
  add column "homeTeamId" bigint, add column "awayTeamId" bigint;

create table public.tweet_pattern_review_items (
  id uuid primary key default gen_random_uuid(), source_table text, source_row_key text, source_key text,
  source_handle text, source_account text, source_label text, author_name text, source_created_at timestamptz,
  tweet_id text, tweet_url text, source_url text, quoted_tweet_id text, quoted_tweet_url text, team_id bigint,
  team_abbreviation text, parser_classification text, parser_filter_status text, parser_filter_reason text,
  review_text text, raw_text text, enriched_text text, quoted_text text, review_status text,
  reviewed_category text, reviewed_subcategory text, selected_highlights jsonb default '[]',
  review_assignments jsonb default '[]', notes text, metadata jsonb default '{}',
  created_at timestamptz default transaction_timestamp(), updated_at timestamptz default transaction_timestamp(), reviewed_at timestamptz
);
alter table public.news_feed_items
  add column source_review_item_id uuid references public.tweet_pattern_review_items(id),
  add column source_url text, add column tweet_url text, add column source_label text, add column source_account text,
  add column team_id bigint, add column team_abbreviation text, add column headline text, add column blurb text,
  add column category text, add column subcategory text, add column card_status text, add column observed_at timestamptz,
  add column published_at timestamptz, add column metadata jsonb default '{}',
  add column created_at timestamptz default transaction_timestamp(), add column updated_at timestamptz default transaction_timestamp();
create table public.news_feed_item_players (
  id uuid primary key default gen_random_uuid(), news_item_id uuid not null references public.news_feed_items(id),
  player_id bigint, player_name text not null, team_id bigint, role text default 'subject',
  created_at timestamptz not null default transaction_timestamp(), updated_at timestamptz not null default transaction_timestamp()
);

create view public.tweet_projection_reports_with_goalie_receipts as
  select *, null::timestamptz as goalie_acknowledged_at, false as protected_goalie from public.tweet_projection_reports;
create table public.line_source_captures (capture_id text primary key, team_id bigint, original_identity text, captured_at timestamptz, payload jsonb);
create table public.line_claim_revisions (claim_id text primary key, capture_id text, team_id bigint, game_id bigint, interpretation_version text, interpreted_at timestamptz, payload jsonb);
create table public.line_entry_revisions (entry_id text primary key, game_id bigint, team_id bigint, revision integer, previous_id text, created_at timestamptz, payload jsonb);
create table public.line_pp_decisions (decision_id text primary key, game_id bigint, team_id bigint, unit_number integer, revision integer, replaces_id text, decided_at timestamptz, payload jsonb);
create table public.line_game_state_observations (state_id text primary key, game_id bigint, observed_at timestamptz, schedule_identity text, payload jsonb);
create function public.reject_line_evidence_mutation() returns trigger language plpgsql security invoker set search_path='' as $$
begin raise exception 'Line evidence is append-only' using errcode='55000'; end $$;
grant select,insert,update,delete on public.tweet_pattern_review_items, public.news_feed_item_players, public.tweet_projection_reports,
  public.line_source_captures, public.line_claim_revisions, public.line_entry_revisions, public.line_pp_decisions, public.line_game_state_observations to service_role;
grant select on public.tweet_projection_reports_with_goalie_receipts to service_role;
