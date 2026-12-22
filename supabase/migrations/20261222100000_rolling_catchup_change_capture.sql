-- Rolling catch-up, part 1 of 2: change capture. DRAFT, NOT APPLIED. Applying it needs TJ's own approval (G5).
-- PRD tasks/TASKS/prd-job278-nightly-rolling-catchup.md FR-1, FR-2, FR-2a, FR-8, FR-29; approvals #250 (triggers) and
-- #303 (a capture failure never stops an import).
--
-- One append-only row per real change to a rolling input. Triggers are per statement, with transition tables, so a bulk
-- upsert costs one set-based insert and one subtransaction. An update whose watched columns are unchanged records nothing.
-- The watched columns are exactly those the rolling producer selects. games.game_state is not watched because the
-- producer does not read it; players.team_id is watched at TJ's request although the producer does not read it either.
--
-- When a capture fails, the import still commits. The failure is recorded on the first rung that works:
--   1. change_log row (normal);
--   2. missed_work row, written in its own subtransaction after the first one rolled back;
--   3. a tick of capture_double_failure_seq. A sequence is not transactional, so the tick survives every rollback;
--   4. a WARNING in the Postgres log.
-- Rungs 2 and 3 make coverage degraded or unknown until a full reconciliation against the source tables (part 2) ends.
-- After the first failure in a transaction the rest of that transaction is not captured again: its marker or tick already
-- forces a full reconciliation. So a long import pays for a blocked log once, not once per statement.
-- Cost of a blocked log: up to 250 ms for the log and 250 ms for the marker, once per transaction.
-- Not caught on purpose: query_canceled (57014). If an import's own statement timeout runs out, it aborts as it does today
-- and no change is missed. A blocked log can bring that forward by at most the 500 ms above.
--
-- Off in an emergency, without waiting for a table lock: supabase/tests/rolling_catchup_emergency_off.sql (and _on.sql).
--
-- Rollback: supabase/tests/rolling_catchup_change_capture_rollback.sql.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '60s';

-- Not an exposed schema: the Data API reaches it only through the functions in part 2.
create schema rolling_catchup;
revoke all on schema rolling_catchup from public, anon, authenticated, service_role;

create table rolling_catchup.change_log (
  seq bigint generated always as identity primary key,
  source text not null,
  op text not null check (op in ('insert', 'update', 'delete', 'truncate')),
  player_id bigint,
  game_id bigint,
  team_id integer,
  other_team_id integer,
  members bigint[],
  season integer,
  old_date date,
  new_date date,
  changed text[],
  -- The key before an update that moved it: another player, or a game given to other teams.
  old_player_id bigint,
  old_team_id integer,
  old_other_team_id integer,
  -- 64-bit content hashes, not values: they show that a delete and insert in one transaction changed nothing.
  old_hash bigint,
  new_hash bigint,
  writer text,
  -- The writer's top-level transaction. Consumers use it with pg_visible_in_snapshot, never seq order: a lower seq can
  -- commit after a higher one.
  xid xid8 not null default pg_catalog.pg_current_xact_id(),
  captured_at timestamptz not null default pg_catalog.clock_timestamp(),
  consumed_at timestamptz,
  disposition text
);
create index change_log_unconsumed_idx on rolling_catchup.change_log (seq) where consumed_at is null;
create index change_log_player_idx on rolling_catchup.change_log (player_id, season);
comment on table rolling_catchup.change_log is
  'Rolling-input changes, one row per real change: keys, the names of the changed columns and content hashes. No input value is stored (#250).';

create table rolling_catchup.missed_work (
  id bigint generated always as identity primary key,
  source text not null,
  op text not null,
  failure_state text,
  failure_text text,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  reconcile_id bigint,
  resolved_at timestamptz
);
create index missed_work_open_idx on rolling_catchup.missed_work (id) where resolved_at is null;
comment on table rolling_catchup.missed_work is
  'A change whose log row could not be written. Open rows keep coverage degraded until a full source reconciliation resolves them.';

create sequence rolling_catchup.capture_double_failure_seq as bigint minvalue 0 start 1;
comment on sequence rolling_catchup.capture_double_failure_seq is
  'Ticks when neither the log row nor the missed-work row could be written. Survives rollback, so a rolled-back import can tick it too: that only forces an extra reconciliation.';

