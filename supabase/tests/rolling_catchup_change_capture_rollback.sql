-- Rollback of 20261222100000_rolling_catchup_change_capture.sql. DRAFT, NOT RUN on a hosted database.
-- It refuses while the queue is installed: dropping the schema would take the queue's preimages with it.
-- It needs all 21 import tables to itself for a moment, readers included, and asks for them in one statement limited to 0.9 s.
-- While it waits, reads and imports on those tables wait too. If it does not get every table it stops with an error
-- (55P03 or 57014) and has changed nothing: try again at a quieter time. To stop the triggers at once instead, run
-- rolling_catchup_emergency_off.sql, which waits for no table.
begin;
set local lock_timeout = '500ms';
do $$
begin
  if to_regclass('rolling_catchup.units') is not null then
    raise exception 'The queue is still installed. Run the queue rollback first (rolling_catchup_queue_rollback.sql).';
  end if;
end $$;
set local statement_timeout = '900ms';
lock table public.wgo_skater_stats, public.nst_gamelog_as_counts, public.nst_gamelog_es_counts,
public.nst_gamelog_5v5_counts, public.nst_gamelog_pp_counts, public.nst_gamelog_pk_counts,
public.nst_gamelog_as_rates, public.nst_gamelog_es_rates, public.nst_gamelog_5v5_rates, public.nst_gamelog_pp_rates,
public.nst_gamelog_pk_rates, public.nst_gamelog_as_counts_oi, public.nst_gamelog_es_counts_oi,
public.nst_gamelog_5v5_counts_oi, public.nst_gamelog_pp_counts_oi, public.nst_gamelog_pk_counts_oi, public.games,
public.players, public."lineCombinations", public."powerPlayCombinations", public.pp_team_game_clock
  in access exclusive mode;
set local statement_timeout = '60s';
-- Triggers go first, so no writer can fire a function that is about to disappear.
do $$
declare target record;
begin
  for target in select c.oid::regclass as rel, t.tgname from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and t.tgname like 'rolling\_catchup\_capture\_%' order by 1, 2
  loop
    execute format('drop trigger %I on %s', target.tgname, target.rel);
  end loop;
end $$;
drop schema rolling_catchup cascade;
commit;
