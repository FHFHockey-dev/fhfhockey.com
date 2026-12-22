-- Rollback of 20261223100000_cron_report_watchdog.sql. DRAFT, NOT RUN. It refuses while the job is scheduled.
begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from cron.job where command like '%cron_report_watchdog_v1%') then
    raise exception 'The cron-report-watchdog job still exists. Unschedule it first.';
  end if;
end $$;
drop function fhfh_internal.cron_report_watchdog_v1(text, timestamptz);
drop function fhfh_internal.cron_report_slot_v1(date);
drop table fhfh_internal.cron_report_watchdog_days;
commit;
