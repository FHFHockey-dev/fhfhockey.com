-- Rankings K1: physically atomic five-marker publication and guarded rollback (Claude Rankings lane, 2026-12-01).
-- CANDIDATE ONLY. Not applied anywhere. Applying it needs TJ's explicit approval.
--
-- Before: each writer created or changed its public ranking_publications marker as it went, and each
-- change committed alone. A stop between them left public markers changed, and R0 or a manual route
-- could change the served pair on its own.
--
-- After:
--   1. freeze_ranking_pair: the running pair claim freezes its cohort and metric set (private).
--   2. The writers write rows and record one private staging receipt per surface/window
--      (stage_ranking_pair_receipt). Public ranking_publications is not touched while staging.
--   3. publish_ranking_pair: in ONE transaction, requires the frozen scope, exactly five receipts whose
--      database-reported counts equal the expected counts, exact physical rows (cohort x metrics per
--      window, cohort composites, nothing extra), the claim's served cutoff unchanged; then creates or
--      updates the five public markers in ONE statement and records a publish token on the claim.
--   4. rollback_ranking_pair: in ONE transaction, requires no active writer, the publishing claim's token
--      on all five public markers (unchanged since publish), the date still served; flips all five to
--      'writing' and requires the served cutoff to become exactly the claim's recorded prior cutoff.
--   5. A trigger refuses every other change that makes a paired 2026-27+ 5v5 marker complete or moves one
--      out of complete (old per-window flips, manual routes, R0, ad hoc updates).
--   6. Edition seal (2026-12-04): a date is issued at most once. A 2026-27 date is issued once any paired marker
--      for it is complete or any claim for it holds an atomic publish token (kept after rollback). For an issued
--      date the database refuses a new manual_pair claim (target or write date), publish_ranking_pair, and every
--      INSERT/UPDATE/DELETE of any 2026-27 5v5 skater Rankings row or 5v5 composite row dated that day, in any
--      window or peer pool (Matrix and Comparison read pools and windows beyond the paired five), plus TRUNCATE
--      of either table once any 2026-27 date is issued. A snapshot_date therefore names exactly one edition.
--      Row checks take the claim lock shared, so a write racing publish_ranking_pair either commits before the
--      publish counts rows or is refused after it.
--      14-day bound: a rolled-back date is retired, and readiness admits only cutoffs 1..14 days after the
--      restored prior cutoff L (read_rankings_publication_readiness). A rollback near L+14 can leave no
--      admissible correction date. Runbook: before rollback_ranking_pair, confirm a later admissible date
--      (<= L+14, with a slate and timely receipts) exists, or accept a PRD 2.2 historical decision instead.
-- Both RPCs and the staging RPCs take the claim's advisory lock.
--
-- Rollback of this migration: tasks/artifacts/rankings-k1-manual-catchup-2026-11-30/ATOMIC-PAIR.md.

alter table public.ranking_publication_dispatches drop constraint ranking_publication_dispatches_mode_check;
alter table public.ranking_publication_dispatches add constraint ranking_publication_dispatches_mode_check
  check (mode in ('scheduled', 'manual_rankings', 'manual_composites', 'manual_pair', 'rollback'));

-- Private staging evidence, keyed by the running claim. Never read by the public reader.
create table public.ranking_pair_stages (
  dispatch_id uuid primary key references public.ranking_publication_dispatches(id),
  season_id integer not null,
  target_date date not null,
  player_ids bigint[] not null,
  metric_keys text[] not null,
  frozen_at timestamptz not null default clock_timestamp()
);
create table public.ranking_pair_stage_receipts (
  dispatch_id uuid not null references public.ranking_pair_stages(dispatch_id),
  surface text not null check (surface in ('entity_metric_rankings', 'skater_composite_ratings')),
  window_type text not null,
  window_size integer not null,
  methodology_version text not null,
  expected_rows integer not null,
  db_written_rows integer not null,
  expected_entities integer not null,
  written_entities integer not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (dispatch_id, surface, window_type, window_size),
  check (db_written_rows = expected_rows and written_entities = expected_entities)
);
alter table public.ranking_pair_stages enable row level security;
alter table public.ranking_pair_stage_receipts enable row level security;
revoke all on public.ranking_pair_stages, public.ranking_pair_stage_receipts
  from public, anon, authenticated, service_role;
