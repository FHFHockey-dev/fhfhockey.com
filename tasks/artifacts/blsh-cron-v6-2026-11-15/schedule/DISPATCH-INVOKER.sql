-- BLSH native capture v6: dispatch-receipt invoker (lane blsh, 2026-12-04). NOT a migration, like SCHEDULE.sql.
-- Replaces fhfh_internal.invoke_blsh_endpoint(text) in place: same signature, same owner, same ACL, and the two
-- scheduled commands (jobs blsh-native-capture and blsh-native-capture-backup) are unchanged; no cron.schedule
-- or cron.alter_job. Each step needs TJ's separate approval.
--
-- Release order: 1. 20261205000000_blsh_capture_dispatch_v1.sql; 2. this file; 3. the app with handler gate 4.5.
-- Rollback order: 1. the previous app; 2. SCHEDULE.sql lines 12-36 (the original invoker, def sha256 f13018e0...);
--   3. supabase/tests/blsh_capture_dispatch_v1_rollback.sql, which refuses unless step 2 is done.
--
-- Changes from SCHEDULE.sql's invoker:
--   1. scheduled_minute is the command's transaction start (date_trunc('minute', now())), never the history row:
--      a hosted libpq launcher may record the run's start_time and 'running' state only after the command starts.
--   2. It identifies the scheduler run executing it: the one non-terminal cron.job_run_details row of a BLSH
--      capture job whose job_pid is this backend. It polls up to 500 ms (21 lookups, <= 25 ms apart), each
--      lookup a fresh READ COMMITTED snapshot, and stops at the first non-empty result (same bound as the
--      WIGO held installer). Zero rows after the wait, or several rows, or a non-READ COMMITTED command:
--      it writes a refused_* receipt AND a failure cron_job_audit row (so the daily briefing lists it as an
--      unscheduled failure without any cron-report change), and returns null WITHOUT enqueueing. It does not
--      raise: a raise would roll back both records.
--   3. The request carries x-blsh-dispatch-id, and the receipt (job, run, minute, request id, dispatch id)
--      is inserted in the same transaction as net.http_post: both commit, or neither does.
begin;

create or replace function fhfh_internal.invoke_blsh_endpoint(p_path text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_url text;
  request_id bigint;
  v_dispatch uuid := pg_catalog.gen_random_uuid();
  v_minute timestamptz := pg_catalog.date_trunc('minute', pg_catalog.now());
  v_until timestamptz := pg_catalog.clock_timestamp() + interval '500 milliseconds';
  v_runs bigint[];
  v_disposition text;
  v_run cron.job_run_details%rowtype;
  v_job_name text;
begin
  if p_path is null or p_path !~ '^/api/v1/db/blsh-native-capture$' then
    raise exception using errcode = '22023', message = 'BLSH_CRON_PATH_INVALID';
  end if;
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    v_disposition := 'refused_scheduler_isolation';
  else
    for i in 1..21 loop
      select pg_catalog.array_agg(d.runid order by d.runid) into v_runs
      from cron.job_run_details as d join cron.job as j on j.jobid = d.jobid
      where d.job_pid = pg_catalog.pg_backend_pid() and d.end_time is null
        and d.status not in ('succeeded', 'failed')
        and j.jobname in ('blsh-native-capture', 'blsh-native-capture-backup');
      exit when v_runs is not null or pg_catalog.clock_timestamp() >= v_until;
      perform pg_catalog.pg_sleep(least(0.025, greatest(0, extract(epoch from v_until - pg_catalog.clock_timestamp()))));
    end loop;
    if pg_catalog.cardinality(v_runs) is distinct from 1 then v_disposition := 'refused_scheduler_run_unidentified'; end if;
  end if;
  if v_disposition is not null then
    insert into public.blsh_capture_dispatches (dispatch_id, disposition, scheduled_minute, scheduler_candidates, backend_pid)
    values (v_dispatch, v_disposition, v_minute, coalesce(pg_catalog.cardinality(v_runs), 0), pg_catalog.pg_backend_pid());
    insert into public.cron_job_audit (job_name, status, rows_affected, details)
    values ('blsh-native-capture', 'failure', 0, pg_catalog.jsonb_build_object(
      'invocationSource', 'pg_cron-invoker', 'method', 'POST', 'url', p_path, 'statusCode', null,
      'error', 'BLSH dispatch refused before enqueue: ' || v_disposition,
      'response', pg_catalog.jsonb_build_object('success', false, 'error', v_disposition, 'dispatchId', v_dispatch,
        'scheduledMinute', v_minute, 'schedulerCandidates', coalesce(pg_catalog.cardinality(v_runs), 0))::text,
      'responseTruncated', false));
    return null;
  end if;
  select d.* into strict v_run from cron.job_run_details as d where d.runid = v_runs[1];
  select j.jobname into strict v_job_name from cron.job as j where j.jobid = v_run.jobid;
  select pg_catalog.min(ds.decrypted_secret) into base_url from vault.decrypted_secrets as ds where ds.name = 'site_url';
  base_url := pg_catalog.rtrim(coalesce(nullif(pg_catalog.btrim(base_url), ''), 'https://fhfhockey.com'), '/');
  select net.http_post(
    url := base_url || p_path,
    body := '{}'::jsonb,
    headers := fhfh_internal.require_cron_request_headers()
      || pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'x-blsh-dispatch-id', v_dispatch::text),
    timeout_milliseconds := 240000
  ) into strict request_id;
  insert into public.blsh_capture_dispatches
    (dispatch_id, disposition, job_id, job_name, scheduler_run_id, scheduled_minute, scheduler_candidates, backend_pid, request_id)
  values (v_dispatch, 'enqueued', v_run.jobid, v_job_name, v_run.runid, v_minute, 1, pg_catalog.pg_backend_pid(), request_id);
  return request_id;
end;
$$;
revoke all on function fhfh_internal.invoke_blsh_endpoint(text) from public, anon, authenticated, service_role;

commit;

-- Read back after expiry (durable rows only; no net._http_response or cron.job_run_details needed). The audit
-- response is a JSON preview string; the CASE parses it only when it is complete (not truncated, ends in '}').
--   select d.job_name, d.scheduled_minute, d.scheduler_run_id, d.request_id, d.dispatch_id, d.disposition,
--          r.run_id as native_run_id, r.source_date, r.state, r.manifest_sha256,
--          a.app ->> 'skipped' as app_skip, a.app ->> 'error' as app_error, s.decision as signer_decision, s.reason as signer_reason
--   from public.blsh_capture_dispatches as d
--   left join public.blsh_capture_runs as r on r.run_id = d.native_run_id
--   left join lateral (select case when x.details ->> 'responseTruncated' is distinct from 'true' and x.details ->> 'response' like '{%}'
--       then (x.details ->> 'response')::jsonb end as app
--     from public.cron_job_audit as x where x.job_name = 'blsh-native-capture'
--       and x.run_time >= d.scheduled_minute and x.run_time < d.scheduled_minute + interval '10 minutes') as a
--     on a.app ->> 'dispatchId' = d.dispatch_id::text
--   left join public.blsh_signer_decisions as s on s.native_run_id = r.run_id and s.kind = 'request-context'
--   where d.scheduler_run_id = 300192;  -- or: d.scheduled_minute = '2026-12-02 12:05Z' (refusals carry no run)
