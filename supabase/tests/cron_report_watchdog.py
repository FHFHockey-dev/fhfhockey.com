#!/usr/bin/env python3
"""Disposable local PostgreSQL proof for 20261223100000_cron_report_watchdog.sql (never applied to a hosted database).
Homebrew PostgreSQL has no pg_cron, pg_net or Vault, so those are stubs that record each request. Time is passed in.
Run: python3 supabase/tests/cron_report_watchdog.py   (needs Homebrew postgresql@17 and psycopg2). Ends with RESULT OK/FAILED.
"""
import json, os, shutil, subprocess, sys, tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import psycopg2

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = (ROOT / "supabase/migrations/20261223100000_cron_report_watchdog.sql").read_text()
SCHEDULE = (ROOT / "supabase/tests/cron_report_watchdog_schedule.sql").read_text()
ROLLBACK = (ROOT / "supabase/tests/cron_report_watchdog_rollback.sql").read_text()
PG = Path(os.environ.get("PG_BIN", "/opt/homebrew/opt/postgresql@17/bin"))
STUBS = """
create role anon; create role authenticated; create role service_role;
create schema net; create schema vault; create schema cron; create schema fhfh_internal;
create table public.cron_job_audit (job_name text not null, run_time timestamptz not null default now(), status text not null, rows_affected integer, details jsonb);
create table net.requests (id bigserial primary key, method text, url text, headers jsonb, body jsonb);
create table net._http_response (id bigint, status_code integer, content_type text, headers jsonb, content text, timed_out boolean, error_msg text, created timestamptz default now());
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
 returns bigint language sql as $$ insert into net.requests (method, url, headers, body) values ('POST', url, headers, body) returning id $$;
create function net.http_get(url text, params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
 returns bigint language sql as $$ insert into net.requests (method, url, headers) values ('GET', url, headers) returning id $$;
create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text, active boolean default true);
create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job (jobname, schedule, command) values (n, s, c) returning jobid $$;
"""
NEW_YORK_SLOT = """create or replace function fhfh_internal.cron_report_slot_v1(p_date date) returns timestamptz language sql stable set search_path = ''
as $$ select (p_date + time '08:00') at time zone 'America/New_York' $$"""
results = []
def check(name, ok, detail=None):
    results.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  [{detail}]"))
def at(text): return datetime.fromisoformat(text).replace(tzinfo=timezone.utc)

work = tempfile.mkdtemp(prefix="crw", dir="/private/tmp")
env = {**os.environ, "LC_ALL": "en_US.UTF-8"}
subprocess.run([PG / "initdb", "-D", work + "/d", "-U", "postgres", "-A", "trust"], check=True, stdout=subprocess.DEVNULL, env=env)
subprocess.run([PG / "pg_ctl", "-D", work + "/d", "-o", f"-c listen_addresses='' -c fsync=off -k {work}", "-l", work + "/log", "-w", "start"], check=True, stdout=subprocess.DEVNULL, env=env)
def connect():
    c = psycopg2.connect(host=work, user="postgres", dbname="postgres"); c.autocommit = True; return c
