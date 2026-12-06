-- Dependencies for the checked-in queue/job DDL in a fresh disposable PostgreSQL database.
create role anon;
create role authenticated;
create role service_role bypassrls;
create table public.players(id bigint primary key,"fullName" text,"lastName" text,position text,team_id bigint);
create table public.teams(id bigint primary key,abbreviation text,name text);
create table public.games(id bigint primary key);
create table public.seasons(id bigint primary key);
create table public.rosters("playerId" bigint, "teamId" bigint, "seasonId" bigint, "sweaterNumber" integer,
  created_at timestamptz,ended_at timestamptz,is_current boolean);
create table public.news_feed_items(id uuid primary key default gen_random_uuid(), source_tweet_id text);
grant select,insert,update,delete on all tables in schema public to service_role;
