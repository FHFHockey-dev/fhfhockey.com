-- One-time K1 re-baseline of the 14-day readiness rule (TJ, 2026-12-05). PROPOSED; not applied.
--
-- The served Rankings edition is 2026-11-19. Readiness admits a cutoff D only if 1 <= D - L <= 14
-- (:47-49), and the calendar check needs every day of (L, D] in the one update-games receipt for D,
-- which lists only D-14..D (web/pages/api/v1/db/update-games.ts:191-194). So no edition after
-- 2026-12-03 is admissible from L = 2026-11-19.
--
-- This migration changes exactly those two checks, and only for one recorded tuple (season 20262027,
-- L = 2026-11-19, D = the cutoff written in the row):
--   * the 1..14-day bound is skipped for that tuple;
--   * a day older than the cutoff receipt's 15 days must match the newest successful, complete
--     calendar receipt that lists it (run on or after that day, before D + 2).
-- Every other predicate is unchanged and runs over the whole (L, D]: slate, finality, boxscores,
-- official appearances, WGO identity and appearances, NST inputs, provider receipts (run before D + 2),
-- daily or scoped rolling receipts, rolling coverage inside each date's receipt window, cohort and
-- budgets (game_budget < 225 bounds how late D can be).
--
-- The row is inserted by a separate approval (A-R4), only once readiness would then be ready. The
-- check constraint pins season and L and requires D in 2026-12-04..2026-12-31; the primary key allows
-- one row. Once the served cutoff moves past 2026-11-19 the row can never match again, so the normal
-- 1..14-day rule resumes from the new edition with no further change.
--
-- It also adds read_k1_rebaseline_input_check(cutoff), the one-time hard stop TJ set on 2026-12-05 (Q2):
-- stale or inconclusive upstream evidence for any consumed row holds publication.
-- And a hold is terminal for its date (K-13): a blocked manual_pair claim refuses every later claim for
-- that date until a newer A-R4 row with a new verified fingerprint is recorded (needs 20261118160000).
--
-- Rollback: rollback-k1-rebaseline.sql (restores the 20261122145409 function verbatim, drops the hold
-- guard, the input check and the table).

create table public.ranking_readiness_rebaseline (
  season_id integer primary key,
  last_served date not null,
  cutoff date not null,
  approved_by text not null,
  approval_ref text not null,
  -- read_k1_rebaseline_input_check(cutoff).fingerprint as verified at A-R4 (G-R2); the trigger refuses
  -- to publish if the consumed rows drift from it.
  verified_fingerprint text not null,
  recorded_at timestamptz not null default now(),
  constraint ranking_readiness_rebaseline_one_time check (
    season_id = 20262027 and last_served = date '2026-11-19'
    and cutoff between date '2026-12-04' and date '2026-12-31'
    and length(approved_by) > 0 and length(approval_ref) > 0
    and verified_fingerprint ~ '^[0-9a-f]{64}$')
);

alter table public.ranking_readiness_rebaseline enable row level security;
revoke all on table public.ranking_readiness_rebaseline from public, anon, authenticated;
grant select on table public.ranking_readiness_rebaseline to service_role;

