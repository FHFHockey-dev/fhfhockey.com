-- Undo of rolling_catchup_emergency_off.sql: the capture functions exactly as 20261222100000 and, for the rates
-- tables, 20261225100000 created them. It refuses where 20261225100000 is not installed: use the version before it there.
-- The next tick sees that the functions changed and reconciles every player against the source tables. DRAFT.
begin;
set local lock_timeout = '2s';
do $$
begin
  if (select count(*) from rolling_catchup.watched_tables where shape = 'nst_rates' and columns = array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60', 'toi_per_gp', 'iff_per_60', 'icf_per_60']) <> 5 then
    raise exception '20261225100000 is not installed. Use the version of this file from before it.';
  end if;
end $$;
create or replace function rolling_catchup.capture_truncate() returns trigger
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

create or replace function rolling_catchup.capture_wgo() returns trigger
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

create or replace function rolling_catchup.capture_nst_counts() returns trigger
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

create or replace function rolling_catchup.capture_nst_rates() returns trigger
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
      n.season, n.shots_per_60, n.ixg_per_60, n.toi_per_gp, n.iff_per_60, n.icf_per_60)::text, 0), writer_tag from new_rows n;
    elsif tg_op = 'DELETE' then
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, 'delete', o.player_id, null::bigint, null::integer, null::integer, null::bigint[],
      rolling_catchup.season_of(o.date_scraped), o.date_scraped, null::date, null::text[], null::bigint,
      null::integer, null::integer, pg_catalog.hashtextextended(row(o.player_id, o.date_scraped, o.season,
      o.shots_per_60, o.ixg_per_60, o.toi_per_gp, o.iff_per_60, o.icf_per_60)::text, 0), null::bigint, writer_tag from old_rows o;
    else
      insert into rolling_catchup.change_log (source, op, player_id, game_id, team_id, other_team_id, members, season, old_date, new_date, changed, old_player_id, old_team_id, old_other_team_id, old_hash, new_hash, writer)
      select tg_table_name, case when o.id is null then 'insert' when n.id is null then 'delete' else 'update' end,
      coalesce(n.player_id, o.player_id), null::bigint, null::integer, null::integer, null::bigint[],
      least(rolling_catchup.season_of(o.date_scraped), rolling_catchup.season_of(n.date_scraped)), o.date_scraped,
      n.date_scraped, array_remove(array[case when o.player_id is distinct from n.player_id then 'player_id' end, case
      when o.date_scraped is distinct from n.date_scraped then 'date_scraped' end, case when o.season is distinct from
      n.season then 'season' end, case when o.shots_per_60 is distinct from n.shots_per_60 then 'shots_per_60' end,
      case when o.ixg_per_60 is distinct from n.ixg_per_60 then 'ixg_per_60' end, case when o.toi_per_gp is distinct
      from n.toi_per_gp then 'toi_per_gp' end, case when o.iff_per_60 is distinct from n.iff_per_60 then 'iff_per_60' end,
      case when o.icf_per_60 is distinct from n.icf_per_60 then 'icf_per_60' end], null), o.player_id, null::integer, null::integer, case when o.id is
      not null then pg_catalog.hashtextextended(row(o.player_id, o.date_scraped, o.season, o.shots_per_60,
      o.ixg_per_60, o.toi_per_gp, o.iff_per_60, o.icf_per_60)::text, 0) end, case when n.id is not null then
      pg_catalog.hashtextextended(row(n.player_id, n.date_scraped, n.season, n.shots_per_60, n.ixg_per_60,
      n.toi_per_gp, n.iff_per_60, n.icf_per_60)::text, 0) end, writer_tag from old_rows o full join new_rows n on o.id = n.id where
      row(o.player_id, o.date_scraped, o.season, o.shots_per_60, o.ixg_per_60, o.toi_per_gp, o.iff_per_60, o.icf_per_60) is distinct from
      row(n.player_id, n.date_scraped, n.season, n.shots_per_60, n.ixg_per_60, n.toi_per_gp, n.iff_per_60, n.icf_per_60);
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

create or replace function rolling_catchup.capture_nst_counts_oi() returns trigger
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

create or replace function rolling_catchup.capture_games() returns trigger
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

create or replace function rolling_catchup.capture_players() returns trigger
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

create or replace function rolling_catchup.capture_lines() returns trigger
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

create or replace function rolling_catchup.capture_power_play() returns trigger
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

create or replace function rolling_catchup.capture_pp_clock() returns trigger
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
commit;
