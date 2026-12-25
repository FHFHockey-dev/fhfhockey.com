-- Rolling catch-up: the change log also watches iff_per_60 and icf_per_60 in the five NST rates tables. NOT APPLIED.
-- Applying it needs TJ's own approval, after 20261222100000 and before the seed. Apply by exact version, never db push.
--
-- The rolling producer reads both columns for every strength, so a correction to only one of them has to be logged too.
-- One function serves all five tables. Only that function and its column list change: every trigger stays as it is, and no
-- import table is locked, so this neither waits for a running import nor holds one up.
-- Log rows written before this stay valid: hashes are compared only within one transaction.
--
-- Rollback: supabase/tests/rolling_catchup_rates_columns_rollback.sql.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '60s';
do $$
begin
  if to_regprocedure('rolling_catchup.capture_nst_rates()') is null then raise exception 'The change log is not installed (20261222100000).'; end if;
  -- A client may have sent the installed text with Windows line ends, so those are ignored.
  if (select md5(replace(prosrc, E'\r', '')) from pg_catalog.pg_proc where oid = to_regprocedure('rolling_catchup.capture_nst_rates()')) <> '464a55064e60b728ce75994fdfef765a' then
    raise exception 'capture_nst_rates() is not the version 20261222100000 installed: it is switched off or already changed.';
  end if;
  if (select count(*) from rolling_catchup.watched_tables where shape = 'nst_rates' and columns = array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60', 'toi_per_gp']) <> 5 then
    raise exception 'The column list of the rates tables is not the one 20261222100000 installed.';
  end if;
  -- PL/pgSQL finds a missing column only when a trigger fires.
  if (select count(*) from pg_catalog.pg_attribute a join rolling_catchup.watched_tables w on a.attrelid = to_regclass('public.' || w.table_name)
      where w.shape = 'nst_rates' and a.attname in ('iff_per_60', 'icf_per_60') and not a.attisdropped) <> 10 then
    raise exception 'A rates table has no iff_per_60 or icf_per_60 column.';
  end if;
  if rolling_catchup.capture_problems() <> '{}' then raise exception 'Change capture is not healthy.'; end if;
  -- Stored fingerprints are taken over the watched columns. After a seed, another list would make every player look changed.
  if to_regclass('rolling_catchup.settings') is not null then
    if (select seeded_season from rolling_catchup.settings) is not null then raise exception 'A season is already seeded. Changing the watched columns now would make every player look changed.'; end if;
  end if;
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

update rolling_catchup.watched_tables set columns = array['player_id', 'date_scraped', 'season', 'shots_per_60', 'ixg_per_60', 'toi_per_gp', 'iff_per_60', 'icf_per_60']
where shape = 'nst_rates';
commit;