grant select on public.ranking_pair_stages, public.ranking_pair_stage_receipts to service_role;

create function public.guard_ranking_pair_markers() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Protect the same five keys on both sides of an update, including a legacy
  -- writer's initial 'writing' insert. Only this K1 season uses this path.
  if coalesce(current_setting('rankings.pair_marker_writer', true), '') <> 'atomic' and exists (
    select 1 from (values
      (old.season_id, old.strength_state, old.peer_group_type, old.peer_group_key, old.surface, old.window_type, old.window_size),
      (new.season_id, new.strength_state, new.peer_group_type, new.peer_group_key, new.surface, new.window_type, new.window_size)
    ) as k(season, strength, peer_type, peer_key, surface, win, size)
    where k.season = 20262027 and k.strength = '5v5' and k.peer_type = 'all_skaters' and k.peer_key = 'all'
      and ((k.surface = 'entity_metric_rankings' and (k.win, k.size) in
        (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)))
        or (k.surface = 'skater_composite_ratings' and (k.win, k.size) = ('season', 0)))
  ) then
    raise exception using errcode = '42501',
      message = 'Paired 5v5 markers change state only through publish_ranking_pair or rollback_ranking_pair.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger ranking_publications_pair_guard
  before insert or update or delete on public.ranking_publications
  for each row execute function public.guard_ranking_pair_markers();

-- Edition seal. Issued = any complete paired marker (legacy or atomic) or an atomic publish token on any
-- claim for the date. Volatile, so a check made after waiting on the claim lock sees the committed publish;
-- definer, so row security on the private ledger can never hide a token and open the seal.
create index ranking_dispatch_issued_token on public.ranking_publication_dispatches (season_id, target_date)
  where evidence ? 'publishToken';

create function public.ranking_pair_date_issued(p_season integer, p_date date) returns boolean
language sql volatile security definer set search_path = '' as $$
  select exists (select 1 from public.ranking_publications r
      where r.season_id = p_season and r.snapshot_date = p_date and r.strength_state = '5v5'
        and r.peer_group_type = 'all_skaters' and r.peer_group_key = 'all' and r.status = 'complete'
        and ((r.surface = 'entity_metric_rankings'
              and (r.window_type, r.window_size) in (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)))
          or (r.surface = 'skater_composite_ratings' and (r.window_type, r.window_size) = ('season', 0))))
    or exists (select 1 from public.ranking_publication_dispatches x
      where x.season_id = p_season and x.target_date = p_date and x.evidence ? 'publishToken');
$$;

