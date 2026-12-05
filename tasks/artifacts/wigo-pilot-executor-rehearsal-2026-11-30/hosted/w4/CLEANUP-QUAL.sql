-- WiGO 10.4 qualification cleanup (W-4). NOT EXECUTED. First export the read-only receipts:
--   wigo_pilot.run, slots, dispatch_log, read_permit (without token_sha256), qual_archive, and the
--   cron.job_run_details / net._http_response rows for the qual jobs (pg_net keeps responses about 6 h).
-- Then: remove wigo_pilot from the Data API's Exposed schemas in the dashboard BEFORE this file runs.
begin;
select cron.unschedule(jobid) from cron.job where jobname like 'wigo-pilot-qual-%';
delete from vault.secrets where name = 'wigo_pilot_dispatch_secret';
drop schema wigo_pilot cascade;
do $$ begin
  revoke wigo_pilot_reader, wigo_pilot_control from authenticator;
  drop policy if exists wigo_pilot_audit_owner_select on public.nhl_api_game_payloads_raw;
  drop policy if exists wigo_pilot_audit_owner_select on public.nhl_api_game_payload_snapshot_heads;
  drop policy if exists wigo_pilot_audit_owner_select on public.wgo_skater_stats;
  drop policy if exists wigo_pilot_audit_owner_select on public."skatersGameStats";
  drop policy if exists wigo_pilot_audit_owner_select on public.pbp_plays;
  drop policy if exists wigo_pilot_audit_owner_select on public.nhl_api_pbp_events;
  revoke all on public.nhl_api_game_payloads_raw, public.nhl_api_game_payload_snapshot_heads, public.wgo_skater_stats,
    public."skatersGameStats", public.pbp_plays, public.nhl_api_pbp_events from wigo_pilot_audit_owner;
end $$;
drop role wigo_pilot_reader;
drop role wigo_pilot_control;
drop role wigo_pilot_audit_owner;
commit;
-- Vercel: set WIGO_PILOT_ENABLED=false at the next approved release. Until then the handler fails closed (no claim).
