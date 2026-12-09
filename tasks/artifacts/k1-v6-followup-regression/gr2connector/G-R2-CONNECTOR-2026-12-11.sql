-- G-R2 gate read for the one-time K1 re-baseline at D* = 2026-12-11, ONE connector statement (K-61). PROPOSED; needs its
-- own TJ yes. Read only; nothing is written. Built by build_gr2c.py from the psql kit G-R2-2026-12-11.sql (sha256
-- 9b38a533): its seven statements byte for byte, as one SELECT; one 115 s limit (echoed), run as
-- the connector's role. Run ONCE through the connector; save the returned row verbatim; decide with
-- check_gr2c.py 2026-12-11 <pins-gr2-after-v6.json> <result.json>. An error, a timeout (57014) or no response is HOLD: stop.
begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local time zone 'UTC';
set local statement_timeout = '115s';
select current_setting('transaction_read_only') as ro,
  current_setting('transaction_isolation') as iso,
  current_setting('statement_timeout') as stmt_timeout,
  current_user::text as run_as,
  (select r.rolsuper or r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) as sees_all_rows,
  (select (with calendar as materialized (
    select a.run_time, a.status, a.details #> '{responseOutcome,rankingsCalendar}' as proof
    from public.cron_job_audit a
    where a.job_name = '/api/v1/db/update-games'
      and a.run_time >= date '2026-12-11' and a.run_time < date '2026-12-11' + 2
      and a.details #>> '{responseOutcome,rankingsCalendar,version}' = '1'
      and (a.details #>> '{responseOutcome,rankingsCalendar,seasonId}' = 20262027::text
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
    where g."seasonId" = 20262027 and g.type = 2
      and g.date > date '2026-11-19' and g.date <= date '2026-12-11'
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
      and raw.game_date = g.date and raw.season_id = 20262027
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
          where a.run_time >= s.date + 1 and a.run_time < date '2026-12-11' + 2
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
        where a.run_time >= s.date + 1 and a.run_time < date '2026-12-11' + 2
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
              and a.details #>> '{context,season}' = 20262027::text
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
        where a.run_time >= s.date + 1 and a.run_time < date '2026-12-11' + 2
          and a.job_name = '/api/v1/db/update-rolling-player-averages'
          and a.status = 'success'
          and a.details #>> '{responseOutcome,success}' = 'true'
          and a.details #>> '{responseOutcome,rankingSourceDate}' = s.date::text
          and a.details #>> '{responseOutcome,rankingSourceSeason}' = 20262027::text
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
    where w.season_id = 20262027 and w.games_played = 1
      and w.date between date '2026-09-01' and date '2026-12-11'
    limit 60001
  ), wgo as materialized (
    select * from wgo_source
    where game_id / 1000000 = 2026 and game_id / 10000 % 100 = 2
  ), baseline as (
    select distinct player_id from wgo where game_date <= date '2026-11-19'
  ), published_baseline as materialized (
    select r.entity_id as player_id
    from public.entity_metric_rankings r
    where r.entity_type = 'skater' and r.season_id = 20262027
      and r.snapshot_date = date '2026-11-19' and r.strength_state = '5v5'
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
      and row.game_date = e.game_date and row.strength_state = '5v5' and row.season = 20262027
    left join public.rolling_player_metric_support_payloads support
      on support.player_id = e.player_id and support.game_date = e.game_date
      and support.strength_state = '5v5' and support.season = 20262027
  ), contradictions as (
    select 'official_boxscore_without_scheduled_final' as reason
    from public.nhl_api_game_payloads_raw raw
    join public.nhl_api_game_payload_snapshot_heads head on head.raw_payload_id = raw.id
      and head.game_id = raw.game_id and head.endpoint = raw.endpoint and head.payload_hash = raw.payload_hash
    where raw.season_id = 20262027 and raw.endpoint = 'boxscore'
      and raw.game_date > date '2026-11-19' and raw.game_date <= date '2026-12-11'
      and raw.payload->>'gameType' = '2'
      and raw.payload->>'gameState' in ('FINAL', 'OFF')
      and not exists (select 1 from slate g
        where g.id = raw.game_id and g.date = raw.game_date and g.state in ('final', 'awaiting_final'))
  ), gaps as (
    select 'unknown_schedule' as reason from slate where state = 'unknown'
    union all select reason from contradictions
    union all select 'cutoff_schedule_unverified' where not exists (
      select 1 from calendar where status = 'success' and proof->>'status' = 'complete'
        and jsonb_typeof(proof->'days'->date '2026-12-11'::text) = 'array'
    )
    union all select 'calendar_slate_mismatch'
      from generate_series(1, date '2026-12-11' - date '2026-11-19') days(offset_days)
      cross join calendar
      where proof->'days'->((date '2026-11-19' + offset_days)::text) is distinct from
        coalesce((select jsonb_agg(g.id order by g.id)
          from slate g where g.date = date '2026-11-19' + offset_days), '[]'::jsonb)
        -- Re-baselined tuple: a day older than the cutoff receipt's 15 days is checked below instead.
        -- A receipt without a days map counts as listing no day (coalesce), so nothing is skipped.
        and not (true /* authorization forced for the gate read */
          and not coalesce(jsonb_exists(proof->'days', (date '2026-11-19' + offset_days)::text), false))
    union all select 'calendar_slate_mismatch'
      -- Re-baselined tuple only: each day absent from the cutoff receipt must match the newest
      -- successful complete calendar receipt that lists it, run on or after that day and before D + 2.
      from generate_series(1, date '2026-12-11' - date '2026-11-19') days(offset_days)
      cross join calendar c
      left join lateral (
        select a.details #> '{responseOutcome,rankingsCalendar}' as proof
        from public.cron_job_audit a
        where a.job_name = '/api/v1/db/update-games'
          and a.run_time >= date '2026-11-19' + offset_days and a.run_time < date '2026-12-11' + 2
          and a.status = 'success'
          and a.details #>> '{responseOutcome,rankingsCalendar,version}' = '1'
          and a.details #>> '{responseOutcome,rankingsCalendar,status}' = 'complete'
          and (a.details #>> '{responseOutcome,rankingsCalendar,seasonId}' = 20262027::text
            or a.details #> '{responseOutcome,rankingsCalendar,seasonId}' = 'null'::jsonb)
          and jsonb_typeof(a.details #> array['responseOutcome', 'rankingsCalendar', 'days',
            (date '2026-11-19' + offset_days)::text]) = 'array'
        order by a.run_time desc limit 1
      ) day_proof on true
      where true /* authorization forced for the gate read */
        and not coalesce(jsonb_exists(c.proof->'days', (date '2026-11-19' + offset_days)::text), false)
        and (day_proof.proof is null
          or day_proof.proof->'days'->((date '2026-11-19' + offset_days)::text) is distinct from
            coalesce((select jsonb_agg(g.id order by g.id)
              from slate g where g.date = date '2026-11-19' + offset_days), '[]'::jsonb))
    union all select 'game_budget' where (select count(*) from slate) >= 225
    union all select 'invalid_boxscore' from boxscores b
      where (b.payload->'id' = to_jsonb(b.id) and b.payload->'season' = to_jsonb(20262027)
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
      where game_id is null or player_id <= 0 or game_id / 1000000 <> 2026
    union all select 'ambiguous_wgo_appearance' from wgo group by player_id, game_date having count(*) > 1
    union all select 'baseline_cohort_mismatch'
      where not exists (select 1 from published_baseline)
        or exists (select player_id from baseline except select player_id from published_baseline)
        or exists (select player_id from published_baseline except select player_id from baseline)
    union all select 'wgo_appearance_mismatch' where
      exists (select player_id, game_id, game_date from appearances
        except select player_id, game_id, game_date from wgo where game_date > date '2026-11-19')
      or exists (select player_id, game_id, game_date from wgo where game_date > date '2026-11-19'
        except select player_id, game_id, game_date from appearances)
    union all select 'nst_5v5_input_missing'
      from wgo w
      join appearances a using (player_id, game_id, game_date)
      left join public.nst_gamelog_5v5_counts counts on counts.player_id = w.player_id
        and counts.date_scraped = w.game_date and counts.season = 20262027
      left join public.nst_gamelog_5v5_counts_oi oi on oi.player_id = w.player_id
        and oi.date_scraped = w.game_date and oi.season = 20262027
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
        or (r.game_date > date '2026-11-19' and (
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
    when not exists (select 1 from slate where date = date '2026-12-11' and state in ('final', 'awaiting_final'))
      then jsonb_build_object('status', 'no_slate', 'cutoffDate', date '2026-12-11')
    else jsonb_build_object(
      'status', 'ready', 'cutoffDate', date '2026-12-11',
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
          from rolling where game_date > date '2026-11-19')
      )
    )
    end
  from detail)) as g1,
  (select (with calendar as materialized (
    select a.run_time, a.status, a.details #> '{responseOutcome,rankingsCalendar}' as proof
    from public.cron_job_audit a
    where a.job_name = '/api/v1/db/update-games'
      and a.run_time >= date '2026-12-11' and a.run_time < date '2026-12-11' + 2
      and a.details #>> '{responseOutcome,rankingsCalendar,version}' = '1'
      and (a.details #>> '{responseOutcome,rankingsCalendar,seasonId}' = 20262027::text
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
    where g."seasonId" = 20262027 and g.type = 2
      and g.date > date '2026-11-19' and g.date <= date '2026-12-11'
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
      and raw.game_date = g.date and raw.season_id = 20262027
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
          where a.run_time >= s.date + 1 and a.run_time < date '2026-12-11' + 2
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
        where a.run_time >= s.date + 1 and a.run_time < date '2026-12-11' + 2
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
              and a.details #>> '{context,season}' = 20262027::text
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
        where a.run_time >= s.date + 1 and a.run_time < date '2026-12-11' + 2
          and a.job_name = '/api/v1/db/update-rolling-player-averages'
          and a.status = 'success'
          and a.details #>> '{responseOutcome,success}' = 'true'
          and a.details #>> '{responseOutcome,rankingSourceDate}' = s.date::text
          and a.details #>> '{responseOutcome,rankingSourceSeason}' = 20262027::text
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
    where w.season_id = 20262027 and w.games_played = 1
      and w.date between date '2026-09-01' and date '2026-12-11'
    limit 60001
  ), wgo as materialized (
    select * from wgo_source
    where game_id / 1000000 = 2026 and game_id / 10000 % 100 = 2
  ), baseline as (
    select distinct player_id from wgo where game_date <= date '2026-11-19'
  ), published_baseline as materialized (
    select r.entity_id as player_id
    from public.entity_metric_rankings r
    where r.entity_type = 'skater' and r.season_id = 20262027
      and r.snapshot_date = date '2026-11-19' and r.strength_state = '5v5'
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
      and row.game_date = e.game_date and row.strength_state = '5v5' and row.season = 20262027
    left join public.rolling_player_metric_support_payloads support
      on support.player_id = e.player_id and support.game_date = e.game_date
      and support.strength_state = '5v5' and support.season = 20262027
  ), contradictions as (
    select 'official_boxscore_without_scheduled_final' as reason
    from public.nhl_api_game_payloads_raw raw
    join public.nhl_api_game_payload_snapshot_heads head on head.raw_payload_id = raw.id
      and head.game_id = raw.game_id and head.endpoint = raw.endpoint and head.payload_hash = raw.payload_hash
    where raw.season_id = 20262027 and raw.endpoint = 'boxscore'
      and raw.game_date > date '2026-11-19' and raw.game_date <= date '2026-12-11'
      and raw.payload->>'gameType' = '2'
      and raw.payload->>'gameState' in ('FINAL', 'OFF')
      and not exists (select 1 from slate g
        where g.id = raw.game_id and g.date = raw.game_date and g.state in ('final', 'awaiting_final'))
  ), gaps as (
    select 'unknown_schedule' as reason from slate where state = 'unknown'
    union all select reason from contradictions
    union all select 'cutoff_schedule_unverified' where not exists (
      select 1 from calendar where status = 'success' and proof->>'status' = 'complete'
        and jsonb_typeof(proof->'days'->date '2026-12-11'::text) = 'array'
    )
    union all select 'calendar_slate_mismatch'
      from generate_series(1, date '2026-12-11' - date '2026-11-19') days(offset_days)
      cross join calendar
      where proof->'days'->((date '2026-11-19' + offset_days)::text) is distinct from
        coalesce((select jsonb_agg(g.id order by g.id)
          from slate g where g.date = date '2026-11-19' + offset_days), '[]'::jsonb)
        -- Re-baselined tuple: a day older than the cutoff receipt's 15 days is checked below instead.
        -- A receipt without a days map counts as listing no day (coalesce), so nothing is skipped.
        and not (true
          and not coalesce(jsonb_exists(proof->'days', (date '2026-11-19' + offset_days)::text), false))
    union all select 'calendar_slate_mismatch'
      -- Re-baselined tuple only: each day absent from the cutoff receipt must match the newest
      -- successful complete calendar receipt that lists it, run on or after that day and before D + 2.
      from generate_series(1, date '2026-12-11' - date '2026-11-19') days(offset_days)
      cross join calendar c
      left join lateral (
        select a.details #> '{responseOutcome,rankingsCalendar}' as proof
        from public.cron_job_audit a
        where a.job_name = '/api/v1/db/update-games'
          and a.run_time >= date '2026-11-19' + offset_days and a.run_time < date '2026-12-11' + 2
          and a.status = 'success'
          and a.details #>> '{responseOutcome,rankingsCalendar,version}' = '1'
          and a.details #>> '{responseOutcome,rankingsCalendar,status}' = 'complete'
          and (a.details #>> '{responseOutcome,rankingsCalendar,seasonId}' = 20262027::text
            or a.details #> '{responseOutcome,rankingsCalendar,seasonId}' = 'null'::jsonb)
          and jsonb_typeof(a.details #> array['responseOutcome', 'rankingsCalendar', 'days',
            (date '2026-11-19' + offset_days)::text]) = 'array'
        order by a.run_time desc limit 1
      ) day_proof on true
      where true
        and not coalesce(jsonb_exists(c.proof->'days', (date '2026-11-19' + offset_days)::text), false)
        and (day_proof.proof is null
          or day_proof.proof->'days'->((date '2026-11-19' + offset_days)::text) is distinct from
            coalesce((select jsonb_agg(g.id order by g.id)
              from slate g where g.date = date '2026-11-19' + offset_days), '[]'::jsonb))
    union all select 'game_budget' where (select count(*) from slate) >= 225
    union all select 'invalid_boxscore' from boxscores b
      where (b.payload->'id' = to_jsonb(b.id) and b.payload->'season' = to_jsonb(20262027)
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
      where game_id is null or player_id <= 0 or game_id / 1000000 <> 2026
    union all select 'ambiguous_wgo_appearance' from wgo group by player_id, game_date having count(*) > 1
    union all select 'baseline_cohort_mismatch'
      where not exists (select 1 from published_baseline)
        or exists (select player_id from baseline except select player_id from published_baseline)
        or exists (select player_id from published_baseline except select player_id from baseline)
    union all select 'wgo_appearance_mismatch' where
      exists (select player_id, game_id, game_date from appearances
        except select player_id, game_id, game_date from wgo where game_date > date '2026-11-19')
      or exists (select player_id, game_id, game_date from wgo where game_date > date '2026-11-19'
        except select player_id, game_id, game_date from appearances)
    union all select 'nst_5v5_input_missing'
      from wgo w
      join appearances a using (player_id, game_id, game_date)
      left join public.nst_gamelog_5v5_counts counts on counts.player_id = w.player_id
        and counts.date_scraped = w.game_date and counts.season = 20262027
      left join public.nst_gamelog_5v5_counts_oi oi on oi.player_id = w.player_id
        and oi.date_scraped = w.game_date and oi.season = 20262027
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
        or (r.game_date > date '2026-11-19' and (
          r.updated_at is distinct from r.support_updated_at
          or r.updated_at < d.rolling_started_at or r.updated_at > d.rolling_completed_at
        ))
  )
select jsonb_build_object(
  'reasons', (select jsonb_object_agg(reason, n) from (select reason, count(*) n from gaps group by reason) x),
  'rollingGapByDate', (select jsonb_object_agg(game_date, n) from (select r.game_date, count(*) n
      from rolling r left join producer_receipts d on d.date = r.game_date where r.exact_source is not true or r.updated_at is null or r.support_updated_at is null
        -- Pre-baseline inputs can predate the shared stamp. A newer support
        -- row still signals a write the corresponding rolling row never saw.
        or r.support_updated_at > r.updated_at
        or (r.game_date > date '2026-11-19' and (
          r.updated_at is distinct from r.support_updated_at
          or r.updated_at < d.rolling_started_at or r.updated_at > d.rolling_completed_at
        )) group by r.game_date) x),
  'receipts', (select jsonb_agg(jsonb_build_array(date, nst_completed_at, wgo_completed_at,
      rolling_started_at, rolling_completed_at) order by date) from producer_receipts),
  'games', (select count(*) from slate), 'gameBudget', 225,
  'slateByDate', (select jsonb_object_agg(date, n) from (select date, count(*) n from slate group by date) x),
  'cohort', (select count(*) from latest), 'baseline', (select count(*) from baseline),
  'publishedBaseline', (select count(*) from published_baseline),
  -- Scoped-repair freshness needs line rows for every game and all three NST 5v5 families per appearance.
  'gamesWithoutTwoLineRows', (select coalesce(jsonb_agg(jsonb_build_array(g.date, g.id) order by g.date, g.id), '[]')
      from slate g where g.state in ('final', 'awaiting_final')
        and (select count(distinct l."teamId") from public."lineCombinations" l where l."gameId" = g.id) < 2),
  'appearancesWithoutNstFamilies', (select coalesce(jsonb_object_agg(game_date, n), '{}') from (
      select a.game_date, count(*) n from appearances a
      where not exists (select 1 from public.nst_gamelog_5v5_counts c where c.player_id = a.player_id and c.date_scraped = a.game_date and c.season = 20262027)
         or not exists (select 1 from public.nst_gamelog_5v5_rates c where c.player_id = a.player_id and c.date_scraped = a.game_date and c.season = 20262027)
         or not exists (select 1 from public.nst_gamelog_5v5_counts_oi c where c.player_id = a.player_id and c.date_scraped = a.game_date and c.season = 20262027)
      group by a.game_date) x)))) as g2,
  (select public.read_k1_rebaseline_input_check(date '2026-12-11')) as g3,
  (select jsonb_build_array(public.latest_ranking_publication_cutoff(20262027),
  (select jsonb_agg(jsonb_build_array(surface, window_type, window_size, status, completed_at) order by surface, window_size)
   from public.ranking_publications where season_id = 20262027 and snapshot_date = date '2026-11-19'
     and strength_state = '5v5' and peer_group_type = 'all_skaters'))) as g4,
  (select coalesce(jsonb_agg(jsonb_build_array(mode, status, stage, target_date, prior_cutoff, started_at, reason)
  order by started_at), '[]') from (select * from public.ranking_publication_dispatches
  where season_id = 20262027 and (target_date between date '2026-11-20' and date '2026-12-11' + 2
    or status in ('running', 'ambiguous')) order by started_at limit 50) d) as g5,
  (select coalesce((select jsonb_agg(jsonb_build_array(dispatch_id, held_at, reason, fingerprint) order by held_at)
  from public.ranking_readiness_rebaseline_holds where season_id = 20262027 and target_date = date '2026-12-11'), '[]')) as g6,
  (select jsonb_build_object('migrations', (select coalesce(jsonb_agg(version order by version), '[]')
    from supabase_migrations.schema_migrations
    where version in ('20261201150000', '20261205130000', '20261207090000', '20261207100000')),
  'readinessMd5', md5(pg_get_functiondef('public.read_rankings_publication_readiness(integer,date,date)'::regprocedure)),
  'inputCheckMd5', md5(pg_get_functiondef('public.read_k1_rebaseline_input_check(date)'::regprocedure)))) as g0;