-- Row seal. Cheap column filter first; only 2026-27 5v5 skater rows take the shared claim lock and the lookup.
-- Definer, so any writing role gets the same answer without its own grants.
create function public.guard_ranking_pair_ranking_rows() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' and old.season_id = 20262027 and old.strength_state = '5v5' and old.entity_type = 'skater' then
    perform pg_catalog.pg_advisory_xact_lock_shared(1481197138, 20261118);
    if public.ranking_pair_date_issued(20262027, old.snapshot_date) then
      raise exception using errcode = '42501',
        message = format('Rows of the issued 2026-27 5v5 edition %s are immutable.', old.snapshot_date);
    end if;
  end if;
  if tg_op <> 'DELETE' and new.season_id = 20262027 and new.strength_state = '5v5' and new.entity_type = 'skater' then
    perform pg_catalog.pg_advisory_xact_lock_shared(1481197138, 20261118);
    if public.ranking_pair_date_issued(20262027, new.snapshot_date) then
      raise exception using errcode = '42501',
        message = format('Rows of the issued 2026-27 5v5 edition %s are immutable.', new.snapshot_date);
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create function public.guard_ranking_pair_composite_rows() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' and old.season_id = 20262027 and old.strength_state = '5v5' then
    perform pg_catalog.pg_advisory_xact_lock_shared(1481197138, 20261118);
    if public.ranking_pair_date_issued(20262027, old.snapshot_date) then
      raise exception using errcode = '42501',
        message = format('Rows of the issued 2026-27 5v5 edition %s are immutable.', old.snapshot_date);
    end if;
  end if;
  if tg_op <> 'DELETE' and new.season_id = 20262027 and new.strength_state = '5v5' then
    perform pg_catalog.pg_advisory_xact_lock_shared(1481197138, 20261118);
    if public.ranking_pair_date_issued(20262027, new.snapshot_date) then
      raise exception using errcode = '42501',
        message = format('Rows of the issued 2026-27 5v5 edition %s are immutable.', new.snapshot_date);
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create function public.guard_ranking_pair_truncate() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(1481197138, 20261118);
  if exists (select 1 from public.ranking_publications r
      where r.season_id = 20262027 and r.strength_state = '5v5' and r.peer_group_type = 'all_skaters'
        and r.peer_group_key = 'all' and r.status = 'complete'
        and ((r.surface = 'entity_metric_rankings'
              and (r.window_type, r.window_size) in (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)))
          or (r.surface = 'skater_composite_ratings' and (r.window_type, r.window_size) = ('season', 0))))
    or exists (select 1 from public.ranking_publication_dispatches x
      where x.season_id = 20262027 and x.evidence ? 'publishToken') then
    raise exception using errcode = '42501',
      message = format('%s holds issued 2026-27 5v5 editions and cannot be truncated.', tg_table_name);
  end if;
  return null;
end;
$$;

create trigger entity_metric_rankings_pair_edition_seal
  before insert or update or delete on public.entity_metric_rankings
  for each row execute function public.guard_ranking_pair_ranking_rows();
create trigger skater_composite_ratings_pair_edition_seal
  before insert or update or delete on public.skater_composite_ratings
  for each row execute function public.guard_ranking_pair_composite_rows();
create trigger entity_metric_rankings_pair_edition_seal_truncate
  before truncate on public.entity_metric_rankings
  for each statement execute function public.guard_ranking_pair_truncate();
create trigger skater_composite_ratings_pair_edition_seal_truncate
  before truncate on public.skater_composite_ratings
  for each statement execute function public.guard_ranking_pair_truncate();

-- Same body as 20261118160000 except the accepted mode list (adds manual_pair) and the edition seal.
create or replace function public.claim_ranking_publication_dispatch(
  p_season integer, p_date date, p_mode text, p_protect boolean, p_write_dates date[]
) returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  owner_id uuid;
  prior_date date;
  has_writer boolean;
  result text := 'claimed';
  why text;
