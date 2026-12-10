"""A-R3a through pg_net (K-66, Chef's decision): the Nov 30 NST backfill sent from the database, signed with Vault's
existing cron_secret, so TJ need not be at /db. Offline; writes forms only.

  python3 -I build_ar3a.py send <out dir>
  python3 -I build_ar3a.py readback --request-id <int> --sent-at <ISO UTC> <out dir>
  python3 -I build_ar3a.py readback --since <ISO UTC> <out dir>        (no answer from SEND: the time Chef noted first)
  python3 -I build_ar3a.py facts <out dir>
  python3 -I build_ar3a.py pagezero <out dir>

Frame: the connector returns only the LAST statement's rows, so SEND has no BEGIN and no COMMIT (A-R1 v2's frame,
build_ar1_connector.py): the text is one implicit transaction; SET LOCAL holds inside it; any error rolls all of it
back; on success the server commits at the end of the text, and pg_net sends the queued request only after commit.

SEND (A-R3a-PGNET-SEND.sql; writes one pg_net queue row; one execute_sql, retries 0; its own TJ yes):
  lock 2 s; limit 30 s; UTC; ONE DO guard that raises (nothing queued) unless: role postgres; outside 08:15-11:10Z,
  11:50-12:35Z and 13:40-13:52Z (the NST crons 08:30/08:45/09:15/09:55Z, the 10:05-10:55Z pipeline, BLSH
  12:05/12:20Z and the publication, each with 15 min); no Nov 30 NST audit (readiness's selection) since 2026-12-10
  (A-R3a already ran: a continuation needs its own yes); no update-nst-gamelog audit in the last 15 minutes; no queued
  pg_net request for this URL; exactly one Vault secret named cron_secret, printable ASCII, 16-512 characters
  (checked inside, never returned); net.http_get present; and (K-75) PAGE ZERO: no update-nst-gamelog audit at any time
  whose progress scope is this request's exact explicit scope (the route's own lookup, read_nst_gamelog_explicit_audit,
  which has no age limit, so the route would resume that chain and skip its acknowledged URLs, or fetch nothing), nor
  any other Nov 30 incremental overwrite=false scope (a queue this builder did not reproduce). Then ONE SELECT that queues
    GET https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30
  (PRE-STAGE.md's exact URL, v1's, which TJ approved; K-75 withdrew K-71's overwrite=yes, which changes the progress
  scope) with Authorization: Bearer <Vault cron_secret>, timeout 300 s (the route's own deadline
  is 240 s), and returns ONLY request_id, sent_at and the URL. The secret never leaves the statement.
READBACK (read only; 5, 10 and 15 minutes after SEND; NO_TRACE only from 15 minutes, by read_at): the pg_net response
  for request_id (status, timed out, error, length, resume query; never headers), any queued request for the URL, and
  the audit row readiness would pick for Nov 30 (newest update-nst-gamelog with rankingsSourceDate = 2026-11-30 OR the
  v2 single-date scope header, run on or after Dec 1), with every field readiness's NST receipt rule reads.
  check_ar3a.py requires it to have run at or after sent_at (or --since).
PAGEZERO (read only, K-75; A-R3a-PAGE-ZERO-READ.sql; before the SEND): the same two lookups the guard makes, with the
  newest such audit's time, state and continuation (nextIndex, totalUrls, blocked). check_page_zero.py says PAGE_ZERO
  only if both are empty; otherwise the SEND would not start at URL 0: do not send.
EXACT_SCOPE is rebuilt here from the route's code (constructUrlsForDate, nstGamelogItemKey, the scope JSON in
  update-nst-gamelog.ts; unchanged since the Nov 21 run) and checked against the retained Nov 21 scope's queue,
  22938f1b (rankings-k1-manual-catchup-2026-11-30/retained-nov21-nst.json), at every build.
FACTS (read only): see check_pgnet_facts.py. Never touches vault.*, request headers or cron command text beyond
  booleans and route paths."""
import datetime, hashlib, re, sys
from pathlib import Path

URL = ("https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30"
       "&endDate=2026-11-30&maxRequests=30")
