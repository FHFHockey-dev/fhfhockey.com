-- RSO league settings saved to the account (TJ 2026-12-06), per signed-in user and provider league team.
--
-- One row per user and league team with no dates, so every planning week of that team reads the same
-- league-level answers: the confirmed day-boundary zone, add timing, goalie minimum counting and penalty,
-- confirmed rule notes, and the goalie setup choices. Week values (moves left, credited goalie starts) are
-- never stored here. Manual leagues are not saved (TJ 2026-12-06), so only provider teams are accepted.
--
-- Same access model as in_season_workspaces: no browser access at all. The authenticated
-- /api/v1/roster-schedule-optimizer/league-settings route filters by the server-derived user_id, re-derives
-- the settings through the RSO sanitiser and writes with lock_version compare-and-set. It is available to
-- every signed-in user; it does not check the paid rso_account_save capability.
--
-- An empty settings object is kept rather than deleted: "saved, nothing left" differs from "never saved",
-- so an "Ask again" on one device is not undone by another browser seeding the account.
-- Rollback: drop table public.rso_league_settings; (no other object depends on it).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.rso_league_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('yahoo', 'fantrax')),
  season_id integer not null check (season_id between 20002001 and 21992200 and season_id % 10000 = season_id / 10000 + 1),
  league_id text not null check (char_length(btrim(league_id)) between 1 and 200),
  team_id text not null check (char_length(btrim(team_id)) between 1 and 200 and team_id <> 'manual'),
  lock_version integer not null default 1 check (lock_version >= 1),
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 65536),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider, season_id, league_id, team_id)
);
-- The unique key leads with user_id, so it also serves the owner lookups and the auth.users cascade.

alter table public.rso_league_settings enable row level security;
revoke all on table public.rso_league_settings from public, anon, authenticated, service_role;
grant select, insert, update on table public.rso_league_settings to service_role;
-- Owner-only policies scoped to auth.uid(). The browser roles hold no table grant today, so these are a second
-- line: if a grant is ever added, a signed-in user still reaches only their own rows. No delete policy or grant.
create policy rso_league_settings_owner_select on public.rso_league_settings
  for select to authenticated using (user_id = (select auth.uid()));
create policy rso_league_settings_owner_insert on public.rso_league_settings
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy rso_league_settings_owner_update on public.rso_league_settings
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create trigger rso_league_settings_touch_updated_at before update on public.rso_league_settings
  for each row execute function public.update_updated_at_column();

commit;
