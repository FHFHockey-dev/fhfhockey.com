#!/usr/bin/env python3
"""Build INSTALL-API.sql from the held installer (deltas b, d and the dispatch log for f) and write QUAL.sql (delta f).

Usage: python3 -I build_install.py <INSTALL-HELD.sql> <out-dir>
Every edit is an exact, asserted string replacement on INSTALL-HELD.sql (SHA-256 ea82d618...), so the result is
reviewable as a patch against the held file.
"""
import hashlib, sys
from pathlib import Path

HELD_SHA = 'ea82d6187e71837d151586a0e2ed7281599e3a582a602bef5ef53c15773e287c'
src = Path(sys.argv[1]).read_bytes(); assert hashlib.sha256(src).hexdigest() == HELD_SHA
s = src.decode(); out = Path(sys.argv[2])

def rep(old, new):
    global s
    assert s.count(old) == 1, (old[:90], s.count(old)); s = s.replace(old, new)

rep("-- Candidate only. Install private controls and role-specific privileges as the intended pg_cron principal.",
    "-- Candidate only (W-4: Data API identity, per-slot limits, dispatch log). Install private controls and role-specific\n"
    "-- privileges as the intended pg_cron principal. Then apply READER-API.sql; QUAL.sql only for a qualification run.")
# b: both pilot roles are NOLOGIN and reachable only through PostgREST's authenticator. The reader session must be
# read-write because its functions write their own permit; the reader has no other privilege (READER-API.sql).
rep("alter role wigo_pilot_reader set default_transaction_read_only = on;\n",
    "-- No default_transaction_read_only: the reader's functions write their permit, then switch to read only.\n")
rep("alter role wigo_pilot_reader set timezone = 'UTC';\n",
    "alter role wigo_pilot_reader set timezone = 'UTC';\n"
    "alter role wigo_pilot_control set statement_timeout = '3s';\n"
    "alter role wigo_pilot_control set lock_timeout = '1s';\n"
    "alter role wigo_pilot_control set timezone = 'UTC';\n"
    "grant wigo_pilot_reader, wigo_pilot_control to authenticator;\n")
# a: the reader keeps no direct source access; READER-API.sql grants it to the definer owner instead.
start = s.index("grant usage on schema public to wigo_pilot_reader;\n")
end = s.index("create schema wigo_pilot;\n")
s = s[:start] + "-- Source access moved to wigo_pilot_audit_owner in READER-API.sql (delta a).\n" + s[end:]
# d: per-slot enrollment limit and the zero-data witness flag replace "day <= 3 ? 2 : 0".
rep("  app_receipt jsonb\n);",
    "  app_receipt jsonb,\n"
    "  enroll_limit smallint not null default 0 check (enroll_limit between 0 and 2),\n"
    "  witness boolean not null default false check (not witness or enroll_limit = 0)\n);\n\n"
    "-- f: the exact signed request each dispatch sent (owner-only). Lets a qualification replay be byte-identical.\n"
    "create table wigo_pilot.dispatch_log (\n"
    "  day_number integer primary key references wigo_pilot.slots (day_number),\n"
    "  dispatch_id uuid unique not null,\n"
    "  body jsonb not null,\n"
    "  signature text not null check (signature ~ '^[0-9a-f]{64}$'),\n"
    "  request_id bigint not null,\n"
    "  sent_at timestamptz not null\n);")
rep("""    if request is null then raise exception 'request identity unavailable'; end if;
""", """    if request is null then raise exception 'request identity unavailable'; end if;
    insert into wigo_pilot.dispatch_log values (slot.day_number, fence, body, signature, request, clock_timestamp());
""")
# c/d/e: the claim carries the whole manifest, its hash, the per-slot limits and the witness flag.
rep("""  receipt := jsonb_build_object('status','claimed','dispatchId',p_dispatch,'dayNumber',p_day,
    'scheduledAt',wigo_pilot.utc(p_slot),'jobId',pilot.job_id::text,'cronRunId',slot.cron_run_id::text,
    'requestId',slot.request_id::text,'history',history,'completedDays',p_day - 1);""",
"""  receipt := jsonb_build_object('status','claimed','dispatchId',p_dispatch,'dayNumber',p_day,
    'scheduledAt',wigo_pilot.utc(p_slot),'jobId',pilot.job_id::text,'cronRunId',slot.cron_run_id::text,
    'requestId',slot.request_id::text,'history',history,'completedDays',p_day - 1,
    'enrollLimit',slot.enroll_limit,'witness',slot.witness,
    'schedule',(select jsonb_agg(wigo_pilot.utc(d.scheduled_at) order by d.day_number) from wigo_pilot.slots d),
    'limits',(select jsonb_agg(d.enroll_limit order by d.day_number) from wigo_pilot.slots d),
    'manifestSha256',(select encode(sha256(convert_to(string_agg(d.day_number::text || '|' ||
       wigo_pilot.utc(d.scheduled_at) || '|' || d.enroll_limit::text || '|' || d.witness::text, ',' order by d.day_number),
       'UTF8')), 'hex') from wigo_pilot.slots d));""")
