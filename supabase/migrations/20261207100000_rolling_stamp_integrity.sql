-- Rolling stamp integrity (K1 re-baseline plan, durable fix). PROPOSED; not applied.
--
-- Readiness proves a post-cutoff rolling pair was written by its date's receipt-bearing run: the
-- pair's shared updated_at must lie inside that run's window (20261122145409 :363-372). Writers that
-- carry no receipt, such as weekly cron job 278 (bare /api/v1/db/update-rolling-player-averages,
-- Sundays 08:15Z), re-stamp rows even when nothing changed, which makes valid rows look rewritten.
--
-- This migration does not change readiness. It changes how stamps move:
--   * Receipt-bearing writers (PostgREST header x-fhfh-rolling-writer = daily | scoped_repair) always
--     stamp, as today, so their receipts keep covering what they wrote.
--   * Any other writer (maintenance | manual | absent) keeps the old stamp when a row's values are
--     unchanged: a timestamp-only rewrite becomes a no-op.
--   * A real value change by any writer takes the new stamp, so readiness still sees it.
--   * The metrics/support pair always ends with one shared stamp.
--   * Every stamp change on a historical row (game_date more than one day before the write) is
--     recorded in public.rolling_rewrite_ledger, one row per table (source_table metrics | support),
--     with the writer tag, run id and whether that table's values changed. Support and metrics arrive
--     in separate requests, so each table logs its own comparison; a pair changed if either row says so.
--     The pair re-stamp the after trigger performs is not logged twice.
-- The writer tag comes from PostgREST's per-request GUC request.headers. The app change that sends the
-- header ships with this migration; until then every writer is 'unknown' (non-receipt), so the daily
-- run must not run on this migration without the header (release them together).
--
-- Rollback: rollback-rolling-stamp-integrity.sql.

create table public.rolling_rewrite_ledger (
  id bigint generated always as identity primary key,
  player_id bigint not null,
  game_date date not null,
  strength_state text not null,
  source_table text not null check (source_table in ('metrics', 'support')),
  season integer,
  old_updated_at timestamptz,
  new_updated_at timestamptz,
  values_changed boolean not null,
  writer text not null,
  run_id text,
  logged_at timestamptz not null default clock_timestamp()
);
create index rolling_rewrite_ledger_game_date_idx on public.rolling_rewrite_ledger (game_date, logged_at);
alter table public.rolling_rewrite_ledger enable row level security;
revoke all on table public.rolling_rewrite_ledger from public, anon, authenticated;
grant select on table public.rolling_rewrite_ledger to service_role;

create function public.rolling_writer_header(p_name text) returns text
language sql stable set search_path = '' as $$
  select case when coalesce(current_setting('request.headers', true), '') = '' then null
    else current_setting('request.headers', true)::json->>p_name end
$$;

create function public.rolling_writer_is_receipt_bearing() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(public.rolling_writer_header('x-fhfh-rolling-writer'), 'unknown') in ('daily', 'scoped_repair')
$$;

create function public.rolling_support_stamp_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare stamp timestamptz := new.updated_at; same boolean; receipt boolean; historical boolean;
begin
  if coalesce(current_setting('fhfh.pair_restamp', true), '') = 'on' then return new; end if;
  receipt := public.rolling_writer_is_receipt_bearing();
  historical := old.game_date < (stamp at time zone 'UTC')::date - 1;
  if receipt and not historical then return new; end if;  -- daily write of its own date: as today
  new.updated_at := old.updated_at;
  same := new is not distinct from old;  -- whole-row comparison with the stamp aligned
  if receipt or not same then new.updated_at := stamp; end if;
  if historical and new.updated_at is distinct from old.updated_at then
    insert into public.rolling_rewrite_ledger (player_id, game_date, strength_state, source_table, season,
      old_updated_at, new_updated_at, values_changed, writer, run_id)
    values (new.player_id, new.game_date, new.strength_state, 'support', new.season, old.updated_at,
      new.updated_at, not same, coalesce(public.rolling_writer_header('x-fhfh-rolling-writer'), 'unknown'),
      public.rolling_writer_header('x-fhfh-run-id'));
  end if;
  return new;
end $$;

create function public.rolling_metrics_stamp_guard() returns trigger
language plpgsql set search_path = '' as $$
declare stamp timestamptz := new.updated_at; same boolean;
begin
  if public.rolling_writer_is_receipt_bearing() then return new; end if;
  new.updated_at := old.updated_at;
  same := new is not distinct from old;  -- whole-row comparison with the stamp aligned
  if not same or (select s.updated_at from public.rolling_player_metric_support_payloads s
       where s.player_id = new.player_id and s.game_date = new.game_date
         and s.strength_state = new.strength_state) is distinct from old.updated_at then
    new.updated_at := stamp;
  end if;
  return new;
end $$;

create function public.rolling_metrics_stamp_after() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Keep the pair on one stamp (support is written first, in its own request).
  if exists (select 1 from public.rolling_player_metric_support_payloads s
      where s.player_id = new.player_id and s.game_date = new.game_date
        and s.strength_state = new.strength_state and s.updated_at is distinct from new.updated_at) then
    perform set_config('fhfh.pair_restamp', 'on', true);
    update public.rolling_player_metric_support_payloads s set updated_at = new.updated_at
      where s.player_id = new.player_id and s.game_date = new.game_date and s.strength_state = new.strength_state;
    perform set_config('fhfh.pair_restamp', '', true);
  end if;
  if tg_op = 'UPDATE' and new.updated_at is distinct from old.updated_at
     and old.game_date < (new.updated_at at time zone 'UTC')::date - 1 then
    insert into public.rolling_rewrite_ledger (player_id, game_date, strength_state, source_table, season,
      old_updated_at, new_updated_at, values_changed, writer, run_id)
    values (new.player_id, new.game_date, new.strength_state, 'metrics', new.season, old.updated_at, new.updated_at,
      (to_jsonb(new) - 'updated_at') is distinct from (to_jsonb(old) - 'updated_at'),
      coalesce(public.rolling_writer_header('x-fhfh-rolling-writer'), 'unknown'),
      public.rolling_writer_header('x-fhfh-run-id'));
  end if;
  return null;
end $$;

create trigger rolling_support_stamp_guard before update on public.rolling_player_metric_support_payloads
  for each row execute function public.rolling_support_stamp_guard();
create trigger rolling_metrics_stamp_guard before update on public.rolling_player_game_metrics
  for each row execute function public.rolling_metrics_stamp_guard();
create trigger rolling_metrics_stamp_after after insert or update on public.rolling_player_game_metrics
  for each row execute function public.rolling_metrics_stamp_after();

revoke execute on function public.rolling_writer_header(text), public.rolling_writer_is_receipt_bearing(),
  public.rolling_support_stamp_guard(), public.rolling_metrics_stamp_guard(), public.rolling_metrics_stamp_after()
  from public, anon, authenticated;
grant execute on function public.rolling_writer_header(text), public.rolling_writer_is_receipt_bearing()
  to service_role;
