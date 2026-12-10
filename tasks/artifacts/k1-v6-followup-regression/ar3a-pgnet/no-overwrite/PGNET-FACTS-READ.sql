-- pg_net facts read (K-66). Read only, one final SELECT, 30 s. Settles, as far as the database can show, (1) pg_net
-- is delivering and (2) Vault's cron_secret equals the serving deployment's CRON_SECRET. It never selects the secret,
-- a digest of it, a request header, a cron command or a function body: only names, flags, route paths, counts,
-- HTTP codes and a response body's top-level "status" word. Decide with check_pgnet_facts.py.
set transaction isolation level repeatable read, read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local time zone 'UTC';
select current_setting('transaction_read_only') as ro, current_user::text as run_as, pg_catalog.now() as read_at,
  (select e.extversion from pg_catalog.pg_extension as e where e.extname = 'pg_net') as pg_net_version,
  (select pg_catalog.count(*) from net.http_request_queue) as queue_depth,
  (select pg_catalog.jsonb_build_object('rows', pg_catalog.count(*), 'newest', pg_catalog.max(r.created),
      'byStatus', coalesce((select pg_catalog.jsonb_object_agg(k, n) from (
        select coalesce(x.status_code::text, case when x.timed_out then 'timeout' else 'error' end) as k, pg_catalog.count(*) as n
        from net._http_response as x where x.created > pg_catalog.now() - interval '6 hours' group by 1) y), '{}'::jsonb))
    from net._http_response as r where r.created > pg_catalog.now() - interval '6 hours') as responses_6h,
  (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('jobid', j.jobid, 'jobname', j.jobname,
      'active', j.active, 'schedule', j.schedule, 'vaultCronSecret', j.command ~* 'net\.http_(get|post)' and j.command like '%decrypted_secrets%' and j.command like '%''cron_secret''%',
      'routes', (select coalesce(pg_catalog.jsonb_agg(distinct m[1]), '[]'::jsonb)
                 from pg_catalog.regexp_matches(j.command, '(' || '/api/v1/[a-z0-9/_-]+' || ')', 'g') as m),
      'runs48h', (select pg_catalog.jsonb_build_object('n', pg_catalog.count(*),
          'succeeded', pg_catalog.count(*) filter (where d.status = 'succeeded'), 'last', pg_catalog.max(d.end_time))
        from cron.job_run_details as d where d.jobid = j.jobid and d.start_time > pg_catalog.now() - interval '48 hours'))
      order by j.jobid), '[]'::jsonb)
    from cron.job as j where j.command ~* 'net\.http_(get|post)') as pgnet_cron_jobs,
  (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('function', n.nspname || '.' || p.proname,
      'routes', (select coalesce(pg_catalog.jsonb_agg(distinct m[1]), '[]'::jsonb)
                 from pg_catalog.regexp_matches(p.prosrc, '(' || '/api/v1/[a-z0-9/_-]+' || ')', 'g') as m))
      order by n.nspname, p.proname), '[]'::jsonb)
    from pg_catalog.pg_proc as p join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where p.prosrc ~* 'net\.http_(get|post)' and p.prosrc like '%decrypted_secrets%' and p.prosrc like '%''cron_secret''%') as vault_cron_secret_senders,
  (case when pg_catalog.to_regclass('forge_pregame_capture.live_requests') is null then null else (pg_catalog.xpath('/row/j/text()', pg_catalog.query_to_xml('select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''route'', ''forge-live-'' || q.stage, ''at'', q.fired_at, ''status'', r.status_code, ''bodyStatus'', pg_catalog.substring(r.content, ''^\s*\{\s*"status"\s*:\s*"([a-z_]{1,40})"''), ''timedOut'', r.timed_out, ''kept'', r.id is not null) order by q.fired_at desc), ''[]''::jsonb)::text as j from (select * from forge_pregame_capture.live_requests as x where x.request_id is not null order by x.fired_at desc limit 20) as q left join net._http_response as r on r.id = q.request_id', false, true, '')))[1]::text::jsonb end) as forge_live_requests,
  (case when pg_catalog.to_regclass('forge_served_capture.dispatches') is null then null else (pg_catalog.xpath('/row/j/text()', pg_catalog.query_to_xml('select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''route'', ''forge-served-capture'', ''at'', q.fired_at, ''status'', r.status_code, ''bodyStatus'', pg_catalog.substring(r.content, ''^\s*\{\s*"status"\s*:\s*"([a-z_]{1,40})"''), ''timedOut'', r.timed_out, ''kept'', r.id is not null) order by q.fired_at desc), ''[]''::jsonb)::text as j from (select * from forge_served_capture.dispatches as x where x.request_id is not null order by x.fired_at desc limit 20) as q left join net._http_response as r on r.id = q.request_id', false, true, '')))[1]::text::jsonb end) as forge_served_dispatches,
  (select coalesce(pg_catalog.jsonb_object_agg(x.job_name, x.v), '{}'::jsonb) from (
     select a.job_name, pg_catalog.jsonb_build_object('n', pg_catalog.count(*),
       'success', pg_catalog.count(*) filter (where a.status = 'success'),
       'lastSuccess', pg_catalog.max(a.run_time) filter (where a.status = 'success'),
       'byStatusCode', (select pg_catalog.jsonb_object_agg(c, k) from (select coalesce(b.details->>'statusCode', '?') as c,
           pg_catalog.count(*) as k from public.cron_job_audit as b where b.job_name = a.job_name
           and b.run_time > pg_catalog.now() - interval '48 hours' group by 1) z),
       'vercelCronClaimed', pg_catalog.count(*) filter (where a.details->>'invocationSource' = 'vercel-cron-claimed')) as v
     from public.cron_job_audit as a
     where a.run_time > pg_catalog.now() - interval '48 hours'
       and (a.job_name = 'forge-served-capture' or pg_catalog.rtrim(a.job_name, '/') in (
         select pg_catalog.rtrim(m[1], '/') from cron.job as j, pg_catalog.regexp_matches(j.command, '(' || '/api/v1/[a-z0-9/_-]+' || ')', 'g') as m
           where j.command ~* 'net\.http_(get|post)' and j.command like '%decrypted_secrets%' and j.command like '%''cron_secret''%'
         union
         select pg_catalog.rtrim(m[1], '/') from pg_catalog.pg_proc as p, pg_catalog.regexp_matches(p.prosrc, '(' || '/api/v1/[a-z0-9/_-]+' || ')', 'g') as m
           where p.prosrc ~* 'net\.http_(get|post)' and p.prosrc like '%decrypted_secrets%' and p.prosrc like '%''cron_secret''%'))
     group by a.job_name) x) as pgnet_route_audits_48h;
