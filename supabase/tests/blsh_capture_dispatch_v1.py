#!/usr/bin/env python3
"""Disposable local PostgreSQL rehearsal for BLSH dispatch attribution (never applied to a hosted database):
  - supabase/migrations/20261205000000_blsh_capture_dispatch_v1.sql (receipts, claim binding, signer decisions);
  - tasks/artifacts/blsh-cron-v6-2026-11-15/schedule/DISPATCH-INVOKER.sql (the invoker that writes receipts).
Homebrew PostgreSQL has no pg_cron or pg_net, so cron.job, cron.job_run_details, net.http_post, the request
queue and net._http_response are stubs; each "scheduler run" is a real separate backend whose PID is written
to its history row before it runs the unchanged scheduled command. The application is simulated in SQL with
the route's own RPCs (service_role) and its audit row shape (withCronJobAudit: details.response is the JSON
body, which now echoes dispatchId). After every slot, pg_net responses, the request queue and scheduler
history are deleted ("expiry"), and each chain is read back from durable rows alone. The scheduled minute is
the command's own transaction start (now()), so slots are identified by their scheduler run IDs and minutes as
recorded, not by fixture clock values; the source dates (the capture's D) are fixture dates.
Run: LC_ALL=C python3 -I supabase/tests/blsh_capture_dispatch_v1.py [--receipt PATH]
(needs Homebrew postgresql@15 and psycopg2). Prints one line per check and RESULT OK/FAILED.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import psycopg2
import psycopg2.extras

ROOT = Path(__file__).resolve().parents[2]
BASE = (ROOT / "supabase/migrations/20260716112908_production_schema_baseline.sql").read_text()
CAPTURE = (ROOT / "supabase/migrations/20261116000000_blsh_native_capture_v6.sql").read_text()
DISPATCH = (ROOT / "supabase/migrations/20261205000000_blsh_capture_dispatch_v1.sql").read_text()
SCHEDULE = (ROOT / "tasks/artifacts/blsh-cron-v6-2026-11-15/schedule/SCHEDULE.sql").read_text()
INVOKER = (ROOT / "tasks/artifacts/blsh-cron-v6-2026-11-15/schedule/DISPATCH-INVOKER.sql").read_text()
ROLLBACK = (ROOT / "supabase/tests/blsh_capture_dispatch_v1_rollback.sql").read_text()
PG = Path(os.environ.get("BLSH_PG_BIN", "/opt/homebrew/opt/postgresql@15/bin"))
PORT = 55581
PATH = "/api/v1/db/blsh-native-capture"
PRIMARY, BACKUP = "blsh-native-capture", "blsh-native-capture-backup"
JOBS = {PRIMARY: 404, BACKUP: 405}
RESULTS = []

STUBS = """
create role anon; create role authenticated; create role service_role;
alter default privileges for role postgres in schema public grant select,insert,references,delete,trigger,truncate,update on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
create schema storage; create schema cron; create schema net; create schema vault; create schema fhfh_internal;
create table storage.buckets (id text primary key, name text not null, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (bucket_id text not null, name text not null, metadata jsonb, primary key (bucket_id, name));
create table cron.job (jobid bigint primary key, jobname text unique, schedule text, command text, username text default 'postgres', active boolean default true);
create table cron.job_run_details (jobid bigint, runid bigint primary key, job_pid integer, database text, username text, command text,
  status text, return_message text, start_time timestamptz, end_time timestamptz);
create table net.http_request_queue (id bigserial primary key, method text, url text, headers jsonb, body jsonb, timeout_milliseconds integer);
create table net._http_response (id bigint, status_code integer, content_type text, headers jsonb, content text, timed_out boolean, error_msg text,
  created timestamptz not null default now());
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb,
  timeout_milliseconds integer default 5000) returns bigint language sql as
