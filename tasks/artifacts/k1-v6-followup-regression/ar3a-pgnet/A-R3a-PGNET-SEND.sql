-- A-R3a through pg_net (K-66): the Nov 30 NST backfill, signed with Vault's cron_secret. PROPOSED; its own TJ yes.
-- ONE connector call: execute_sql(project_id, query = this whole file). Retries 0. NEVER re-send: after an error, a
-- timeout or no answer, run the READBACK (--since the time you noted just before this call) and send K1 the result.
-- No BEGIN and no COMMIT: one implicit transaction, committed by the server at the end of the text; an error rolls it
-- all back. It queues one pg_net request (sent after commit) and returns request_id, sent_at and the URL only.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local time zone 'UTC';
do $k1_ar3a$
declare
  v_now constant timestamptz := pg_catalog.now();
  v_minute integer := pg_catalog.date_part('hour', v_now at time zone 'UTC')::integer * 60
    + pg_catalog.date_part('minute', v_now at time zone 'UTC')::integer;
begin
  if current_user <> 'postgres' then raise exception 'k1_ar3a_role: %; nothing queued', current_user; end if;
  if v_minute between 8 * 60 + 15 and 11 * 60 + 10 or v_minute between 11 * 60 + 50 and 12 * 60 + 35
     or v_minute between 13 * 60 + 40 and 13 * 60 + 52 then
    raise exception 'k1_ar3a_window: % UTC is inside 08:15-11:10Z, 11:50-12:35Z or 13:40-13:52Z; nothing queued',
      v_now at time zone 'UTC';
  end if;
  if exists (select 1 from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog' and a.run_time >= timestamptz '2026-12-01 00:00Z'
      and (a.details->>'rankingsSourceDate' = '2026-11-30' or a.details #>> '{nstProgress,scope}' like '{"version":2,"runMode":"incremental","dates":["2026-11-30"],%')
             and a.run_time >= timestamptz '2026-12-10 00:00Z') then
    raise exception 'k1_ar3a_already_ran: a Nov 30 NST audit exists since Dec 10 (a continuation needs its own yes); nothing queued';
  end if;
  -- K-75 page zero, at any time (no floor): the route resumes the newest audit of its exact explicit scope, so this
  -- send starts at URL 0 only if no such audit exists; any other Nov 30 incremental overwrite=false scope also refuses.
  if exists (select 1 from public.read_nst_gamelog_explicit_audit('{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"32911a3493d2dbf3697d039d54f2b6c1ea123c74da5129b83fba0a9ba22b1edf"}'))
     or exists (select 1 from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'
                and a.details #>> '{nstProgress,scope}' like '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,%') then
    raise exception 'k1_ar3a_not_page_zero: an update-nst-gamelog audit of this Nov 30 scope exists; the route would resume it; nothing queued';
  end if;
  if exists (select 1 from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'
             and a.run_time > v_now - interval '15 minutes') then
    raise exception 'k1_ar3a_nst_recent: an update-nst-gamelog audit landed in the last 15 minutes; nothing queued';
  end if;
  if pg_catalog.to_regprocedure('net.http_get(text,jsonb,jsonb,integer)') is null then
    raise exception 'k1_ar3a_pg_net_missing; nothing queued';
  end if;
  if exists (select 1 from net.http_request_queue as q where q.url = 'https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30') then
    raise exception 'k1_ar3a_queued: a pg_net request for this URL is still queued; nothing queued';
  end if;
  if (select pg_catalog.count(*) from vault.decrypted_secrets as s where s.name = 'cron_secret') <> 1
     or not exists (select 1 from vault.decrypted_secrets as s where s.name = 'cron_secret'
                    and s.decrypted_secret ~ '^[!-~]+$' and pg_catalog.length(s.decrypted_secret) between 16 and 512) then
    raise exception 'k1_ar3a_secret: expected exactly one well-formed Vault secret named cron_secret; nothing queued';
  end if;
end $k1_ar3a$;
select net.http_get(
    url := 'https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30',
    headers := pg_catalog.jsonb_build_object('Accept', 'application/json', 'Authorization',
      'Bearer ' || (select s.decrypted_secret from vault.decrypted_secrets as s where s.name = 'cron_secret')),
    timeout_milliseconds := 300000) as request_id,
  pg_catalog.clock_timestamp() as sent_at,
  'https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30'::text as url;