SCOPE_LIKE = '{"version":2,"runMode":"incremental","dates":["2026-11-30"],%'


def nst_queue(date, season="20262027", stype="2"):
    """The route's explicit-scope queue digest for one incremental date (update-nst-gamelog.ts l.1676, l.2819)."""
    import json
    common = (f"fromseason={season}&thruseason={season}&stype={stype}&pos=S&loc=B&toi=0&gpfilt=gpdate&fd={date}"
              f"&td={date}&lines=single&draftteam=ALL")
    items = []
    for key, sit in (("allStrengths", "all"), ("fiveOnFive", "5v5"), ("evenStrength", "ev"), ("powerPlay", "pp"),
                     ("penaltyKill", "pk")):
        for stdoi in ("std", "oi"):
            for rate in ("n", "y"):
                dt = key + ("Counts" if rate == "n" else "Rates") + ("Oi" if stdoi == "oi" else "")
                items.append([f"{season}/{date}/{dt}", "https://data.naturalstattrick.com/playerteams.php?"
                              f"sit={sit}&score=all&stdoi={stdoi}&rate={rate}&team=ALL&{common}&tgp=410"])
    return hashlib.sha256(json.dumps(items, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


assert nst_queue("2026-11-21") == "22938f1b0308a2fe5c03370a5d27bce22913b592f247ee0696f50cbec61ce89d", "route queue drifted"
EXACT_SCOPE = ('{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,'
               '"allowHistoricalDatedRequests":false,"queue":"' + nst_queue("2026-11-30") + '"}')
PAGE0_LIKE = '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,%'
PAGE0 = (f"exists (select 1 from public.read_nst_gamelog_explicit_audit('{EXACT_SCOPE}'))\n"
         f"     or exists (select 1 from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'\n"
         f"                and a.details #>> '{{nstProgress,scope}}' like '{PAGE0_LIKE}')")
TAG = "k1_ar3a"
# Readiness's own selection (migration 20261212090000, source_receipts), for s.date = 2026-11-30 (upper bound: now).
PICK = f"""a.job_name = 'update-nst-gamelog' and a.run_time >= timestamptz '2026-12-01 00:00Z'
      and (a.details->>'rankingsSourceDate' = '2026-11-30' or a.details #>> '{{nstProgress,scope}}' like '{SCOPE_LIKE}')"""


def pagezero():
    return f"""-- A-R3a page-zero read (K-75). Read only, one final SELECT, 30 s; its own TJ yes; once, before the SEND.
-- Proves the SEND would start at URL 0: the route resumes the newest audit of its exact explicit scope (its own lookup,
-- read_nst_gamelog_explicit_audit, no age limit), so PAGE_ZERO needs no audit of that scope at any time, and none of
-- any other Nov 30 incremental overwrite=false scope. Returns counts, times, states and continuations only. Decide
-- with check_page_zero.py. The exact scope is rebuilt in build_ar3a.py and checked against the retained Nov 21 queue.
set transaction isolation level repeatable read, read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local time zone 'UTC';
select current_setting('transaction_read_only') as ro, current_user::text as run_as, pg_catalog.now() as read_at,
  pg_catalog.md5('{EXACT_SCOPE}') as exact_scope_md5,
  (select pg_catalog.count(*) from public.read_nst_gamelog_explicit_audit('{EXACT_SCOPE}')) as exact_rows,
  (select pg_catalog.jsonb_build_object('runTime', x.run_time, 'state', x.details #>> '{{nstProgress,state}}',
      'continuation', x.details #> '{{nstProgress,continuation}}')
    from public.read_nst_gamelog_explicit_audit('{EXACT_SCOPE}') as x order by x.run_time desc limit 1) as exact_newest,
  (select pg_catalog.count(*) from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'
    and a.details #>> '{{nstProgress,scope}}' like '{PAGE0_LIKE}') as like_rows,
  (select coalesce(pg_catalog.jsonb_agg(y order by y->>'runTime' desc), '[]'::jsonb) from (
    select pg_catalog.jsonb_build_object('runTime', a.run_time, 'status', a.status,
        'scopeMd5', pg_catalog.md5(a.details #>> '{{nstProgress,scope}}'), 'state', a.details #>> '{{nstProgress,state}}',
        'continuation', a.details #> '{{nstProgress,continuation}}') as y
    from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'
      and a.details #>> '{{nstProgress,scope}}' like '{PAGE0_LIKE}'
    order by a.run_time desc limit 5) z) as like_newest;
"""


def send():
    return f"""-- A-R3a through pg_net (K-66): the Nov 30 NST backfill, signed with Vault's cron_secret. PROPOSED; its own TJ yes.
-- ONE connector call: execute_sql(project_id, query = this whole file). Retries 0. NEVER re-send: after an error, a
-- timeout or no answer, run the READBACK (--since the time you noted just before this call) and send K1 the result.
-- No BEGIN and no COMMIT: one implicit transaction, committed by the server at the end of the text; an error rolls it
-- all back. It queues one pg_net request (sent after commit) and returns request_id, sent_at and the URL only.
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local time zone 'UTC';
do ${TAG}$
declare
  v_now constant timestamptz := pg_catalog.now();
  v_minute integer := pg_catalog.date_part('hour', v_now at time zone 'UTC')::integer * 60
    + pg_catalog.date_part('minute', v_now at time zone 'UTC')::integer;
begin
  if current_user <> 'postgres' then raise exception '{TAG}_role: %; nothing queued', current_user; end if;
  if v_minute between 8 * 60 + 15 and 11 * 60 + 10 or v_minute between 11 * 60 + 50 and 12 * 60 + 35
     or v_minute between 13 * 60 + 40 and 13 * 60 + 52 then
    raise exception '{TAG}_window: % UTC is inside 08:15-11:10Z, 11:50-12:35Z or 13:40-13:52Z; nothing queued',
      v_now at time zone 'UTC';
  end if;
  if exists (select 1 from public.cron_job_audit as a where {PICK}
             and a.run_time >= timestamptz '2026-12-10 00:00Z') then
    raise exception '{TAG}_already_ran: a Nov 30 NST audit exists since Dec 10 (a continuation needs its own yes); nothing queued';
  end if;
  -- K-75 page zero, at any time (no floor): the route resumes the newest audit of its exact explicit scope, so this
  -- send starts at URL 0 only if no such audit exists; any other Nov 30 incremental overwrite=false scope also refuses.
  if {PAGE0} then
    raise exception '{TAG}_not_page_zero: an update-nst-gamelog audit of this Nov 30 scope exists; the route would resume it; nothing queued';
  end if;
  if exists (select 1 from public.cron_job_audit as a where a.job_name = 'update-nst-gamelog'
             and a.run_time > v_now - interval '15 minutes') then
    raise exception '{TAG}_nst_recent: an update-nst-gamelog audit landed in the last 15 minutes; nothing queued';
  end if;
  if pg_catalog.to_regprocedure('net.http_get(text,jsonb,jsonb,integer)') is null then
    raise exception '{TAG}_pg_net_missing; nothing queued';
  end if;
  if exists (select 1 from net.http_request_queue as q where q.url = '{URL}') then
    raise exception '{TAG}_queued: a pg_net request for this URL is still queued; nothing queued';
  end if;
  if (select pg_catalog.count(*) from vault.decrypted_secrets as s where s.name = 'cron_secret') <> 1
     or not exists (select 1 from vault.decrypted_secrets as s where s.name = 'cron_secret'
                    and s.decrypted_secret ~ '^[!-~]+$' and pg_catalog.length(s.decrypted_secret) between 16 and 512) then
    raise exception '{TAG}_secret: expected exactly one well-formed Vault secret named cron_secret; nothing queued';
  end if;
end ${TAG}$;
select net.http_get(
    url := '{URL}',
    headers := pg_catalog.jsonb_build_object('Accept', 'application/json', 'Authorization',
      'Bearer ' || (select s.decrypted_secret from vault.decrypted_secrets as s where s.name = 'cron_secret')),
    timeout_milliseconds := 300000) as request_id,
  pg_catalog.clock_timestamp() as sent_at,
  '{URL}'::text as url;
"""


def readback(request_id=None, since=None):
    t = since or None
    if request_id is not None:
        assert re.fullmatch(r"[1-9][0-9]{0,18}", str(request_id)), "request_id must be a positive integer"
    for v in [x for x in (since,) if x]:
        assert re.fullmatch(r"[0-9T:.+ Z-]{10,40}", v), "an ISO UTC timestamp"
        datetime.datetime.fromisoformat(v.replace("Z", "+00:00"))
    rid = f"{request_id}::bigint" if request_id is not None else "null::bigint"
    resp = (f"""(select pg_catalog.jsonb_build_object('status', r.status_code, 'timedOut', r.timed_out, 'error', r.error_msg,
      'length', pg_catalog.length(r.content), 'created', r.created,
      'resumeQuery', pg_catalog.substring(r.content, '"query"\\s*:\\s*"([^"]{{1,255}})"'))
    from net._http_response as r where r.id = {request_id})""" if request_id is not None else "null::jsonb")
    label = f"request {request_id}" if request_id is not None else f"no SEND answer; noted time {since}"
    return f"""-- A-R3a pg_net READBACK (K-66), {label}. Read only, one final SELECT. Never reads request headers or Vault.
-- Decide with check_ar3a.py. Read 5, 10 and 15 minutes after the send; never re-send.
set transaction isolation level repeatable read, read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local time zone 'UTC';
select current_setting('transaction_read_only') as ro,
  {rid} as request_id,
  {resp} as response,
  (select pg_catalog.count(*) from net.http_request_queue as q where q.url = '{URL}') as queued,
  (select pg_catalog.jsonb_build_object('runTime', a.run_time, 'status', a.status,
      'rankingsSourceDate', a.details->>'rankingsSourceDate',
      'scope', a.details #>> '{{nstProgress,scope}}', 'state', a.details #>> '{{nstProgress,state}}',
      'unresolvedCount', a.details #>> '{{nstProgress,sourceOutcomes,unresolvedCount}}',
      'sourceDownIsNull', (a.details #> '{{nstProgress,sourceDown}}') = 'null'::jsonb,
      'stoppedEarly', a.details #>> '{{nstProgress,stoppedEarly}}',
      'auditPersistence', a.details->>'auditPersistence', 'writePersistence', a.details->>'writePersistence',
      'continuationBlocked', a.details #>> '{{nstProgress,continuation,blocked}}',
      'nextIndex', a.details #>> '{{nstProgress,continuation,nextIndex}}',
      'totalUrls', a.details #>> '{{nstProgress,continuation,totalUrls}}',
      'plannedRequestCount', a.details #>> '{{nstProgress,plannedRequestCount}}')
    from public.cron_job_audit as a
    where {PICK}
    order by a.run_time desc limit 1) as audit,
  pg_catalog.clock_timestamp() as read_at;
"""


ROUTES = r"'/api/v1/[a-z0-9/_-]+'"


def facts():
    sender = ("{src} ~* 'net\\.http_(get|post)' and {src} like '%decrypted_secrets%' and {src} like '%''cron_secret''%'")
    jsend, psend = sender.format(src="j.command"), sender.format(src="p.prosrc")
    body_status = "pg_catalog.substring(r.content, '^\\s*\\{\\s*\"status\"\\s*:\\s*\"([a-z_]{1,40})\"')"
    def tied(table, stage):
        # Dynamic, so the read still parses where the table does not exist (a relation in a CASE branch would not).
        inner = (f"select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('route', {stage}, 'at', q.fired_at, "
                 f"'status', r.status_code, 'bodyStatus', {body_status}, 'timedOut', r.timed_out, 'kept', r.id is not null) "
                 f"order by q.fired_at desc), '[]'::jsonb)::text as j from (select * from {table} as x "
                 f"where x.request_id is not null order by x.fired_at desc limit 20) as q "
                 f"left join net._http_response as r on r.id = q.request_id")
        lit = "'" + inner.replace("'", "''") + "'"
        return (f"(case when pg_catalog.to_regclass('{table}') is null then null else "
                f"(pg_catalog.xpath('/row/j/text()', pg_catalog.query_to_xml({lit}, false, true, '')))[1]::text::jsonb end)")
    live = tied("forge_pregame_capture.live_requests", "'forge-live-' || q.stage")
    served = tied("forge_served_capture.dispatches", "'forge-served-capture'")
    return f"""-- pg_net facts read (K-66). Read only, one final SELECT, 30 s. Settles, as far as the database can show, (1) pg_net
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
        from net._http_response as x where x.created > pg_catalog.now() - interval '6 hours' group by 1) y), '{{}}'::jsonb))
    from net._http_response as r where r.created > pg_catalog.now() - interval '6 hours') as responses_6h,
  (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('jobid', j.jobid, 'jobname', j.jobname,
      'active', j.active, 'schedule', j.schedule, 'vaultCronSecret', {jsend},
      'routes', (select coalesce(pg_catalog.jsonb_agg(distinct m[1]), '[]'::jsonb)
                 from pg_catalog.regexp_matches(j.command, '(' || {ROUTES} || ')', 'g') as m),
      'runs48h', (select pg_catalog.jsonb_build_object('n', pg_catalog.count(*),
          'succeeded', pg_catalog.count(*) filter (where d.status = 'succeeded'), 'last', pg_catalog.max(d.end_time))
        from cron.job_run_details as d where d.jobid = j.jobid and d.start_time > pg_catalog.now() - interval '48 hours'))
      order by j.jobid), '[]'::jsonb)
    from cron.job as j where j.command ~* 'net\\.http_(get|post)') as pgnet_cron_jobs,
  (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('function', n.nspname || '.' || p.proname,
      'routes', (select coalesce(pg_catalog.jsonb_agg(distinct m[1]), '[]'::jsonb)
                 from pg_catalog.regexp_matches(p.prosrc, '(' || {ROUTES} || ')', 'g') as m))
      order by n.nspname, p.proname), '[]'::jsonb)
    from pg_catalog.pg_proc as p join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where {psend}) as vault_cron_secret_senders,
  {live} as forge_live_requests,
  {served} as forge_served_dispatches,
  (select coalesce(pg_catalog.jsonb_object_agg(x.job_name, x.v), '{{}}'::jsonb) from (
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
         select pg_catalog.rtrim(m[1], '/') from cron.job as j, pg_catalog.regexp_matches(j.command, '(' || {ROUTES} || ')', 'g') as m
           where {jsend}
         union
         select pg_catalog.rtrim(m[1], '/') from pg_catalog.pg_proc as p, pg_catalog.regexp_matches(p.prosrc, '(' || {ROUTES} || ')', 'g') as m
           where {psend}))
     group by a.job_name) x) as pgnet_route_audits_48h;
"""


if __name__ == "__main__":
    kind = sys.argv[1]
    if kind == "send":
        out, name, t = Path(sys.argv[2]), "A-R3a-PGNET-SEND.sql", send()
    elif kind == "pagezero":
        out, name, t = Path(sys.argv[2]), "A-R3a-PAGE-ZERO-READ.sql", pagezero()
    elif kind == "facts":
        out, name, t = Path(sys.argv[2]), "PGNET-FACTS-READ.sql", facts()
    elif kind == "readback":
        args = dict(zip(sys.argv[2:-1:2], sys.argv[3:-1:2])); out = Path(sys.argv[-1])
        if "--since" in args:
            name, t = "A-R3a-PGNET-READBACK-SINCE.sql", readback(since=args["--since"])
        else:
            datetime.datetime.fromisoformat(args["--sent-at"].replace("Z", "+00:00"))
            name, t = f"A-R3a-PGNET-READBACK-{args['--request-id']}.sql", readback(request_id=args["--request-id"])
    else:
        raise SystemExit("send | readback | facts")
    assert t.isascii()
    out.mkdir(parents=True, exist_ok=True); (out / name).write_text(t)
    print(name, hashlib.sha256(t.encode()).hexdigest())