try:
    db = connect(); cur = db.cursor()
    cur.execute(STUBS); cur.execute("begin;" + MIGRATION + "commit;")
    def q(sql, *args):
        cur.execute(sql, args); return cur.fetchall() if cur.description else None
    def reset(key=True, recipient=True, heartbeat=True):
        q("truncate fhfh_internal.cron_report_watchdog_days, public.cron_job_audit, net.requests, net._http_response, vault.decrypted_secrets")
        for name, value, on in (("resend_api_key", "k", key), ("x_timeline_alert_recipient", "tj@example.invalid", recipient), ("cron_report_heartbeat_url", "https://hb.invalid/x", heartbeat)):
            if on: q("insert into vault.decrypted_secrets values (%s, %s)", name, value)
    def tick(when, mode="run"): return q("select fhfh_internal.cron_report_watchdog_v1(%s, %s)", mode, when)[0][0]
    def receipt(when, response, status="success"):
        q("insert into public.cron_job_audit (job_name, run_time, status, details) values ('daily-cron-report', %s, %s, %s)", when, status, json.dumps({"response": response}))
    SENT = '{"success":true,"dryRun":false,"preview":null,"auditEmailResult":{"success":true,"emailId":"re_123"},"jobRunDetailsEmailResult":{"success":true,"suppressed":true'
    CUT = (SENT + "x" * 5000)[:3999] + "…"
    def sent(method): return q("select id, url, headers, body from net.requests where method = %s order by id", method)
    def answer(status=200, content='{"id":"re_alert"}', error=None):
        q("""insert into net._http_response (id, status_code, content, error_msg) select id, case when method = 'GET' then 200 else %s end, case when method = 'GET' then 'OK' else %s end, %s
             from net.requests r where not exists (select 1 from net._http_response x where x.id = r.id)""", status, content, error)
    def day(cols): return q(f"select {cols} from fhfh_internal.cron_report_watchdog_days")[0]

    reset(); receipt(at("2026-12-22 13:01"), CUT)
    check("not due at 8:19 a.m. New York", tick(at("2026-12-22 13:19"))["status"] == "not_due")
    r = tick(at("2026-12-22 13:20")); answer(); r2 = tick(at("2026-12-22 13:25"))
    check("a cut receipt with a message id is proof it was sent; no alert", r["status"] == "report_sent" and not sent("POST") and r2["heartbeat_ok"], (r, r2))
    for m in (30, 35, 40): tick(at(f"2026-12-22 13:{m}"))
    check("one heartbeat, then silence", len(sent("GET")) == 1)

    reset()
    q("insert into public.cron_job_audit (job_name, run_time, status, details) values ('other-job', %s, 'success', %s)", at("2026-12-22 13:01"), json.dumps({"response": SENT}))
    receipt(at("2026-12-21 13:01"), SENT)
    r = tick(at("2026-12-22 13:20")); post = sent("POST")
    check("no run recorded: one alert request, no heartbeat yet", r["status"] == "alert_requested" and r["evidence"] == "no_receipt" and len(post) == 1 and not sent("GET"), r)
    check("the alert carries the date's idempotency key and says what it cannot see", post[0][2]["Idempotency-Key"] == "cron-report-missed/2026-12-22"
          and "not whether it was delivered" in post[0][3]["text"] and "due at 8:00 a.m. New York" in post[0][3]["text"] and post[0][3]["subject"] == "[FHFH] No proof the Dec 22 cron report was sent", post)
    answer()
    for h, m in [(h, m) for h in (13, 14, 15) for m in range(0, 60, 5) if (h, m) > (13, 20)]: tick(at(f"2026-12-22 {h}:{m:02}")); answer()
    check("the rest of the morning adds no second alert, and one heartbeat", len(sent("POST")) == 1 and len(sent("GET")) == 1 and day("alert_message_id")[0] == "re_alert")
    receipt(at("2026-12-22 15:50"), SENT); r = tick(at("2026-12-22 15:55"))
    check("a late report is recorded without another email", r["report_late"] and r["status"] == "report_sent" and len(sent("POST")) == 1, r)

    reset(); receipt(at("2026-12-22 13:18"), SENT)
    check("a report delayed 18 minutes is not an alert", tick(at("2026-12-22 13:20"))["status"] == "report_sent" and not sent("POST"))
    reset(); receipt(at("2026-12-22 13:01"), '{"success":true,"dryRun":true,"preview":"json","auditEmailResult":{"success":true,"dryRun":true}}')
    check("a preview run proves nothing", tick(at("2026-12-22 13:20"))["evidence"] == "no_receipt")
    for name, body, status in (("a refused email", '{"message":"One or more operations failed.","errors":["Audit email failed: x"],"auditEmailResult":{"success":false,"error":"x"}}', "failure"),
                               ("a run with nothing to send", '{"success":true,"dryRun":false,"preview":null,"auditEmailResult":{"success":true,"message":"No cron data to send."}}', "success")):
        reset(); receipt(at("2026-12-22 13:01"), body, status); r = tick(at("2026-12-22 13:20"))
        check(f"{name} is an alert that says it ran", r["evidence"] == "ran_without_id" and "gave no message id" in sent("POST")[0][3]["text"], r)

    reset(); tick(at("2026-12-22 13:20")); receipt(at("2026-12-22 13:22"), '{"message":"x","auditEmailResult":{"success":false}}', "failure")
    check("waits for a slow answer", tick(at("2026-12-22 13:22"))["alert_attempts"] == 1)
    tick(at("2026-12-22 13:25")); p = sent("POST")
    check("a lost answer is retried with the same key and the same message", len(p) == 2 and p[0][2] == p[1][2] and p[0][3] == p[1][3])
    reset()
    for m in range(20, 60, 5): r = tick(at(f"2026-12-22 13:{m}")); answer(403, '{"message":"denied"}')
    check("a provider that refuses: 5 tries, says so, and never pings the heartbeat", len(sent("POST")) == 5 and not sent("GET") and r["status"] == "alert_not_sent" and r["alert_error"] == "HTTP 403", r)
    reset(); tick(at("2026-12-22 13:20")); answer(200, "{}"); r = tick(at("2026-12-22 13:25"))
    check("a 200 without a message id is not proof", r["alert_attempts"] == 2 and not sent("GET"), r)

    for name, kw in (("no API key", {"key": False}), ("no recipient", {"recipient": False})):
        reset(**kw); r = tick(at("2026-12-22 13:20"))
        check(f"{name}: no send, no heartbeat", r["alert_error"] == "email not configured" and not sent("POST") and not sent("GET"), r)
    reset(heartbeat=False); receipt(at("2026-12-22 13:01"), SENT)
    check("a missing heartbeat is reported", tick(at("2026-12-22 13:20"))["heartbeat_error"] == "heartbeat not configured")
    reset(); q("alter table public.cron_job_audit rename to gone")
    try: tick(at("2026-12-22 13:20")); failed = False
    except psycopg2.Error: failed = True
    q("alter table public.gone rename to cron_job_audit")
    check("if the evidence cannot be read, it fails with no ping, no email and no record", failed and not sent("GET") and not sent("POST") and not q("select 1 from fhfh_internal.cron_report_watchdog_days"))

    reset(); before = q("select count(*) from fhfh_internal.cron_report_watchdog_days"); r = tick(at("2026-12-22 13:20"), "dry_run")
    check("dry run changes and sends nothing", r["would_alert"] and before == q("select count(*) from fhfh_internal.cron_report_watchdog_days") and not sent("POST"))
    reset(); one, two = connect(), connect(); one.autocommit = False
    c1, c2 = one.cursor(), two.cursor()
    c1.execute("select fhfh_internal.cron_report_watchdog_v1('run', %s)", (at("2026-12-22 13:20"),)); c2.execute("select fhfh_internal.cron_report_watchdog_v1('run', %s)", (at("2026-12-22 13:20"),))
    busy = c2.fetchone()[0]["status"]; one.commit(); tick(at("2026-12-22 13:21"))
    check("two at once send one alert", busy == "busy" and len(sent("POST")) == 1, busy)

    # A year of the real schedule, over both clock changes, with a report every day and then with none.
    def year(slot_hours):
        ticks = [timedelta(hours=h, minutes=m) for h in range(12, 16) for m in range(0, 60, 5)]; first = {}
        for n in range(365):
            d = date(2026, 12, 23) + timedelta(n); base = datetime(d.year, d.month, d.day, tzinfo=timezone.utc)
            for t in ticks:
                r = tick(base + t); 
                if r["status"] != "not_due": first.setdefault(d, base + t)
                if r.get("alert_attempts") or r["status"] == "report_sent": answer()
        return first
    for label, slot in (("13:00 UTC", None), ("8:00 a.m. New York", NEW_YORK_SLOT)):
        if slot: q(slot)
        reset(); first = year(label)
        posts = [h["Idempotency-Key"] for _, _, h, _ in sent("POST")]
        summer, winter = first[date(2027, 7, 1)], first[date(2027, 1, 5)]
        expect = (13, 20) if not slot else (12, 20)
        check(f"{label}, no report for a year: exactly one alert and one heartbeat per date", len(posts) == 365 and len(set(posts)) == 365 and len(sent("GET")) == 365, (len(posts), len(set(posts)), len(sent("GET"))))
        check(f"{label}: first check at the right minute in winter, summer and on both change days",
              (winter.hour, winter.minute) == (13, 20) and (summer.hour, summer.minute) == expect
              and (first[date(2027, 3, 13)].hour, first[date(2027, 3, 14)].hour, first[date(2027, 11, 6)].hour, first[date(2027, 11, 7)].hour) == ((13, 13, 13, 13) if not slot else (13, 12, 12, 13)))
        texts = {k["subject"].split("the ")[1].split(" cron")[0]: k["text"] for _, _, _, k in sent("POST")}
        check(f"{label}: the email names the right New York hour", "due at 8:00 a.m." in texts["Jan 5"] and (("due at 9:00 a.m." if not slot else "due at 8:00 a.m.") in texts["Jul 1"]))
    q("create or replace function fhfh_internal.cron_report_slot_v1(p_date date) returns timestamptz language sql stable set search_path = '' as $$ select (p_date + time '13:00') at time zone 'UTC' $$")

    denied = 0
    for role in ("anon", "authenticated", "service_role"):
        for sql in ("select fhfh_internal.cron_report_watchdog_v1()", "select * from fhfh_internal.cron_report_watchdog_days"):
            q(f"grant usage on schema fhfh_internal to {role}"); q(f"set role {role}")
            try: q(sql)
            except psycopg2.errors.InsufficientPrivilege: denied += 1
            q("reset role")
    check("API roles can neither run it nor read it", denied == 6, denied)
    cur.execute(SCHEDULE)
    try: cur.execute(ROLLBACK); refused = False
    except psycopg2.Error: refused = True; cur.execute("rollback")
    q("delete from cron.job"); cur.execute(ROLLBACK); left = q("select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'fhfh_internal'")[0][0]
    check("rollback refuses while scheduled, then removes everything", refused and left == 0 and q("select to_regclass('fhfh_internal.cron_report_watchdog_days')")[0][0] is None, (refused, left))
    cur.execute("begin;" + MIGRATION + "commit;"); check("it installs again after a rollback", True)
finally:
    subprocess.run([PG / "pg_ctl", "-D", work + "/d", "-m", "immediate", "stop"], stdout=subprocess.DEVNULL, env=env); shutil.rmtree(work, ignore_errors=True)
print(f"RESULT {'OK' if all(results) else 'FAILED'} {sum(results)}/{len(results)}"); sys.exit(0 if all(results) else 1)
