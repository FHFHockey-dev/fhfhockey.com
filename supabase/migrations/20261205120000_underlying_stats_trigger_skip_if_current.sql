-- D3 (Chef F-2, 2026-12-05): stop the redundant per-game ingest fan-out.
--
-- The lineCombinations AFTER INSERT trigger posts one
-- /api/v1/db/update-player-underlying-stats request per game. On 2026-12-04 the
-- 12 Dec 3 games had already been ingested by job 381 at 09:35Z, yet 12
-- concurrent trigger calls at 10:06Z produced 11 NHL_NORMALIZATION_WRITER_BUSY
-- failures. This migration:
--   1. records, per game, the normalization fingerprint its summaries were
--      built from (written by the route after both summary phases succeed);
--   2. exposes the skip predicate (normalization complete AND same fingerprint);
--   3. adds a singleton lease that the route uses to serialize trigger calls
--      whose game is not current;
--   4. makes the trigger add skipIfComplete=true. Nothing else in the trigger
--      changes. Scheduled, incremental and manual calls do not send the flag.
-- Rollback: ROLLBACK-20261205120000.sql (restores 20260716112910's function).

set lock_timeout = '5s';
set statement_timeout = '60s';

create table if not exists public.underlying_stats_summary_status (
  game_id bigint primary key references public.games(id),
  normalization_fingerprint text not null
    check (normalization_fingerprint ~ '^[a-f0-9]{64}$'),
  normalization_version bigint not null check (normalization_version > 0),
  summaries_completed_at timestamptz not null default pg_catalog.clock_timestamp()
);

alter table public.underlying_stats_summary_status enable row level security;
alter table public.underlying_stats_summary_status force row level security;
revoke all on table public.underlying_stats_summary_status
  from public, anon, authenticated, service_role;
grant select, insert, update on table public.underlying_stats_summary_status
  to service_role;

create table if not exists public.underlying_stats_ingest_lease (
  lease_key text primary key check (lease_key = 'per-game-trigger'),
  lease_owner text,
  lease_expires_at timestamptz,
  check ((lease_owner is null) = (lease_expires_at is null))
);

insert into public.underlying_stats_ingest_lease (lease_key)
values ('per-game-trigger')
on conflict (lease_key) do nothing;

alter table public.underlying_stats_ingest_lease enable row level security;
alter table public.underlying_stats_ingest_lease force row level security;
revoke all on table public.underlying_stats_ingest_lease
  from public, anon, authenticated, service_role;
grant select, update on table public.underlying_stats_ingest_lease to service_role;

-- Skip predicate. Any missing row or disagreement is "not current" (ingest).
create or replace function public.underlying_stats_game_is_current(p_game_id bigint)
returns table (
  is_current boolean,
  normalization_status text,
  normalization_fingerprint text,
  summary_fingerprint text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    coalesce(
      n.status = 'complete'
        and s.normalization_fingerprint = n.normalization_fingerprint,
      false
    ),
    n.status,
    n.normalization_fingerprint,
    s.normalization_fingerprint
  from (select p_game_id as game_id) as g
  left join public.nhl_api_game_normalization_status as n on n.game_id = g.game_id
  left join public.underlying_stats_summary_status as s on s.game_id = g.game_id;
$$;

-- Claim the singleton lease on server time. A concurrent claim waits on the
-- row lock, then re-evaluates the WHERE clause, so exactly one caller wins.
create or replace function public.claim_underlying_stats_ingest_lease(
  p_owner text,
  p_ttl_seconds integer
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_claimed integer;
begin
  if p_owner is null or pg_catalog.btrim(p_owner) = '' or pg_catalog.length(p_owner) > 200
    or p_ttl_seconds is null or p_ttl_seconds < 1 or p_ttl_seconds > 300
  then
    raise exception using message = 'INVALID_UNDERLYING_STATS_INGEST_LEASE';
  end if;

  update public.underlying_stats_ingest_lease as lease
  set lease_owner = p_owner,
      lease_expires_at = pg_catalog.clock_timestamp()
        + pg_catalog.make_interval(secs => p_ttl_seconds)
  where lease.lease_key = 'per-game-trigger'
    and (
      lease.lease_expires_at is null
      or lease.lease_expires_at <= pg_catalog.clock_timestamp()
      or lease.lease_owner = p_owner
    );
  get diagnostics v_claimed = row_count;
  return v_claimed = 1;
end;
$$;

create or replace function public.release_underlying_stats_ingest_lease(p_owner text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_released integer;
begin
  update public.underlying_stats_ingest_lease as lease
  set lease_owner = null, lease_expires_at = null
  where lease.lease_key = 'per-game-trigger' and lease.lease_owner = p_owner;
  get diagnostics v_released = row_count;
  return v_released = 1;
end;
$$;

revoke all on function public.underlying_stats_game_is_current(bigint)
  from public, anon, authenticated, service_role;
revoke all on function public.claim_underlying_stats_ingest_lease(text, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.release_underlying_stats_ingest_lease(text)
  from public, anon, authenticated, service_role;
grant execute on function public.underlying_stats_game_is_current(bigint) to service_role;
grant execute on function public.claim_underlying_stats_ingest_lease(text, integer) to service_role;
grant execute on function public.release_underlying_stats_ingest_lease(text) to service_role;

-- Same function as 20260716112910 except the skipIfComplete=true query flag.
create or replace function public.on_new_player_underlying_stats()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  home_team_id bigint;
  request_headers jsonb;
begin
  select g."homeTeamId"
  into home_team_id
  from public.games as g
  where g.id = new."gameId";

  if home_team_id = new."teamId" then
    request_headers := fhfh_internal.require_cron_request_headers();

    perform net.http_post(
      url := pg_catalog.concat(
        'https://fhfhockey.com/api/v1/db/update-player-underlying-stats?gameId=',
        new."gameId",
        '&warmLandingCache=true&skipIfComplete=true'
      ),
      headers := request_headers,
      timeout_milliseconds := 270000
    );
  end if;

  return new;
end;
$$;

revoke all on function public.on_new_player_underlying_stats()
  from public, anon, authenticated, service_role;

reset lock_timeout;
reset statement_timeout;
