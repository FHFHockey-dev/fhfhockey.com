-- Rolling catch-up, part 2 of 2: queue, detection, commit, sweep. DRAFT, NOT APPLIED. Applying it needs TJ's own approval (G5).
-- PRD tasks/TASKS/prd-job278-nightly-rolling-catchup.md. Needs 20261222100000. Works whether or not
-- 20261207100000_rolling_stamp_integrity.sql is applied (G3). Installed in mode 'off': nothing runs until an operator
-- calls rolling_catchup.set_mode. service_role gets EXECUTE on the public.rolling_catchup_* functions and nothing else.
--
-- One active unit per player and season. A commit is one transaction: fencing, gates, input drift, comparison, preimages,
-- pair writes, orphan deletes and progress. PostgreSQL compares typed values, over exactly the keys the producer emits.
--
-- Rollback: supabase/tests/rolling_catchup_queue_rollback.sql.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '60s';

create table rolling_catchup.settings (
  id boolean primary key default true check (id),
  mode text not null default 'off' check (mode in ('off', 'shadow', 'write')),
  seeded_season integer,
  acknowledged_ticks bigint not null default 0,
  -- capture_state() when capture was last known good. A different value means triggers or functions were altered since.
  capture_state text,
  changed_by text,
  changed_at timestamptz not null default pg_catalog.clock_timestamp()
);
insert into rolling_catchup.settings default values;
-- One row, id = true. Updates still say "where id": the hosted API role refuses any UPDATE or DELETE without a WHERE.

create table rolling_catchup.units (
  unit_id bigint generated always as identity primary key,
  player_id bigint not null,
  season integer not null,
  -- current: recompute this player's rows from from_date. approval: a change this job may not process by itself (an
  -- earlier season, a truncated input). While one is open, the player's current unit is held.
  kind text not null default 'current' check (kind in ('current', 'approval')),
  generation integer not null default 1,
  from_date date not null,
  reasons text[] not null,
  first_seq bigint,
  last_seq bigint,
  state text not null check (state in ('pending', 'claimed', 'deferred_k1', 'needs_approval', 'absorbed_without_approval',
    'failed', 'shadow_done', 'done', 'skipped_noop')),
  approved boolean not null default false,
  -- Any part of this unit was compared in shadow mode, so its progress stands for no write. The first write tick resets it.
  shadowed boolean not null default false,
  progress_date date,
  lease_token bigint not null default 0,
  lease_expires_at timestamptz,
  claimed_run uuid,
  claimed_at timestamptz,
  claim_generation integer,
  read_snapshot pg_snapshot,
  error_attempts integer not null default 0,
  errors_today integer not null default 0,
  error_day date,
  planned_stops integer not null default 0,
  stops_without_progress integer not null default 0,
  rows_written integer not null default 0,
  rows_noop integer not null default 0,
  rows_deleted integer not null default 0,
  last_error text,
  git_sha text,
  closure_sha text,
  detected_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  completed_at timestamptz,
  check ((state = 'claimed') = (lease_expires_at is not null))
);
create unique index units_active_idx on rolling_catchup.units (player_id, season, kind)
  where state not in ('done', 'skipped_noop');
create index units_finished_idx on rolling_catchup.units (completed_at) where state in ('done', 'skipped_noop');
create index units_claim_idx on rolling_catchup.units (from_date, player_id) where state = 'pending' and kind = 'current';

create table rolling_catchup.runner (
  id boolean primary key default true check (id),
  run_id uuid,
  lease_expires_at timestamptz
);
insert into rolling_catchup.runner default values;

create table rolling_catchup.ticks (
  run_id uuid primary key,
  tick_day date not null,
  mode text not null,
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  finished_at timestamptz,
  outcome text check (outcome in ('success', 'continued', 'skipped', 'failure')),
  stop_reason text,
  error text,
  git_sha text,
  closure_sha text,
  high_water bigint,
  -- Set by a check for other writers that found nothing. Without it a tick cannot count as caught up.
  outputs_clean_at timestamptz,
  counts_before jsonb,
  counts_after jsonb,
  telemetry jsonb
);
create index ticks_day_idx on rolling_catchup.ticks (tick_day, started_at);

-- Durable source evidence: one content hash per player and date (and per team and date for the schedule). Dates before
-- the current season collapse into 0001-01-01. A deletion is a stored date with no live row.
-- output: the stamps of the pairs a commit left or verified on a date. A date whose stamps differ was written by another job.
create table rolling_catchup.input_fingerprints (
  scope text not null check (scope in ('player', 'team', 'output')),
  scope_id bigint not null,
  season integer not null,
  game_date date not null,
  fp bigint not null,
  primary key (scope, scope_id, season, game_date)
);
create table rolling_catchup.claim_fingerprints (
  unit_id bigint not null references rolling_catchup.units on delete cascade,
  game_date date not null,
  fp bigint not null,
  primary key (unit_id, game_date)
);

-- By content: the schedule once per version, and each player's earlier seasons once until they change.
create table rolling_catchup.retained_shared (
  sha256 text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  body bytea not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  last_used_at timestamptz not null default pg_catalog.clock_timestamp()
);
create table rolling_catchup.retained_inputs (
  unit_id bigint not null,
  lease_token bigint not null,
  run_id uuid not null,
  -- Lineage: the producer closure cannot see the input recorder, so its version is stamped beside it.
  recorder text not null,
  git_sha text,
  closure_sha text,
  read_snapshot pg_snapshot,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  shared text[] not null,
  body bytea not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (unit_id, lease_token)
);
create table rolling_catchup.preimages (
  id bigint generated always as identity primary key,
  run_id uuid not null,
  unit_id bigint not null,
  lease_token bigint not null,
  player_id bigint not null,
  game_date date not null,
  strength_state text not null,
  action text not null check (action in ('insert', 'update', 'repair', 'delete')),
  metrics jsonb,
  support jsonb,
  written_at timestamptz not null,
  restored_at timestamptz,
  -- Set when a restore found the pair rewritten since. It stays out of later restore calls and still blocks the rollback.
  conflict_at timestamptz,
  restored_by text
);
create index preimages_run_idx on rolling_catchup.preimages (run_id, lease_token);
create table rolling_catchup.shadow_diffs (
  id bigint generated always as identity primary key,
  run_id uuid not null,
  unit_id bigint not null,
  lease_token bigint not null,
  seeded boolean not null,
  player_id bigint not null,
  game_date date not null,
  strength_state text not null,
  action text not null,
  changed text[],
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);
create index shadow_diffs_run_idx on rolling_catchup.shadow_diffs (run_id);

create table rolling_catchup.sweeps (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('daily', 'reconcile')),
  season integer not null,
  day date not null,
  phase text not null default 'waiting' check (phase in ('waiting', 'teams', 'players', 'done')),
  -- A failure tick is visible before its import commits. The comparison waits until every transaction that was open when
  -- the tick count was read has ended.
  barrier xid8 not null,
  tick_target bigint not null default 0,
  next_id bigint not null default 0,
  compared integer not null default 0,
  mismatched integer not null default 0,
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  finished_at timestamptz
);
create unique index sweeps_one_open_idx on rolling_catchup.sweeps (kind) where phase <> 'done';
create unique index sweeps_daily_idx on rolling_catchup.sweeps (day) where kind = 'daily';

create function rolling_catchup.season_start(p_season integer) returns date
language sql immutable set search_path = '' as $$ select make_date(p_season / 10000, 9, 1) $$;

create function rolling_catchup.failure_ticks() returns bigint
language sql volatile set search_path = '' as $$
  select case when is_called then last_value else 0 end from rolling_catchup.capture_double_failure_seq
$$;

-- complete: every change since the seed was captured, or has been reconciled against the source tables.
create function rolling_catchup.coverage(p_season integer) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  why text[] := '{}';
  problems text[];
  lost bigint;
  open_markers integer;
begin
  begin
    problems := rolling_catchup.capture_problems();
    lost := rolling_catchup.failure_ticks() - (select acknowledged_ticks from rolling_catchup.settings);
  exception when others then
    return jsonb_build_object('status', 'unknown', 'reasons', jsonb_build_array('capture_health_unreadable:' || sqlstate));
  end;
  if cardinality(problems) > 0 then why := why || ('capture_not_installed:' || array_to_string(problems[1:5], ',')); end if;
  if lost > 0 then why := why || ('unrecorded_failures:' || lost); end if;
  if (select seeded_season from rolling_catchup.settings) is distinct from p_season then why := why || 'season_not_seeded'::text; end if;
  if cardinality(why) > 0 then return jsonb_build_object('status', 'unknown', 'reasons', to_jsonb(why)); end if;
  select count(*) into open_markers from rolling_catchup.missed_work where resolved_at is null;
  if open_markers > 0 then
    return jsonb_build_object('status', 'degraded', 'reasons', jsonb_build_array('missed_work:' || open_markers));
  end if;
  return jsonb_build_object('status', 'complete', 'reasons', '[]'::jsonb);
end $$;

-- Null when every gate is open, else the planned-stop reason (FR-15). p_lock is used inside a commit: it holds the
-- daily chain's rows and the Rankings claim lock, in shared mode and without waiting, until that commit ends.
create function rolling_catchup.gate(p_day date, p_lock boolean) returns text
language plpgsql volatile set search_path = '' as $$
declare
  scope text := 'daily_incremental:' || p_day;
  -- The blocking stages of ROLLING_FORGE_PIPELINE_ORDER; a unit test keeps the two lists equal.
  blocking text[] := array['core_entity_freshness', 'upstream_skater_sources', 'contextual_builders', 'rolling_player_recompute',
    'projection_input_ingest', 'projection_relationship_build', 'projection_derived_build', 'projection_execution'];
  held integer;