$$ insert into net.http_request_queue (method, url, headers, body, timeout_milliseconds) values ('POST', url, headers, body, timeout_milliseconds) returning id $$;
create table vault.decrypted_secrets (name text, decrypted_secret text);
create function fhfh_internal.require_cron_request_headers() returns jsonb language sql as $$ select '{"Authorization": "Bearer fixture-cron"}'::jsonb $$;
"""


def report(name, ok, detail=None):
    RESULTS.append((name, bool(ok)))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok or detail is None else f"  [{detail}]"))
    return bool(ok)


def raises(cur, sql, args=None, needle=""):
    """Autocommit connection: a failing statement rolls back on its own."""
    try:
        cur.execute(sql, args)
    except psycopg2.Error as error:
        return needle in str(error)
    return False


def sqlstate(cur, sql, args=None):
    try:
        cur.execute(sql, args)
    except psycopg2.Error as error:
        return error.pgcode
    return None


def sha(data):
    return hashlib.sha256(data).hexdigest()


def main(receipt_path):
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    lane_tmp = os.environ.get("BLSH_PG_TMP")
    with tempfile.TemporaryDirectory(prefix="blsh-dispatch-pg-", dir=lane_tmp) as tmp:
        data, log = Path(tmp) / "data", Path(tmp) / "pg.log"
        subprocess.run([str(PG / "initdb"), "-D", str(data), "-A", "trust", "-U", "postgres", "--no-locale", "-E", "UTF8"],
                       check=True, env=env, capture_output=True)
        subprocess.run([str(PG / "pg_ctl"), "-D", str(data), "-l", str(log), "-w", "-o", f"-k {tmp} -p {PORT} -c listen_addresses=''", "start"],
                       check=True, env=env, capture_output=True)
        try:
            return rehearse(lambda: psycopg2.connect(host=tmp, port=PORT, user="postgres", dbname="postgres"), receipt_path)
        finally:
            subprocess.run([str(PG / "pg_ctl"), "-D", str(data), "-w", "-m", "fast", "stop"], check=False, env=env, capture_output=True)


def rehearse(connect, receipt_path):
    owner = connect(); owner.autocommit = True
    cur = owner.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    cur.execute(STUBS)
    cur.execute(re.search(r"CREATE TABLE public\.cron_job_audit \(\n.*?\n\);\n", BASE, re.S).group(0))
    cur.execute(CAPTURE)
    for name, job in JOBS.items():
        cur.execute("insert into cron.job (jobid, jobname, schedule, command) values (%s, %s, %s, %s)",
                    (job, name, "5 12 * * *" if job == 404 else "20 12 * * *", f"select fhfh_internal.invoke_blsh_endpoint('{PATH}')"))
    cur.execute(SCHEDULE[SCHEDULE.index("create or replace function fhfh_internal.invoke_blsh_endpoint"):SCHEDULE.index("select cron.schedule")])
    cur.execute(DISPATCH)
    cur.execute(INVOKER)
    cur.execute("insert into vault.decrypted_secrets values ('site_url', 'https://fixture.invalid/')")
    run_ids = iter(range(900001, 999999))

    def set_enabled(on):
        cur.execute("update public.blsh_capture_control set enabled = %s, updated_at = now()", (on,))

    def fire(job_name, pid_rows=1, history=True, delay=None, isolation=None):
        """One scheduler run: a separate backend executes the unchanged scheduled command. With delay, the
        launcher's history row (no start_time yet) commits that many seconds after the command starts."""
        backend = connect(); backend.autocommit = True
        bcur = backend.cursor()
        bcur.execute("select pg_backend_pid()")
        pid = bcur.fetchone()[0]
        runid = next(run_ids)

        def record():
            writer = connect(); writer.autocommit = True
            wcur = writer.cursor()
            for extra in range(pid_rows):
                wcur.execute("""insert into cron.job_run_details (jobid, runid, job_pid, database, username, command, status, start_time)
                                values (%s, %s, %s, 'postgres', 'postgres', %s, 'running', case when %s then null else now() end)""",
                             (JOBS[job_name], runid + extra * 50000, pid, f"select fhfh_internal.invoke_blsh_endpoint('{PATH}')", delay is not None))
            writer.close()
        late = None
        if history and delay is None:
            record()
        elif history:
            late = threading.Thread(target=lambda: (time.sleep(delay), record())); late.start()
        if isolation:
            bcur.execute(f"set session characteristics as transaction isolation level {isolation}")
        started = time.monotonic()
        bcur.execute(f"select date_trunc('minute', now())::text, fhfh_internal.invoke_blsh_endpoint('{PATH}')")
        minute, request = bcur.fetchone()
        elapsed = time.monotonic() - started
        backend.close()
        if late: late.join()
        cur.execute("update cron.job_run_details set status = 'succeeded', return_message = '1 row', end_time = now() where job_pid = %s and end_time is null", (pid,))
        return {"job": job_name, "runid": runid, "minute": minute, "request": request, "pid": pid, "elapsedMs": round(elapsed * 1000)}

    def application(request, source_date):
        """The route, reduced to its database effects: kill switch, claim (with the header's dispatch UUID),
        objects, close, then the pg_net response and the route audit row (both carrying dispatchId)."""
        cur.execute("select headers ->> 'x-blsh-dispatch-id' as dispatch from net.http_request_queue where id = %s", (request,))
        dispatch = cur.fetchone()["dispatch"]
        cur.execute("set role service_role")
        cur.execute("select public.blsh_capture_enabled_v1() as on")
        enabled = cur.fetchone()["on"]
        if not enabled:
            body = {"success": True, "skipped": "disabled", "sourceDate": source_date, "dispatchId": dispatch}
        else:
            cur.execute("select public.blsh_capture_claim_v1('native-v6', %s, %s) as c",
                        (source_date, json.dumps({"deploymentId": "dpl_Fixture", "invocationOrdinal": 1, "dispatchId": dispatch})))
            claim = cur.fetchone()["c"]
            if not claim["claimed"]:
                body = {"success": True, "skipped": "already_claimed", "sourceDate": source_date, "dispatchId": dispatch}
            else:
                run = claim["run_id"]
                files = [("STARTED.json", json.dumps({"runId": run, "sourceDate": source_date}).encode())]
                manifest = json.dumps({"runId": run, "files": [[f, sha(b)] for f, b in files]}).encode()
                files.append(("MANIFEST.json", manifest))
                cur.execute("reset role")
                for name, data in files:
                    cur.execute("insert into storage.objects values ('blsh-native-packets', %s, %s)",
                                (f"native-v6/{source_date}/{run}/{name}", json.dumps({"size": len(data)})))
                cur.execute("set role service_role")
                for ordinal, (name, data) in enumerate(files, 1):
                    cur.execute("select public.blsh_capture_object_v1(%s, %s, %s, %s, %s)",
                                (run, ordinal, f"native-v6/{source_date}/{run}/{name}", sha(data), len(data)))
                cur.execute("select public.blsh_capture_close_v1(%s, 'packet_complete_pending_review', null, %s)", (run, sha(manifest)))
                body = {"success": True, "state": "packet_complete_pending_review", "sourceDate": source_date, "runId": run, "dispatchId": dispatch}
        cur.execute("reset role")
        cur.execute("insert into net._http_response (id, status_code, content, timed_out) values (%s, 200, %s, false)", (request, json.dumps(body)))
        cur.execute("insert into public.cron_job_audit (job_name, status, details) values (%s, 'success', %s)",
                    (PRIMARY, json.dumps({"method": "POST", "statusCode": 200, "response": json.dumps(body)})))
        return body

    def signer(kind, source_date, run, manifest, decision, reason=None):
        cur.execute("select public.blsh_signer_decision_v1(%s, %s, %s, %s, %s, %s, %s, null) as id",
                    (kind, source_date, run, manifest, decision, reason, sha(f"{kind}{source_date}{run}".encode()) if decision == "issued" else None))
        return cur.fetchone()["id"]

    def expire():
        cur.execute("delete from net._http_response; delete from net.http_request_queue; delete from cron.job_run_details")

    JOIN = """
      select d.job_name, d.scheduled_minute::text as minute, d.scheduler_run_id, d.request_id, d.dispatch_id::text, d.disposition,
             r.run_id::text as native_run_id, r.source_date::text, r.state, r.manifest_sha256,
             (select count(*) from public.blsh_capture_objects o where o.run_id = r.run_id) as objects,
             (select o.sha256 from public.blsh_capture_objects o where o.run_id = r.run_id order by o.ordinal desc limit 1) as last_object_sha256,
             a.app as app_response,
             (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('kind', s.kind, 'decision', s.decision, 'reason', s.reason,
                'manifest', s.native_manifest_sha256) order by s.kind) from public.blsh_signer_decisions s where s.native_run_id = r.run_id) as signer
      from public.blsh_capture_dispatches d left join public.blsh_capture_runs r on r.run_id = d.native_run_id
      left join lateral (select case when x.details ->> 'responseTruncated' is distinct from 'true' and x.details ->> 'response' like '{%%}'
          then (x.details ->> 'response')::jsonb end as app
        from public.cron_job_audit x where x.job_name = 'blsh-native-capture'
          and x.run_time >= d.scheduled_minute and x.run_time < d.scheduled_minute + interval '10 minutes') a
        on a.app ->> 'dispatchId' = d.dispatch_id::text
      where d.job_name = %s and d.scheduler_run_id = any(%s) order by d.scheduler_run_id"""

    def chain(job_name, *runids):
        cur.execute("select count(*) as n from net._http_response")
        assert cur.fetchone()["n"] == 0
        cur.execute(JOIN, (job_name, list(runids)))
        return [dict(r) for r in cur.fetchall()]

    receipts = {"fixtureOnly": True, "postgres": None, "cases": {}}
    cur.execute("select version() as v")
    receipts["postgres"] = cur.fetchone()["v"].split(" on ")[0]

    # --- Case 1 and 2: two independent slots on different dates (primary captures; signer grant / refusal) ---
    set_enabled(True)
    a = fire(PRIMARY)
    a_body = application(a["request"], "2026-12-01")
    b_backup = fire(BACKUP)
    b_body = application(b_backup["request"], "2026-12-01")
    cur.execute("select manifest_sha256 from public.blsh_capture_runs where run_id = %s", (a_body["runId"],))
    a_manifest = cur.fetchone()["manifest_sha256"]
    signer("request-context", "2026-12-01", a_body["runId"], a_manifest, "issued")
    c = fire(PRIMARY)
    c_body = application(c["request"], "2026-12-02")
    cur.execute("select manifest_sha256 from public.blsh_capture_runs where run_id = %s", (c_body["runId"],))
    c_manifest = cur.fetchone()["manifest_sha256"]
    signer("request-context", "2026-12-02", c_body["runId"], c_manifest, "refused", "context_incomplete")

    # --- Case 1b: the launcher's history row (no start_time yet) commits 150 ms after the command starts ---
    late = fire(PRIMARY, delay=0.15)
    late_body = application(late["request"], "2026-12-05")
    # A failed run (no manifest): the signer's refusal can still name it.
    cur.execute("set role service_role")
    cur.execute("select public.blsh_capture_claim_v1('native-v6', '2026-12-06', %s) as c", (json.dumps({"dispatchId": None}),))
    failed_run = cur.fetchone()["c"]["run_id"]
    cur.execute("select public.blsh_capture_close_v1(%s, 'failed', 'capture_setup_failed', null)", (failed_run,))
    cur.execute("reset role")
    signer("request-context", "2026-12-06", failed_run, None, "refused", "native_receipt_unverified")

    # --- Case 3: duplicate slot (job 404 runs twice in the same minute; both dispatch before either claims) ---
    d1 = fire(PRIMARY)
    d2 = fire(PRIMARY)
    d1_body = application(d1["request"], "2026-12-03")
    d2_body = application(d2["request"], "2026-12-03")

    # --- Control: kill switch off (the state that produced Dec 2/4's "Scheduler succeeded") ---
    set_enabled(False)
    off = fire(PRIMARY)
    off_body = application(off["request"], "2026-12-04")
    set_enabled(True)

    # --- Controls before enqueue ---
    cur.execute("select count(*) as n from net.http_request_queue"); queued_before = cur.fetchone()["n"]
    none = fire(PRIMARY, history=False)
    ambiguous = fire(BACKUP, pid_rows=2)
    isolated = fire(BACKUP, isolation="repeatable read")
    cur.execute("select count(*) as n from net.http_request_queue"); queued_after = cur.fetchone()["n"]
    cur.execute("""select d.disposition, d.scheduler_candidates, d.request_id, d.job_name, d.scheduled_minute::text as minute,
                   a.status as audit_status, (a.details ->> 'response')::jsonb ->> 'dispatchId' = d.dispatch_id::text as audit_names_dispatch
                   from public.blsh_capture_dispatches d left join public.cron_job_audit a on a.status = 'failure'
                     and (a.details ->> 'response')::jsonb ->> 'dispatchId' = d.dispatch_id::text
                   where d.disposition <> 'enqueued' order by d.disposition, d.scheduler_candidates""")
    refused = [dict(r) for r in cur.fetchall()]
    # A truncated audit preview (withCronJobAudit caps responses at 4000 chars) must not break the readback.
    cur.execute("""insert into public.cron_job_audit (job_name, status, details) values ('blsh-native-capture', 'success',
                   jsonb_build_object('response', '{"success":true,"skipped":"disab…', 'responseTruncated', true))""")

    # Rollback after net.http_post leaves neither a queued request nor a receipt.
    backend = connect(); bcur = backend.cursor()
    bcur.execute("select pg_backend_pid()"); rb_pid = bcur.fetchone()[0]
    cur.execute("insert into cron.job_run_details (jobid, runid, job_pid, status, start_time) values (404, 990001, %s, 'running', '2026-12-07 12:05Z')", (rb_pid,))
    bcur.execute(f"select fhfh_internal.invoke_blsh_endpoint('{PATH}')"); rb_request = bcur.fetchone()[0]
    backend.rollback(); backend.close()
    cur.execute("select (select count(*) from net.http_request_queue where id = %s) as q, (select count(*) from public.blsh_capture_dispatches where request_id = %s or scheduler_run_id = 990001) as d",
                (rb_request, rb_request))
    rolled = dict(cur.fetchone())
    cur.execute("delete from cron.job_run_details where runid = 990001")

    expire()

    # ---------------- read back from durable rows alone ----------------
    slot_a, slot_a_backup = chain(PRIMARY, a["runid"]), chain(BACKUP, b_backup["runid"])
    slot_c = chain(PRIMARY, c["runid"])
    dup = chain(PRIMARY, d1["runid"], d2["runid"])
    off_chain = chain(PRIMARY, off["runid"])
    late_chain = chain(PRIMARY, late["runid"])

    def full(row, source_date, request, signer_decision):
        return (row["disposition"] == "enqueued" and row["request_id"] == request and row["native_run_id"] is not None
                and row["source_date"] == source_date and row["state"] == "packet_complete_pending_review" and row["objects"] == 2
                and row["last_object_sha256"] == row["manifest_sha256"] and row["app_response"]["runId"] == row["native_run_id"]
                and row["signer"] == [{"kind": "request-context", "decision": signer_decision[0], "reason": signer_decision[1], "manifest": row["manifest_sha256"]}])

    report("case 1 (slot A, 404 primary, D=2026-12-01): job/run/minute -> request -> dispatch -> native run -> manifest -> signer grant",
           len(slot_a) == 1 and slot_a[0]["scheduler_run_id"] == a["runid"] and slot_a[0]["minute"] == a["minute"]
           and full(slot_a[0], "2026-12-01", a["request"], ("issued", None)), slot_a)
    report("case 1b (history row committed 150 ms after the command starts, no start_time): bounded wait finds it; minute from now()",
           late["request"] is not None and 150 <= late["elapsedMs"] < 500 and len(late_chain) == 1 and late_chain[0]["minute"] == late["minute"]
           and late_chain[0]["native_run_id"] is not None and late_body["dispatchId"] == late_chain[0]["dispatch_id"], (late, late_chain))
    report("case 2 (slot B, 404 primary, D=2026-12-02): independent chain ending in an explicit signer refusal naming the run",
           len(slot_c) == 1 and slot_c[0]["scheduler_run_id"] == c["runid"] and full(slot_c[0], "2026-12-02", c["request"], ("refused", "context_incomplete"))
           and slot_c[0]["native_run_id"] != slot_a[0]["native_run_id"] and slot_c[0]["dispatch_id"] != slot_a[0]["dispatch_id"], slot_c)
    dup_captures = [r for r in dup if r["native_run_id"]]
    dup_skips = [r for r in dup if r["app_response"] and r["app_response"].get("skipped") == "already_claimed"]
    report("case 3 (duplicate 404 slot, D=2026-12-03): two receipts, exactly one bound capture and one explicit already_claimed",
           len(dup) == 2 and len(dup_captures) == 1 and len(dup_skips) == 1 and dup_skips[0]["native_run_id"] is None
           and {r["scheduler_run_id"] for r in dup} == {d1["runid"], d2["runid"]} and dup_captures[0]["source_date"] == "2026-12-03", dup)
    cur.execute("""select count(*) filter (where d.job_name = %s) as backup_bound, count(*) as bound_runs_for_date
                   from public.blsh_capture_runs r join public.blsh_capture_dispatches d on d.native_run_id = r.run_id where r.source_date = '2026-12-01'""", (BACKUP,))
    d1_runs = dict(cur.fetchone())
    report("case 4 (backup 405 after the primary's artifact, D=2026-12-01): own receipt, already_claimed, zero new backup captures",
           len(slot_a_backup) == 1 and slot_a_backup[0]["native_run_id"] is None and slot_a_backup[0]["app_response"]["skipped"] == "already_claimed"
           and slot_a_backup[0]["app_response"]["sourceDate"] == "2026-12-01" and slot_a_backup[0]["request_id"] == b_backup["request"]
           and d1_runs == {"backup_bound": 0, "bound_runs_for_date": 1}, (slot_a_backup, d1_runs))
    # The backup cannot borrow the primary's dispatch (bound already) for a new claim.
    set_enabled(True)
    cur.execute("set role service_role")
    report("case 4b: a claim carrying the primary's (already bound) dispatch UUID is refused and leaves no run",
           raises(cur, "select public.blsh_capture_claim_v1('native-v6', '2026-12-09', %s)", (json.dumps({"dispatchId": slot_a[0]["dispatch_id"]}),), "blsh_capture_dispatch_unbound"))
    report("control: a claim naming an unknown or malformed dispatch is refused with SQLSTATE PT428 (PostgREST HTTP 428)",
           raises(cur, "select public.blsh_capture_claim_v1('native-v6', '2026-12-09', %s)", (json.dumps({"dispatchId": "00000000-0000-4000-8000-000000000000"}),), "blsh_capture_dispatch_unbound")
           and raises(cur, "select public.blsh_capture_claim_v1('native-v6', '2026-12-09', %s)", (json.dumps({"dispatchId": "NOT-A-UUID"}),), "blsh_capture_dispatch_invalid")
           and sqlstate(cur, "select public.blsh_capture_claim_v1('native-v6', '2026-12-09', %s)", (json.dumps({"dispatchId": "00000000-0000-4000-8000-000000000000"}),)) == "PT428")
    cur.execute("reset role")
    cur.execute("""insert into public.blsh_capture_dispatches (dispatch_id, disposition, job_id, job_name, scheduler_run_id, scheduled_minute, scheduler_candidates,
                   backend_pid, dispatched_at, request_id) values ('11111111-1111-4111-8111-111111111111', 'enqueued', 404, %s, 970001, '2026-12-08 12:05Z', 1, 1,
                   clock_timestamp() - interval '6 minutes', 970001)""", (PRIMARY,))
    cur.execute("set role service_role")
    report("control: a dispatch older than 5 minutes cannot bind a claim",
           raises(cur, "select public.blsh_capture_claim_v1('native-v6', '2026-12-09', %s)", (json.dumps({"dispatchId": "11111111-1111-4111-8111-111111111111"}),), "blsh_capture_dispatch_unbound"))
    cur.execute("reset role")
    report("control: kill switch off -> receipt + audit row with skipped:disabled and the same dispatch UUID, no run",
           len(off_chain) == 1 and off_chain[0]["native_run_id"] is None and off_chain[0]["app_response"] == off_body
           and off_body["dispatchId"] == off_chain[0]["dispatch_id"], off_chain)
    report("control: no scheduler run within 500 ms, two candidates, or REPEATABLE READ -> refusal receipt + failure audit row naming it, nothing enqueued",
           none["request"] is None and ambiguous["request"] is None and isolated["request"] is None and queued_after == queued_before
           and 480 <= none["elapsedMs"] < 1500 and ambiguous["elapsedMs"] < 450 and isolated["elapsedMs"] < 450
           and [(r["disposition"], r["scheduler_candidates"], r["request_id"], r["job_name"], r["audit_status"], r["audit_names_dispatch"]) for r in refused]
               == [("refused_scheduler_isolation", 0, None, None, "failure", True),
                   ("refused_scheduler_run_unidentified", 0, None, None, "failure", True),
                   ("refused_scheduler_run_unidentified", 2, None, None, "failure", True)]
           and {r["minute"] for r in refused} <= {none["minute"], ambiguous["minute"], isolated["minute"]}, (refused, none, ambiguous, isolated))
    report("control: a transaction rolled back after net.http_post leaves neither the request nor a receipt", rolled == {"q": 0, "d": 0}, rolled)
    cur.execute("select count(*) as n from public.blsh_capture_dispatches where disposition = 'enqueued' and request_id is not null")
    report("control: every enqueued receipt names a distinct pg_net request (unique request_id)", cur.fetchone()["n"] == 8)
    report("control: the invoker still refuses another path before any receipt",
           raises(cur, "select fhfh_internal.invoke_blsh_endpoint('/api/v1/db/other')", needle="BLSH_CRON_PATH_INVALID"))

    # Immutability and ACL.
    rid = slot_a[0]["dispatch_id"]
    report("guard: receipts cannot be deleted, re-pointed or re-bound",
           raises(cur, "delete from public.blsh_capture_dispatches where dispatch_id = %s", (rid,), "append-only")
           and raises(cur, "update public.blsh_capture_dispatches set request_id = request_id + 1000 where dispatch_id = %s", (rid,), "immutable")
           and raises(cur, "update public.blsh_capture_dispatches set native_run_id = %s where dispatch_id = %s", (slot_c[0]["native_run_id"], rid), "immutable")
           and raises(cur, "update public.blsh_signer_decisions set reason = 'x_changed' where true", needle="append-only"))
    cur.execute("set role service_role")
    readable = raises(cur, "select count(*) from public.blsh_capture_dispatches") is False
    report("acl: service_role reads receipts and decisions but cannot write them or call the signer recorder",
           readable and raises(cur, "insert into public.blsh_capture_dispatches (dispatch_id, disposition, scheduler_candidates, backend_pid) values (gen_random_uuid(), 'refused_scheduler_run_unidentified', 0, 1)", needle="permission denied")
           and raises(cur, "update public.blsh_capture_dispatches set bound_at = now()", needle="permission denied")
           and raises(cur, "select public.blsh_signer_decision_v1('official', '2026-12-01', null, null, 'refused', 'x_forged', null, null)", needle="permission denied")
           and raises(cur, "select fhfh_internal.invoke_blsh_endpoint('/api/v1/db/blsh-native-capture')", needle="permission denied"))
    cur.execute("reset role")
    cur.execute("set role anon")
    report("acl: anon cannot read receipts", raises(cur, "select * from public.blsh_capture_dispatches", needle="permission denied"))
    cur.execute("reset role")
    cur.execute("select native_run_id::text, native_manifest_sha256, decision, reason from public.blsh_signer_decisions where source_date = '2026-12-06'")
    report("signer: a refusal can name a failed run that has no manifest", [dict(r) for r in cur.fetchall()]
           == [{"native_run_id": failed_run, "native_manifest_sha256": None, "decision": "refused", "reason": "native_receipt_unverified"}])
    report("signer: a grant must name the date's complete run with its exact manifest; one grant per kind and date",
           raises(cur, "select public.blsh_signer_decision_v1('official', '2026-12-01', %s, %s, 'issued', null, %s, null)", (slot_a[0]["native_run_id"], "0" * 64, "1" * 64), "run_mismatch")
           and raises(cur, "select public.blsh_signer_decision_v1('official', '2026-12-02', %s, %s, 'issued', null, %s, null)", (slot_a[0]["native_run_id"], slot_a[0]["manifest_sha256"], "1" * 64), "run_mismatch")
           and raises(cur, "select public.blsh_signer_decision_v1('request-context', '2026-12-01', %s, %s, 'issued', null, %s, null)", (slot_a[0]["native_run_id"], slot_a[0]["manifest_sha256"], "2" * 64), "blsh_signer_decisions_one_grant")
           and raises(cur, "select public.blsh_signer_decision_v1('official', '2026-12-06', %s, null, 'issued', null, %s, null)", (failed_run, "3" * 64), "run_mismatch"))
    cur.execute("select count(*) as n from public.blsh_capture_runs where run_id not in (select native_run_id from public.blsh_capture_dispatches where native_run_id is not null)")
    report("every route-made native run is bound to one dispatch receipt (only the direct dispatch-less fixture claim is unbound)", cur.fetchone()["n"] == 1)

    # Rollback refuses while the dispatch invoker is installed, then drops cleanly once the original is restored.
    report("rollback: refused while the dispatch invoker is still installed", raises(cur, ROLLBACK, needle="blsh_dispatch_rollback_needs_original_invoker"))
    cur.execute("rollback")  # the failed script left its explicit transaction block aborted
    cur.execute(SCHEDULE[SCHEDULE.index("create or replace function fhfh_internal.invoke_blsh_endpoint"):SCHEDULE.index("select cron.schedule")])
    cur.execute(ROLLBACK)
    cur.execute("select to_regclass('public.blsh_capture_dispatches') is null and to_regclass('public.blsh_signer_decisions') is null as gone")
    gone = cur.fetchone()["gone"]
    cur.execute("select encode(sha256(convert_to(pg_get_functiondef('fhfh_internal.invoke_blsh_endpoint(text)'::regprocedure), 'UTF8')), 'hex') as h")
    report("rollback: original invoker restored (def sha256 f13018e0..., the hosted Q1 value), both tables and the claim trigger dropped",
           gone and cur.fetchone()["h"] == "f13018e06f4772a63f3ae707d7ebec93a90c4ac80d4b76cede0f2001ed9c0a4a")

    receipts["cases"] = {
        "case1_slotA_primary": slot_a, "case1b_late_history_row": {"fire": late, "chain": late_chain}, "case2_slotB_primary": slot_c, "case3_duplicate_slot": dup,
        "case4_backup_after_primary": {"chain": slot_a_backup, "runsForSourceDate": d1_runs},
        "control_switch_off": off_chain, "control_refused_before_enqueue": refused, "control_rollback": rolled,
    }
    receipts["checks"] = [{"name": n, "ok": ok} for n, ok in RESULTS]
    receipts["result"] = "OK" if all(ok for _, ok in RESULTS) else "FAILED"
    if receipt_path:
        Path(receipt_path).write_text(json.dumps(receipts, indent=2, sort_keys=True, default=str) + "\n")
    print("RESULT " + receipts["result"] + f" ({sum(ok for _, ok in RESULTS)}/{len(RESULTS)})")
    owner.close()
    return 0 if receipts["result"] == "OK" else 1


if __name__ == "__main__":
    receipt = sys.argv[sys.argv.index("--receipt") + 1] if "--receipt" in sys.argv else None
    sys.exit(main(receipt))
