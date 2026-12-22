-- Rollback of 20261222110000_rolling_catchup_queue.sql. DRAFT, NOT RUN on a hosted database.
-- Preimages are the only way back for rows a write tick changed: restore or export them first. This refuses otherwise.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '60s';
do $$
declare target regprocedure;
begin
  if exists (select 1 from rolling_catchup.preimages where restored_at is null) then
    raise exception 'Unrestored preimages exist. Restore or export them, then delete them, before this rollback.';
  end if;
  for target in select p.oid::regprocedure from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'rolling\_catchup\_%' loop
    execute format('drop function %s', target);
  end loop;
end $$;
drop view rolling_catchup.daily_summary;
drop function rolling_catchup.restore_preimages, rolling_catchup.approve_unit, rolling_catchup.seed,
  rolling_catchup.set_mode, rolling_catchup.release_unit, rolling_catchup.require_runner, rolling_catchup.claimable, rolling_catchup.counts,
  rolling_catchup.fingerprint_teams, rolling_catchup.fingerprint_players, rolling_catchup.enqueue, rolling_catchup.map_changes, rolling_catchup.gate,
  rolling_catchup.output_stamps, rolling_catchup.coverage, rolling_catchup.failure_ticks, rolling_catchup.season_start;
drop table rolling_catchup.sweeps, rolling_catchup.shadow_diffs, rolling_catchup.preimages, rolling_catchup.retained_inputs, rolling_catchup.retained_shared,
  rolling_catchup.claim_fingerprints, rolling_catchup.input_fingerprints, rolling_catchup.ticks, rolling_catchup.runner, rolling_catchup.units, rolling_catchup.settings;
commit;