begin
  if p_lock then
    if not pg_catalog.pg_try_advisory_xact_lock_shared(1481197138, 20261118) then return 'gate:rankings'; end if;
    select count(*) into held from (select 1 from public.projection_pipeline_state
      where pipeline_key = 'rolling_forge_pipeline' and scope_key = scope for share skip locked) x;
    if held <> (select count(*) from public.projection_pipeline_state
      where pipeline_key = 'rolling_forge_pipeline' and scope_key = scope) then return 'gate:daily_chain_open'; end if;
  end if;
  if exists (select 1 from public.projection_pipeline_state where pipeline_key = 'rolling_forge_pipeline'
      and scope_key = scope and status <> 'complete')
    or (select count(*) from public.projection_pipeline_state where pipeline_key = 'rolling_forge_pipeline'
      and scope_key = scope and operation_key = any (blocking)) <> cardinality(blocking) then
    return 'gate:daily_chain_open';
  end if;
  -- A live lease only: a worker that died leaves its row running for ever, and only an operator would clear it.
  if exists (select 1 from public.projection_pipeline_state where operation_key like 'projection\_execution%' and status = 'running'
      and lease_expires_at > pg_catalog.clock_timestamp()) then
    return 'gate:forge';
  end if;
  if exists (select 1 from public.ranking_publication_dispatches where status in ('running', 'ambiguous')) then
    return 'gate:rankings';
  end if;
  return null;
end $$;

-- Which players each change reaches, from which date. Superset by design: an unaffected player ends as a no-op.
create function rolling_catchup.map_changes(p_seqs bigint[], p_season integer, p_player bigint default null)
returns table (seq bigint, player_id bigint, from_date date, kind text, reason text)
language sql stable set search_path = '' as $$
  with c as (select l.* from rolling_catchup.change_log l where l.seq = any (p_seqs) and l.op <> 'truncate'),
  direct as (
    select c.seq, c.source, p.id as player_id, d.day
    from c cross join lateral (select c.player_id as id union select c.old_player_id) p
      cross join lateral (values (c.old_date), (c.new_date)) d(day)
    where (c.source = 'wgo_skater_stats' or c.source like 'nst\_gamelog\_%') and p.id is not null and d.day is not null
  ), schedule as (
    select c.seq, c.source, c.game_id, t.team, d.day, rolling_catchup.season_of(d.day) as season
    from c cross join lateral (select c.team_id as team union select c.other_team_id
        union select c.old_team_id union select c.old_other_team_id) t
      cross join lateral (values (c.old_date), (c.new_date)) d(day)
    where c.source = 'games' and t.team is not null and d.day is not null
  ), context as (
    -- Lines, power play and its clock only describe one game, so they matter only to players with a row for that game.
    select c.seq, c.source, w.player_id::bigint as player_id, w.date as day
    from c join public.wgo_skater_stats w on w.game_id = c.game_id
    where (c.source = 'lineCombinations' and w.player_id = any (c.members))
      or (c.source = 'powerPlayCombinations' and w.player_id = c.player_id)
      or c.source in ('pp_team_game_clock', 'games')
  ), reached as (
    select * from direct
    union select * from context
    union select s.seq, s.source, r.player_id, s.day from schedule s
      join lateral (select distinct m.player_id from public.rolling_player_game_metrics m
        where m.season = s.season and m.team_id = s.team) r on true
    union select s.seq, s.source, p.id, s.day from schedule s join public.players p on p.team_id = s.team where s.season >= p_season
    union select c.seq, c.source, c.player_id, rolling_catchup.season_start(p_season) from c where c.source = 'players'
  )
  select r.seq, r.player_id, case when r.day >= rolling_catchup.season_start(p_season) then r.day else rolling_catchup.season_start(p_season) end,
    case when r.day >= rolling_catchup.season_start(p_season) then 'current' else 'approval' end,
    case when r.day >= rolling_catchup.season_start(p_season) then r.source else 'earlier_season:' || r.source end
  from reached r
  where (p_player is null or r.player_id = p_player)
    -- An earlier line has no way into this season's rows.
    and (r.day >= rolling_catchup.season_start(p_season) or r.source <> 'lineCombinations')
    and (exists (select 1 from public.wgo_skater_stats w where w.player_id = r.player_id
          and w.date >= greatest(r.day, rolling_catchup.season_start(p_season)))
      or exists (select 1 from public.rolling_player_game_metrics m where m.player_id = r.player_id
          and m.game_date >= greatest(r.day, rolling_catchup.season_start(p_season)))
      or exists (select 1 from public.rolling_player_metric_support_payloads s where s.player_id = r.player_id
          and s.game_date >= greatest(r.day, rolling_catchup.season_start(p_season))))
$$;

-- FR-7, FR-7a: one active unit per player and kind; a later change widens it, moves progress back and bumps the generation.
create function rolling_catchup.enqueue(p_season integer, p_player bigint, p_kind text, p_from date, p_reasons text[],
  p_first bigint, p_last bigint, p_approved boolean default false) returns void
language sql volatile set search_path = '' as $$
  insert into rolling_catchup.units as u (player_id, season, kind, from_date, reasons, first_seq, last_seq, state, approved)
  values (p_player, p_season, p_kind, p_from, p_reasons, p_first, p_last,
    case when p_kind = 'approval' then 'needs_approval' else 'pending' end, p_approved)
  on conflict (player_id, season, kind) where state not in ('done', 'skipped_noop') do update set
    generation = u.generation + 1,
    from_date = least(u.from_date, excluded.from_date),
    reasons = array(select distinct x from unnest(u.reasons || excluded.reasons) x order by x),
    first_seq = coalesce(least(u.first_seq, excluded.first_seq), u.first_seq, excluded.first_seq),
    last_seq = coalesce(greatest(u.last_seq, excluded.last_seq), u.last_seq, excluded.last_seq),
    approved = u.approved or excluded.approved,
    progress_date = case when excluded.from_date <= u.progress_date then excluded.from_date - 1 else u.progress_date end,
    -- A claimed unit stays claimed: its next commit is refused because the generation moved. A failed one has new inputs.
    state = case when u.state in ('claimed', 'needs_approval', 'absorbed_without_approval') then u.state else 'pending' end,
    error_attempts = case when u.state = 'failed' then 0 else u.error_attempts end,
    errors_today = case when u.state = 'failed' then 0 else u.errors_today end,
    updated_at = pg_catalog.clock_timestamp()
$$;

create function rolling_catchup.fingerprint_players(p_players bigint[], p_season integer)
returns table (player_id bigint, game_date date, fp bigint)
language plpgsql stable set search_path = '' set extra_float_digits = 1 set datestyle = 'ISO, YMD' as $$
declare
  parts text := '';
  w record;
