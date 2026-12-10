-- A-R3a page-zero read (K-75). Read only, one final SELECT, 30 s; its own TJ yes; once, before the SEND.
-- Proves the SEND would start at URL 0: the route resumes the newest audit of its exact explicit scope (its own lookup,
-- read_nst_gamelog_explicit_audit, no age limit), so PAGE_ZERO needs no audit of that scope at any time, and none of
-- any other Nov 30 incremental overwrite=false scope. Returns counts, times, states and continuations only. Decide
-- with check_page_zero.py. The exact scope is rebuilt in build_ar3a.py and checked against the retained Nov 21 queue.
set transaction isolation level repeatable read, read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local time zone 'UTC';
select current_setting('transaction_read_only') as ro, current_user::text as run_as, pg_catalog.now() as read_at,
  pg_catalog.md5('{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"32911a3493d2dbf3697d039d54f2b6c1ea123c74da5129b83fba0a9ba22b1edf"}') as exact_scope_md5,
  (select pg_catalog.count(*) from public.read_nst_gamelog_explicit_audit('{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"32911a3493d2dbf3697d039d54f2b6c1ea123c74da5129b83fba0a9ba22b1edf"}')) as exact_rows,
  (select pg_catalog.jsonb_build_object('runTime', x.run_time, 'state', x.details #>> '{nstProgress,state}',
      'continuation', x.details #> '{nstProgress,continuation}')
    from public.read_nst_gamelog_explicit_audit('{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"32911a3493d2dbf3697d039d54f2b6c1ea123c74da5129b83fba0a9ba22b1edf"}') as x order by x.run_time desc limit 1) as exact_newest,
  (select pg_catalog.count(*) from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'
    and a.details #>> '{nstProgress,scope}' like '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,%') as like_rows,
  (select coalesce(pg_catalog.jsonb_agg(y order by y->>'runTime' desc), '[]'::jsonb) from (
    select pg_catalog.jsonb_build_object('runTime', a.run_time, 'status', a.status,
        'scopeMd5', pg_catalog.md5(a.details #>> '{nstProgress,scope}'), 'state', a.details #>> '{nstProgress,state}',
        'continuation', a.details #> '{nstProgress,continuation}') as y
    from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'
      and a.details #>> '{nstProgress,scope}' like '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,%'
    order by a.run_time desc limit 5) z) as like_newest;
