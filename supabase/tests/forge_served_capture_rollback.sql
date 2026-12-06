-- Rollback for 20261209000000_forge_served_capture.sql (forge-rso F-12). Needs TJ's approval like the migration.
-- Order: deactivate first, so no fire lands mid-rollback; the route then answers record_unconfirmed (503) harmlessly
-- until its release is reverted. Captured body parts and receipts are dropped with the schema: export them first if kept.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
do $$
declare v_job bigint;
begin
  select jobid into v_job from cron.job where jobname = 'forge-served-capture';
  if v_job is not null then perform cron.unschedule(v_job); end if;
end $$;
drop function if exists public.forge_served_capture_record_v1(date, text, text, text, integer, text, integer, integer, timestamptz, timestamptz, jsonb, text, text);
drop function if exists public.forge_served_capture_chunk_v1(date, text, text, integer, integer, text);
drop schema if exists forge_served_capture cascade;
commit;
-- Acceptance: select to_regnamespace('forge_served_capture') is null; select count(*) = 0 from cron.job where jobname = 'forge-served-capture';