begin
  for w in select table_name, shape, columns from rolling_catchup.watched_tables where shape in ('wgo', 'nst_counts', 'nst_rates', 'nst_counts_oi') order by table_name
  loop
    parts := parts || format(' union all select t.player_id::bigint, t.%I, pg_catalog.hashtextextended(%L || row(%s)::text, 0) from public.%I t where t.player_id = any ($1)',
      case when w.shape = 'wgo' then 'date' else 'date_scraped' end, w.table_name,
      (select string_agg(format('t.%I', c), ', ') from unnest(w.columns) c), w.table_name);
  end loop;
  return query execute 'with own as (select w.player_id::bigint as player_id, w.date as day, w.game_id from public.wgo_skater_stats w where w.player_id = any ($1)),
    part(player_id, day, h) as (
      select o.player_id, o.day, pg_catalog.hashtextextended(''game'' || row(g.id, g.date, g."seasonId", g.type, g."homeTeamId", g."awayTeamId")::text, 0) from own o join public.games g on g.id = o.game_id
      union all select o.player_id, o.day, pg_catalog.hashtextextended(''line'' || row(l."teamId", array_position(l.forwards, o.player_id), array_position(l.defensemen, o.player_id), array_position(l.goalies, o.player_id))::text, 0) from own o join public."lineCombinations" l on l."gameId" = o.game_id
      union all select o.player_id, o.day, pg_catalog.hashtextextended(''pp'' || row(p.unit, p."PPTOI", p.pp_share_of_team, p.pp_unit_usage_index, p.pp_unit_relative_toi, p.pp_vs_unit_avg)::text, 0) from own o join public."powerPlayCombinations" p on p."gameId" = o.game_id and p."playerId" = o.player_id
      union all select o.player_id, o.day, pg_catalog.hashtextextended(''clock'' || row(k.team_id, k.availability, k.clock_seconds, k.unavailable_reason)::text, 0) from own o join public.pp_team_game_clock k on k.game_id = o.game_id'
    || parts || ')
    select player_id, case when day >= $2 then day else date ''0001-01-01'' end, pg_catalog.hashtextextended(string_agg(h::text, '','' order by h), 0)
    from part group by 1, 2' using p_players, rolling_catchup.season_start(p_season);
end $$;

-- The schedule a team's availability counts from: regular-season games by date.
create function rolling_catchup.fingerprint_teams(p_season integer) returns table (team_id bigint, game_date date, fp bigint)
language sql stable set search_path = '' as $$
  select t.team::bigint, case when g.date >= rolling_catchup.season_start(p_season) then g.date else date '0001-01-01' end,
    pg_catalog.hashtextextended(string_agg(g.id || ':' || g.date || ':' || g."seasonId", ',' order by g.id), 0)
  from public.games g cross join lateral (values (g."homeTeamId"), (g."awayTeamId")) t(team)
  where g.type is null or g.type = 2 group by 1, 2
$$;

-- One hash per player and date over the stamps of both tables. idx_rpgm_latest_snapshot_lookup covers the metrics half; the
-- support half reads small heap rows, because the payload itself is stored out of line.
create function rolling_catchup.output_stamps(p_season integer, p_from date, p_through date, p_player bigint default null)
returns table (player_id bigint, game_date date, fp bigint) language sql stable set search_path = '' as $$
  select x.player_id, x.game_date, pg_catalog.hashtextextended(string_agg(x.part || x.strength_state || ':' || extract(epoch from x.updated_at), ',' order by x.part, x.strength_state), 0)
  from (select 'm' as part, m.player_id, m.game_date, m.strength_state, m.updated_at from public.rolling_player_game_metrics m
      where m.season = p_season and m.game_date between p_from and p_through and (p_player is null or m.player_id = p_player)
    union all select 's', s.player_id, s.game_date, s.strength_state, s.updated_at from public.rolling_player_metric_support_payloads s
      where s.season = p_season and s.game_date between p_from and p_through and (p_player is null or s.player_id = p_player)) x
  group by 1, 2
$$;

create function rolling_catchup.counts(p_season integer, p_day date) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  by_state jsonb;
  unresolved integer;
  runnable integer;
  unconsumed integer;
  cover jsonb := rolling_catchup.coverage(p_season);
  mode_now text := (select mode from rolling_catchup.settings);
  progressed boolean;
  held_yesterday boolean;
  killed integer;
begin
  -- A held day: ticks ran, a gate stopped each of them, and none did any player work.
  select coalesce(bool_or(t.tick_day = p_day and (t.telemetry->>'playersProcessed')::integer > 0), false),
      coalesce(bool_or(t.tick_day = p_day - 1 and t.stop_reason ~ '(gate:|k1_)'), false)
        and not coalesce(bool_or(t.tick_day = p_day - 1 and (t.telemetry->>'playersProcessed')::integer > 0), false),
      count(*) filter (where t.tick_day = p_day and t.stop_reason = 'killed')
    into progressed, held_yesterday, killed from rolling_catchup.ticks t where t.tick_day between p_day - 1 and p_day;
  select jsonb_object_agg(s, coalesce(n, 0)) into by_state
  from unnest(array['pending', 'claimed', 'deferred_k1', 'needs_approval', 'absorbed_without_approval', 'failed', 'shadow_done']) s
    left join (select state, count(*) n from rolling_catchup.units where state not in ('done', 'skipped_noop') group by 1) u on u.state = s;
  by_state := by_state || jsonb_build_object('parked_reads', (select count(*) from rolling_catchup.units
    where state = 'failed' and last_error in ('repeat_input_changed', 'repeat_input_reordered')));
  -- shadow_done is recorded work, not caught-up work, once writes are on.
  select count(*) into unresolved from rolling_catchup.units
    where state not in ('done', 'skipped_noop') and not (state = 'shadow_done' and mode_now = 'shadow');
  select count(*) into runnable from rolling_catchup.claimable(p_season, p_day);
  select count(*) into unconsumed from (select 1 from rolling_catchup.change_log where consumed_at is null limit 100000) x;
  return jsonb_build_object('mode', mode_now, 'by_state', by_state, 'unresolved', unresolved, 'runnable', runnable, 'unconsumed_changes', unconsumed,
    'runnable_exhausted', runnable = 0 and unconsumed = 0, 'coverage', cover,
    'progressed_today', progressed, 'held_yesterday', held_yesterday, 'killed_ticks', killed,
    'caught_up', unresolved = 0 and unconsumed = 0 and cover->>'status' = 'complete');
end $$;

-- Units a tick may take now, in stable order: earliest date, then player. A unit that keeps stopping without progress
-- goes behind the others so it cannot starve them.
create function rolling_catchup.claimable(p_season integer, p_day date) returns table (unit_id bigint, ordinal bigint)
language sql stable set search_path = '' as $$
  select u.unit_id, row_number() over (order by u.stops_without_progress >= 3, u.from_date, u.player_id)
  from rolling_catchup.units u
  where u.kind = 'current' and u.season = p_season and u.state = 'pending'
    and not (u.error_day is not distinct from p_day and u.errors_today >= 2)
    and not exists (select 1 from rolling_catchup.units a where a.player_id = u.player_id and a.season = u.season
      and a.kind = 'approval' and a.state in ('needs_approval', 'absorbed_without_approval'))
    -- A skater listed as a goalie would lose every row. That needs a person, not a delete.
    and not exists (select 1 from public.players p where p.id = u.player_id and p.position = 'G')
$$;

create function rolling_catchup.require_runner(p_run uuid) returns void
language plpgsql volatile set search_path = '' as $$
begin
  if not exists (select 1 from rolling_catchup.runner where run_id = p_run and lease_expires_at > pg_catalog.clock_timestamp()) then
    raise exception using errcode = 'P0001', message = 'ROLLING_CATCHUP_RUNNER_LOST';
  end if;
end $$;

create function public.rolling_catchup_begin_tick(p_run uuid, p_mode text, p_season integer, p_lease_seconds integer, p_git_sha text, p_closure_sha text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  today date := (pg_catalog.clock_timestamp() at time zone 'UTC')::date;
  configured text;
  refusal text;
  before_counts jsonb;
  killed_now integer;
begin
  select mode into configured from rolling_catchup.settings for update;
  if p_mode not in ('shadow', 'write') or p_season is null or p_lease_seconds not between 1 and 600 then raise exception 'Invalid tick request'; end if;
  -- A tick that never finished and whose lease is gone was killed. Nobody else would record that.
  update rolling_catchup.ticks t set finished_at = pg_catalog.clock_timestamp(), outcome = 'failure', stop_reason = 'killed', error = 'The tick ended without finishing: its function was killed or lost.'
  where t.finished_at is null and not exists (select 1 from rolling_catchup.runner r where r.run_id = t.run_id and r.lease_expires_at > pg_catalog.clock_timestamp());
  -- The caller raises the alarm for these, whichever day they belong to: a killed last tick has no later one that day.
  get diagnostics killed_now = row_count;
  if configured = 'off' then refusal := 'mode_off';
  elsif p_mode <> configured then refusal := 'mode_not_enabled';
  elsif exists (select 1 from rolling_catchup.runner where lease_expires_at > pg_catalog.clock_timestamp()) then refusal := 'runner_busy';
  elsif (select count(*) from rolling_catchup.ticks where tick_day = today and outcome is distinct from 'skipped') >= 12 then refusal := 'tick_ceiling';
  elsif (select count(*) = 2 and bool_and(outcome = 'failure' and error is not null) from (select outcome, error from rolling_catchup.ticks
      where tick_day = today and outcome is distinct from 'skipped' order by started_at desc limit 2) last_two) then refusal := 'circuit_breaker';
  end if;
  if refusal is null then
    update rolling_catchup.runner set run_id = p_run, lease_expires_at = pg_catalog.clock_timestamp() + make_interval(secs => p_lease_seconds) where id;
    -- The first write tick replays every unit shadow touched, finished or not, from its first date.
    if configured = 'write' then
      update rolling_catchup.units set state = 'pending', shadowed = false, progress_date = null, generation = generation + 1, lease_expires_at = null, claimed_run = null,
        error_attempts = 0, errors_today = 0, rows_written = 0, rows_noop = 0, rows_deleted = 0, updated_at = pg_catalog.clock_timestamp()
      where shadowed and state not in ('done', 'skipped_noop');
    end if;
    -- Triggers altered since the last look, even if they are fine now: whatever happened in between was not logged.
    if (select seeded_season from rolling_catchup.settings) is not null
      and (select capture_state from rolling_catchup.settings) is distinct from rolling_catchup.capture_state() then
      insert into rolling_catchup.missed_work (source, op, failure_text) values ('*', 'capture_altered', 'A capture trigger or function was altered since the last tick.');
      update rolling_catchup.settings set capture_state = rolling_catchup.capture_state() where id;
    end if;
  end if;
  before_counts := rolling_catchup.counts(p_season, today);
  insert into rolling_catchup.ticks (run_id, tick_day, mode, git_sha, closure_sha, counts_before, high_water, outcome, stop_reason, finished_at)
  values (p_run, today, p_mode, p_git_sha, p_closure_sha, before_counts, (select max(seq) from rolling_catchup.change_log),
    case when refusal is not null then 'skipped' end, refusal, case when refusal is not null then pg_catalog.clock_timestamp() end);
  return jsonb_build_object('started', refusal is null, 'reason', refusal, 'day', today, 'killedFound', killed_now, 'highWater', coalesce((select high_water from rolling_catchup.ticks where run_id = p_run), 0)::text, 'counts', before_counts);
end $$;

-- Detection (FR-3, 4, 6, 7, 8): consuming changes and enqueueing their units is this one transaction.
create function public.rolling_catchup_consume_changes(p_run uuid, p_season integer, p_limit integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  picked bigint[];
  zero bigint[];
  live bigint[];
  enqueued integer := 0;
  absorbed integer;
  item record;
begin
  perform rolling_catchup.require_runner(p_run);
  if p_limit not between 1 and 50000 then raise exception 'Invalid limit'; end if;
  select array_agg(x.seq order by x.seq) into picked from (select seq from rolling_catchup.change_log where consumed_at is null order by seq limit p_limit for update skip locked) x;
  if picked is not null then
    -- A replace writes delete then insert in one transaction. Equal first and last content of one key is not a change.
    -- Only within one transaction: across transactions a reader may have used the value in between.
    select coalesce(array_agg(s), '{}') into zero from (
      select unnest(array_agg(l.seq)) as s from rolling_catchup.change_log l where l.seq = any (picked) and l.op <> 'truncate'
        -- A transaction this batch cuts in two is not netted.
        and not exists (select 1 from rolling_catchup.change_log a where a.consumed_at is null and a.seq > picked[cardinality(picked)] and a.xid = l.xid)
      group by l.source, l.xid::text, l.player_id, l.game_id, l.team_id, coalesce(l.old_date, l.new_date)
      having (array_agg(l.old_hash order by l.seq))[1] is not distinct from (array_agg(l.new_hash order by l.seq desc))[1]
    ) z;
    live := array(select s from unnest(picked) s except select unnest(zero));
    create temp table if not exists rolling_catchup_mapped (seq bigint, player_id bigint, from_date date, kind text, reason text) on commit drop;
    truncate pg_temp.rolling_catchup_mapped;
    insert into pg_temp.rolling_catchup_mapped select * from rolling_catchup.map_changes(live, p_season);
    for item in select m.player_id, m.kind, min(m.from_date) as from_date, array_agg(distinct m.reason) as reasons, min(m.seq) as lo, max(m.seq) as hi
      from pg_temp.rolling_catchup_mapped m group by 1, 2 order by 1, 2
    loop
      perform rolling_catchup.enqueue(p_season, item.player_id, item.kind, item.from_date, item.reasons, item.lo, item.hi);
      enqueued := enqueued + 1;
    end loop;
    -- A truncated input would make a rebuild delete rows on a massive scale, so it always waits for a person.
    for item in select distinct m.player_id, l.source, l.seq from rolling_catchup.change_log l
      join (select distinct player_id from public.rolling_player_game_metrics where season = p_season) m on true
      where l.seq = any (picked) and l.op = 'truncate' order by 1
    loop
      perform rolling_catchup.enqueue(p_season, item.player_id, 'approval', rolling_catchup.season_start(p_season), array['truncated:' || item.source], item.seq, item.seq);
      enqueued := enqueued + 1;
    end loop;
    insert into rolling_catchup.input_fingerprints (scope, scope_id, season, game_date, fp)
    select 'team', f.team_id, p_season, f.game_date, f.fp from rolling_catchup.fingerprint_teams(p_season) f
      join (select distinct t.team, d.day from rolling_catchup.change_log l
        cross join lateral (values (l.team_id), (l.other_team_id), (l.old_team_id), (l.old_other_team_id)) t(team)
        cross join lateral (values (l.old_date), (l.new_date)) d(day)
        where l.seq = any (picked) and l.source = 'games' and l.op <> 'truncate' and d.day >= rolling_catchup.season_start(p_season)) c on c.team = f.team_id and c.day = f.game_date
    where (select seeded_season from rolling_catchup.settings) = p_season
    on conflict (scope, scope_id, season, game_date) do update set fp = excluded.fp;
    delete from rolling_catchup.input_fingerprints i using rolling_catchup.change_log l
    where l.seq = any (picked) and l.source = 'games' and l.op <> 'truncate' and i.scope = 'team' and i.season = p_season
      and i.game_date in (l.old_date, l.new_date) and i.scope_id in (l.team_id, l.other_team_id, l.old_team_id, l.old_other_team_id)
      and not exists (select 1 from rolling_catchup.fingerprint_teams(p_season) f where f.team_id = i.scope_id and f.game_date = i.game_date);
    update rolling_catchup.change_log l set consumed_at = pg_catalog.clock_timestamp(),
      disposition = case when l.seq = any (zero) then 'net_zero' when l.op = 'truncate' then 'needs_approval'
        when m.kinds is null then 'no_affected_row' else m.kinds end
    from (select p.seq, (select string_agg(distinct x.kind, '+' order by x.kind) from pg_temp.rolling_catchup_mapped x where x.seq = p.seq) as kinds from unnest(picked) p(seq)) m
    where l.seq = m.seq;
  end if;
  -- FR-6: another writer recomputed this player while an earlier-season change waited for approval. This job holds such
  -- players, so any newer stamp is somebody else's.
  update rolling_catchup.units u set state = 'absorbed_without_approval', updated_at = pg_catalog.clock_timestamp()
  where u.state = 'needs_approval' and u.season = p_season and exists (select 1 from public.rolling_player_game_metrics m
    where m.player_id = u.player_id and m.season = p_season and m.updated_at > u.detected_at);
  get diagnostics absorbed = row_count;
  return jsonb_build_object('consumed', coalesce(cardinality(picked), 0), 'net_zero', coalesce(cardinality(zero), 0), 'enqueued', enqueued, 'absorbed', absorbed,
    'more', exists (select 1 from rolling_catchup.change_log where consumed_at is null));
end $$;

create function public.rolling_catchup_claim(p_run uuid, p_season integer, p_limit integer, p_lease_seconds integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  today date := (pg_catalog.clock_timestamp() at time zone 'UTC')::date;
  cutoff date;
  held text;
  taken bigint[];
  tick rolling_catchup.ticks;
begin
  perform rolling_catchup.require_runner(p_run);
  if p_limit not between 1 and 50 or p_lease_seconds not between 1 and 600 then raise exception 'Invalid claim'; end if;
  select * into strict tick from rolling_catchup.ticks where run_id = p_run;
  -- A lease that ran out is a killed worker, not an error (FR-20). Progress is kept.
  update rolling_catchup.units set state = 'pending', lease_expires_at = null, claimed_run = null, planned_stops = planned_stops + 1,
    stops_without_progress = stops_without_progress + 1, updated_at = pg_catalog.clock_timestamp()
  where state = 'claimed' and lease_expires_at <= pg_catalog.clock_timestamp();
  held := rolling_catchup.gate(today, false);
  if held is not null then return jsonb_build_object('held', held, 'units', '[]'::jsonb); end if;
  cutoff := public.latest_ranking_publication_cutoff(p_season);
  if cutoff is null then return jsonb_build_object('held', 'k1_cutoff_unknown', 'units', '[]'::jsonb); end if;
  -- FR-14: what lies after the last served date waits until that date is served.
  update rolling_catchup.units set state = case when greatest(from_date, progress_date + 1) > cutoff then 'deferred_k1' else 'pending' end,
    updated_at = pg_catalog.clock_timestamp()
  where season = p_season and kind = 'current' and state in ('pending', 'deferred_k1')
    and state <> case when greatest(from_date, progress_date + 1) > cutoff then 'deferred_k1' else 'pending' end;
  select array_agg(c.unit_id) into taken from (select x.unit_id from rolling_catchup.claimable(p_season, today) x order by x.ordinal limit p_limit) c;
  if taken is null then return jsonb_build_object('held', null, 'cutoff', cutoff, 'taken', 0, 'units', '[]'::jsonb); end if;
  -- The snapshot is taken here, before the worker reads anything. A change it does not contain refuses the commit.
  update rolling_catchup.units set state = 'claimed', lease_token = lease_token + 1, claimed_run = p_run, claimed_at = pg_catalog.clock_timestamp(),
    lease_expires_at = pg_catalog.clock_timestamp() + make_interval(secs => p_lease_seconds), claim_generation = generation,
    read_snapshot = pg_catalog.pg_current_snapshot(), git_sha = tick.git_sha, closure_sha = tick.closure_sha, updated_at = pg_catalog.clock_timestamp()
  where unit_id = any (taken);
  delete from rolling_catchup.claim_fingerprints where unit_id = any (taken);
  insert into rolling_catchup.claim_fingerprints (unit_id, game_date, fp)
  select u.unit_id, f.game_date, f.fp from rolling_catchup.units u
    join rolling_catchup.fingerprint_players(array(select player_id from rolling_catchup.units where unit_id = any (taken)), p_season) f on f.player_id = u.player_id
  where u.unit_id = any (taken);
  -- An earlier-season input moved with no captured change: this recompute would absorb it, so it waits for approval too.
  perform rolling_catchup.enqueue(p_season, u.player_id, 'approval', rolling_catchup.season_start(p_season), array['earlier_season:fingerprint'], null, null)
  from rolling_catchup.units u
    join rolling_catchup.input_fingerprints i on i.scope = 'player' and i.scope_id = u.player_id and i.season = p_season and i.game_date = date '0001-01-01'
    left join rolling_catchup.claim_fingerprints c on c.unit_id = u.unit_id and c.game_date = date '0001-01-01'
  where u.unit_id = any (taken) and not u.approved and i.fp is distinct from c.fp;
  update rolling_catchup.units u set state = 'pending', lease_expires_at = null, claimed_run = null
  where u.unit_id = any (taken) and exists (select 1 from rolling_catchup.units a where a.player_id = u.player_id and a.season = u.season and a.kind = 'approval' and a.state = 'needs_approval');
  return jsonb_build_object('held', null, 'cutoff', cutoff, 'taken', cardinality(taken), 'units', (select coalesce(jsonb_agg(jsonb_build_object('unitId', u.unit_id, 'playerId', u.player_id, 'token', u.lease_token,
      'start', greatest(u.from_date, u.progress_date + 1), 'reasons', u.reasons) order by x.o), '[]')
    from rolling_catchup.units u join unnest(taken) with ordinality x(id, o) on x.id = u.unit_id where u.state = 'claimed' and u.claimed_run = p_run));
end $$;

create function public.rolling_catchup_retain_shared(p_run uuid, p_sha256 text, p_body text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform rolling_catchup.require_runner(p_run);
  if p_body is null then
    update rolling_catchup.retained_shared set last_used_at = pg_catalog.clock_timestamp() where sha256 = p_sha256;
    return found;
  end if;
  if pg_catalog.encode(pg_catalog.sha256(pg_catalog.decode(p_body, 'base64')), 'hex') <> p_sha256 then raise exception 'Shared input hash mismatch'; end if;
  insert into rolling_catchup.retained_shared (sha256, body) values (p_sha256, pg_catalog.decode(p_body, 'base64'))
  on conflict (sha256) do update set last_used_at = pg_catalog.clock_timestamp();
  return true;
end $$;

create function rolling_catchup.release_unit(p_unit bigint, p_progressed boolean) returns void
language sql volatile set search_path = '' as $$
  update rolling_catchup.units set state = 'pending', lease_expires_at = null, claimed_run = null, planned_stops = planned_stops + 1,
    stops_without_progress = case when p_progressed then 0 else stops_without_progress + 1 end, updated_at = pg_catalog.clock_timestamp()
  where unit_id = p_unit and state = 'claimed'
$$;

-- The one write path (FR-11a). p_metrics and p_support are the producer's rows for every expected pair of this player in
-- (range start, p_through]; stored pairs in that range that are not among them are orphans. Outcomes:
-- committed | stale_commit_rejected | input_drift_rejected | gate_held. Anything else raises, and nothing is written.
create function public.rolling_catchup_commit(p_run uuid, p_unit bigint, p_token bigint, p_through date, p_metrics jsonb, p_support jsonb,
  p_not_after timestamptz, p_inputs jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  u rolling_catchup.units;
  mode_now text;
  cutoff date;
  held text;
  range_start date;
  open_changes bigint[];
  stamp timestamptz := pg_catalog.clock_timestamp();
  metric_columns text;
  support_columns text;
  metric_same text;
  support_same text;
  metric_set text;
  support_set text;
  actions jsonb;
  written integer := 0;
  noops integer := 0;
  deleted integer := 0;
  final boolean;
  next_state text;
begin
  select * into u from rolling_catchup.units where unit_id = p_unit for update;
  if u.unit_id is null or u.state <> 'claimed' or u.lease_token <> p_token or u.claimed_run is distinct from p_run
    or u.lease_expires_at <= pg_catalog.clock_timestamp()
    or not exists (select 1 from rolling_catchup.runner where run_id = p_run and lease_expires_at > pg_catalog.clock_timestamp()) then
    return jsonb_build_object('outcome', 'stale_commit_rejected');
  end if;
  select mode into strict mode_now from rolling_catchup.settings;
  if mode_now is distinct from (select mode from rolling_catchup.ticks where run_id = p_run) then
    perform rolling_catchup.release_unit(p_unit, false);
    return jsonb_build_object('outcome', 'gate_held', 'reason', 'mode_changed');
  end if;
  if p_not_after is null or pg_catalog.clock_timestamp() >= p_not_after then
    perform rolling_catchup.release_unit(p_unit, false);
    return jsonb_build_object('outcome', 'gate_held', 'reason', 'hard_stop');
  end if;

  -- FR-7a: a change to this player's inputs that the claim's snapshot did not contain, consumed or not. A change that
  -- needs approval stops the commit even when the snapshot did contain it: the rows were computed from it.
  select array_agg(l.seq) into open_changes from rolling_catchup.change_log l where l.consumed_at is null;
  if u.generation <> u.claim_generation
    or exists (select 1 from rolling_catchup.units a where a.player_id = u.player_id and a.season = u.season and a.kind = 'approval' and a.state in ('needs_approval', 'absorbed_without_approval'))
    or exists (select 1 from rolling_catchup.change_log l where l.seq = any (open_changes) and l.op = 'truncate')
    or exists (select 1 from rolling_catchup.map_changes(open_changes, u.season, u.player_id) m join rolling_catchup.change_log l using (seq)
      where m.kind = 'approval' or (m.from_date <= p_through and not pg_catalog.pg_visible_in_snapshot(l.xid, u.read_snapshot))) then
    perform rolling_catchup.release_unit(p_unit, true);
    return jsonb_build_object('outcome', 'input_drift_rejected');
  end if;

  held := rolling_catchup.gate((pg_catalog.clock_timestamp() at time zone 'UTC')::date, true);
  cutoff := public.latest_ranking_publication_cutoff(u.season);
  if held is null and (cutoff is null or p_through > cutoff) then held := 'gate:rankings'; end if;
  if held is not null then
    perform rolling_catchup.release_unit(p_unit, false);
    return jsonb_build_object('outcome', 'gate_held', 'reason', held);
  end if;

  range_start := greatest(u.from_date, u.progress_date + 1);
  if p_through < range_start or jsonb_typeof(p_metrics) <> 'array' or jsonb_typeof(p_support) <> 'array' or jsonb_array_length(p_metrics) <> jsonb_array_length(p_support)
    or exists (select 1 from jsonb_to_recordset(p_metrics) as m(player_id bigint, game_date date, strength_state text, season integer, game_id bigint)
      full join jsonb_to_recordset(p_support) as s(player_id bigint, game_date date, strength_state text, season integer, game_id bigint, support_payload jsonb)
        on s.player_id = m.player_id and s.game_date = m.game_date and s.strength_state = m.strength_state
      where (m.player_id = u.player_id and m.season = u.season and s.season = u.season and m.game_date between range_start and p_through and m.game_id is not null and m.game_id = s.game_id
        and m.strength_state in ('all', 'ev', '5v5', 'pp', 'pk') and s.support_payload #>> '{windowCountSupport,version}' = 'rolling-player-window-counts-v1') is not true)
    or (select count(*) <> count(distinct (m.game_date, m.strength_state)) from jsonb_to_recordset(p_metrics) as m(game_date date, strength_state text)) then
    raise exception using errcode = '22023', message = 'ROLLING_CATCHUP_INVALID_ROWS';
  end if;

  -- Rolling writers other than daily and scoped_repair keep an unchanged row's stamp when 20261207100000 is applied.
  perform pg_catalog.set_config('request.headers', jsonb_build_object('x-fhfh-rolling-writer', 'catchup', 'x-fhfh-run-id', p_run)::text, true);
  perform 1 from public.rolling_player_metric_support_payloads where player_id = u.player_id and game_date between range_start and p_through order by game_date, strength_state for update;
  perform 1 from public.rolling_player_game_metrics where player_id = u.player_id and game_date between range_start and p_through order by game_date, strength_state for update;

  select string_agg(format('%I', k), ', ' order by k), string_agg(format('n.%I is not distinct from o.%I', k, k), ' and ' order by k), string_agg(format('%I = excluded.%I', k, k), ', ' order by k)
    into metric_columns, metric_same, metric_set from (select distinct jsonb_object_keys(e) as k from jsonb_array_elements(p_metrics) e) x where k <> 'updated_at';
  select string_agg(format('%I', k), ', ' order by k), string_agg(format('n.%I is not distinct from o.%I', k, k), ' and ' order by k), string_agg(format('%I = excluded.%I', k, k), ', ' order by k)
    into support_columns, support_same, support_set from (select distinct jsonb_object_keys(e) as k from jsonb_array_elements(p_support) e) x where k <> 'updated_at';

  if jsonb_array_length(p_metrics) > 0 then
    -- An unknown key fails here, as it does for the producer's own writer. A no-op needs equal content AND a whole pair on one stamp.
    execute format($sql$
      with m as (select n.game_date, n.strength_state, o.player_id is not null as stored, o.updated_at, (%s) as same
          from jsonb_populate_recordset(null::public.rolling_player_game_metrics, $1) n
          left join public.rolling_player_game_metrics o on o.player_id = n.player_id and o.game_date = n.game_date and o.strength_state = n.strength_state),
        s as (select n.game_date, n.strength_state, o.player_id is not null as stored, o.updated_at, (%s) as same
          from jsonb_populate_recordset(null::public.rolling_player_metric_support_payloads, $2) n
          left join public.rolling_player_metric_support_payloads o on o.player_id = n.player_id and o.game_date = n.game_date and o.strength_state = n.strength_state)
      select jsonb_agg(jsonb_build_object('d', m.game_date, 's', m.strength_state, 'a', case
        when not m.stored and not s.stored then 'insert'
        when m.stored and s.stored and m.same and s.same and m.updated_at = s.updated_at then 'noop'
        when (m.same or not m.stored) and (s.same or not s.stored) then 'repair' else 'update' end))
      from m join s using (game_date, strength_state)$sql$, metric_same, support_same) into actions using p_metrics, p_support;
  end if;
  actions := coalesce(actions, '[]') || coalesce((select jsonb_agg(jsonb_build_object('d', k.game_date, 's', k.strength_state, 'a', 'delete')) from (
      select game_date, strength_state from public.rolling_player_game_metrics where player_id = u.player_id and game_date between range_start and p_through
      union select game_date, strength_state from public.rolling_player_metric_support_payloads where player_id = u.player_id and game_date between range_start and p_through
      except select game_date, strength_state from jsonb_to_recordset(p_metrics) as m(game_date date, strength_state text)) k), '[]');
  select count(*) filter (where a in ('insert', 'update', 'repair')), count(*) filter (where a = 'noop'), count(*) filter (where a = 'delete')
    into written, noops, deleted from jsonb_to_recordset(actions) as x(a text);

  -- FR-29: every unit keeps the inputs it was computed from, no-ops included. Without them nothing commits.
  if p_inputs is null or coalesce(p_inputs->>'recorder', '') = '' then raise exception using errcode = '22023', message = 'ROLLING_CATCHUP_INPUTS_REQUIRED'; end if;
  if jsonb_array_length(p_inputs->'shared') = 0 or exists (select 1 from jsonb_array_elements_text(p_inputs->'shared') h where not exists (select 1 from rolling_catchup.retained_shared r where r.sha256 = h)) then
    raise exception using errcode = '22023', message = 'ROLLING_CATCHUP_SHARED_INPUT_MISSING';
  end if;
  if pg_catalog.encode(pg_catalog.sha256(pg_catalog.decode(p_inputs->>'body', 'base64')), 'hex') is distinct from p_inputs->>'sha256' then
    raise exception using errcode = '22023', message = 'ROLLING_CATCHUP_INPUT_HASH_MISMATCH';
  end if;
  insert into rolling_catchup.retained_inputs (unit_id, lease_token, run_id, recorder, git_sha, closure_sha, read_snapshot, sha256, shared, body)
  values (p_unit, p_token, p_run, p_inputs->>'recorder', u.git_sha, u.closure_sha, u.read_snapshot, p_inputs->>'sha256', array(select jsonb_array_elements_text(p_inputs->'shared')), pg_catalog.decode(p_inputs->>'body', 'base64'))
  on conflict (unit_id, lease_token) do nothing;

  if mode_now = 'shadow' then
    insert into rolling_catchup.shadow_diffs (run_id, unit_id, lease_token, seeded, player_id, game_date, strength_state, action, changed)
    select p_run, p_unit, p_token, 'seed' = any (u.reasons), u.player_id, x.d, x.s, x.a, c.changed
    from jsonb_to_recordset(actions) as x(d date, s text, a text)
      left join (select n.game_date, n.strength_state, (select array_agg(v.key order by v.key) from jsonb_each(to_jsonb(n)) v join jsonb_each(to_jsonb(o)) w using (key)
            where v.value is distinct from w.value and position(', ' || format('%I', v.key) || ', ' in ', ' || metric_columns || ', ') > 0) as changed
          from jsonb_populate_recordset(null::public.rolling_player_game_metrics, p_metrics) n
          join public.rolling_player_game_metrics o on o.player_id = n.player_id and o.game_date = n.game_date and o.strength_state = n.strength_state) c
        on x.a = 'update' and c.game_date = x.d and c.strength_state = x.s
    where x.a <> 'noop';
  elsif written + deleted > 0 then
    insert into rolling_catchup.preimages (run_id, unit_id, lease_token, player_id, game_date, strength_state, action, metrics, support, written_at)
    select p_run, p_unit, p_token, u.player_id, x.d, x.s, x.a,
      case when m.player_id is not null then to_jsonb(m) end, case when stored.player_id is not null then to_jsonb(stored) end, stamp
    from jsonb_to_recordset(actions) as x(d date, s text, a text)
      left join public.rolling_player_game_metrics m on m.player_id = u.player_id and m.game_date = x.d and m.strength_state = x.s
      left join public.rolling_player_metric_support_payloads stored on stored.player_id = u.player_id and stored.game_date = x.d and stored.strength_state = x.s
    where x.a <> 'noop';
    if written > 0 then
      -- Support first, then always the metrics row: with the stamp triggers applied, the metrics write is what moves a pair to one stamp.
      execute format('insert into public.rolling_player_metric_support_payloads (%s, updated_at) select %s, $2 from jsonb_populate_recordset(null::public.rolling_player_metric_support_payloads, $1) n
        where exists (select 1 from jsonb_to_recordset($3) as x(d date, s text, a text) where x.d = n.game_date and x.s = n.strength_state and x.a <> ''noop'')
        on conflict (player_id, game_date, strength_state) do update set %s, updated_at = excluded.updated_at', support_columns, support_columns, support_set) using p_support, stamp, actions;
      execute format('insert into public.rolling_player_game_metrics (%s, updated_at) select %s, $2 from jsonb_populate_recordset(null::public.rolling_player_game_metrics, $1) n
        where exists (select 1 from jsonb_to_recordset($3) as x(d date, s text, a text) where x.d = n.game_date and x.s = n.strength_state and x.a <> ''noop'')
        on conflict (player_id, game_date, strength_state) do update set %s, updated_at = excluded.updated_at', metric_columns, metric_columns, metric_set) using p_metrics, stamp, actions;
    end if;
    if deleted > 0 then
      delete from public.rolling_player_metric_support_payloads t using jsonb_to_recordset(actions) as x(d date, s text, a text) where x.a = 'delete' and t.player_id = u.player_id and t.game_date = x.d and t.strength_state = x.s;
      delete from public.rolling_player_game_metrics t using jsonb_to_recordset(actions) as x(d date, s text, a text) where x.a = 'delete' and t.player_id = u.player_id and t.game_date = x.d and t.strength_state = x.s;
    end if;
    if (select count(*) from jsonb_to_recordset(actions) as x(d date, s text, a text)
        join public.rolling_player_game_metrics m on m.player_id = u.player_id and m.game_date = x.d and m.strength_state = x.s
        join public.rolling_player_metric_support_payloads s on s.player_id = u.player_id and s.game_date = x.d and s.strength_state = x.s
        where x.a in ('insert', 'update', 'repair') and m.updated_at = s.updated_at and m.game_id = s.game_id) <> written then
      raise exception using errcode = 'P0001', message = 'ROLLING_CATCHUP_PAIR_SPLIT';
    end if;
  end if;

  -- Fingerprints move only for the dates this commit covered, from the inputs of this claim. An unlogged older change stays visible to the sweep.
  delete from rolling_catchup.input_fingerprints i where i.scope = 'player' and i.scope_id = u.player_id and i.season = u.season and i.game_date between range_start and p_through;
  insert into rolling_catchup.input_fingerprints (scope, scope_id, season, game_date, fp)
  select 'player', u.player_id, u.season, c.game_date, c.fp from rolling_catchup.claim_fingerprints c
  where c.unit_id = p_unit and (c.game_date between range_start and p_through or c.game_date = date '0001-01-01')
  on conflict (scope, scope_id, season, game_date) do update set fp = excluded.fp where u.approved;

  delete from rolling_catchup.input_fingerprints i where i.scope = 'output' and i.scope_id = u.player_id and i.season = u.season and i.game_date between range_start and p_through;
  insert into rolling_catchup.input_fingerprints (scope, scope_id, season, game_date, fp)
  select 'output', o.player_id, u.season, o.game_date, o.fp from rolling_catchup.output_stamps(u.season, range_start, p_through, u.player_id) o;

  final := p_through = cutoff;
  next_state := case when not final then 'claimed'
    when exists (select 1 from public.wgo_skater_stats w where w.player_id = u.player_id and w.date > cutoff)
      or exists (select 1 from public.rolling_player_game_metrics m where m.player_id = u.player_id and m.game_date > cutoff) then 'deferred_k1'
    when mode_now = 'shadow' then 'shadow_done'
    when u.rows_written + u.rows_deleted + written + deleted > 0 then 'done' else 'skipped_noop' end;
  update rolling_catchup.units set progress_date = p_through, state = next_state, rows_written = rows_written + case when mode_now = 'shadow' then 0 else written end, rows_noop = rows_noop + noops,
    rows_deleted = rows_deleted + case when mode_now = 'shadow' then 0 else deleted end, stops_without_progress = 0, shadowed = shadowed or mode_now = 'shadow', updated_at = pg_catalog.clock_timestamp(),
    lease_expires_at = case when next_state = 'claimed' then lease_expires_at end, claimed_run = case when next_state = 'claimed' then claimed_run end,
    completed_at = case when next_state in ('done', 'skipped_noop') then pg_catalog.clock_timestamp() end
  where unit_id = p_unit;
  if next_state <> 'claimed' then delete from rolling_catchup.claim_fingerprints where unit_id = p_unit; end if;
  -- p_not_after is the admission boundary. Flush deferred work while the
  -- request limit still applies, then check the absolute stop before returning.
  set constraints all immediate;
  if pg_catalog.clock_timestamp() >= p_not_after + interval '15 seconds' then raise exception using errcode = 'P0001', message = 'ROLLING_CATCHUP_HARD_STOP'; end if;
  return jsonb_build_object('outcome', 'committed', 'databaseStartedMs', ceil(extract(epoch from stamp) * 1000)::bigint,
    'written', written, 'noop', noops, 'deleted', deleted, 'state', next_state);
end $$;

create function public.rolling_catchup_release(p_run uuid, p_unit bigint, p_token bigint) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not exists (select 1 from rolling_catchup.units where unit_id = p_unit and state = 'claimed' and lease_token = p_token and claimed_run = p_run for update) then return false; end if;
  perform rolling_catchup.release_unit(p_unit, false);
  return true;
end $$;

-- FR-20: an error counts. Once more the same day, then the next day, and failed after three in total.
create function public.rolling_catchup_fail(p_run uuid, p_unit bigint, p_token bigint, p_error text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  today date := (pg_catalog.clock_timestamp() at time zone 'UTC')::date;
  result text;
begin
  update rolling_catchup.units set error_attempts = error_attempts + 1, errors_today = case when error_day = today then errors_today + 1 else 1 end, error_day = today,
    state = case when error_attempts + 1 >= 3 then 'failed' else 'pending' end, lease_expires_at = null, claimed_run = null, last_error = left(p_error, 500), updated_at = pg_catalog.clock_timestamp()
  where unit_id = p_unit and state = 'claimed' and lease_token = p_token and claimed_run = p_run returning state into result;
  return coalesce(result, 'stale');
end $$;

-- One bounded step of source evidence checking. A reconciliation (after a capture failure) covers every team and player;
-- the daily sweep covers a seventh of the players. Both compare stored fingerprints with the live tables in both
-- directions, so a deletion nobody recorded is found, and both re-check that stored pairs are whole.
create function public.rolling_catchup_sweep(p_run uuid, p_season integer, p_limit integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  today date := (pg_catalog.clock_timestamp() at time zone 'UTC')::date;
  s rolling_catchup.sweeps;
  ids bigint[];
  target bigint;
  item record;
  found_here integer := 0;
  cutoff date;
begin
  perform rolling_catchup.require_runner(p_run);
  if p_limit not between 1 and 200 then raise exception 'Invalid limit'; end if;
  if (select seeded_season from rolling_catchup.settings) is distinct from p_season then return jsonb_build_object('phase', 'not_seeded'); end if;
  if exists (select 1 from rolling_catchup.change_log where consumed_at is null) then return jsonb_build_object('phase', 'changes_first'); end if;
  if cardinality(rolling_catchup.capture_problems()) > 0 then
    -- Remember that changes went unseen, so the repair of the triggers is followed by a full pass.
    if not exists (select 1 from rolling_catchup.missed_work where source = '*' and op = 'health' and resolved_at is null and reconcile_id is null) then
      insert into rolling_catchup.missed_work (source, op, failure_text) values ('*', 'health', array_to_string((rolling_catchup.capture_problems())[1:5], ','));
    end if;
    return jsonb_build_object('phase', 'capture_broken');
  end if;

  select * into s from rolling_catchup.sweeps where phase <> 'done' order by (kind = 'reconcile') desc limit 1 for update;
  target := rolling_catchup.failure_ticks();
  if s.id is null or s.kind = 'daily' then
    if target > (select acknowledged_ticks from rolling_catchup.settings) or exists (select 1 from rolling_catchup.missed_work where resolved_at is null) then
      insert into rolling_catchup.sweeps (kind, season, day, barrier, tick_target) values ('reconcile', p_season, today, pg_catalog.pg_snapshot_xmax(pg_catalog.pg_current_snapshot()), target) returning * into s;
      update rolling_catchup.missed_work set reconcile_id = s.id where resolved_at is null;
    elsif s.id is null then
      if exists (select 1 from rolling_catchup.sweeps where kind = 'daily' and day = today) then return jsonb_build_object('phase', 'idle'); end if;
      insert into rolling_catchup.sweeps (kind, season, day, barrier, phase) values ('daily', p_season, today, pg_catalog.pg_snapshot_xmax(pg_catalog.pg_current_snapshot()), 'teams') returning * into s;
    end if;
  end if;
  if s.phase = 'waiting' then
    if pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot()) < s.barrier then return jsonb_build_object('kind', s.kind, 'phase', 'waiting'); end if;
    update rolling_catchup.sweeps set phase = 'teams' where id = s.id;
    s.phase := 'teams';
  end if;

  if s.phase = 'teams' then
    for item in
      select coalesce(f.team_id, i.scope_id) as team, min(coalesce(f.game_date, i.game_date)) as day,
        bool_or(coalesce(f.game_date, i.game_date) = date '0001-01-01') as earlier
      from rolling_catchup.fingerprint_teams(p_season) f
        full join (select * from rolling_catchup.input_fingerprints where scope = 'team' and season = p_season) i on i.scope_id = f.team_id and i.game_date = f.game_date
      where f.fp is distinct from i.fp group by 1
    loop
      found_here := found_here + 1;
      perform rolling_catchup.enqueue(p_season, r.player_id, case when item.earlier then 'approval' else 'current' end,
        greatest(item.day, rolling_catchup.season_start(p_season)), array[case when item.earlier then 'earlier_season:' else '' end || s.kind || '_mismatch:schedule'], null, null)
      from (select distinct m.player_id from public.rolling_player_game_metrics m where m.team_id = item.team and (item.earlier or m.season = p_season)
        union select p.id from public.players p where p.team_id = item.team) r
      where exists (select 1 from public.rolling_player_game_metrics m where m.player_id = r.player_id and m.season = p_season and m.game_date >= item.day);
    end loop;
    delete from rolling_catchup.input_fingerprints where scope = 'team' and season = p_season;
    insert into rolling_catchup.input_fingerprints select 'team', f.team_id, p_season, f.game_date, f.fp from rolling_catchup.fingerprint_teams(p_season) f;
    update rolling_catchup.sweeps set phase = 'players', mismatched = mismatched + found_here where id = s.id;
    return jsonb_build_object('kind', s.kind, 'phase', 'players', 'compared', 0, 'mismatched', found_here);
  end if;

  select array_agg(x.id order by x.id) into ids from (select c.id from (
      select distinct player_id::bigint as id from public.wgo_skater_stats where date >= rolling_catchup.season_start(p_season)
      union select distinct player_id from public.rolling_player_game_metrics where season = p_season
      union select distinct player_id from public.rolling_player_metric_support_payloads where season = p_season
      union select distinct scope_id from rolling_catchup.input_fingerprints where scope = 'player' and season = p_season) c
    where c.id > s.next_id and (s.kind = 'reconcile' or c.id % 7 = extract(dow from s.day)) order by 1 limit p_limit) x;
  if ids is null then
    update rolling_catchup.sweeps set phase = 'done', finished_at = pg_catalog.clock_timestamp() where id = s.id;
    if s.kind = 'reconcile' then
      update rolling_catchup.settings set acknowledged_ticks = greatest(acknowledged_ticks, s.tick_target) where id;
      update rolling_catchup.missed_work set resolved_at = pg_catalog.clock_timestamp() where reconcile_id = s.id and resolved_at is null;
    end if;
    return jsonb_build_object('kind', s.kind, 'phase', 'done', 'compared', s.compared, 'mismatched', s.mismatched);
  end if;
  cutoff := coalesce(public.latest_ranking_publication_cutoff(p_season), date '0001-01-01');
  for item in
    select d.player_id, d.kind, min(d.day) as day, array_agg(distinct d.reason) as reasons from (
      select coalesce(f.player_id, i.scope_id) as player_id, greatest(coalesce(f.game_date, i.game_date), rolling_catchup.season_start(p_season)) as day,
        case when coalesce(f.game_date, i.game_date) = date '0001-01-01' and i.fp is not null then 'approval' else 'current' end as kind,
        case when coalesce(f.game_date, i.game_date) = date '0001-01-01' then 'earlier_season:' else '' end || s.kind || '_mismatch' as reason
      from rolling_catchup.fingerprint_players(ids, p_season) f
        full join (select * from rolling_catchup.input_fingerprints where scope = 'player' and season = p_season and scope_id = any (ids)) i on i.scope_id = f.player_id and i.game_date = f.game_date
      where f.fp is distinct from i.fp
      union all
      select coalesce(m.player_id, p.player_id), coalesce(m.game_date, p.game_date), 'current', s.kind || '_pair_invalid'
      from (select * from public.rolling_player_game_metrics where player_id = any (ids) and season = p_season) m
        full join (select * from public.rolling_player_metric_support_payloads where player_id = any (ids) and season = p_season) p using (player_id, game_date, strength_state)
      where coalesce(m.game_date, p.game_date) <= cutoff
        and (m.player_id is null or p.player_id is null or m.updated_at <> p.updated_at or m.game_id is distinct from p.game_id
          or not exists (select 1 from public.wgo_skater_stats w where w.player_id = m.player_id and w.date = m.game_date))
      union all
      select w.player_id, w.date, 'current', s.kind || '_pair_missing' from public.wgo_skater_stats w join public.games g on g.id = w.game_id
      where w.player_id = any (ids) and w.date between rolling_catchup.season_start(p_season) and cutoff
        and (select count(*) from public.rolling_player_game_metrics m where m.player_id = w.player_id and m.game_date = w.date) < 5
    ) d group by 1, 2
  loop
    -- An active unit that already starts at or before the mismatch explains it. So does a failed one: it waits for a person
    -- or for new input, and a sweep is neither.
    if not exists (select 1 from rolling_catchup.units u where u.player_id = item.player_id and u.season = p_season and u.kind = item.kind
      and u.state not in ('done', 'skipped_noop') and (u.state = 'failed' or item.kind = 'approval' or greatest(u.from_date, u.progress_date + 1) <= item.day))
      and not (item.kind = 'approval' and exists (select 1 from rolling_catchup.units u where u.player_id = item.player_id and u.season = p_season and u.approved
        and u.kind = 'current' and u.state not in ('done', 'skipped_noop'))) then
      found_here := found_here + 1;
      perform rolling_catchup.enqueue(p_season, item.player_id, item.kind, item.day, item.reasons, null, null);
    end if;
  end loop;
  update rolling_catchup.sweeps set next_id = ids[cardinality(ids)], compared = compared + cardinality(ids), mismatched = mismatched + found_here where id = s.id;
  return jsonb_build_object('kind', s.kind, 'phase', 'players', 'compared', cardinality(ids), 'mismatched', found_here);
end $$;

-- Other jobs write the same rows, and a slow one can put back older values after this job corrected them. Every tick, once
-- its own work is done, compares the stamps of all served pairs with what a commit last left there. A stamp that merely
-- differs is enough: a stale writer's stamp can be older than ours. The recompute decides whether anything is wrong.
-- It cannot see a change that keeps updated_at, so hand-written SQL on these tables must set it. xmin would show such a
-- change, but also every rewrite that changed nothing, and would recheck all those players for no reason.
create function public.rolling_catchup_check_outputs(p_run uuid, p_season integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  cutoff date := public.latest_ranking_publication_cutoff(p_season);
  item record;
  other_writer integer := 0;
  unverified integer := 0;
begin
  perform rolling_catchup.require_runner(p_run);
  if (select seeded_season from rolling_catchup.settings) is distinct from p_season or cutoff is null then return jsonb_build_object('otherWriter', 0, 'unverified', 0); end if;
  for item in
    select d.player_id, min(d.day) as day, bool_or(d.known) as known from (
      select coalesce(l.player_id, i.scope_id) as player_id, coalesce(l.game_date, i.game_date) as day, i.fp is not null as known
      from rolling_catchup.output_stamps(p_season, rolling_catchup.season_start(p_season), cutoff) l
        full join (select * from rolling_catchup.input_fingerprints where scope = 'output' and season = p_season and game_date <= cutoff) i on i.scope_id = l.player_id and i.game_date = l.game_date
      where l.fp is distinct from i.fp) d
    where not exists (select 1 from rolling_catchup.units u where u.player_id = d.player_id and u.season = p_season and u.kind = 'current' and u.state not in ('done', 'skipped_noop')
      and (u.state = 'failed' or greatest(u.from_date, u.progress_date + 1) <= d.day))
    group by 1 order by 1
  loop
    if item.known then other_writer := other_writer + 1; else unverified := unverified + 1; end if;
    perform rolling_catchup.enqueue(p_season, item.player_id, 'current', item.day, array[case when item.known then 'other_writer' else 'unverified_pair' end], null, null);
  end loop;
  update rolling_catchup.ticks set outputs_clean_at = case when other_writer + unverified = 0 then pg_catalog.clock_timestamp() end where run_id = p_run;
  return jsonb_build_object('otherWriter', other_writer, 'unverified', unverified);
end $$;

create function public.rolling_catchup_status(p_season integer) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select rolling_catchup.counts(p_season, (pg_catalog.clock_timestamp() at time zone 'UTC')::date)
$$;

create function public.rolling_catchup_finish_tick(p_run uuid, p_season integer, p_outcome text, p_stop_reason text, p_error text, p_telemetry jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  after_counts jsonb;
  recorded text := p_outcome;
  why text := p_stop_reason;
begin
  update rolling_catchup.units set state = 'pending', lease_expires_at = null, claimed_run = null, planned_stops = planned_stops + 1, updated_at = pg_catalog.clock_timestamp()
  where state = 'claimed' and claimed_run = p_run;
  delete from rolling_catchup.claim_fingerprints c using rolling_catchup.units u where u.unit_id = c.unit_id and u.state <> 'claimed';
  after_counts := rolling_catchup.counts(p_season, (pg_catalog.clock_timestamp() at time zone 'UTC')::date);
  if (select outputs_clean_at from rolling_catchup.ticks where run_id = p_run) is null then after_counts := after_counts || '{"caught_up": false}'; end if;
  -- Success needs a caught-up queue, complete coverage and a clean check for other writers, judged here and now. An import
  -- can land between the caller's last look and this call: the tick is then recorded as what it is, never as success.
  if p_outcome = 'success' and not (after_counts->>'caught_up')::boolean then
    if after_counts->'coverage'->>'status' <> 'complete' then
      recorded := 'failure'; why := 'coverage_' || (after_counts->'coverage'->>'status');
    else
      recorded := 'continued'; why := 'changed_while_finishing';
    end if;
  end if;
  after_counts := after_counts || jsonb_build_object('recorded', jsonb_build_object('outcome', recorded, 'stopReason', why));
  update rolling_catchup.ticks set finished_at = pg_catalog.clock_timestamp(), outcome = recorded, stop_reason = why, error = left(p_error, 500), counts_after = after_counts,
    telemetry = p_telemetry || jsonb_build_object('stopReason', why, 'caughtUp', (after_counts->>'caught_up')::boolean)
  where run_id = p_run and finished_at is null;
  if not found then
    -- Already closed: finished before, or recorded as killed while it was still running. The stored record is the answer.
    select t.outcome, t.stop_reason, coalesce(t.counts_after, after_counts || '{"caught_up": false}') into recorded, why, after_counts from rolling_catchup.ticks t where t.run_id = p_run;
    if not found then
      recorded := 'failure'; why := 'unknown_run';
      after_counts := rolling_catchup.counts(p_season, (pg_catalog.clock_timestamp() at time zone 'UTC')::date) || '{"caught_up": false}';
    end if;
    after_counts := after_counts || jsonb_build_object('recorded', jsonb_build_object('outcome', recorded, 'stopReason', why));
  end if;
  update rolling_catchup.runner set run_id = null, lease_expires_at = null where run_id = p_run;
  return after_counts;
end $$;

-- A unit that failed three times stays failed until new input arrives or somebody calls this. Null players means all of them.
-- The one operator call open to service_role: it can only queue work that was already accepted.
create function public.rolling_catchup_retry_failed(p_season integer, p_operator text, p_players bigint[]) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare retried integer;
begin
  if coalesce(btrim(p_operator), '') = '' then raise exception using errcode = '22023', message = 'An operator name is required'; end if;
  update rolling_catchup.units set state = 'pending', error_attempts = 0, errors_today = 0, error_day = null, generation = generation + 1,
    reasons = array(select distinct x from unnest(reasons || ('retried:' || left(btrim(p_operator), 60))) x order by x), updated_at = pg_catalog.clock_timestamp()
  where state = 'failed' and season = p_season and (p_players is null or player_id = any (p_players));
  get diagnostics retried = row_count;
  return retried;
end $$;

-- FR-29, FR-30: five weeks, then bounded deletes.
create function public.rolling_catchup_prune(p_run uuid, p_limit integer) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  horizon timestamptz := pg_catalog.clock_timestamp() - interval '35 days';
  removed integer := 0;
  n integer;
begin
  perform rolling_catchup.require_runner(p_run);
  if p_limit not between 1 and 5000 then raise exception 'Invalid limit'; end if;
  delete from rolling_catchup.change_log where seq in (select seq from rolling_catchup.change_log where consumed_at < horizon order by seq limit p_limit); get diagnostics n = row_count; removed := removed + n;
  delete from rolling_catchup.preimages where id in (select id from rolling_catchup.preimages where written_at < horizon order by id limit p_limit); get diagnostics n = row_count; removed := removed + n;
  delete from rolling_catchup.shadow_diffs where id in (select id from rolling_catchup.shadow_diffs where created_at < horizon order by id limit p_limit); get diagnostics n = row_count; removed := removed + n;
  delete from rolling_catchup.retained_inputs where (unit_id, lease_token) in (select unit_id, lease_token from rolling_catchup.retained_inputs where created_at < horizon limit p_limit); get diagnostics n = row_count; removed := removed + n;
  delete from rolling_catchup.units where unit_id in (select unit_id from rolling_catchup.units where state in ('done', 'skipped_noop') and completed_at < horizon order by unit_id limit p_limit); get diagnostics n = row_count; removed := removed + n;
  delete from rolling_catchup.missed_work where id in (select id from rolling_catchup.missed_work where resolved_at < horizon order by id limit p_limit); get diagnostics n = row_count; removed := removed + n;
  delete from rolling_catchup.retained_shared where sha256 in (select sha256 from rolling_catchup.retained_shared where last_used_at < horizon limit p_limit); get diagnostics n = row_count; removed := removed + n;
  return removed;
end $$;

-- Operator functions: no API role can call them. Chef runs them, one approval each.
create function rolling_catchup.set_mode(p_mode text, p_operator text) returns void
language sql volatile set search_path = '' as $$
  update rolling_catchup.settings set mode = p_mode, changed_by = p_operator, changed_at = pg_catalog.clock_timestamp() where id
$$;

-- FR-24a: every current-season player with an appearance or a stored row, so missing and orphaned keys are both included.
create function rolling_catchup.seed(p_season integer, p_operator text) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare seeded integer;
begin
  if cardinality(rolling_catchup.capture_problems()) > 0 then raise exception 'Capture is not healthy; a seed would not stay true'; end if;
  perform rolling_catchup.enqueue(p_season, x.id, 'current', rolling_catchup.season_start(p_season), array['seed'], null, null)
  from (select distinct w.player_id::bigint as id from public.wgo_skater_stats w join public.players p on p.id = w.player_id and p.position <> 'G' where w.date >= rolling_catchup.season_start(p_season)
    union select distinct player_id from public.rolling_player_game_metrics where season = p_season
    union select distinct player_id from public.rolling_player_metric_support_payloads where season = p_season) x order by x.id;
  get diagnostics seeded = row_count;
  delete from rolling_catchup.input_fingerprints where scope = 'team' and season = p_season;
  insert into rolling_catchup.input_fingerprints select 'team', f.team_id, p_season, f.game_date, f.fp from rolling_catchup.fingerprint_teams(p_season) f;
  delete from rolling_catchup.input_fingerprints where season <> p_season;
  update rolling_catchup.settings set seeded_season = p_season, capture_state = rolling_catchup.capture_state(), changed_by = p_operator, changed_at = pg_catalog.clock_timestamp() where id;
  return jsonb_build_object('units', seeded);
end $$;

create function rolling_catchup.approve_unit(p_unit bigint, p_operator text) returns void
language plpgsql volatile set search_path = '' as $$
declare u rolling_catchup.units;
begin
  update rolling_catchup.units set state = 'done', approved = true, last_error = 'approved by ' || p_operator, completed_at = pg_catalog.clock_timestamp()
  where unit_id = p_unit and kind = 'approval' and state in ('needs_approval', 'absorbed_without_approval') returning * into u;
  if u.unit_id is null then raise exception 'No open approval unit %', p_unit; end if;
  perform rolling_catchup.enqueue(u.season, u.player_id, 'current', rolling_catchup.season_start(u.season), array['approved:' || p_unit], u.first_seq, u.last_seq, true);
end $$;

-- FR-30: puts back exactly what the named runs changed, newest first, only where the stored pair is still what they left.
-- Call it until "remaining" is 0. A pair somebody rewrote since is marked as a conflict and left alone. Every restored
-- player is queued again from the earliest restored date in the same transaction, because its rows are no longer what its
-- inputs give: with writes still on, the next tick applies the corrections again. Switch the mode off first to keep a restore.
create function rolling_catchup.restore_preimages(p_runs uuid[], p_operator text, p_limit integer) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  p rolling_catchup.preimages;
  now_metrics timestamptz;
  now_support timestamptz;
  stamp timestamptz := pg_catalog.clock_timestamp();
  restored integer := 0;
  conflicts integer := 0;
begin
  if p_limit not between 1 and 5000 or coalesce(btrim(p_operator), '') = '' then raise exception 'Invalid restore'; end if;
  perform pg_catalog.set_config('request.headers', jsonb_build_object('x-fhfh-rolling-writer', 'manual', 'x-fhfh-run-id', 'restore:' || p_operator)::text, true);
  for p in select * from rolling_catchup.preimages where run_id = any (p_runs) and restored_at is null and conflict_at is null order by id desc limit p_limit for update
  loop
    now_metrics := null;
    now_support := null;
    select updated_at into now_metrics from public.rolling_player_game_metrics where player_id = p.player_id and game_date = p.game_date and strength_state = p.strength_state for update;
    select updated_at into now_support from public.rolling_player_metric_support_payloads where player_id = p.player_id and game_date = p.game_date and strength_state = p.strength_state for update;
    if (p.action = 'delete' and (now_metrics is not null or now_support is not null)) or (p.action <> 'delete' and now_metrics is distinct from p.written_at) then
      update rolling_catchup.preimages set conflict_at = stamp where id = p.id;
      conflicts := conflicts + 1; continue;
    end if;
    delete from public.rolling_player_metric_support_payloads where player_id = p.player_id and game_date = p.game_date and strength_state = p.strength_state;
    delete from public.rolling_player_game_metrics where player_id = p.player_id and game_date = p.game_date and strength_state = p.strength_state;
    if p.support is not null then insert into public.rolling_player_metric_support_payloads select * from jsonb_populate_record(null::public.rolling_player_metric_support_payloads, p.support); end if;
    if p.metrics is not null then insert into public.rolling_player_game_metrics select * from jsonb_populate_record(null::public.rolling_player_game_metrics, p.metrics); end if;
    update rolling_catchup.preimages set restored_at = stamp, restored_by = p_operator where id = p.id;
    restored := restored + 1;
  end loop;
  perform rolling_catchup.enqueue(r.season, r.player_id, 'current', r.day, array['restored'], null, null)
  from (select player_id, rolling_catchup.season_of(game_date) as season, min(game_date) as day from rolling_catchup.preimages where run_id = any (p_runs) and restored_at = stamp group by 1, 2) r;
  return jsonb_build_object('restored', restored, 'conflicts', conflicts, 'remaining',
    (select count(*) from rolling_catchup.preimages where run_id = any (p_runs) and restored_at is null and conflict_at is null));
end $$;

-- FR-26: one row per day. caught_up is the only completion evidence; an audit status never is.
create view rolling_catchup.daily_summary as
select d.tick_day, d.ticks, d.failed_ticks, d.killed_ticks, f.counts_before as at_first_tick, l.counts_after as after_last_tick,
  coalesce((l.counts_after->>'runnable_exhausted')::boolean, false) as runnable_exhausted, coalesce((l.counts_after->>'caught_up')::boolean, false) as caught_up,
  coalesce(l.counts_after->'coverage'->>'status', 'unknown') as coverage,
  (select t.stop_reason from rolling_catchup.ticks t where t.tick_day = d.tick_day order by started_at desc limit 1) as last_stop_reason
from (select tick_day, count(*) filter (where outcome is distinct from 'skipped') as ticks, count(*) filter (where outcome = 'failure') as failed_ticks, count(*) filter (where stop_reason = 'killed') as killed_ticks from rolling_catchup.ticks group by 1) d
  left join lateral (select * from rolling_catchup.ticks t where t.tick_day = d.tick_day order by started_at limit 1) f on true
  left join lateral (select * from rolling_catchup.ticks t where t.tick_day = d.tick_day and t.counts_after is not null order by started_at desc limit 1) l on true;

do $$
declare name text;
begin
  foreach name in array array['settings', 'units', 'runner', 'ticks', 'input_fingerprints', 'claim_fingerprints', 'retained_shared', 'retained_inputs', 'preimages', 'shadow_diffs', 'sweeps'] loop
    execute format('alter table rolling_catchup.%I enable row level security', name);
  end loop;
end $$;
revoke all on all tables in schema rolling_catchup from public, anon, authenticated, service_role;
revoke all on all sequences in schema rolling_catchup from public, anon, authenticated, service_role;
revoke all on all functions in schema rolling_catchup from public, anon, authenticated, service_role;
do $$
declare target regprocedure;
begin
  for target in select p.oid::regprocedure from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'rolling\_catchup\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', target);
    execute format('grant execute on function %s to service_role', target);
    -- PostgREST applies a function's own statement_timeout to its request, in place of the authenticator's 8 s.
    execute format('alter function %s set statement_timeout = %L', target,
      case when (select proname from pg_catalog.pg_proc where oid = target) = 'rolling_catchup_commit' then '12s' else '30s' end);
  end loop;
end $$;
commit;