-- Hard stop for the one-time publication (TJ, 2026-12-05, Q2): did any required upstream input arrive or
-- change after the rolling row the edition consumes was built? One-time; dropped by the rollback.
--
-- The edition consumes, per skater, the 5v5 rolling pair of their latest regular-season appearance on or
-- before the cutoff (dailyRankingPair -> loadSkaterCompositeSeasonSources). That row embeds the skater's
-- inputs for every earlier appearance: WGO and NST 5v5 rows by date, line and power-play rows by game.
-- Evidence of a later arrival or change, per input:
--   * provider audits (update-nst-gamelog, the WGO skater jobs, line and power-play combination jobs) that
--     ran after the row was built and name one of the skater's input dates or games, whatever their status;
--   * NST 5v5 and power-play rows whose created_at is after the row was built (writes outside an audit).
-- A provider audit after the oldest consumed build that names no date or game, a consumed row that is
-- missing or unpaired, or audit history that does not reach back before the oldest build is inconclusive.
-- Stale or inconclusive is a hard stop; the receipt lists the affected input dates and the later rows that
-- depend on them. `fingerprint` covers the exact consumed rows (key and both stamps) so a recheck after any
-- approved repair can prove nothing drifted after verification.
-- Not provable here: in-place WGO and line updates that bypass the audited routes (those tables carry no
-- change stamp); NST value changes are covered only through the provider audits.
create function public.read_k1_rebaseline_input_check(p_cutoff date) returns jsonb
language sql stable security invoker set search_path = '' set timezone = 'UTC' as $$
  with wgo as materialized (
    select w.player_id, w.game_id, w.date as game_date
    from public.wgo_skater_stats w
    where w.season_id = 20262027 and w.games_played = 1
      and w.date between date '2026-09-01' and p_cutoff
      and w.game_id / 1000000 = 2026 and w.game_id / 10000 % 100 = 2
  ), latest as materialized (
    select distinct on (player_id) player_id, game_id, game_date
    from wgo order by player_id, game_date desc, game_id
  ), consumed as materialized (
    select l.player_id, l.game_id, l.game_date, r.updated_at as built_at, s.updated_at as support_at
    from latest l
    left join public.rolling_player_game_metrics r on r.player_id = l.player_id and r.game_date = l.game_date
      and r.strength_state = '5v5' and r.season = 20262027 and r.game_id = l.game_id
    left join public.rolling_player_metric_support_payloads s on s.player_id = l.player_id
      and s.game_date = l.game_date and s.strength_state = '5v5' and s.season = 20262027 and s.game_id = l.game_id
  ), floor_at as (
    select min(built_at) as t from consumed
  ), provider_audits as materialized (
    select row_number() over (order by a.run_time, a.job_name) as id, a.run_time, a.job_name, a.details,
      case when a.job_name = 'update-nst-gamelog' then 'nst'
        when a.job_name in ('update-all-wgo-skaters', '/api/v1/db/update-wgo-skaters') then 'wgo'
        when a.job_name like '%update-line-combinations%' then 'lines'
        else 'power_play' end as family
    from public.cron_job_audit a, floor_at f
    where a.run_time > f.t
      and (a.job_name in ('update-nst-gamelog', 'update-all-wgo-skaters', '/api/v1/db/update-wgo-skaters')
        or a.job_name like '%update-line-combinations%' or a.job_name like '%update-power-play-combinations%')
  ), named as (
    -- Every date or game an audit names. Text is matched by pattern before any cast.
    select p.id, p.run_time, p.family, x.d::date as input_date, null::bigint as game_id
    from provider_audits p, lateral (
      select (regexp_matches(coalesce(p.details #>> '{nstProgress,scope}', ''), '(\d{4}-\d{2}-\d{2})', 'g'))[1] as d
      union select p.details->>'rankingsSourceDate'
      union select p.details #>> '{context,startDate}'
      union select p.details #>> '{context,endDate}'
      union select (regexp_matches(coalesce(p.details->>'url', ''), '[?&](?:date|startDate|endDate)=(\d{4}-\d{2}-\d{2})', 'g'))[1]
      union select jsonb_array_elements_text(case when jsonb_typeof(p.details #> '{context,datesProcessed}') = 'array'
        then p.details #> '{context,datesProcessed}' else '[]'::jsonb end)
      union select jsonb_array_elements_text(case when jsonb_typeof(p.details #> '{context,failedDates}') = 'array'
        then p.details #> '{context,failedDates}' else '[]'::jsonb end)
      union select jsonb_array_elements_text(case when jsonb_typeof(p.details #> '{context,skippedDates}') = 'array'
        then p.details #> '{context,skippedDates}' else '[]'::jsonb end)
    ) x
    where x.d ~ '^\d{4}-\d{2}-\d{2}$'
    union all
    -- An explicit start/end range names every day in it.
    select p.id, p.run_time, p.family, g.day::date, null
    from provider_audits p,
      lateral (select (regexp_match(coalesce(p.details->>'url', ''), '[?&]startDate=(\d{4}-\d{2}-\d{2})'))[1] as lo,
                      (regexp_match(coalesce(p.details->>'url', ''), '[?&]endDate=(\d{4}-\d{2}-\d{2})'))[1] as hi) r,
      lateral generate_series(r.lo::date, r.hi::date, interval '1 day') g(day)
    where r.lo is not null and r.hi is not null and r.hi::date - r.lo::date between 0 and 366
    union all
    select p.id, p.run_time, p.family, null, x.g::bigint
    from provider_audits p, lateral (
      select (regexp_matches(coalesce(p.details->>'url', ''), '(?:[?&]gameId=|update-line-combinations/|update-power-play-combinations/)(\d{10})', 'g'))[1] as g
    ) x
  ), touches as materialized (
    -- player_id is null for an audit (it may touch anyone who appeared on the date or game).
    select n.run_time, n.family, n.input_date, n.game_id, null::bigint as player_id from named n
    union all
    select c.created_at, 'nst_row', c.date_scraped, null, c.player_id from public.nst_gamelog_5v5_counts c, floor_at f
      where c.created_at > f.t and c.season = 20262027
    union all
    select c.created_at, 'nst_row', c.date_scraped, null, c.player_id from public.nst_gamelog_5v5_counts_oi c, floor_at f
      where c.created_at > f.t and c.season = 20262027
    union all
    select c.created_at, 'nst_row', c.date_scraped, null, c.player_id from public.nst_gamelog_5v5_rates c, floor_at f
      where c.created_at > f.t and c.season = 20262027
  ), pp_rows as (
    select p."playerId" as player_id, p."gameId" as game_id, p.created_at
    from public."powerPlayCombinations" p, floor_at f where p.created_at > f.t
  ), inputs as materialized (
    -- Each consumed row with every appearance it embeds (its own and the earlier ones).
    select c.player_id, c.game_date as row_date, c.built_at, w.game_date as input_date, w.game_id
    from consumed c join wgo w on w.player_id = c.player_id and w.game_date <= c.game_date
  ), stale as materialized (
    -- A consumed row is stale when evidence for one of its inputs is newer than the row. Equality joins
    -- only (by date, by game), so the plan stays a hash join at any cohort size.
    select i.player_id, i.row_date, i.input_date, t.family, t.run_time as evidence_at
    from inputs i join touches t on t.input_date = i.input_date
    where t.run_time > i.built_at and (t.player_id is null or t.player_id = i.player_id)
    union all
    select i.player_id, i.row_date, i.input_date, t.family, t.run_time
    from inputs i join touches t on t.game_id = i.game_id
    where t.run_time > i.built_at and (t.player_id is null or t.player_id = i.player_id)
    union all
    select i.player_id, i.row_date, i.input_date, 'power_play_row', p.created_at
    from inputs i join pp_rows p on p.player_id = i.player_id and p.game_id = i.game_id
    where p.created_at > i.built_at
  ), inconclusive as (
    select 'consumed_row_missing_or_unpaired' as reason from consumed
      where built_at is null or support_at is null or built_at is distinct from support_at
    union all select 'no_consumed_rows' where not exists (select 1 from consumed)
    union all select 'provider_audit_names_no_input' from provider_audits p
      where not exists (select 1 from named n where n.id = p.id)
    union all select 'audit_history_does_not_reach_the_oldest_build' from floor_at f
      where f.t is not null and not exists (select 1 from public.cron_job_audit a
        where a.job_name = 'update-nst-gamelog' and a.run_time <= f.t)
    union all select 'audit_history_does_not_reach_the_oldest_build' from floor_at f
      where f.t is not null and not exists (select 1 from public.cron_job_audit a
        where a.job_name in ('update-all-wgo-skaters', '/api/v1/db/update-wgo-skaters') and a.run_time <= f.t)
  ), by_input as (
    select input_date, family, max(evidence_at) as evidence_at, count(distinct player_id) as rows,
      (array_agg(distinct player_id order by player_id))[1:25] as players,
      (array_agg(distinct row_date order by row_date)) as row_dates
    from stale group by input_date, family
  )
  select jsonb_build_object(
    'status', case when exists (select 1 from inconclusive) then 'inconclusive'
      when exists (select 1 from stale) then 'stale' else 'clean' end,
    'cutoff', p_cutoff,
    'consumedRows', (select count(*) from consumed),
    'oldestBuild', (select t from floor_at),
    'fingerprint', (select encode(sha256(convert_to(coalesce(string_agg(
        player_id || '|' || game_id || '|' || game_date || '|' || coalesce(to_jsonb(built_at) #>> '{}', 'null')
        || '|' || coalesce(to_jsonb(support_at) #>> '{}', 'null'), E'\n' order by player_id), ''), 'UTF8')), 'hex')
      from consumed),
    'inconclusive', coalesce((select jsonb_agg(distinct reason) from inconclusive), '[]'::jsonb),
    'affectedInputDates', coalesce((select jsonb_agg(distinct input_date order by input_date) from stale), '[]'::jsonb),
    'dependentRows', (select count(distinct player_id) from stale),
    'stale', coalesce((select jsonb_agg(jsonb_build_object('inputDate', input_date, 'family', family,
        'evidenceAt', evidence_at, 'rows', rows, 'rowDates', to_jsonb(row_dates), 'players', to_jsonb(players))
      order by input_date, family) from by_input), '[]'::jsonb))
$$;

revoke all on function public.read_k1_rebaseline_input_check(date) from public, anon, authenticated;
grant execute on function public.read_k1_rebaseline_input_check(date) to service_role;

-- A hold is terminal for its date (K-13; TJ Q2: "After any separately approved repair, recheck against the
-- exact inputs being published and stop if they drift after verification"). When a manual_pair claim for a
-- date ends 'blocked', the database records a hold with the fingerprint A-R4 had recorded for that date.
-- While a hold is open, every new manual_pair claim for that date is refused. A hold closes only when a newer
-- A-R4 row exists for the date: recorded after the block, with a different verified fingerprint (that is, a
-- fresh G-R2 over repaired inputs). Requires the dispatch ledger (20261118160000), which A-R0 already has live.
-- One-time; the rollback drops the triggers, the function and the table.
create table public.ranking_readiness_rebaseline_holds (
  dispatch_id uuid primary key,
  season_id integer not null,
  target_date date not null,
  held_at timestamptz not null,
  reason text,
  -- verified_fingerprint of the re-baseline row at the moment of the block (null if there was none)
  fingerprint text
);
alter table public.ranking_readiness_rebaseline_holds enable row level security;
revoke all on table public.ranking_readiness_rebaseline_holds from public, anon, authenticated, service_role;
grant select on table public.ranking_readiness_rebaseline_holds to service_role;

create function public.k1_rebaseline_hold_open(p_season integer, p_date date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.ranking_readiness_rebaseline_holds h
    where h.season_id = p_season and h.target_date = p_date
      and not exists (select 1 from public.ranking_readiness_rebaseline r
        where r.season_id = p_season and r.cutoff = p_date and r.recorded_at > h.held_at
          and r.verified_fingerprint is distinct from h.fingerprint))
$$;
revoke all on function public.k1_rebaseline_hold_open(integer, date) from public, anon, authenticated;
grant execute on function public.k1_rebaseline_hold_open(integer, date) to service_role;

create function public.k1_rebaseline_record_hold() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.ranking_readiness_rebaseline_holds (dispatch_id, season_id, target_date, held_at, reason, fingerprint)
  values (new.id, new.season_id, new.target_date, coalesce(new.finished_at, clock_timestamp()), new.reason,
    (select r.verified_fingerprint from public.ranking_readiness_rebaseline r
     where r.season_id = new.season_id and r.cutoff = new.target_date))
  on conflict (dispatch_id) do nothing;
  return null;
end $$;
revoke all on function public.k1_rebaseline_record_hold() from public, anon, authenticated;
create trigger ranking_dispatch_k1_rebaseline_hold after update of status on public.ranking_publication_dispatches
  for each row when (new.mode = 'manual_pair' and old.status = 'running' and new.status = 'blocked')
  execute function public.k1_rebaseline_record_hold();

create function public.k1_rebaseline_refuse_held_claim() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.k1_rebaseline_hold_open(new.season_id, new.target_date) then
    raise exception 'K1 re-baseline: % is held by a blocked manual_pair dispatch; a new G-R2 and A-R4 over repaired inputs must be recorded first', new.target_date
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.k1_rebaseline_refuse_held_claim() from public, anon, authenticated;
create trigger ranking_dispatch_k1_rebaseline_refuse_held before insert on public.ranking_publication_dispatches
  for each row when (new.mode = 'manual_pair' and new.status = 'running')
  execute function public.k1_rebaseline_refuse_held_claim();
create or replace function public.read_rankings_publication_readiness(
  p_season integer,
  p_last_served date,
  p_cutoff date
) returns jsonb
language plpgsql stable security invoker
set search_path = ''
set timezone = 'UTC'
as $$
declare
  season_year integer := p_season / 10000;
  season_start date;
  receipt jsonb;
begin
  if p_season is null or season_year not between 2000 and 2099
      or p_season % 10000 <> season_year + 1
      or p_last_served is null or p_cutoff is null then
    return jsonb_build_object('status', 'blocked', 'reason', 'invalid_scope');
  end if;
  season_start := make_date(season_year, 9, 1);
  if p_last_served < season_start or p_cutoff > make_date(season_year + 1, 6, 30)
      or (p_cutoff - p_last_served not between 1 and 14
        -- One-time K1 re-baseline (TJ, 2026-12-05): only the single recorded tuple may exceed 14 days.
        and not exists (select 1 from public.ranking_readiness_rebaseline x
          where x.season_id = p_season and x.last_served = p_last_served and x.cutoff = p_cutoff)) then
    return jsonb_build_object('status', 'blocked', 'reason', 'invalid_scope');
  end if;

  with calendar as materialized (
    select a.run_time, a.status, a.details #> '{responseOutcome,rankingsCalendar}' as proof
    from public.cron_job_audit a
    where a.job_name = '/api/v1/db/update-games'
      and a.run_time >= p_cutoff and a.run_time < p_cutoff + 2
      and a.details #>> '{responseOutcome,rankingsCalendar,version}' = '1'
      and (a.details #>> '{responseOutcome,rankingsCalendar,seasonId}' = p_season::text
        or a.details #> '{responseOutcome,rankingsCalendar,seasonId}' = 'null'::jsonb)
    order by a.run_time desc limit 1
  ), slate as materialized (
    select g.id, g.date, g."homeTeamId", g."awayTeamId", g."startTime",
      g.game_state_observed_at,
      case
        when g.game_state_observed_at is null then 'unknown'
        when g.game_schedule_state in ('PPD', 'SUSP', 'CNCL') then 'unplayed'
        when g.game_schedule_state = 'OK' and g.game_state in ('FINAL', 'OFF') then 'final'
        when g.game_schedule_state = 'OK' and g.game_state in ('FUT', 'PRE', 'LIVE', 'CRIT') then 'awaiting_final'
        else 'unknown'
      end as state
    from public.games g
    where g."seasonId" = p_season and g.type = 2
      and g.date > p_last_served and g.date <= p_cutoff
    order by g.date, g.id
    limit 225
  ), boxscores as materialized (
    select g.*, raw.payload, raw.payload_hash, raw.fetched_at
    from slate g
    left join public.nhl_api_game_payload_snapshot_heads head
      on head.game_id = g.id and head.endpoint = 'boxscore'
    left join public.nhl_api_game_payloads_raw raw
      on raw.id = head.raw_payload_id and raw.game_id = head.game_id
      and raw.endpoint = head.endpoint and raw.payload_hash = head.payload_hash
      and raw.game_date = g.date and raw.season_id = p_season
      and raw.fetched_at >= g."startTime"
      and (g.state = 'final' or raw.fetched_at >= g.game_state_observed_at)
      and raw.source_url = 'https://api-web.nhle.com/v1/gamecenter/' || g.id || '/boxscore'
    where g.state in ('final', 'awaiting_final')
  ), roster_arrays as materialized (
    select b.id, b.date, side.team, position.position,
      b.payload #> array['playerByGameStats', side.team, position.position] as players
    from boxscores b
    cross join (values ('homeTeam'), ('awayTeam')) side(team)
    cross join (values ('forwards'), ('defense')) position(position)
  ), roster as materialized (
    select a.id, a.date, a.team, a.position,
      case when jsonb_typeof(player->'playerId') = 'number'
        and player->>'playerId' ~ '^[1-9][0-9]{0,9}$'
        then (player->>'playerId')::bigint end as player_id,
      case when jsonb_typeof(player->'toi') = 'string'
        and player->>'toi' ~ '^[0-9]{1,3}:[0-5][0-9]$'
        then split_part(player->>'toi', ':', 1)::integer * 60
          + split_part(player->>'toi', ':', 2)::integer end as toi
    from roster_arrays a
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(a.players) = 'array' then a.players else '[]'::jsonb end
    ) as players(player)
  ), appearances as materialized (
    select id as game_id, date as game_date, player_id
    from roster
    where player_id is not null and toi > 0
  ), played_dates as (
    select distinct date from boxscores
  ), stages as materialized (
    select d.date, upstream.created_at as source_started_at,
      upstream.updated_at as source_completed_at,
      rolling.created_at as rolling_started_at,
      rolling.updated_at as rolling_completed_at,
      upstream.revision as source_revision, rolling.revision as rolling_revision,
      upstream.status = 'complete' and rolling.status = 'complete'
        and upstream.updated_at <= rolling.created_at as complete
    from played_dates d
    left join public.projection_pipeline_state upstream
      on upstream.pipeline_key = 'rolling_forge_pipeline'
      and upstream.scope_key = 'daily_incremental:' || (d.date + 1)
      and upstream.operation_key = 'upstream_skater_sources'
      and upstream.range_start_date = d.date + 1 and upstream.range_end_date = d.date + 1
    left join public.projection_pipeline_state rolling
      on rolling.pipeline_key = upstream.pipeline_key and rolling.scope_key = upstream.scope_key
      and rolling.operation_key = 'rolling_player_recompute'
      and rolling.range_start_date = d.date + 1 and rolling.range_end_date = d.date + 1
  ), source_receipts as materialized (
    select s.*,
      (select a.run_time
        from (
          select a.run_time, a.status, a.details
          from public.cron_job_audit a
          where a.run_time >= s.date + 1 and a.run_time < p_cutoff + 2
            and a.job_name = 'update-nst-gamelog'
            and (a.details->>'rankingsSourceDate' = s.date::text
              or a.details #>> '{nstProgress,scope}' like
                '{"version":2,"runMode":"incremental","dates":["' || s.date || '"],%')
          order by a.run_time desc limit 1
        ) a
        where a.status = 'success'
          -- The route stores scope as JSON text. Match the known leading
          -- v2/single-date header without casting unrelated legacy audit text.
          and a.details #>> '{nstProgress,scope}' like
            '{"version":2,"runMode":"incremental","dates":["' || s.date || '"],%'
          and a.details #>> '{nstProgress,scope}' not like '%"datasetType":%'
          and a.details #>> '{nstProgress,scope}' not like '%"datasetGroup":%'
          and a.details #>> '{nstProgress,scope}' not like '%"allowHistoricalDatedRequests":true%'
          and a.details #>> '{nstProgress,state}' = 'attempts_finished_coverage_unverified'
          and a.details #>> '{nstProgress,sourceOutcomes,unresolvedCount}' = '0'
          and a.details #> '{nstProgress,sourceDown}' = 'null'::jsonb
          and a.details #>> '{nstProgress,stoppedEarly}' = 'false'
          and a.details->>'auditPersistence' is distinct from 'not_confirmed'
          and a.details->>'writePersistence' is distinct from 'not_confirmed'
          and a.details #>> '{nstProgress,continuation,blocked}' = 'false'
          and a.details #>> '{nstProgress,continuation,nextIndex}' =
            a.details #>> '{nstProgress,continuation,totalUrls}'
          and a.details #>> '{nstProgress,plannedRequestCount}' ~ '^[1-9][0-9]*$'
          and a.details #>> '{nstProgress,plannedRequestCount}' =
            a.details #>> '{nstProgress,continuation,totalUrls}') as nst_completed_at,
      wgo.completed_at as wgo_completed_at,
      coalesce(wgo.standalone, false) as wgo_standalone
    from stages s
    left join lateral (
      -- The newest WGO audit that touched D decides: a later failed, partial or
      -- skipping run supersedes an earlier green one.
      select a.run_time as completed_at,
        a.details->>'url' = '/api/v1/db/update-wgo-skaters?action=all' as standalone
      from (
        select a.run_time, a.status, a.details, a.job_name, a.rows_affected
        from public.cron_job_audit a
        where a.run_time >= s.date + 1 and a.run_time < p_cutoff + 2
          and a.job_name in ('update-all-wgo-skaters', '/api/v1/db/update-wgo-skaters')
          and (a.details->>'rankingsSourceDate' = s.date::text
            or a.details #>> '{context,startDate}' = s.date::text
            or a.details->>'url' ~ ('[?&](date|startDate)=' || s.date || '(&|$)')
            or coalesce(a.details #> '{context,datesProcessed}' ? (s.date::text), false)
            or coalesce(a.details #> '{context,failedDates}' ? (s.date::text), false)
            or coalesce(a.details #> '{context,skippedDates}' ? (s.date::text), false))
        order by a.run_time desc limit 1
      ) a
      where a.status = 'success'
        and a.details #>> '{context,failedDatesCount}' = '0'
        and a.details->>'auditPersistence' is distinct from 'not_confirmed'
        and a.details->>'writePersistence' is distinct from 'not_confirmed'
        and (
          -- In-pipeline receipt (current FORGE): an explicit start date of D.
          (a.details #>> '{context,startDate}' = s.date::text and (
            (a.job_name = 'update-all-wgo-skaters'
              and a.details #> '{context,datesProcessed}' ? (s.date::text))
            or
            (a.job_name = '/api/v1/db/update-wgo-skaters' and a.rows_affected > 0
              and a.details #>> '{context,season}' = p_season::text
              and a.details #>> '{context,endDate}' = s.date::text
              and a.details #>> '{context,skippedDatesCount}' = '0')))
          or
          -- Standalone incremental run (scheduled action=all, no start date). The
          -- recorded digest must equal the rows read now, so a later partial or
          -- unaudited rewrite of D cannot pass on this run's green audit.
          (a.job_name = 'update-all-wgo-skaters'
            and a.details->>'url' = '/api/v1/db/update-wgo-skaters?action=all'
            and a.details #> '{context,startDate}' is null
            and a.details #> '{context,datesProcessed}' ? (s.date::text)
            and not coalesce(a.details #> '{context,failedDates}' ? (s.date::text), false)
            and jsonb_typeof(a.details #> array['context', 'sourceDigests', s.date::text]) = 'object'
            and exists (
              select 1 from public.wgo_skater_date_digest(s.date) digest
              where digest->>'rows' = a.details #>> array['context', 'sourceDigests', s.date::text, 'rows']
                and (digest->>'rows')::bigint > 0
                and digest->>'md5' = a.details #>> array['context', 'sourceDigests', s.date::text, 'md5'])))
    ) wgo on true
  ), producer_receipts as materialized (
    select s.date, s.source_revision, s.rolling_revision, s.nst_completed_at, s.wgo_completed_at,
      s.wgo_standalone,
      coalesce(repair.started_at, daily.started_at) as rolling_started_at,
      coalesce(repair.completed_at, daily.completed_at) as rolling_completed_at
    from source_receipts s
    left join lateral (
      select s.rolling_started_at as started_at, s.rolling_completed_at as completed_at
      where s.complete and s.nst_completed_at between s.source_started_at and s.source_completed_at
        and (s.wgo_completed_at between s.nst_completed_at and s.source_completed_at
          -- A standalone WGO run precedes the pipeline; it must still finish
          -- before the upstream stage records completion.
          or (s.wgo_standalone and s.wgo_completed_at <= s.source_completed_at))
    ) daily on true
    left join lateral (
      -- Allow a later, explicitly scoped rolling repair after both durable
      -- provider receipts. The rolling route emits this compact terminal
      -- proof only after an untruncated whole-cohort 5v5 write.
      select scoped.started_at, scoped.run_time as completed_at
      from (
        select a.run_time, case when a.details #>> '{timing,startedAt}' ~
          '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
          then (a.details #>> '{timing,startedAt}')::timestamptz end as started_at
        from public.cron_job_audit a
        where a.run_time >= s.date + 1 and a.run_time < p_cutoff + 2
          and a.job_name = '/api/v1/db/update-rolling-player-averages'
          and a.status = 'success'
          and a.details #>> '{responseOutcome,success}' = 'true'
          and a.details #>> '{responseOutcome,rankingSourceDate}' = s.date::text
          and a.details #>> '{responseOutcome,rankingSourceSeason}' = p_season::text
      ) scoped
      where s.nst_completed_at is not null and s.wgo_completed_at is not null
        and scoped.started_at between greatest(s.nst_completed_at, s.wgo_completed_at) and scoped.run_time
        and scoped.run_time - scoped.started_at <= interval '240 seconds'
        and (daily.completed_at is null or scoped.run_time > daily.completed_at)
      order by scoped.run_time desc limit 1
    ) repair on true
  ), wgo_source as materialized (
    select w.player_id, w.game_id, w.date as game_date, w.toi_per_game_5v5
    from public.wgo_skater_stats w
    where w.season_id = p_season and w.games_played = 1
      and w.date between season_start and p_cutoff
    limit 60001
  ), wgo as materialized (
    select * from wgo_source
    where game_id / 1000000 = season_year and game_id / 10000 % 100 = 2
  ), baseline as (
    select distinct player_id from wgo where game_date <= p_last_served
  ), published_baseline as materialized (
    select r.entity_id as player_id
    from public.entity_metric_rankings r
    where r.entity_type = 'skater' and r.season_id = p_season
      and r.snapshot_date = p_last_served and r.strength_state = '5v5'
      and r.window_type = 'season' and r.window_size = 0
      and r.metric_key = 'points_per_60' and r.peer_group_type = 'all_skaters'
      and r.peer_group_key = 'all'
    limit 1001
  ), latest as materialized (
    select distinct on (player_id) player_id, game_id, game_date
    from wgo
    order by player_id, game_date desc, game_id
    limit 1001
  ), rolling_expected as (
    select player_id, game_id, game_date from latest
    union select player_id, game_id, game_date from appearances
  ), rolling as materialized (
    select e.*, row.updated_at, support.updated_at as support_updated_at,
      row.game_id = e.game_id and support.game_id = e.game_id
        and support.support_payload #>> '{windowCountSupport,version}' =
          'rolling-player-window-counts-v1' as exact_source
    from rolling_expected e
    left join public.rolling_player_game_metrics row on row.player_id = e.player_id
      and row.game_date = e.game_date and row.strength_state = '5v5' and row.season = p_season
    left join public.rolling_player_metric_support_payloads support
      on support.player_id = e.player_id and support.game_date = e.game_date
      and support.strength_state = '5v5' and support.season = p_season
  ), contradictions as (
    select 'official_boxscore_without_scheduled_final' as reason
    from public.nhl_api_game_payloads_raw raw
    join public.nhl_api_game_payload_snapshot_heads head on head.raw_payload_id = raw.id
      and head.game_id = raw.game_id and head.endpoint = raw.endpoint and head.payload_hash = raw.payload_hash
    where raw.season_id = p_season and raw.endpoint = 'boxscore'
      and raw.game_date > p_last_served and raw.game_date <= p_cutoff
      and raw.payload->>'gameType' = '2'
      and raw.payload->>'gameState' in ('FINAL', 'OFF')
      and not exists (select 1 from slate g
        where g.id = raw.game_id and g.date = raw.game_date and g.state in ('final', 'awaiting_final'))
  ), gaps as (
    select 'unknown_schedule' as reason from slate where state = 'unknown'
    union all select reason from contradictions
    union all select 'cutoff_schedule_unverified' where not exists (
      select 1 from calendar where status = 'success' and proof->>'status' = 'complete'
        and jsonb_typeof(proof->'days'->p_cutoff::text) = 'array'
    )
    union all select 'calendar_slate_mismatch'
      from generate_series(1, p_cutoff - p_last_served) days(offset_days)
      cross join calendar
      where proof->'days'->((p_last_served + offset_days)::text) is distinct from
        coalesce((select jsonb_agg(g.id order by g.id)
          from slate g where g.date = p_last_served + offset_days), '[]'::jsonb)
        -- Re-baselined tuple: a day older than the cutoff receipt's 15 days is checked below instead.
        -- A receipt without a days map counts as listing no day (coalesce), so nothing is skipped.
        and not (exists (select 1 from public.ranking_readiness_rebaseline x
          where x.season_id = p_season and x.last_served = p_last_served and x.cutoff = p_cutoff)
          and not coalesce(jsonb_exists(proof->'days', (p_last_served + offset_days)::text), false))
    union all select 'calendar_slate_mismatch'
      -- Re-baselined tuple only: each day absent from the cutoff receipt must match the newest
      -- successful complete calendar receipt that lists it, run on or after that day and before D + 2.
      from generate_series(1, p_cutoff - p_last_served) days(offset_days)
      cross join calendar c
      left join lateral (
        select a.details #> '{responseOutcome,rankingsCalendar}' as proof
        from public.cron_job_audit a
        where a.job_name = '/api/v1/db/update-games'
          and a.run_time >= p_last_served + offset_days and a.run_time < p_cutoff + 2
          and a.status = 'success'
          and a.details #>> '{responseOutcome,rankingsCalendar,version}' = '1'
          and a.details #>> '{responseOutcome,rankingsCalendar,status}' = 'complete'
          and (a.details #>> '{responseOutcome,rankingsCalendar,seasonId}' = p_season::text
            or a.details #> '{responseOutcome,rankingsCalendar,seasonId}' = 'null'::jsonb)
          and jsonb_typeof(a.details #> array['responseOutcome', 'rankingsCalendar', 'days',
            (p_last_served + offset_days)::text]) = 'array'
        order by a.run_time desc limit 1
      ) day_proof on true
      where exists (select 1 from public.ranking_readiness_rebaseline x
          where x.season_id = p_season and x.last_served = p_last_served and x.cutoff = p_cutoff)
        and not coalesce(jsonb_exists(c.proof->'days', (p_last_served + offset_days)::text), false)
        and (day_proof.proof is null
          or day_proof.proof->'days'->((p_last_served + offset_days)::text) is distinct from
            coalesce((select jsonb_agg(g.id order by g.id)
              from slate g where g.date = p_last_served + offset_days), '[]'::jsonb))
    union all select 'game_budget' where (select count(*) from slate) >= 225
    union all select 'invalid_boxscore' from boxscores b
      where (b.payload->'id' = to_jsonb(b.id) and b.payload->'season' = to_jsonb(p_season)
        and b.payload->'gameDate' = to_jsonb(b.date) and b.payload->'gameType' = '2'::jsonb
        and b.payload->>'gameState' in ('FINAL', 'OFF') and b.payload->>'gameScheduleState' = 'OK'
        and b.payload #> '{homeTeam,id}' = to_jsonb(b."homeTeamId")
        and b.payload #> '{awayTeam,id}' = to_jsonb(b."awayTeamId")) is not true
    union all select 'invalid_official_roster' from roster_arrays a
      where jsonb_typeof(a.players) is distinct from 'array'
        or not exists (select 1 from roster r where r.id = a.id and r.team = a.team and r.toi > 0)
    union all select 'invalid_official_roster' from roster where player_id is null or toi is null
    union all select 'ambiguous_official_appearance' from roster group by player_id, date having count(*) > 1
    union all select 'upstream_receipt_missing' from producer_receipts
      where nst_completed_at is null or wgo_completed_at is null
    union all select 'rolling_receipt_missing' from producer_receipts where rolling_started_at is null
    union all select 'wgo_budget' where (select count(*) from wgo_source) > 60000
    union all select 'invalid_wgo_identity' from wgo_source
      where game_id is null or player_id <= 0 or game_id / 1000000 <> season_year
    union all select 'ambiguous_wgo_appearance' from wgo group by player_id, game_date having count(*) > 1
    union all select 'baseline_cohort_mismatch'
      where not exists (select 1 from published_baseline)
        or exists (select player_id from baseline except select player_id from published_baseline)
        or exists (select player_id from published_baseline except select player_id from baseline)
    union all select 'wgo_appearance_mismatch' where
      exists (select player_id, game_id, game_date from appearances
        except select player_id, game_id, game_date from wgo where game_date > p_last_served)
      or exists (select player_id, game_id, game_date from wgo where game_date > p_last_served
        except select player_id, game_id, game_date from appearances)
    union all select 'nst_5v5_input_missing'
      from wgo w
      join appearances a using (player_id, game_id, game_date)
      left join public.nst_gamelog_5v5_counts counts on counts.player_id = w.player_id
        and counts.date_scraped = w.game_date and counts.season = p_season
      left join public.nst_gamelog_5v5_counts_oi oi on oi.player_id = w.player_id
        and oi.date_scraped = w.game_date and oi.season = p_season
      where not coalesce(
        (w.toi_per_game_5v5 = 0 and coalesce(counts.toi, 0) = 0 and coalesce(oi.toi, 0) = 0)
        or (
          -- Match the rolling producer's precedence. Rates and secondary
          -- fields can legitimately be absent when raw counts supply values.
          counts.toi > 0 and oi.toi > 0 and counts.goals is not null
          and counts.total_points is not null and counts.total_assists is not null
          and counts.first_assists is not null and counts.shots is not null
          and counts.icf is not null and counts.iff is not null and counts.ixg is not null
          and oi.gf is not null and oi.ga is not null and oi.xgf is not null and oi.xga is not null
        ), false)
    union all select 'cohort_budget' where (select count(*) from latest) not between 1 and 1000
    union all select 'rolling_5v5_source_missing' from rolling r
      left join producer_receipts d on d.date = r.game_date
      where r.exact_source is not true or r.updated_at is null or r.support_updated_at is null
        -- Pre-baseline inputs can predate the shared stamp. A newer support
        -- row still signals a write the corresponding rolling row never saw.
        or r.support_updated_at > r.updated_at
        or (r.game_date > p_last_served and (
          r.updated_at is distinct from r.support_updated_at
          or r.updated_at < d.rolling_started_at or r.updated_at > d.rolling_completed_at
        ))
  ), detail as (
    select array(select distinct reason from gaps order by reason) as reasons,
      (select count(*) from slate) as games,
      (select count(*) from appearances) as appearances
  )
  select case
    when cardinality(detail.reasons) > 0 then jsonb_build_object(
      'status', 'blocked', 'reason', 'source_incomplete', 'details', detail.reasons)
    when not exists (select 1 from slate where date = p_cutoff and state in ('final', 'awaiting_final'))
      then jsonb_build_object('status', 'no_slate', 'cutoffDate', p_cutoff)
    else jsonb_build_object(
      'status', 'ready', 'cutoffDate', p_cutoff,
      'readyAt', greatest(
        (select run_time from calendar),
        (select max(greatest(fetched_at, game_state_observed_at)) from boxscores),
        (select max(rolling_completed_at) from producer_receipts),
        (select max(greatest(updated_at, support_updated_at)) from rolling)
      ),
      'expectedRollingSources', (
        select jsonb_agg(jsonb_build_object('playerId', r.player_id, 'gameId', r.game_id,
          'gameDate', r.game_date, 'updatedAt', r.updated_at, 'supportUpdatedAt', r.support_updated_at)
          order by r.player_id)
        from latest l join rolling r using (player_id, game_id, game_date)
      ),
      'evidence', jsonb_build_object(
        'games', detail.games, 'appearances', detail.appearances,
        'calendar', (select jsonb_build_array(run_time, proof) from calendar),
        'slate', (select jsonb_agg(jsonb_build_array(id, date, state, game_state_observed_at)
          order by id) from slate),
        'boxscores', (select jsonb_agg(jsonb_build_array(id, payload_hash) order by id) from boxscores),
        'stages', (select jsonb_agg(to_jsonb(d) order by d.date) from producer_receipts d),
        'rollingGap', (select jsonb_agg(jsonb_build_array(player_id, game_id, game_date,
          updated_at, support_updated_at) order by player_id, game_date)
          from rolling where game_date > p_last_served)
      )
    )
    end
  into receipt
  from detail;
  return receipt;
end;
$$;

revoke all on function public.read_rankings_publication_readiness(integer, date, date)
  from public, anon, authenticated;
grant execute on function public.read_rankings_publication_readiness(integer, date, date)
  to service_role;
