"""K-75 item 3: E2's publish under v6r, end to end through PostgREST 12.0.2, on the production-sized database.
Called by v6r-e2e.sh (a patched copy of bprime/scale-rpc-test.sh: steps 2-4 and v5 by psql, production's API roles).
Every E2 call goes over HTTP as service_role (POST /rpc): C1 input check, C2 readiness, claim, C3 readiness, C4 input
check, publish_ranking_pair. Freeze and the staged rows/receipts are written by the owner through the sealed
atomic-pair fixture helpers (harness-dec04), as k70/b2pp/b2pp-postgrest-test.sh does. On top of steps 2-4: v6r
(ebba2815) and b'' (768bb790), each by psql as postgres. API limit: K-54's calibration, 8 s / 116 = 69 ms on
service_role; b'' is left as shipped (60 s). Zero-write Lines ticks (the */25 job's real shapes) land after the
snapshot and between the calls; v6 would have dropped the snapshot there (K-70), v6r keeps it."""
import base64, hashlib, hmac, json, os, subprocess, sys, time, urllib.error, urllib.request
from pathlib import Path
import psycopg2

DSTAR, SEASON, LAST = sys.argv[1], 20262027, "2026-11-19"
PORT, SOCK, V6R = os.environ["K1_PGRST_PORT"], os.environ["K1_SOCK"], Path(os.environ["K1_V6R"])
B2PP, HELPERS = Path(os.environ["K1_B2PP"]), Path(os.environ["K1_HELPERS"])
LIMIT_MS, FACTOR, BUDGET_S = 69, 116, 230
b64 = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=").decode()
h, pl = b64(b'{"alg":"HS256","typ":"JWT"}'), b64(b'{"role":"service_role"}')
TOKEN = f"{h}.{pl}." + b64(hmac.new(os.environ["K1_PGRST_SECRET"].encode(), f"{h}.{pl}".encode(), hashlib.sha256).digest())
owner = psycopg2.connect(host=SOCK, dbname="base", user="postgres"); owner.autocommit = True
proc = None


def ok(cond, msg):
    if not cond:
        raise SystemExit(f"FAILED: {msg}")
    print(f"ok  {msg}")


def q(sql, *a):
    with owner.cursor() as c:
        c.execute(sql, a)
        return c.fetchone()[0] if c.description else None


def restart():
    global proc
    if proc:
        proc.terminate(); proc.wait()
    env = dict(os.environ, DYLD_LIBRARY_PATH=os.environ["K1_LIBPQ"])
    proc = subprocess.Popen([os.environ["K1_PGRST"], os.environ["K1_CONF"]], env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(600):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/", timeout=5) as r:
                if r.status == 200:
                    return
        except Exception:
            pass
        time.sleep(0.2)
    raise SystemExit("PostgREST not ready")


def rpc(fn, args):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}/rpc/{fn}", data=json.dumps(args).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    t = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            code, body = r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        code, body = e.code, json.loads(e.read())
    return code, (time.monotonic() - t) * 1000, body


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def lines_tick(resp, url="/api/v1/db/update-line-combinations?count=10", status="success"):
    q("insert into public.cron_job_audit (job_name, run_time, status, details) values "
      "('/api/v1/db/update-line-combinations', clock_timestamp(), %s, jsonb_build_object('method', 'GET', 'url', %s::text, "
      "'statusCode', 200, 'response', %s::text, 'responseTruncated', false))", status, url, resp)


snap_valid = lambda: q(f"select public.k1_rebaseline_snapshot({SEASON}, date '{LAST}', date '{DSTAR}') is not null")
UPTODATE = '{"success":true,"message":"Recent current-season line combination data are up to date."}'
NOELIG = '{"repairMode":"recent","message":"No current-season games were eligible for line-combo updates.","success":true}'
EMPTYLIST = ('{"success":true,"repairMode":"recent","candidateWindow":200,"eligibleGames":40,"requestedScope":{"count":10,'
             '"seasonId":20262027},"processed":0,"attempted":0,"skipped":0,"message":"Successfully updated the line '
             'combinations for these games []"}')
BEFOREWRITE = '{"message":"TypeError: fetch failed","success":false}'

mig = V6R / "20261212090000_rankings_k1_input_check_rules.sql"
b2 = B2PP / "20261212140000_rankings_publish_pair_statement_timeout.sql"
ok(sha(mig).startswith("ebba2815") and sha(b2).startswith("768bb790"), "sources: v6r migration ebba2815, b'' migration 768bb790")
with owner.cursor() as cur:
    cur.execute(mig.read_text()); cur.execute(b2.read_text()); cur.execute(HELPERS.read_text())
for f in ("public.read_k1_rebaseline_input_check(date)", "public.read_rankings_publication_readiness(integer,date,date)"):
    ok("statement_timeout=60s" in q(f"select proconfig from pg_proc where oid = '{f}'::regprocedure"), f"v6r: {f.split('(')[0]} SET 60s (b' inside)")
ok("statement_timeout=60s" in q("select proconfig from pg_proc where oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure"),
   "b'': publish_ranking_pair SET 60s; VOLATILE INVOKER as step 2 made it")
ok(q("select count(*) from pg_proc where proname = 'k1_line_response_class'") == 1, "v6r's k1_line_response_class present")

# The re-baseline row and the snapshot (A-R4 v3's REC and snapshot step), as rpc_cases.py phase C builds them.
ic = q(f"select public.read_k1_rebaseline_input_check(date '{DSTAR}')")
q("insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref, "
  "verified_fingerprint) values (%s, %s::date, %s::date, 'TJ', 'fixture', %s)", SEASON, LAST, DSTAR, ic["fingerprint"])