begin
  if p_season is null or p_date is null or p_protect is null or p_mode is null
    or p_mode not in ('scheduled','manual_rankings','manual_composites','manual_pair') then
    raise exception 'Invalid Rankings dispatch claim';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  if p_mode = 'scheduled' then
    select prior_cutoff into prior_date from public.ranking_publication_dispatches
    where mode = 'scheduled' and season_id = p_season and target_date = p_date;
    if found then
      return jsonb_build_object('outcome','duplicate','id',null,'priorCutoff',prior_date);
    end if;
  end if;
  select exists (select 1 from public.ranking_publication_dispatches where status in ('running','ambiguous'))
    into has_writer;
  prior_date := public.latest_ranking_publication_cutoff(p_season);
  if has_writer then
    result := 'busy'; why := 'Another writer is active or requires reconciliation.';
  elsif (p_protect or p_mode = 'scheduled') and prior_date is null then
    result := 'protected'; why := 'No eligible complete marked pair establishes the served cutoff.';
  elsif p_mode = 'scheduled' and p_date <= prior_date then
    result := 'protected'; why := 'Target is already served or older.';
  elsif p_mode = 'scheduled' and (
    exists (select 1 from public.ranking_publications
      where season_id=p_season and snapshot_date=p_date and strength_state='5v5'
        and peer_group_type='all_skaters' and peer_group_key in ('all','all_skaters')
        and ((surface='entity_metric_rankings'
          and (window_type,window_size) in (('season',0),('last_5',5),('last_10',10),('last_20',20)))
          or (surface='skater_composite_ratings' and (window_type,window_size)=('season',0))))
    or exists (select 1 from public.entity_metric_rankings
      where season_id=p_season and snapshot_date=p_date and entity_type='skater'
        and strength_state='5v5' and peer_group_type='all_skaters' and peer_group_key='all'
        and (window_type,window_size) in (('season',0),('last_5',5),('last_10',10),('last_20',20)))
    or exists (select 1 from public.skater_composite_ratings
      where season_id=p_season and snapshot_date=p_date and (window_type,window_size)=('season',0)
        and strength_state='5v5' and peer_group_type='all_skaters' and peer_group_key='all_skaters')
  ) then
    result := 'protected'; why := 'Target contains publication markers or physical rows; reconcile before recovery.';
  elsif p_protect and p_mode <> 'scheduled' and (
    coalesce(cardinality(p_write_dates),0) = 0 or array_position(p_write_dates,null) is not null
    or exists (select 1 from unnest(p_write_dates) d where d <= prior_date)
    or exists (select 1 from public.ranking_publication_dispatches
      where season_id = p_season and mode = 'scheduled' and target_date = any(p_write_dates))
  ) then
    result := 'protected'; why := 'A manual target is unknown, already served or has a scheduled attempt.';
  elsif p_mode = 'manual_pair' and exists (
    select 1 from unnest(array_append(p_write_dates, p_date)) x where public.ranking_pair_date_issued(p_season, x)
  ) then
    result := 'protected'; why := 'This date was already issued; an edition date is never reissued. Publish a later date.';
  end if;
  if result = 'claimed' or p_mode = 'scheduled' then
    insert into public.ranking_publication_dispatches(season_id,target_date,mode,status,stage,prior_cutoff,reason,finished_at,evidence)
    values(p_season,p_date,p_mode,case when result='claimed' then 'running' else 'blocked' end,
      'claim',prior_date,why,case when result<>'claimed' then clock_timestamp() end,
      case when p_mode='scheduled' then '{}'::jsonb else jsonb_build_object('writeDates',p_write_dates) end)
    returning id into owner_id;
  end if;
  return jsonb_build_object('outcome',result,'id',case when result='claimed' then owner_id end,'priorCutoff',prior_date,'reason',why);
end;
$$;

-- The running pair claim, locked. Raises unless it is the running scheduled/manual_pair claim.
create function public.ranking_pair_claim(p_dispatch uuid) returns public.ranking_publication_dispatches
language plpgsql volatile security invoker set search_path = '' as $$
declare
  d public.ranking_publication_dispatches%rowtype;
begin
  select * into d from public.ranking_publication_dispatches where id = p_dispatch for update;
  if not found or d.season_id <> 20262027 or d.status <> 'running' or d.mode not in ('scheduled', 'manual_pair') then
    raise exception 'Atomic Rankings pair: % is not a running pair claim', p_dispatch;
  end if;
  return d;
end;
$$;

create schema rankings_internal;
revoke all on schema rankings_internal from public, anon, authenticated;
grant usage on schema rankings_internal to service_role;

create function rankings_internal.freeze_ranking_pair(p_dispatch uuid, p_player_ids bigint[], p_metric_keys text[])
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  d public.ranking_publication_dispatches%rowtype;
  n integer := coalesce(cardinality(p_player_ids), 0);
  m integer := coalesce(cardinality(p_metric_keys), 0);
  frozen timestamptz;
