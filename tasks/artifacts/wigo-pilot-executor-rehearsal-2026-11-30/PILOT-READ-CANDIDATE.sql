-- Proposal only. Bind sample_at, new_limit and pending_ids. Send only this SELECT.
-- Capture two-sided evidence from one primary, one MVCC statement snapshot per read.
with
bindings as (
  select :'sample_at'::timestamptz as sample_at, :'new_limit'::int as new_limit,
    :'pending_ids'::bigint[] as pending_ids
),
checks as (
  select *, statement_timestamp() between sample_at and sample_at + interval '60 seconds' as slot_valid,
    current_setting('transaction_read_only') = 'on'
      and current_setting('statement_timeout')::interval = interval '8 seconds'
      and current_setting('transaction_isolation') = 'read committed'
      and not pg_is_in_recovery()
      and new_limit between 0 and 2
      and new_limit::bigint + cardinality(pending_ids) <= 6 as session_valid
  from bindings
),
settings as materialized (
  select *, (slot_valid and session_valid) is true as safe from checks
),
new_candidates as materialized (
  select distinct on (r.game_id) r.game_id, r.id, r.fetched_at, r.created_at,
    r.endpoint, r.payload_hash, r.payload->>'gameState' as state, r.game_date,
    (r.payload->>'id' is distinct from r.game_id::text) as identity_conflict
  from settings s join public.nhl_api_game_payloads_raw r on s.safe and s.new_limit > 0
    and r.fetched_at > s.sample_at - interval '24 hours' and r.fetched_at <= s.sample_at
    and r.created_at <= s.sample_at
  where r.endpoint in ('boxscore','play-by-play','landing') and r.game_id / 10000 % 100 = 2
    and r.payload->>'gameState' in ('FINAL','OFF')
    and not (r.game_id = any(s.pending_ids))
    and not exists (
      select 1 from public.nhl_api_game_payloads_raw p
      where p.game_id = r.game_id and p.endpoint in ('boxscore','play-by-play','landing')
        and (p.fetched_at, p.id) < (r.fetched_at, r.id)
        and p.created_at <= s.sample_at and p.payload->>'gameState' in ('FINAL','OFF')
    )
  order by r.game_id, r.fetched_at, r.id
),
new_games as materialized (
  select * from new_candidates order by fetched_at, game_id
  limit (select case when safe then new_limit else 0 end from settings)
),
games as materialized (
  select game_id from new_games
  union
  select unnest(pending_ids) from settings where safe
),
source_rows as materialized (
  select g.game_id, p.id, p.endpoint, p.head_generation, p.fetched_at, p.created_at, p.payload_hash,
    p.payload->>'gameState' as state,
    (p.payload->>'id' is distinct from g.game_id::text) as identity_conflict,
    case when p.endpoint = 'boxscore' then
      jsonb_typeof(p.payload #> '{playerByGameStats,awayTeam,forwards}') = 'array' and
      jsonb_typeof(p.payload #> '{playerByGameStats,awayTeam,defense}') = 'array' and
      jsonb_typeof(p.payload #> '{playerByGameStats,homeTeam,forwards}') = 'array' and
      jsonb_typeof(p.payload #> '{playerByGameStats,homeTeam,defense}') = 'array'
    else jsonb_typeof(p.payload->'plays') = 'array' end as complete,
    entries.items
  from games g
  cross join (values ('boxscore'), ('play-by-play')) f(endpoint)
  cross join lateral (
    select p.id, h.endpoint, h.snapshot_version::text as head_generation,
      p.fetched_at, p.created_at, h.payload_hash, p.payload
    from public.nhl_api_game_payload_snapshot_heads h
    left join public.nhl_api_game_payloads_raw p on p.id = h.raw_payload_id
      and p.game_id = h.game_id and p.endpoint = h.endpoint and p.payload_hash = h.payload_hash
    where h.game_id = g.game_id and h.endpoint = f.endpoint
  ) p
  cross join lateral (
    select coalesce(jsonb_agg(line order by line->>'id'),'[]'::jsonb) as items from (
      select jsonb_build_object('id',x->'playerId','goals',x->'goals','assists',x->'assists',
        'points',x->'points','shots',x->'sog') as line
      from jsonb_array_elements(case when p.endpoint = 'boxscore' then
        coalesce(p.payload #> '{playerByGameStats,awayTeam,forwards}','[]'::jsonb) ||
        coalesce(p.payload #> '{playerByGameStats,awayTeam,defense}','[]'::jsonb) ||
        coalesce(p.payload #> '{playerByGameStats,homeTeam,forwards}','[]'::jsonb) ||
        coalesce(p.payload #> '{playerByGameStats,homeTeam,defense}','[]'::jsonb)
        else '[]'::jsonb end) x
      union all
      select jsonb_build_object('id',x->'eventId','credit',jsonb_build_object(
        'scorer',x #> '{details,scoringPlayerId}', 'primaryAssist',x #> '{details,assist1PlayerId}',
        'secondaryAssist',x #> '{details,assist2PlayerId}'))
      from jsonb_array_elements(case when p.endpoint = 'play-by-play'
        then coalesce(p.payload->'plays','[]'::jsonb) else '[]'::jsonb end) x
      where x->>'typeCode' = '505'
      limit (case when p.endpoint = 'boxscore' then 41 else 21 end)
    ) lines
  ) entries
),
stored as materialized (
  select g.game_id, 'wgo' as feed, v.* from games g cross join lateral (
    select t.player_id::bigint as id, t.xmin::text as version, md5(to_jsonb(t)::text) as hash,
      t.tableoid::text as relation, t.ctid::text as tuple,
      null::text as writer_source_hash,
      jsonb_build_object('goals',t.goals,'assists',t.assists,'points',t.points,'shots',t.shots) as fields
    from public.wgo_skater_stats t where t.game_id = g.game_id
    limit 41
  ) v
  union all
  select g.game_id, 'box', v.* from games g cross join lateral (
    select t."playerId"::bigint as id, t.xmin::text as version, md5(to_jsonb(t)::text) as hash,
      t.tableoid::text, t.ctid::text, null::text,
      jsonb_build_object('goals',t.goals,'assists',t.assists,'points',t.points,'shots',t.shots) as fields
    from public."skatersGameStats" t where t."gameId" = g.game_id
    limit 41
  ) v
  union all
  select g.game_id, 'legacy_event', v.* from games g cross join lateral (
    select t.id::bigint, t.xmin::text, md5(to_jsonb(t)::text), t.tableoid::text, t.ctid::text,
      null::text, jsonb_build_object('credit',jsonb_build_object(
      'scorer',t.scoringplayerid,'primaryAssist',t.assist1playerid,'secondaryAssist',t.assist2playerid))
    from public.pbp_plays t where t.gameid = g.game_id and t.typecode = 505
    limit 21
  ) v
  union all
  select g.game_id, 'normalized_event', v.* from games g cross join lateral (
    select t.event_id, t.xmin::text, md5(to_jsonb(t)::text), t.tableoid::text, t.ctid::text,
      t.source_play_by_play_hash, jsonb_build_object('credit',jsonb_build_object(
      'scorer',t.scoring_player_id,'primaryAssist',t.assist1_player_id,'secondaryAssist',t.assist2_player_id))
    from public.nhl_api_pbp_events t where t.game_id = g.game_id and t.type_code = 505
    limit 21
  ) v
),
sizes as (
  select (select count(*) from games) as games, (select count(*) from source_rows) as pins,
    (select coalesce(sum(jsonb_array_length(items)),0) from source_rows) as source_lines,
    (select count(*) from stored) as stored_rows
),
result as materialized (
  select case
    when s.slot_valid is not true then jsonb_build_object('stop','statement started outside the scheduled slot',
      'statementStartedAt',statement_timestamp())
    when not s.safe then jsonb_build_object('stop','session, primary, bindings or server timeout guard failed')
    else (
      select case
        when sizes.games > 6 or sizes.pins > 36 or sizes.source_lines > 1200 or sizes.stored_rows > 720
          or exists (select 1 from stored group by game_id,feed
            having count(*) > case when feed in ('wgo','box') then 40 else 20 end)
          or exists (select 1 from source_rows where jsonb_array_length(items) >
            case when endpoint = 'boxscore' then 40 else 20 end)
          then to_jsonb(sizes) || jsonb_build_object('stop','projection cap exceeded')
        when exists (select 1 from stored group by game_id, feed, id having count(*) <> 1 or id is null)
          or exists (select 1 from source_rows where identity_conflict or (payload_hash ~ '^[a-f0-9]{64}$') is not true)
          or exists (select 1 from new_games where identity_conflict or (payload_hash ~ '^[a-f0-9]{64}$') is not true)
          or exists (select 1 from source_rows p cross join lateral jsonb_array_elements(p.items) x
            group by p.id,x->>'id' having count(*) <> 1 or x->>'id' is null)
          then to_jsonb(sizes) || jsonb_build_object('stop','exact-key or retained receipt integrity conflict')
        else jsonb_build_object('counts',to_jsonb(sizes),'statementStartedAt',statement_timestamp(),
          'lineage',jsonb_build_array(current_database(),pg_postmaster_start_time()),
          'gameIds',(select coalesce(jsonb_agg(game_id order by game_id),'[]'::jsonb) from games),
          'enrollment',coalesce((select jsonb_agg(n order by n.fetched_at,n.game_id) from new_games n),'[]'::jsonb),
          'sources',coalesce((select jsonb_agg(p order by p.game_id,p.endpoint,p.fetched_at,p.id) from source_rows p),'[]'::jsonb),
          'rows',coalesce((select jsonb_agg(v order by v.game_id,v.feed,v.id) from stored v),'[]'::jsonb))
      end from sizes
    )
  end as payload
  from settings s
)
select case when octet_length(payload::text) <= 1048575 then payload
  else jsonb_build_object('stop','1 MiB result cap exceeded','projectedBytes',octet_length(payload::text)) end
from (
  select payload || jsonb_build_object('observedAt',clock_timestamp()) as payload
  from result
  offset 0
) timed;