c2 = psycopg2.connect(host=SOCK, dbname="base", user="postgres"); c2.autocommit = False
k = c2.cursor()
k.execute("set transaction isolation level repeatable read")
k.execute("select public.k1_rebaseline_guard(%s, %s::date, %s::date)", (SEASON, LAST, DSTAR)); g = k.fetchone()[0]
k.execute(f"select public.k1_readiness_compute({SEASON}, date '{LAST}', date '{DSTAR}')"); r = k.fetchone()[0]
k.execute(f"select public.k1_input_check_compute(date '{DSTAR}')"); i = k.fetchone()[0]
k.execute("insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness, input_check, guard) "
          "values (%s, %s::date, %s::date, %s, %s, %s)", (SEASON, LAST, DSTAR, json.dumps(r), json.dumps(i), json.dumps(g)))
c2.commit(); c2.close()
want_i, want_r = i, r
# The sized load has no rolling 5v5 source at D*, so readiness answers blocked/source_incomplete here; E2's route would
# stop after C2 on that answer. The RPC path, the snapshot equality and the publish are exercised all the same
# (publish_ranking_pair does not read readiness). Recorded, not asserted ready.
print(f"note: readiness at D* {DSTAR} on the sized load: {r.get('status')}/{r.get('reason')} (E2 would stop at C2; the DB path is run through)")
ok(snap_valid(), "snapshot recorded and valid")

# Zero-write Lines ticks after the snapshot (v6 dropped it here, K-70).
for resp in (UPTODATE, NOELIG, EMPTYLIST):
    lines_tick(resp)
lines_tick(BEFOREWRITE, status="failure")
time.sleep(0.5)
ok(snap_valid(), "four zero-write Lines ticks after the snapshot (up_to_date, no_eligible_games, empty list, failed_before_write): snapshot still valid")

q(f"alter role service_role set statement_timeout = '{LIMIT_MS}ms'")
restart()
calls = []
try:
    def call(label, fn, args, want=None):
        code, ms, body = rpc(fn, args)
        calls.append((label, code, ms))
        ok(code == 200 and (want is None or body == want), f"{label} POST /rpc/{fn}: {code} in {ms:.1f} ms" + ("" if want is None else ", equal to the snapshot"))
        return body, ms
    call("C1", "read_k1_rebaseline_input_check", {"p_cutoff": DSTAR}, want_i)
    call("C2", "read_rankings_publication_readiness", {"p_season": SEASON, "p_last_served": LAST, "p_cutoff": DSTAR}, want_r)
    x, _ = call("claim", "claim_ranking_publication_dispatch",
                {"p_season": SEASON, "p_date": DSTAR, "p_mode": "manual_pair", "p_protect": True, "p_write_dates": [DSTAR]})
    ok(x.get("outcome") == "claimed", f"claim through the hold trigger (k1_rebaseline_refuse_held_claim): {json.dumps(x)[:110]}")
    q("insert into public.fx_state values ('dispatch', %s) on conflict (k) do update set v = excluded.v", x["id"])
    lines_tick(UPTODATE); time.sleep(0.3)
    call("C3", "read_rankings_publication_readiness", {"p_season": SEASON, "p_last_served": LAST, "p_cutoff": DSTAR}, want_r)
    q("select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics())")
    q(f"select public.fx_stage_rankings(date '{DSTAR}')"); q(f"select public.fx_stage_composite(date '{DSTAR}')")
    lines_tick(EMPTYLIST); time.sleep(0.3)
    call("C4", "read_k1_rebaseline_input_check", {"p_cutoff": DSTAR}, want_i)
    body, pms = call("publish", "publish_ranking_pair", {"p_dispatch": x["id"], "p_season": SEASON, "p_date": DSTAR})
    markers = q(f"select count(*) from public.ranking_publications where season_id = {SEASON} and snapshot_date = date '{DSTAR}' "
                "and status = 'complete'")
    served = q(f"select public.latest_ranking_publication_cutoff({SEASON})::text")
    ok(markers == 5 and served == DSTAR, f"published: 5 complete markers at {DSTAR}; served cutoff {served}; body {json.dumps(body)[:90]}")
finally:
    q("alter role service_role reset statement_timeout")
    if proc:
        proc.terminate(); proc.wait()
reads = [ms for l, _, ms in calls if l.startswith("C")]
ok(all(ms <= LIMIT_MS / 2 for ms in reads), f"each read <= {LIMIT_MS / 2} ms (half the scaled 8 s limit): " + ", ".join(f"{ms:.1f}" for ms in reads))
prod_reads = sum(reads) * FACTOR / 1000
print(f"budget: four reads {sum(reads):.1f} ms here -> {prod_reads:.1f} s at {FACTOR}x; claim {calls[2][2]:.1f} ms; publish "
      f"{pms:.1f} ms here (production publish time unmeasured; b'' caps it at 60 s); bound {prod_reads:.1f} + 60 = "
      f"{prod_reads + 60:.1f} s of E2's {BUDGET_S} s")
ok(prod_reads + 60 <= BUDGET_S, "within E2's budget by the caps")

# Negative: a Lines tick that wrote lines for a consumed D* game drops the snapshot (the guard still invalidates).
gid = q(f"select w.game_id from public.wgo_skater_stats w where w.season_id = {SEASON} and w.date <= date '{DSTAR}' "
        "order by w.date desc, w.game_id limit 1")
lines_tick('{"success":true,"message":"Successfully updated the line combinations for these games [%s]"}' % gid)
time.sleep(0.5)
ok(not snap_valid(), f"a Lines tick that wrote lines for consumed game {gid}: snapshot invalid (E2 would recompute, then compare)")
print("v6r end-to-end publish through PostgREST 12.0.2 passed.")