begin
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  if n not between 1 and 1000 or m not between 1 and 100
     or array_position(p_player_ids, null) is not null or array_position(p_metric_keys, null) is not null
     or (select count(distinct x) from unnest(p_player_ids) x) <> n
     or (select count(distinct x) from unnest(p_metric_keys) x) <> m then
    raise exception 'Atomic Rankings pair: invalid cohort or metric scope';
  end if;
  d := public.ranking_pair_claim(p_dispatch);
  if exists (select 1 from public.ranking_pair_stages where dispatch_id = p_dispatch) then
    raise exception 'Atomic Rankings pair: % already froze its scope', p_dispatch;
  end if;
  insert into public.ranking_pair_stages (dispatch_id, season_id, target_date, player_ids, metric_keys)
  values (p_dispatch, d.season_id, d.target_date,
    (select array_agg(x order by x) from unnest(p_player_ids) x),
    (select array_agg(x order by x) from unnest(p_metric_keys) x))
  returning frozen_at into frozen;
  return jsonb_build_object('dispatch', p_dispatch, 'cohort', n, 'metrics', m, 'frozenAt', frozen);
end;
$$;

create function public.freeze_ranking_pair(p_dispatch uuid, p_player_ids bigint[], p_metric_keys text[])
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select rankings_internal.freeze_ranking_pair(p_dispatch, p_player_ids, p_metric_keys);
$$;

create function rankings_internal.stage_ranking_pair_receipt(
  p_dispatch uuid, p_surface text, p_window_type text, p_window_size integer, p_methodology_version text,
  p_metric_set text[], p_expected_rows integer, p_db_written_rows integer,
  p_expected_entities integer, p_written_entities integer
) returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  s public.ranking_pair_stages%rowtype;
  n integer;
  m integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  perform public.ranking_pair_claim(p_dispatch);
  select * into s from public.ranking_pair_stages where dispatch_id = p_dispatch;
  if not found then raise exception 'Atomic Rankings pair: % has no frozen scope', p_dispatch; end if;
  n := cardinality(s.player_ids); m := cardinality(s.metric_keys);
  if nullif(trim(p_methodology_version), '') is null
     or p_expected_entities is distinct from n or p_written_entities is distinct from n
     or p_db_written_rows is distinct from p_expected_rows
     or ((p_surface = 'entity_metric_rankings'
          and (p_window_type, p_window_size) in (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20))
          and p_expected_rows = n * m
          and (select array_agg(x order by x) from unnest(p_metric_set) x) = s.metric_keys)
        or (p_surface = 'skater_composite_ratings' and (p_window_type, p_window_size) = ('season', 0)
          and p_expected_rows = n)) is not true then
    raise exception 'Atomic Rankings pair: % % receipt disagrees with the frozen scope', p_surface, p_window_type;
  end if;
  insert into public.ranking_pair_stage_receipts (dispatch_id, surface, window_type, window_size, methodology_version,
    expected_rows, db_written_rows, expected_entities, written_entities)
  values (p_dispatch, p_surface, p_window_type, p_window_size, p_methodology_version,
    p_expected_rows, p_db_written_rows, p_expected_entities, p_written_entities);
exception when unique_violation then
  raise exception 'Atomic Rankings pair: % % was already staged by this claim', p_surface, p_window_type;
end;
$$;

create function public.stage_ranking_pair_receipt(
  p_dispatch uuid, p_surface text, p_window_type text, p_window_size integer, p_methodology_version text,
  p_metric_set text[], p_expected_rows integer, p_db_written_rows integer,
  p_expected_entities integer, p_written_entities integer
) returns void language sql volatile security invoker set search_path = '' as $$
  select rankings_internal.stage_ranking_pair_receipt(p_dispatch, p_surface, p_window_type, p_window_size, p_methodology_version, p_metric_set, p_expected_rows, p_db_written_rows, p_expected_entities, p_written_entities);
$$;

create function public.publish_ranking_pair(p_dispatch uuid, p_season integer, p_date date)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  d public.ranking_publication_dispatches%rowtype;
  s public.ranking_pair_stages%rowtype;
  n integer;
  m integer;
  served date;
  w record;
  total bigint;
  scoped bigint;
  distinct_keys bigint;
  scored bigint;
  receipts integer;
  changed integer;
  published_at timestamptz;
  window_rows jsonb := '{}';
