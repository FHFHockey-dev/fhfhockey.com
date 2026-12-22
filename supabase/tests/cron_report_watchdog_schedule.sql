-- NOT RUN. Separate approval. Every 5 minutes from 12:00 to 15:55 UTC; the function itself decides when the report is due.
-- That range covers a 13:00 UTC report and an 8:00 a.m. New York one, in winter and summer.
select cron.schedule('cron-report-watchdog', '*/5 12-15 * * *', $$select fhfh_internal.cron_report_watchdog_v1()$$);
-- Off:  select cron.alter_job((select jobid from cron.job where jobname = 'cron-report-watchdog'), active := false);