create table rolling_catchup.watched_tables (
  table_name text primary key,
  shape text not null,
  columns text[] not null
);
insert into rolling_catchup.watched_tables (table_name, shape, columns) values
  ('wgo_skater_stats', 'wgo', array['player_id', 'game_id', 'date', 'season_id', 'team_abbrev',
  'current_team_abbreviation', 'goals', 'assists', 'total_primary_assists', 'total_secondary_assists', 'shots',
  'shooting_percentage', 'hits', 'blocked_shots', 'points', 'pp_points', 'pp_goals', 'pp_toi', 'pp_toi_pct_per_game',
  'toi_per_game', 'es_toi_per_game', 'pp_toi_per_game', 'sh_toi_per_game', 'toi_per_game_5v5']),
  ('nst_gamelog_as_counts', 'nst_counts', array['id', 'player_id', 'date_scraped', 'season', 'toi', 'goals',
  'total_assists', 'first_assists', 'second_assists', 'total_points', 'shots', 'icf', 'iff', 'ixg', 'iscfs', 'hdcf',
  'ipp', 'penalties_drawn', 'total_penalties', 'hits', 'shots_blocked']),
  ('nst_gamelog_es_counts', 'nst_counts', array['id', 'player_id', 'date_scraped', 'season', 'toi', 'goals',
  'total_assists', 'first_assists', 'second_assists', 'total_points', 'shots', 'icf', 'iff', 'ixg', 'iscfs', 'hdcf',
  'ipp', 'penalties_drawn', 'total_penalties', 'hits', 'shots_blocked']),
  ('nst_gamelog_5v5_counts', 'nst_counts', array['id', 'player_id', 'date_scraped', 'season', 'toi', 'goals',
  'total_assists', 'first_assists', 'second_assists', 'total_points', 'shots', 'icf', 'iff', 'ixg', 'iscfs', 'hdcf',
  'ipp', 'penalties_drawn', 'total_penalties', 'hits', 'shots_blocked']),
  ('nst_gamelog_pp_counts', 'nst_counts', array['id', 'player_id', 'date_scraped', 'season', 'toi', 'goals',
  'total_assists', 'first_assists', 'second_assists', 'total_points', 'shots', 'icf', 'iff', 'ixg', 'iscfs', 'hdcf',
  'ipp', 'penalties_drawn', 'total_penalties', 'hits', 'shots_blocked']),
  ('nst_gamelog_pk_counts', 'nst_counts', array['id', 'player_id', 'date_scraped', 'season', 'toi', 'goals',
  'total_assists', 'first_assists', 'second_assists', 'total_points', 'shots', 'icf', 'iff', 'ixg', 'iscfs', 'hdcf',
  'ipp', 'penalties_drawn', 'total_penalties', 'hits', 'shots_blocked']),
  ('nst_gamelog_as_rates', 'nst_rates', array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60',
  'toi_per_gp']),
  ('nst_gamelog_es_rates', 'nst_rates', array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60',
  'toi_per_gp']),
  ('nst_gamelog_5v5_rates', 'nst_rates', array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60',
  'toi_per_gp']),
  ('nst_gamelog_pp_rates', 'nst_rates', array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60',
  'toi_per_gp']),
  ('nst_gamelog_pk_rates', 'nst_rates', array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60',
  'toi_per_gp']),
  ('nst_gamelog_as_counts_oi', 'nst_counts_oi', array['player_id', 'date_scraped', 'season', 'toi', 'gf', 'ga', 'xgf',
  'xga', 'sf', 'sa', 'off_zone_starts', 'def_zone_starts', 'neu_zone_starts', 'off_zone_start_pct', 'on_ice_sh_pct',
  'on_ice_sv_pct', 'pdo', 'cf', 'ca', 'cf_pct', 'ff', 'fa', 'ff_pct']),
  ('nst_gamelog_es_counts_oi', 'nst_counts_oi', array['player_id', 'date_scraped', 'season', 'toi', 'gf', 'ga', 'xgf',
  'xga', 'sf', 'sa', 'off_zone_starts', 'def_zone_starts', 'neu_zone_starts', 'off_zone_start_pct', 'on_ice_sh_pct',
  'on_ice_sv_pct', 'pdo', 'cf', 'ca', 'cf_pct', 'ff', 'fa', 'ff_pct']),
  ('nst_gamelog_5v5_counts_oi', 'nst_counts_oi', array['player_id', 'date_scraped', 'season', 'toi', 'gf', 'ga',
  'xgf', 'xga', 'sf', 'sa', 'off_zone_starts', 'def_zone_starts', 'neu_zone_starts', 'off_zone_start_pct',
  'on_ice_sh_pct', 'on_ice_sv_pct', 'pdo', 'cf', 'ca', 'cf_pct', 'ff', 'fa', 'ff_pct']),
  ('nst_gamelog_pp_counts_oi', 'nst_counts_oi', array['player_id', 'date_scraped', 'season', 'toi', 'gf', 'ga', 'xgf',
  'xga', 'sf', 'sa', 'off_zone_starts', 'def_zone_starts', 'neu_zone_starts', 'off_zone_start_pct', 'on_ice_sh_pct',
  'on_ice_sv_pct', 'pdo', 'cf', 'ca', 'cf_pct', 'ff', 'fa', 'ff_pct']),
  ('nst_gamelog_pk_counts_oi', 'nst_counts_oi', array['player_id', 'date_scraped', 'season', 'toi', 'gf', 'ga', 'xgf',
  'xga', 'sf', 'sa', 'off_zone_starts', 'def_zone_starts', 'neu_zone_starts', 'off_zone_start_pct', 'on_ice_sh_pct',
  'on_ice_sv_pct', 'pdo', 'cf', 'ca', 'cf_pct', 'ff', 'fa', 'ff_pct']),
  ('games', 'games', array['id', 'date', 'homeTeamId', 'awayTeamId', 'seasonId', 'type']),
  ('players', 'players', array['id', 'position', 'team_id']),
  ('lineCombinations', 'lines', array['gameId', 'teamId', 'forwards', 'defensemen', 'goalies']),
  ('powerPlayCombinations', 'power_play', array['gameId', 'playerId', 'PPTOI', 'unit', 'pp_share_of_team',
  'pp_unit_usage_index', 'pp_unit_relative_toi', 'pp_vs_unit_avg']),
  ('pp_team_game_clock', 'pp_clock', array['game_id', 'team_id', 'availability', 'clock_seconds',
  'unavailable_reason']);

alter table rolling_catchup.change_log enable row level security;
alter table rolling_catchup.missed_work enable row level security;
alter table rolling_catchup.watched_tables enable row level security;

-- The producer's rule (getSeasonIdForGameDate): a season runs September to August.
create function rolling_catchup.season_of(p_date date) returns integer
language sql immutable parallel safe set search_path = '' as $$
  select (extract(year from p_date)::integer - case when extract(month from p_date) >= 9 then 0 else 1 end) * 10001 + 1
$$;

create function rolling_catchup.capture_failed(p_source text, p_op text, p_state text, p_text text) returns void
language plpgsql set search_path = '' as $$
begin
  begin
    insert into rolling_catchup.missed_work (source, op, failure_state, failure_text)
    values (p_source, lower(p_op), p_state, left(p_text, 300));
    perform pg_catalog.set_config('rolling_catchup.capture_failed', pg_catalog.pg_current_xact_id()::text, true);
    raise warning 'rolling catch-up capture failed for % % (%): missed work recorded', p_source, p_op, p_state;
    return;
  exception when others then
    null; -- fall through to the rung that no rollback can undo
  end;
  perform pg_catalog.nextval('rolling_catchup.capture_double_failure_seq');
  perform pg_catalog.set_config('rolling_catchup.capture_failed', pg_catalog.pg_current_xact_id()::text, true);
  raise warning 'rolling catch-up capture AND missed-work marker failed for % % (%): coverage is unknown', p_source, p_op, p_state;
end $$;