rep("  enrollment_limit integer := case when p_day <= 3 then 2 else 0 end;\n", "  enrollment_limit integer;\n")
rep("""  select * into slot from wigo_pilot.slots d where d.dispatch_id = p_dispatch;
  if pilot.state = 'stopped' then""", """  select * into slot from wigo_pilot.slots d where d.dispatch_id = p_dispatch;
  enrollment_limit := slot.enroll_limit;
  if pilot.state = 'stopped' then""")
rep("      valid := valid and p_day > 3 and read_entry is null\n",
    "      valid := valid and enrollment_limit = 0 and not slot.witness and read_entry is null\n")
(out / 'INSTALL-API.sql').write_text(s)

qual = """-- WiGO 10.4 qualification only (W-4 delta f). Install after INSTALL-API.sql and READER-API.sql; DROP in cleanup.
-- Both functions run as the pg_cron job owner from their own cron jobs, so even the refusal cases reach Vercel
-- through the real scheduled path (pg_cron -> pg_net), never through a manual call.
create function wigo_pilot.qual_replay(p_day integer, p_delay_seconds integer) returns text
language plpgsql set search_path = '' as $$
declare
  logged wigo_pilot.dispatch_log%rowtype;
  request bigint;
begin
  if p_delay_seconds not between 0 and 50 then raise exception 'delay out of range'; end if;
  perform pg_sleep(p_delay_seconds);
  select * into logged from wigo_pilot.dispatch_log where day_number = p_day;
  if not found then return 'nothing_to_replay'; end if;
  -- Byte-identical body and signature: the handler must refuse it as a duplicate.
  request := net.http_post(
    url := 'https://fhfhockey.com/api/internal/wigo-accuracy-pilot',
    body := logged.body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-WiGO-Pilot-Signature', logged.signature),
    timeout_milliseconds := 55000);
  return 'replayed:' || request::text;
end $$;

create function wigo_pilot.qual_enqueue_late(p_day integer, p_delay_seconds integer) returns text
language plpgsql set search_path = '' as $$
declare
  slot wigo_pilot.slots%rowtype;
  fence uuid := gen_random_uuid();
  scheduled text;
  body jsonb;
  secret text;
  signature text;
  request bigint;
begin
  if p_delay_seconds not between 0 and 50 then raise exception 'delay out of range'; end if;
  perform pg_sleep(p_delay_seconds);
  select * into slot from wigo_pilot.slots where day_number = p_day for update;
  if not found or slot.state <> 'pending' then return 'slot_not_pending'; end if;
  if clock_timestamp() <= slot.scheduled_at + interval '60 seconds' then return 'not_late_yet'; end if;
  scheduled := wigo_pilot.utc(slot.scheduled_at);
  body := jsonb_build_object('dispatchId', fence, 'dayNumber', slot.day_number, 'scheduledAt', scheduled);
  select case when count(*) = 1 then min(v.decrypted_secret) end into secret
    from vault.decrypted_secrets v where v.name = 'wigo_pilot_dispatch_secret';
  if secret is null or secret !~ '^[!-~]{32,}$' then raise exception 'dispatch secret unavailable'; end if;
  signature := encode(extensions.hmac(convert_to(concat_ws(E'\\n', 'wigo-pilot-v1',
    fence::text, slot.day_number::text, scheduled), 'UTF8'), convert_to(secret, 'UTF8'), 'sha256'), 'hex');
  request := net.http_post(
    url := 'https://fhfhockey.com/api/internal/wigo-accuracy-pilot',
    body := body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-WiGO-Pilot-Signature', signature),
    timeout_milliseconds := 55000);
  update wigo_pilot.slots set state = 'enqueued', dispatch_id = fence, request_id = request,
    dispatched_at = clock_timestamp() where day_number = p_day;
  insert into wigo_pilot.dispatch_log values (p_day, fence, body, signature, request, clock_timestamp());
  return 'late_enqueued:' || request::text;
end $$;

-- Between qualification runs only: keep run A's rows as evidence, then open run B on the same UTC day.
create table wigo_pilot.qual_archive (archived_at timestamptz not null default clock_timestamp(), run jsonb not null,
  slots jsonb not null, dispatch_log jsonb not null, read_permit jsonb not null);
revoke all on wigo_pilot.qual_archive from public;
revoke all on function wigo_pilot.qual_replay(integer, integer), wigo_pilot.qual_enqueue_late(integer, integer) from public;
"""
(out / 'QUAL.sql').write_text(qual)
for name in ('INSTALL-API.sql', 'QUAL.sql'):
    print(name, hashlib.sha256((out / name).read_bytes()).hexdigest())
