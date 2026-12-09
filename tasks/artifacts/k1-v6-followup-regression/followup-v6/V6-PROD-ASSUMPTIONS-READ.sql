-- K1 v6 production-assumptions read (K-55, RULE-1209). PROPOSED; read only; needs its own approval.
-- ONE connector call: execute_sql(project_id, query = this whole file). One SELECT; no table rows are read except a
-- catalog list of cron jobs whose command mentions cron_job_audit. Expected answers: V6-DECISION-NOTES.md, part 3.
begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local search_path = pg_catalog;
select current_setting('transaction_read_only') as ro,
  current_user as run_as,
  current_setting('server_version') as server_version,
  current_setting('track_counts') as track_counts,
  current_setting('stats_fetch_consistency') as stats_fetch_consistency,
  pg_postmaster_start_time() as postmaster_start,
  (select d.stats_reset from pg_stat_database as d where d.datname = current_database()) as db_stats_reset,
  (select jsonb_build_object('super', r.rolsuper, 'bypassrls', r.rolbypassrls) from pg_roles as r
    where r.rolname = 'postgres') as postgres_role,
  (select jsonb_object_agg(c.relname, jsonb_build_object('owner', pg_get_userbyid(c.relowner), 'rls', c.relrowsecurity,
      'force_rls', c.relforcerowsecurity, 'postgres_select', has_table_privilege('postgres', c.oid, 'select'),
      'writes_counted', (select s.n_tup_ins + s.n_tup_upd + s.n_tup_del from pg_stat_all_tables as s where s.relid = c.oid)))
    from pg_class as c join pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname in ('nst_gamelog_5v5_counts', 'nst_gamelog_5v5_counts_oi',
      'nst_gamelog_5v5_rates', 'powerPlayCombinations', 'rolling_player_game_metrics',
      'rolling_player_metric_support_payloads', 'wgo_skater_stats', 'games', 'nhl_api_game_payload_snapshot_heads',
      'nhl_api_game_payloads_raw', 'entity_metric_rankings', 'cron_job_audit', 'projection_pipeline_state',
      'ranking_readiness_rebaseline')) as guard_tables,
  jsonb_build_object(
    'tuples_inserted', has_function_privilege('postgres', 'pg_catalog.pg_stat_get_tuples_inserted(oid)', 'execute'),
    'tuples_updated', has_function_privilege('postgres', 'pg_catalog.pg_stat_get_tuples_updated(oid)', 'execute'),
    'tuples_deleted', has_function_privilege('postgres', 'pg_catalog.pg_stat_get_tuples_deleted(oid)', 'execute'),
    'relation_filenode', has_function_privilege('postgres', 'pg_catalog.pg_relation_filenode(regclass)', 'execute'))
    as stat_functions,
  (select coalesce(jsonb_agg(jsonb_build_object('name', e.evtname, 'event', e.evtevent, 'enabled', e.evtenabled,
      'function', e.evtfoid::regproc::text) order by e.evtname), '[]'::jsonb) from pg_event_trigger as e) as event_triggers,
  (select coalesce(jsonb_agg(jsonb_build_object('jobname', j.jobname, 'schedule', j.schedule, 'active', j.active)
      order by j.jobid), '[]'::jsonb) from cron.job as j where j.command ilike '%cron_job_audit%') as audit_cron_jobs;