create function rolling_catchup.capture_truncate() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    insert into rolling_catchup.change_log (source, op) values (tg_table_name, 'truncate');
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_wgo() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', n.player_id, n.game_id, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(n.date), null::date, n.date, null::text[], null::bigint, null::integer, null::integer,
      null::bigint, pg_catalog.hashtextextended(row(n.player_id, n.game_id, n.date, n.season_id, n.team_abbrev,
      n.current_team_abbreviation, n.goals, n.assists, n.total_primary_assists, n.total_secondary_assists, n.shots,
      n.shooting_percentage, n.hits, n.blocked_shots, n.points, n.pp_points, n.pp_goals, n.pp_toi,
      n.pp_toi_pct_per_game, n.toi_per_game, n.es_toi_per_game, n.pp_toi_per_game, n.sh_toi_per_game,
      n.toi_per_game_5v5)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', o.player_id, o.game_id, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(o.date), o.date, null::date, null::text[], null::bigint, null::integer, null::integer,
      pg_catalog.hashtextextended(row(o.player_id, o.game_id, o.date, o.season_id, o.team_abbrev,
      o.current_team_abbreviation, o.goals, o.assists, o.total_primary_assists, o.total_secondary_assists, o.shots,
      o.shooting_percentage, o.hits, o.blocked_shots, o.points, o.pp_points, o.pp_goals, o.pp_toi,
      o.pp_toi_pct_per_game, o.toi_per_game, o.es_toi_per_game, o.pp_toi_per_game, o.sh_toi_per_game,
      o.toi_per_game_5v5)::text, 0), null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.id is null then 'insert' when n.id is null then 'delete' else 'update' end,
      coalesce(n.player_id, o.player_id), coalesce(n.game_id, o.game_id), null::integer, null::integer,
      null::bigint[], least(rolling_catchup.season_of(o.date), rolling_catchup.season_of(n.date)), o.date, n.date,
      array_remove(array[case when o.player_id is distinct from n.player_id then 'player_id' end, case when o.game_id
      is distinct from n.game_id then 'game_id' end, case when o.date is distinct from n.date then 'date' end, case
      when o.season_id is distinct from n.season_id then 'season_id' end, case when o.team_abbrev is distinct from
      n.team_abbrev then 'team_abbrev' end, case when o.current_team_abbreviation is distinct from
      n.current_team_abbreviation then 'current_team_abbreviation' end, case when o.goals is distinct from n.goals
      then 'goals' end, case when o.assists is distinct from n.assists then 'assists' end, case when
      o.total_primary_assists is distinct from n.total_primary_assists then 'total_primary_assists' end, case when
      o.total_secondary_assists is distinct from n.total_secondary_assists then 'total_secondary_assists' end, case
      when o.shots is distinct from n.shots then 'shots' end, case when o.shooting_percentage is distinct from
      n.shooting_percentage then 'shooting_percentage' end, case when o.hits is distinct from n.hits then 'hits' end,
      case when o.blocked_shots is distinct from n.blocked_shots then 'blocked_shots' end, case when o.points is
      distinct from n.points then 'points' end, case when o.pp_points is distinct from n.pp_points then 'pp_points'
      end, case when o.pp_goals is distinct from n.pp_goals then 'pp_goals' end, case when o.pp_toi is distinct from
      n.pp_toi then 'pp_toi' end, case when o.pp_toi_pct_per_game is distinct from n.pp_toi_pct_per_game then
      'pp_toi_pct_per_game' end, case when o.toi_per_game is distinct from n.toi_per_game then 'toi_per_game' end,
      case when o.es_toi_per_game is distinct from n.es_toi_per_game then 'es_toi_per_game' end, case when
      o.pp_toi_per_game is distinct from n.pp_toi_per_game then 'pp_toi_per_game' end, case when o.sh_toi_per_game is
      distinct from n.sh_toi_per_game then 'sh_toi_per_game' end, case when o.toi_per_game_5v5 is distinct from
      n.toi_per_game_5v5 then 'toi_per_game_5v5' end], null), o.player_id, null::integer, null::integer, case when
      o.id is not null then pg_catalog.hashtextextended(row(o.player_id, o.game_id, o.date, o.season_id,
      o.team_abbrev, o.current_team_abbreviation, o.goals, o.assists, o.total_primary_assists,
      o.total_secondary_assists, o.shots, o.shooting_percentage, o.hits, o.blocked_shots, o.points, o.pp_points,
      o.pp_goals, o.pp_toi, o.pp_toi_pct_per_game, o.toi_per_game, o.es_toi_per_game, o.pp_toi_per_game,
      o.sh_toi_per_game, o.toi_per_game_5v5)::text, 0) end, case when n.id is not null then
      pg_catalog.hashtextextended(row(n.player_id, n.game_id, n.date, n.season_id, n.team_abbrev,
      n.current_team_abbreviation, n.goals, n.assists, n.total_primary_assists, n.total_secondary_assists, n.shots,
      n.shooting_percentage, n.hits, n.blocked_shots, n.points, n.pp_points, n.pp_goals, n.pp_toi,
      n.pp_toi_pct_per_game, n.toi_per_game, n.es_toi_per_game, n.pp_toi_per_game, n.sh_toi_per_game,
      n.toi_per_game_5v5)::text, 0) end, writer_tag from old_rows o full join new_rows n on o.id = n.id where
      row(o.player_id, o.game_id, o.date, o.season_id, o.team_abbrev, o.current_team_abbreviation, o.goals, o.assists,
      o.total_primary_assists, o.total_secondary_assists, o.shots, o.shooting_percentage, o.hits, o.blocked_shots,
      o.points, o.pp_points, o.pp_goals, o.pp_toi, o.pp_toi_pct_per_game, o.toi_per_game, o.es_toi_per_game,
      o.pp_toi_per_game, o.sh_toi_per_game, o.toi_per_game_5v5) is distinct from row(n.player_id, n.game_id, n.date,
      n.season_id, n.team_abbrev, n.current_team_abbreviation, n.goals, n.assists, n.total_primary_assists,
      n.total_secondary_assists, n.shots, n.shooting_percentage, n.hits, n.blocked_shots, n.points, n.pp_points,
      n.pp_goals, n.pp_toi, n.pp_toi_pct_per_game, n.toi_per_game, n.es_toi_per_game, n.pp_toi_per_game,
      n.sh_toi_per_game, n.toi_per_game_5v5);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_nst_counts() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', n.player_id, null::bigint, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(n.date_scraped), null::date, n.date_scraped, null::text[], null::bigint,
      null::integer, null::integer, null::bigint, pg_catalog.hashtextextended(row(n.id, n.player_id, n.date_scraped,
      n.season, n.toi, n.goals, n.total_assists, n.first_assists, n.second_assists, n.total_points, n.shots, n.icf,
      n.iff, n.ixg, n.iscfs, n.hdcf, n.ipp, n.penalties_drawn, n.total_penalties, n.hits, n.shots_blocked)::text, 0),
      writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', o.player_id, null::bigint, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(o.date_scraped), o.date_scraped, null::date, null::text[], null::bigint,
      null::integer, null::integer, pg_catalog.hashtextextended(row(o.id, o.player_id, o.date_scraped, o.season,
      o.toi, o.goals, o.total_assists, o.first_assists, o.second_assists, o.total_points, o.shots, o.icf, o.iff,
      o.ixg, o.iscfs, o.hdcf, o.ipp, o.penalties_drawn, o.total_penalties, o.hits, o.shots_blocked)::text, 0),
      null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.id is null then 'insert' when n.id is null then 'delete' else 'update' end,
      coalesce(n.player_id, o.player_id), null::bigint, null::integer, null::integer, null::bigint[],
      least(rolling_catchup.season_of(o.date_scraped), rolling_catchup.season_of(n.date_scraped)), o.date_scraped,
      n.date_scraped, array_remove(array[case when o.id is distinct from n.id then 'id' end, case when o.player_id is
      distinct from n.player_id then 'player_id' end, case when o.date_scraped is distinct from n.date_scraped then
      'date_scraped' end, case when o.season is distinct from n.season then 'season' end, case when o.toi is distinct
      from n.toi then 'toi' end, case when o.goals is distinct from n.goals then 'goals' end, case when
      o.total_assists is distinct from n.total_assists then 'total_assists' end, case when o.first_assists is distinct
      from n.first_assists then 'first_assists' end, case when o.second_assists is distinct from n.second_assists then
      'second_assists' end, case when o.total_points is distinct from n.total_points then 'total_points' end, case
      when o.shots is distinct from n.shots then 'shots' end, case when o.icf is distinct from n.icf then 'icf' end,
      case when o.iff is distinct from n.iff then 'iff' end, case when o.ixg is distinct from n.ixg then 'ixg' end,
      case when o.iscfs is distinct from n.iscfs then 'iscfs' end, case when o.hdcf is distinct from n.hdcf then
      'hdcf' end, case when o.ipp is distinct from n.ipp then 'ipp' end, case when o.penalties_drawn is distinct from
      n.penalties_drawn then 'penalties_drawn' end, case when o.total_penalties is distinct from n.total_penalties
      then 'total_penalties' end, case when o.hits is distinct from n.hits then 'hits' end, case when o.shots_blocked
      is distinct from n.shots_blocked then 'shots_blocked' end], null), o.player_id, null::integer, null::integer,
      case when o.id is not null then pg_catalog.hashtextextended(row(o.id, o.player_id, o.date_scraped, o.season,
      o.toi, o.goals, o.total_assists, o.first_assists, o.second_assists, o.total_points, o.shots, o.icf, o.iff,
      o.ixg, o.iscfs, o.hdcf, o.ipp, o.penalties_drawn, o.total_penalties, o.hits, o.shots_blocked)::text, 0) end,
      case when n.id is not null then pg_catalog.hashtextextended(row(n.id, n.player_id, n.date_scraped, n.season,
      n.toi, n.goals, n.total_assists, n.first_assists, n.second_assists, n.total_points, n.shots, n.icf, n.iff,
      n.ixg, n.iscfs, n.hdcf, n.ipp, n.penalties_drawn, n.total_penalties, n.hits, n.shots_blocked)::text, 0) end,
      writer_tag from old_rows o full join new_rows n on o.id = n.id where row(o.id, o.player_id, o.date_scraped,
      o.season, o.toi, o.goals, o.total_assists, o.first_assists, o.second_assists, o.total_points, o.shots, o.icf,
      o.iff, o.ixg, o.iscfs, o.hdcf, o.ipp, o.penalties_drawn, o.total_penalties, o.hits, o.shots_blocked) is distinct
      from row(n.id, n.player_id, n.date_scraped, n.season, n.toi, n.goals, n.total_assists, n.first_assists,
      n.second_assists, n.total_points, n.shots, n.icf, n.iff, n.ixg, n.iscfs, n.hdcf, n.ipp, n.penalties_drawn,
      n.total_penalties, n.hits, n.shots_blocked);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_nst_rates() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', n.player_id, null::bigint, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(n.date_scraped), null::date, n.date_scraped, null::text[], null::bigint,
      null::integer, null::integer, null::bigint, pg_catalog.hashtextextended(row(n.player_id, n.date_scraped,
      n.season, n.shots_per_60, n.ixg_per_60, n.toi_per_gp)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', o.player_id, null::bigint, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(o.date_scraped), o.date_scraped, null::date, null::text[], null::bigint,
      null::integer, null::integer, pg_catalog.hashtextextended(row(o.player_id, o.date_scraped, o.season,
      o.shots_per_60, o.ixg_per_60, o.toi_per_gp)::text, 0), null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.id is null then 'insert' when n.id is null then 'delete' else 'update' end,
      coalesce(n.player_id, o.player_id), null::bigint, null::integer, null::integer, null::bigint[],
      least(rolling_catchup.season_of(o.date_scraped), rolling_catchup.season_of(n.date_scraped)), o.date_scraped,
      n.date_scraped, array_remove(array[case when o.player_id is distinct from n.player_id then 'player_id' end, case
      when o.date_scraped is distinct from n.date_scraped then 'date_scraped' end, case when o.season is distinct from
      n.season then 'season' end, case when o.shots_per_60 is distinct from n.shots_per_60 then 'shots_per_60' end,
      case when o.ixg_per_60 is distinct from n.ixg_per_60 then 'ixg_per_60' end, case when o.toi_per_gp is distinct
      from n.toi_per_gp then 'toi_per_gp' end], null), o.player_id, null::integer, null::integer, case when o.id is
      not null then pg_catalog.hashtextextended(row(o.player_id, o.date_scraped, o.season, o.shots_per_60,
      o.ixg_per_60, o.toi_per_gp)::text, 0) end, case when n.id is not null then
      pg_catalog.hashtextextended(row(n.player_id, n.date_scraped, n.season, n.shots_per_60, n.ixg_per_60,
      n.toi_per_gp)::text, 0) end, writer_tag from old_rows o full join new_rows n on o.id = n.id where
      row(o.player_id, o.date_scraped, o.season, o.shots_per_60, o.ixg_per_60, o.toi_per_gp) is distinct from
      row(n.player_id, n.date_scraped, n.season, n.shots_per_60, n.ixg_per_60, n.toi_per_gp);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_nst_counts_oi() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', n.player_id, null::bigint, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(n.date_scraped), null::date, n.date_scraped, null::text[], null::bigint,
      null::integer, null::integer, null::bigint, pg_catalog.hashtextextended(row(n.player_id, n.date_scraped,
      n.season, n.toi, n.gf, n.ga, n.xgf, n.xga, n.sf, n.sa, n.off_zone_starts, n.def_zone_starts, n.neu_zone_starts,
      n.off_zone_start_pct, n.on_ice_sh_pct, n.on_ice_sv_pct, n.pdo, n.cf, n.ca, n.cf_pct, n.ff, n.fa,
      n.ff_pct)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', o.player_id, null::bigint, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(o.date_scraped), o.date_scraped, null::date, null::text[], null::bigint,
      null::integer, null::integer, pg_catalog.hashtextextended(row(o.player_id, o.date_scraped, o.season, o.toi,
      o.gf, o.ga, o.xgf, o.xga, o.sf, o.sa, o.off_zone_starts, o.def_zone_starts, o.neu_zone_starts,
      o.off_zone_start_pct, o.on_ice_sh_pct, o.on_ice_sv_pct, o.pdo, o.cf, o.ca, o.cf_pct, o.ff, o.fa,
      o.ff_pct)::text, 0), null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.id is null then 'insert' when n.id is null then 'delete' else 'update' end,
      coalesce(n.player_id, o.player_id), null::bigint, null::integer, null::integer, null::bigint[],
      least(rolling_catchup.season_of(o.date_scraped), rolling_catchup.season_of(n.date_scraped)), o.date_scraped,
      n.date_scraped, array_remove(array[case when o.player_id is distinct from n.player_id then 'player_id' end, case
      when o.date_scraped is distinct from n.date_scraped then 'date_scraped' end, case when o.season is distinct from
      n.season then 'season' end, case when o.toi is distinct from n.toi then 'toi' end, case when o.gf is distinct
      from n.gf then 'gf' end, case when o.ga is distinct from n.ga then 'ga' end, case when o.xgf is distinct from
      n.xgf then 'xgf' end, case when o.xga is distinct from n.xga then 'xga' end, case when o.sf is distinct from
      n.sf then 'sf' end, case when o.sa is distinct from n.sa then 'sa' end, case when o.off_zone_starts is distinct
      from n.off_zone_starts then 'off_zone_starts' end, case when o.def_zone_starts is distinct from
      n.def_zone_starts then 'def_zone_starts' end, case when o.neu_zone_starts is distinct from n.neu_zone_starts
      then 'neu_zone_starts' end, case when o.off_zone_start_pct is distinct from n.off_zone_start_pct then
      'off_zone_start_pct' end, case when o.on_ice_sh_pct is distinct from n.on_ice_sh_pct then 'on_ice_sh_pct' end,
      case when o.on_ice_sv_pct is distinct from n.on_ice_sv_pct then 'on_ice_sv_pct' end, case when o.pdo is distinct
      from n.pdo then 'pdo' end, case when o.cf is distinct from n.cf then 'cf' end, case when o.ca is distinct from
      n.ca then 'ca' end, case when o.cf_pct is distinct from n.cf_pct then 'cf_pct' end, case when o.ff is distinct
      from n.ff then 'ff' end, case when o.fa is distinct from n.fa then 'fa' end, case when o.ff_pct is distinct from
      n.ff_pct then 'ff_pct' end], null), o.player_id, null::integer, null::integer, case when o.id is not null then
      pg_catalog.hashtextextended(row(o.player_id, o.date_scraped, o.season, o.toi, o.gf, o.ga, o.xgf, o.xga, o.sf,
      o.sa, o.off_zone_starts, o.def_zone_starts, o.neu_zone_starts, o.off_zone_start_pct, o.on_ice_sh_pct,
      o.on_ice_sv_pct, o.pdo, o.cf, o.ca, o.cf_pct, o.ff, o.fa, o.ff_pct)::text, 0) end, case when n.id is not null
      then pg_catalog.hashtextextended(row(n.player_id, n.date_scraped, n.season, n.toi, n.gf, n.ga, n.xgf, n.xga,
      n.sf, n.sa, n.off_zone_starts, n.def_zone_starts, n.neu_zone_starts, n.off_zone_start_pct, n.on_ice_sh_pct,
      n.on_ice_sv_pct, n.pdo, n.cf, n.ca, n.cf_pct, n.ff, n.fa, n.ff_pct)::text, 0) end, writer_tag from old_rows o
      full join new_rows n on o.id = n.id where row(o.player_id, o.date_scraped, o.season, o.toi, o.gf, o.ga, o.xgf,
      o.xga, o.sf, o.sa, o.off_zone_starts, o.def_zone_starts, o.neu_zone_starts, o.off_zone_start_pct,
      o.on_ice_sh_pct, o.on_ice_sv_pct, o.pdo, o.cf, o.ca, o.cf_pct, o.ff, o.fa, o.ff_pct) is distinct from
      row(n.player_id, n.date_scraped, n.season, n.toi, n.gf, n.ga, n.xgf, n.xga, n.sf, n.sa, n.off_zone_starts,
      n.def_zone_starts, n.neu_zone_starts, n.off_zone_start_pct, n.on_ice_sh_pct, n.on_ice_sv_pct, n.pdo, n.cf, n.ca,
      n.cf_pct, n.ff, n.fa, n.ff_pct);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_games() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', null::bigint, n.id, n."homeTeamId", n."awayTeamId", null::bigint[],
      n."seasonId", null::date, n.date, null::text[], null::bigint, null::integer, null::integer, null::bigint,
      pg_catalog.hashtextextended(row(n.id, n.date, n."homeTeamId", n."awayTeamId", n."seasonId", n.type)::text, 0),
      writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', null::bigint, o.id, o."homeTeamId", o."awayTeamId", null::bigint[],
      o."seasonId", o.date, null::date, null::text[], null::bigint, null::integer, null::integer,
      pg_catalog.hashtextextended(row(o.id, o.date, o."homeTeamId", o."awayTeamId", o."seasonId", o.type)::text, 0),
      null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.id is null then 'insert' when n.id is null then 'delete' else 'update' end,
      null::bigint, coalesce(n.id, o.id), coalesce(n."homeTeamId", o."homeTeamId"), coalesce(n."awayTeamId",
      o."awayTeamId"), null::bigint[], least(o."seasonId", n."seasonId"), o.date, n.date, array_remove(array[case when
      o.id is distinct from n.id then 'id' end, case when o.date is distinct from n.date then 'date' end, case when
      o."homeTeamId" is distinct from n."homeTeamId" then 'homeTeamId' end, case when o."awayTeamId" is distinct from
      n."awayTeamId" then 'awayTeamId' end, case when o."seasonId" is distinct from n."seasonId" then 'seasonId' end,
      case when o.type is distinct from n.type then 'type' end], null), null::bigint, o."homeTeamId", o."awayTeamId",
      case when o.id is not null then pg_catalog.hashtextextended(row(o.id, o.date, o."homeTeamId", o."awayTeamId",
      o."seasonId", o.type)::text, 0) end, case when n.id is not null then pg_catalog.hashtextextended(row(n.id,
      n.date, n."homeTeamId", n."awayTeamId", n."seasonId", n.type)::text, 0) end, writer_tag from old_rows o full
      join new_rows n on o.id = n.id where row(o.id, o.date, o."homeTeamId", o."awayTeamId", o."seasonId", o.type) is
      distinct from row(n.id, n.date, n."homeTeamId", n."awayTeamId", n."seasonId", n.type);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_players() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', n.id, null::bigint, n.team_id, null::integer, null::bigint[], null::integer,
      null::date, null::date, null::text[], null::bigint, null::integer, null::integer, null::bigint,
      pg_catalog.hashtextextended(row(n.id, n."position", n.team_id)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', o.id, null::bigint, o.team_id, null::integer, null::bigint[], null::integer,
      null::date, null::date, null::text[], null::bigint, null::integer, null::integer,
      pg_catalog.hashtextextended(row(o.id, o."position", o.team_id)::text, 0), null::bigint, writer_tag from old_rows
      o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.id is null then 'insert' when n.id is null then 'delete' else 'update' end,
      coalesce(n.id, o.id), null::bigint, coalesce(n.team_id, o.team_id), null::integer, null::bigint[],
      null::integer, null::date, null::date, array_remove(array[case when o.id is distinct from n.id then 'id' end,
      case when o."position" is distinct from n."position" then 'position' end, case when o.team_id is distinct from
      n.team_id then 'team_id' end], null), o.id, o.team_id, null::integer, case when o.id is not null then
      pg_catalog.hashtextextended(row(o.id, o."position", o.team_id)::text, 0) end, case when n.id is not null then
      pg_catalog.hashtextextended(row(n.id, n."position", n.team_id)::text, 0) end, writer_tag from old_rows o full
      join new_rows n on o.id = n.id where row(o.id, o."position", o.team_id) is distinct from row(n.id, n."position",
      n.team_id);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_lines() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', null::bigint, n."gameId", n."teamId", null::integer, n.forwards || n.defensemen
      || n.goalies, null::integer, null::date, null::date, null::text[], null::bigint, null::integer, null::integer,
      null::bigint, pg_catalog.hashtextextended(row(n."gameId", n."teamId", n.forwards, n.defensemen,
      n.goalies)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', null::bigint, o."gameId", o."teamId", null::integer, o.forwards || o.defensemen
      || o.goalies, null::integer, null::date, null::date, null::text[], null::bigint, null::integer, null::integer,
      pg_catalog.hashtextextended(row(o."gameId", o."teamId", o.forwards, o.defensemen, o.goalies)::text, 0),
      null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o."gameId" is null then 'insert' when n."gameId" is null then 'delete' else
      'update' end, null::bigint, coalesce(n."gameId", o."gameId"), coalesce(n."teamId", o."teamId"), null::integer,
      (o.forwards || o.defensemen || o.goalies) || (n.forwards || n.defensemen || n.goalies), null::integer,
      null::date, null::date, array_remove(array[case when o."gameId" is distinct from n."gameId" then 'gameId' end,
      case when o."teamId" is distinct from n."teamId" then 'teamId' end, case when o.forwards is distinct from
      n.forwards then 'forwards' end, case when o.defensemen is distinct from n.defensemen then 'defensemen' end, case
      when o.goalies is distinct from n.goalies then 'goalies' end], null), null::bigint, o."teamId", null::integer,
      case when o."gameId" is not null then pg_catalog.hashtextextended(row(o."gameId", o."teamId", o.forwards,
      o.defensemen, o.goalies)::text, 0) end, case when n."gameId" is not null then
      pg_catalog.hashtextextended(row(n."gameId", n."teamId", n.forwards, n.defensemen, n.goalies)::text, 0) end,
      writer_tag from old_rows o full join new_rows n on o."gameId" = n."gameId" and o."teamId" = n."teamId" where
      row(o."gameId", o."teamId", o.forwards, o.defensemen, o.goalies) is distinct from row(n."gameId", n."teamId",
      n.forwards, n.defensemen, n.goalies);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_power_play() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', n."playerId", n."gameId", null::integer, null::integer, null::bigint[],
      null::integer, null::date, null::date, null::text[], null::bigint, null::integer, null::integer, null::bigint,
      pg_catalog.hashtextextended(row(n."gameId", n."playerId", n."PPTOI", n.unit, n.pp_share_of_team,
      n.pp_unit_usage_index, n.pp_unit_relative_toi, n.pp_vs_unit_avg)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', o."playerId", o."gameId", null::integer, null::integer, null::bigint[],
      null::integer, null::date, null::date, null::text[], null::bigint, null::integer, null::integer,
      pg_catalog.hashtextextended(row(o."gameId", o."playerId", o."PPTOI", o.unit, o.pp_share_of_team,
      o.pp_unit_usage_index, o.pp_unit_relative_toi, o.pp_vs_unit_avg)::text, 0), null::bigint, writer_tag from
      old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o."gameId" is null then 'insert' when n."gameId" is null then 'delete' else
      'update' end, coalesce(n."playerId", o."playerId"), coalesce(n."gameId", o."gameId"), null::integer,
      null::integer, null::bigint[], null::integer, null::date, null::date, array_remove(array[case when o."gameId" is
      distinct from n."gameId" then 'gameId' end, case when o."playerId" is distinct from n."playerId" then 'playerId'
      end, case when o."PPTOI" is distinct from n."PPTOI" then 'PPTOI' end, case when o.unit is distinct from n.unit
      then 'unit' end, case when o.pp_share_of_team is distinct from n.pp_share_of_team then 'pp_share_of_team' end,
      case when o.pp_unit_usage_index is distinct from n.pp_unit_usage_index then 'pp_unit_usage_index' end, case when
      o.pp_unit_relative_toi is distinct from n.pp_unit_relative_toi then 'pp_unit_relative_toi' end, case when
      o.pp_vs_unit_avg is distinct from n.pp_vs_unit_avg then 'pp_vs_unit_avg' end], null), o."playerId",
      null::integer, null::integer, case when o."gameId" is not null then pg_catalog.hashtextextended(row(o."gameId",
      o."playerId", o."PPTOI", o.unit, o.pp_share_of_team, o.pp_unit_usage_index, o.pp_unit_relative_toi,
      o.pp_vs_unit_avg)::text, 0) end, case when n."gameId" is not null then
      pg_catalog.hashtextextended(row(n."gameId", n."playerId", n."PPTOI", n.unit, n.pp_share_of_team,
      n.pp_unit_usage_index, n.pp_unit_relative_toi, n.pp_vs_unit_avg)::text, 0) end, writer_tag from old_rows o full
      join new_rows n on o."gameId" = n."gameId" and o."playerId" = n."playerId" where row(o."gameId", o."playerId",
      o."PPTOI", o.unit, o.pp_share_of_team, o.pp_unit_usage_index, o.pp_unit_relative_toi, o.pp_vs_unit_avg) is
      distinct from row(n."gameId", n."playerId", n."PPTOI", n.unit, n.pp_share_of_team, n.pp_unit_usage_index,
      n.pp_unit_relative_toi, n.pp_vs_unit_avg);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

create function rolling_catchup.capture_pp_clock() returns trigger
language plpgsql security definer set search_path = '' set lock_timeout = '250ms' as $$
declare
  writer_tag text;
  failure_state text;
  failure_text text;
begin
  if current_setting('rolling_catchup.capture_failed', true) = pg_catalog.pg_current_xact_id()::text then return null; end if;
  begin
    writer_tag := left(current_setting('application_name', true), 60);
    if tg_op = 'INSERT' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'insert', null::bigint, n.game_id, n.team_id, null::integer, null::bigint[],
      null::integer, null::date, null::date, null::text[], null::bigint, null::integer, null::integer, null::bigint,
      pg_catalog.hashtextextended(row(n.game_id, n.team_id, n.availability, n.clock_seconds,
      n.unavailable_reason)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', null::bigint, o.game_id, o.team_id, null::integer, null::bigint[],
      null::integer, null::date, null::date, null::text[], null::bigint, null::integer, null::integer,
      pg_catalog.hashtextextended(row(o.game_id, o.team_id, o.availability, o.clock_seconds,
      o.unavailable_reason)::text, 0), null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.game_id is null then 'insert' when n.game_id is null then 'delete' else
      'update' end, null::bigint, coalesce(n.game_id, o.game_id), coalesce(n.team_id, o.team_id), null::integer,
      null::bigint[], null::integer, null::date, null::date, array_remove(array[case when o.game_id is distinct from
      n.game_id then 'game_id' end, case when o.team_id is distinct from n.team_id then 'team_id' end, case when
      o.availability is distinct from n.availability then 'availability' end, case when o.clock_seconds is distinct
      from n.clock_seconds then 'clock_seconds' end, case when o.unavailable_reason is distinct from
      n.unavailable_reason then 'unavailable_reason' end], null), null::bigint, o.team_id, null::integer, case when
      o.game_id is not null then pg_catalog.hashtextextended(row(o.game_id, o.team_id, o.availability,
      o.clock_seconds, o.unavailable_reason)::text, 0) end, case when n.game_id is not null then
      pg_catalog.hashtextextended(row(n.game_id, n.team_id, n.availability, n.clock_seconds,
      n.unavailable_reason)::text, 0) end, writer_tag from old_rows o full join new_rows n on o.game_id = n.game_id
      and o.team_id = n.team_id where row(o.game_id, o.team_id, o.availability, o.clock_seconds, o.unavailable_reason)
      is distinct from row(n.game_id, n.team_id, n.availability, n.clock_seconds, n.unavailable_reason);
    end if;
  exception when others then
    get stacked diagnostics failure_state = returned_sqlstate, failure_text = message_text;
    begin
      perform rolling_catchup.capture_failed(tg_table_name, tg_op, failure_state, failure_text);
    exception when others then
      raise warning 'rolling catch-up capture lost without any durable record: % % (%)', tg_table_name, tg_op, failure_state;
    end;
  end;
  return null;
end $$;

-- Every lock at once, before the first trigger, with one short limit for all 21 tables. While this waits, imports queue
-- behind it, so an apply that cannot start at once costs them at most about a second and then gives up.
set local lock_timeout = '500ms';
set local statement_timeout = '900ms';
lock table public.wgo_skater_stats, public.nst_gamelog_as_counts, public.nst_gamelog_es_counts,
public.nst_gamelog_5v5_counts, public.nst_gamelog_pp_counts, public.nst_gamelog_pk_counts,
public.nst_gamelog_as_rates, public.nst_gamelog_es_rates, public.nst_gamelog_5v5_rates, public.nst_gamelog_pp_rates,
public.nst_gamelog_pk_rates, public.nst_gamelog_as_counts_oi, public.nst_gamelog_es_counts_oi,
public.nst_gamelog_5v5_counts_oi, public.nst_gamelog_pp_counts_oi, public.nst_gamelog_pk_counts_oi, public.games,
public.players, public."lineCombinations", public."powerPlayCombinations", public.pp_team_game_clock
  in share row exclusive mode;
set local statement_timeout = '60s';

create trigger rolling_catchup_capture_insert after insert on public.wgo_skater_stats referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_wgo();
create trigger rolling_catchup_capture_update after update on public.wgo_skater_stats referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_wgo();
create trigger rolling_catchup_capture_delete after delete on public.wgo_skater_stats referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_wgo();
create trigger rolling_catchup_capture_truncate after truncate on public.wgo_skater_stats
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_as_counts referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_as_counts referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_as_counts referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_as_counts
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_es_counts referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_es_counts referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_es_counts referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_es_counts
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_5v5_counts referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_5v5_counts referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_5v5_counts referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_5v5_counts
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_pp_counts referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_pp_counts referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_pp_counts referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_pp_counts
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_pk_counts referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_pk_counts referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_pk_counts referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_pk_counts
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_as_rates referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_as_rates referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_as_rates referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_as_rates
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_es_rates referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_es_rates referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_es_rates referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_es_rates
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_5v5_rates referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_5v5_rates referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_5v5_rates referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_5v5_rates
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_pp_rates referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_pp_rates referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_pp_rates referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_pp_rates
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_pk_rates referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_pk_rates referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_pk_rates referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_rates();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_pk_rates
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_as_counts_oi referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_as_counts_oi referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_as_counts_oi referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_as_counts_oi
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_es_counts_oi referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_es_counts_oi referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_es_counts_oi referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_es_counts_oi
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_5v5_counts_oi referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_5v5_counts_oi referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_5v5_counts_oi referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_5v5_counts_oi
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_pp_counts_oi referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_pp_counts_oi referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_pp_counts_oi referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_pp_counts_oi
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.nst_gamelog_pk_counts_oi referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_update after update on public.nst_gamelog_pk_counts_oi referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_delete after delete on public.nst_gamelog_pk_counts_oi referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_nst_counts_oi();
create trigger rolling_catchup_capture_truncate after truncate on public.nst_gamelog_pk_counts_oi
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.games referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_games();
create trigger rolling_catchup_capture_update after update on public.games referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_games();
create trigger rolling_catchup_capture_delete after delete on public.games referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_games();
create trigger rolling_catchup_capture_truncate after truncate on public.games
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.players referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_players();
create trigger rolling_catchup_capture_update after update on public.players referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_players();
create trigger rolling_catchup_capture_delete after delete on public.players referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_players();
create trigger rolling_catchup_capture_truncate after truncate on public.players
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public."lineCombinations" referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_lines();
create trigger rolling_catchup_capture_update after update on public."lineCombinations" referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_lines();
create trigger rolling_catchup_capture_delete after delete on public."lineCombinations" referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_lines();
create trigger rolling_catchup_capture_truncate after truncate on public."lineCombinations"
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public."powerPlayCombinations" referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_power_play();
create trigger rolling_catchup_capture_update after update on public."powerPlayCombinations" referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_power_play();
create trigger rolling_catchup_capture_delete after delete on public."powerPlayCombinations" referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_power_play();
create trigger rolling_catchup_capture_truncate after truncate on public."powerPlayCombinations"
  for each statement execute function rolling_catchup.capture_truncate();
create trigger rolling_catchup_capture_insert after insert on public.pp_team_game_clock referencing new table as new_rows
  for each statement execute function rolling_catchup.capture_pp_clock();
create trigger rolling_catchup_capture_update after update on public.pp_team_game_clock referencing old table as old_rows new table as new_rows
  for each statement execute function rolling_catchup.capture_pp_clock();
create trigger rolling_catchup_capture_delete after delete on public.pp_team_game_clock referencing old table as old_rows
  for each statement execute function rolling_catchup.capture_pp_clock();
create trigger rolling_catchup_capture_truncate after truncate on public.pp_team_game_clock
  for each statement execute function rolling_catchup.capture_truncate();

-- What the failure ladder cannot see: a trigger that never fires. Every tick calls this, and any problem makes coverage
-- unknown. session_replication_role = replica also skips triggers and leaves no trace; only the daily sweep covers that.
create function rolling_catchup.capture_problems() returns text[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(problem order by problem), '{}') from (
    select w.table_name || ':' || e.op || ':' || case when t.oid is null then 'missing' else 'disabled' end as problem
    from rolling_catchup.watched_tables w
    cross join (values ('insert'), ('update'), ('delete'), ('truncate')) e(op)
    left join pg_catalog.pg_class c on c.relname = w.table_name and c.relnamespace = 'public'::regnamespace
    left join pg_catalog.pg_trigger t on t.tgrelid = c.oid and t.tgname = 'rolling_catchup_capture_' || e.op
      and not t.tgisinternal
    where t.oid is null or t.tgenabled not in ('O', 'A')
    union all
    select 'function:' || p.proname || ':switched_off'
    from pg_catalog.pg_proc p
    where p.pronamespace = 'rolling_catchup'::regnamespace and p.prorettype = 'trigger'::regtype
      and position('rolling_catchup.change_log' in p.prosrc) = 0
    union all
    select 'function:' || p.proname || ':owner_cannot_write'
    from pg_catalog.pg_proc p
    where p.pronamespace = 'rolling_catchup'::regnamespace and p.proname like 'capture\_%' and p.prosecdef
      and not (pg_catalog.has_table_privilege(p.proowner, 'rolling_catchup.change_log', 'INSERT')
        and pg_catalog.has_table_privilege(p.proowner, 'rolling_catchup.missed_work', 'INSERT')
        and pg_catalog.has_sequence_privilege(p.proowner, 'rolling_catchup.capture_double_failure_seq', 'USAGE'))
  ) x
$$;

-- Changes whenever a capture trigger or function was altered in any way, switched off and back on included: every such
-- change rewrites the catalog row. A tick that sees a new value reconciles everything.
create function rolling_catchup.capture_state() returns text
language sql stable set search_path = '' as $$
  select md5(string_agg(entry, ',' order by entry)) from (
    select 't' || t.oid || ':' || t.xmin::text || ':' || t.tgenabled::text as entry from pg_catalog.pg_trigger t
      where t.tgname like 'rolling\_catchup\_capture\_%' and not t.tgisinternal
    union all
    select 'f' || p.oid || ':' || p.xmin::text from pg_catalog.pg_proc p
      where p.pronamespace = 'rolling_catchup'::regnamespace and p.prorettype = 'trigger'::regtype) x
$$;

-- New functions are executable by PUBLIC unless revoked. Firing a trigger needs no EXECUTE.
revoke all on all functions in schema rolling_catchup from public, anon, authenticated, service_role;
revoke all on all tables in schema rolling_catchup from public, anon, authenticated, service_role;
revoke all on all sequences in schema rolling_catchup from public, anon, authenticated, service_role;
commit;