begin
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  d := public.ranking_pair_claim(p_dispatch);
  if d.season_id is distinct from p_season or d.target_date is distinct from p_date then
    raise exception 'Atomic Rankings pair: % is not the claim for %', p_dispatch, p_date;
  end if;
  select * into s from public.ranking_pair_stages where dispatch_id = p_dispatch;
  if not found then raise exception 'Atomic Rankings pair: % has no frozen scope', p_dispatch; end if;
  n := cardinality(s.player_ids); m := cardinality(s.metric_keys);
  served := public.latest_ranking_publication_cutoff(p_season);
  if d.prior_cutoff is null or served is distinct from d.prior_cutoff or p_date <= served
     or p_date > (statement_timestamp() at time zone 'UTC')::date then
    raise exception 'Atomic Rankings pair: served cutoff % differs from the claim (%) or % is not a newer past date',
      served, d.prior_cutoff, p_date;
  end if;
  if public.ranking_pair_date_issued(p_season, p_date) then
    raise exception 'Atomic Rankings pair: % was already issued; an edition date is never reissued', p_date;
  end if;

  -- Five staging receipts from this claim, each with database-confirmed counts (table check).
  select count(*) into receipts from public.ranking_pair_stage_receipts r
  where r.dispatch_id = p_dispatch and r.recorded_at >= s.frozen_at
    and ((r.surface = 'entity_metric_rankings'
          and (r.window_type, r.window_size) in (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20))
          and r.expected_rows = n * m)
      or (r.surface = 'skater_composite_ratings' and (r.window_type, r.window_size) = ('season', 0)
          and r.expected_rows = n));
  if receipts <> 5 then
    raise exception 'Atomic Rankings pair: % of 5 staging receipts recorded for %', receipts, p_date;
  end if;

  -- Physical rows: each window holds exactly the frozen cohort x metric set; nothing missing or extra.
  for w in select * from (values ('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)) v(t, sz) loop
    select count(*),
      count(*) filter (where e.entity_id = any(s.player_ids) and e.metric_key = any(s.metric_keys)),
      count(distinct (e.entity_id, e.metric_key)) filter (where e.entity_id = any(s.player_ids) and e.metric_key = any(s.metric_keys))
    into total, scoped, distinct_keys
    from public.entity_metric_rankings e
    where e.entity_type = 'skater' and e.season_id = p_season and e.snapshot_date = p_date
      and e.strength_state = '5v5' and e.window_type = w.t and e.window_size = w.sz
      and e.peer_group_type = 'all_skaters' and e.peer_group_key = 'all';
    if total <> n * m or scoped <> n * m or distinct_keys <> n * m then
      raise exception 'Atomic Rankings pair: % has % rows (% in scope, % distinct); expected %',
        w.t, total, scoped, distinct_keys, n * m;
    end if;
    window_rows := window_rows || jsonb_build_object(w.t, total);
  end loop;

  select count(*), count(*) filter (where c.player_id = any(s.player_ids)),
    count(distinct c.player_id) filter (where c.player_id = any(s.player_ids)), count(c.mcm_score)
  into total, scoped, distinct_keys, scored
  from public.skater_composite_ratings c
  where c.season_id = p_season and c.snapshot_date = p_date and c.strength_state = '5v5'
    and c.window_type = 'season' and c.window_size = 0
    and c.peer_group_type = 'all_skaters' and c.peer_group_key = 'all_skaters';
  if total <> n or scoped <> n or distinct_keys <> n or scored = 0 then
    raise exception 'Atomic Rankings pair: season composites have % rows (% in cohort, % distinct, % scored); expected %',
      total, scoped, distinct_keys, scored, n;
  end if;

  -- Only now are public markers created or changed: five rows, one statement.
  published_at := clock_timestamp();
  perform pg_catalog.set_config('rankings.pair_marker_writer', 'atomic', true);
  insert into public.ranking_publications as p (surface, season_id, snapshot_date, strength_state, window_type,
    window_size, peer_group_type, peer_group_key, metric_set, min_gp, min_toi_seconds, methodology_version, status,
    expected_rows, db_written_rows, expected_entities, written_entities, started_at, completed_at, updated_at)
  select r.surface, p_season, p_date, '5v5', r.window_type, r.window_size, 'all_skaters', 'all',
    case when r.surface = 'entity_metric_rankings' then s.metric_keys else '{}'::text[] end, 1, 300,
    r.methodology_version, 'complete', r.expected_rows, r.db_written_rows, n, n,
    -- Windows count from the freeze; the composite starts at the publish instant, so the reader's
    -- rule (window completed_at <= composite started_at) holds for this one transaction.
    case when r.surface = 'skater_composite_ratings' then published_at else s.frozen_at end,
    published_at, published_at
  from public.ranking_pair_stage_receipts r where r.dispatch_id = p_dispatch
  on conflict (surface, season_id, snapshot_date, strength_state, window_type, window_size, peer_group_type, peer_group_key)
  do update set metric_set = excluded.metric_set, min_gp = excluded.min_gp, min_toi_seconds = excluded.min_toi_seconds,
    methodology_version = excluded.methodology_version, status = excluded.status,
    expected_rows = excluded.expected_rows, db_written_rows = excluded.db_written_rows,
    expected_entities = excluded.expected_entities, written_entities = excluded.written_entities,
    started_at = excluded.started_at, completed_at = excluded.completed_at, updated_at = excluded.updated_at
  where p.status <> 'complete';
  get diagnostics changed = row_count;
  perform pg_catalog.set_config('rankings.pair_marker_writer', '', true);
  if changed <> 5 then
    raise exception 'Atomic Rankings pair: % public markers written; expected 5', changed;
  end if;
  if public.latest_ranking_publication_cutoff(p_season) is distinct from p_date then
    raise exception 'Atomic Rankings pair: the served cutoff did not become %', p_date;
  end if;

  update public.ranking_publication_dispatches
    set stage = 'atomic_publish', updated_at = published_at,
      evidence = evidence || jsonb_build_object('publishToken', published_at, 'cohort', n,
        'metrics', m, 'rankingRows', window_rows, 'compositeRows', n),
      events = events || jsonb_build_array(jsonb_build_object('at', published_at, 'stage', 'atomic_publish',
        'status', 'running', 'servedCutoff', p_date, 'priorCutoff', d.prior_cutoff))
  where id = p_dispatch;
  return jsonb_build_object('published', p_date, 'priorCutoff', d.prior_cutoff, 'publishToken', published_at,
    'cohort', n, 'metrics', m, 'rankingRows', window_rows, 'compositeRows', n);
end;
$$;

create function public.rollback_ranking_pair(p_dispatch uuid, p_token timestamptz, p_evidence jsonb)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  d public.ranking_publication_dispatches%rowtype;
  served date;
  restored date;
  changed integer;
  recorded timestamptz;
  rollback_id uuid;
begin
  if p_dispatch is null or p_token is null or jsonb_typeof(p_evidence) is distinct from 'object'
     or nullif(trim(p_evidence->>'operator'), '') is null
     or nullif(trim(p_evidence->>'receipt'), '') is null then
    raise exception 'Rankings pair rollback needs the publishing claim, its publish token, operator and receipt';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  if exists (select 1 from public.ranking_publication_dispatches where status in ('running', 'ambiguous')) then
    raise exception 'Rankings pair rollback refused: a writer is active or requires reconciliation';
  end if;
  select * into d from public.ranking_publication_dispatches where id = p_dispatch for update;
  if not found or d.mode not in ('scheduled', 'manual_pair') or d.status <> 'complete'
     or d.prior_cutoff is null or d.evidence ? 'rolledBackAt'
     or (d.evidence->>'publishToken')::timestamptz is distinct from p_token then
    raise exception 'Rankings pair rollback refused: % is not a completed pair publish with this token', p_dispatch;
  end if;
  served := public.latest_ranking_publication_cutoff(d.season_id);
  if served is distinct from d.target_date then
    raise exception 'Rankings pair rollback refused: the served cutoff is %, not %', served, d.target_date;
  end if;

  recorded := clock_timestamp();
  perform pg_catalog.set_config('rankings.pair_marker_writer', 'atomic', true);
  -- All five must still carry the token in both completed_at and updated_at (unchanged since publish).
  update public.ranking_publications r
    set status = 'writing', completed_at = null, updated_at = recorded
  where r.season_id = d.season_id and r.snapshot_date = d.target_date and r.strength_state = '5v5'
    and r.peer_group_type = 'all_skaters' and r.peer_group_key = 'all' and r.status = 'complete'
    and r.completed_at = p_token and r.updated_at = p_token
    and ((r.surface = 'entity_metric_rankings'
          and (r.window_type, r.window_size) in (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)))
      or (r.surface = 'skater_composite_ratings' and (r.window_type, r.window_size) = ('season', 0)));
  get diagnostics changed = row_count;
  perform pg_catalog.set_config('rankings.pair_marker_writer', '', true);
  if changed <> 5 then
    raise exception 'Rankings pair rollback refused: % of 5 markers carry the publish token', changed;
  end if;
  restored := public.latest_ranking_publication_cutoff(d.season_id);
  if restored is distinct from d.prior_cutoff then
    raise exception 'Rankings pair rollback refused: the served cutoff would be %, not the recorded prior %',
      restored, d.prior_cutoff;
  end if;

  update public.ranking_publication_dispatches
    set evidence = evidence || jsonb_build_object('rolledBackAt', recorded), updated_at = recorded,
      events = events || jsonb_build_array(jsonb_build_object('at', recorded, 'stage', 'rollback',
        'status', 'complete', 'servedCutoff', restored))
  where id = p_dispatch;
  insert into public.ranking_publication_dispatches
    (season_id, target_date, mode, status, stage, prior_cutoff, reason, finished_at, evidence, events)
  values (d.season_id, d.target_date, 'rollback', 'complete', 'rollback', d.target_date, p_evidence->>'receipt', recorded,
    jsonb_build_object('rollback', p_evidence, 'publishDispatch', p_dispatch, 'publishToken', p_token,
      'restoredCutoff', restored),
    jsonb_build_array(jsonb_build_object('at', recorded, 'stage', 'rollback', 'status', 'complete',
      'from', d.target_date, 'to', restored)))
  returning id into rollback_id;
  return jsonb_build_object('rolledBack', d.target_date, 'servedCutoff', restored, 'id', rollback_id);
end;
$$;

revoke execute on function public.ranking_pair_date_issued(integer, date), public.guard_ranking_pair_ranking_rows(),
  public.guard_ranking_pair_composite_rows(), public.guard_ranking_pair_truncate() from public, anon, authenticated;
-- The claim and publish RPCs run as the invoker and call the issued check; the triggers are definers.
grant execute on function public.ranking_pair_date_issued(integer, date) to service_role;
revoke execute on function rankings_internal.freeze_ranking_pair(uuid, bigint[], text[]),
  rankings_internal.stage_ranking_pair_receipt(uuid, text, text, integer, text, text[], integer, integer, integer, integer),
  public.guard_ranking_pair_markers(),
  public.ranking_pair_claim(uuid),
  public.freeze_ranking_pair(uuid, bigint[], text[]),
  public.stage_ranking_pair_receipt(uuid, text, text, integer, text, text[], integer, integer, integer, integer),
  public.publish_ranking_pair(uuid, integer, date),
  public.rollback_ranking_pair(uuid, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function rankings_internal.freeze_ranking_pair(uuid, bigint[], text[]),
  rankings_internal.stage_ranking_pair_receipt(uuid, text, text, integer, text, text[], integer, integer, integer, integer),
  public.ranking_pair_claim(uuid),
  public.freeze_ranking_pair(uuid, bigint[], text[]),
  public.stage_ranking_pair_receipt(uuid, text, text, integer, text, text[], integer, integer, integer, integer),
  public.publish_ranking_pair(uuid, integer, date),
  public.rollback_ranking_pair(uuid, timestamptz, jsonb) to service_role;
