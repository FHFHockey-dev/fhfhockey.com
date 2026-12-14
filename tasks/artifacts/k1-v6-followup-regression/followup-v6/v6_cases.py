"""v6 rehearsal cases (K-51/K-52, RULE-1209). Called by v6-test.sh on its production-sized scratch database.

  python3 -I v6_cases.py <socket dir> <followup-v6 dir> <D*>

Local limit: production runs these reads 34-116x slower than this machine (AR1-RUNTIME.md, Dec 5 calibration:
readiness 17.3 s in production, 0.14 s here). 8 s / 116 = 69 ms is the local equivalent of the API's 8 s; the margin
(TJ, K-48) is half of it per call."""
import json
import sys
import time
from pathlib import Path

import psycopg2

SOCK, HERE, DSTAR = sys.argv[1], Path(sys.argv[2]), sys.argv[3]
LIMIT_MS = 69
MARGIN_MS = LIMIT_MS / 2
SEASON, LAST = 20262027, "2026-11-19"


def connect():
    c = psycopg2.connect(host=SOCK, dbname="base", user="postgres")
    c.autocommit = True
    return c


owner = connect()


def q(sql, *args):
    with owner.cursor() as cur:
        cur.execute(sql, args)
        return cur.fetchone()[0] if cur.description else None


def write(sql):
    """One write in its own session, closed so its counts are flushed, as a separate writer's would be."""
    c = connect()
    with c.cursor() as cur:
        cur.execute(sql)
        n = cur.rowcount
    c.close()
    time.sleep(0.3)
    return n


def api(sql, limit_ms=LIMIT_MS):
    """One RPC as PostgREST runs it: its own READ COMMITTED READ ONLY transaction as service_role under the limit."""
    c = connect()
    c.autocommit = False
    cur = c.cursor()
    cur.execute("begin isolation level read committed read only")
    cur.execute("set local role service_role")
    cur.execute(f"set local statement_timeout = '{limit_ms}ms'" if limit_ms else "set local statement_timeout = 0")
    t = time.monotonic()
    try:
        cur.execute(sql)
        value = cur.fetchone()[0]
    except psycopg2.errors.QueryCanceled:
        value = "57014"
    ms = (time.monotonic() - t) * 1000
    c.rollback()
    c.close()
    return ms, value


READINESS = f"select public.read_rankings_publication_readiness({SEASON}, date '{LAST}', date '{DSTAR}')"
INPUT_CHECK = f"select public.read_k1_rebaseline_input_check(date '{DSTAR}')"
R_COMPUTE = f"select public.k1_readiness_compute({SEASON}, date '{LAST}', date '{DSTAR}')"
I_COMPUTE = f"select public.k1_input_check_compute(date '{DSTAR}')"
VALID = f"select public.k1_rebaseline_snapshot({SEASON}, date '{LAST}', date '{DSTAR}') is not null"
MD5 = ("select jsonb_build_object("
       "'readiness', md5(pg_get_functiondef('public.read_rankings_publication_readiness(integer,date,date)'::regprocedure)),"
       "'inputCheck', md5(pg_get_functiondef('public.read_k1_rebaseline_input_check(date)'::regprocedure)),"
       "'hold', md5(pg_get_functiondef('public.k1_rebaseline_record_hold()'::regprocedure)))")
OTHER_SCOPES = [(SEASON, LAST, "2026-12-01"), (SEASON, "2026-12-06", "2026-12-07"), (SEASON, "2026-12-07", DSTAR),
                (SEASON, LAST, DSTAR)]

# 0. Step 4 as shipped in RK': its function texts and its readiness for scopes the daily dispatch and G-R2 use.
step4_md5 = q(MD5)
step4_out = {s: q("select public.read_rankings_publication_readiness(%s, %s::date, %s::date)", *s) for s in OTHER_SCOPES}
owner.cursor().execute((HERE / "20261212090000_rankings_k1_input_check_rules.sql").read_text())
q("analyze")
print("ok  v6 applied by psql text on top of steps 2-4")
for s in OTHER_SCOPES:
    assert q("select public.read_rankings_publication_readiness(%s, %s::date, %s::date)", *s) == step4_out[s], s
print(f"ok  no re-baseline row: every scope ({len(OTHER_SCOPES)}, the daily dispatch's and G-R2's included) returns step 4's "
      f"readiness exactly")

# 1. The 8 s case: the re-baseline row exists, no snapshot: E2's calls compute, as RK' would today.
ic = q(I_COMPUTE)
fp = ic.get("fingerprint")
assert isinstance(fp, str) and len(fp) == 64, ic.get("fingerprint")
q("insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref, "
  "verified_fingerprint) values (%s, %s::date, %s::date, 'TJ', 'fixture', %s)", SEASON, LAST, DSTAR, fp)
full = {k: api(s, None)[0] for k, s in (("readiness", R_COMPUTE), ("inputCheck", I_COMPUTE))}
for label, sql in (("step 4 readiness", READINESS), ("v5 input check", INPUT_CHECK)):
    ms, v = api(sql)
    assert v == "57014", (label, ms)
print(f"ok  the 8 s case reproduced: under {LIMIT_MS} ms (8 s / 116) as service_role, step 4's readiness and v5's input "
      f"check time out (57014); unlimited they take {full['readiness']:.0f} ms and {full['inputCheck']:.0f} ms here, "
      f"{full['readiness'] * 116 / 1000:.0f} s and {full['inputCheck'] * 34 / 1000:.0f}-{full['inputCheck'] * 116 / 1000:.0f} s "
      f"at production's 34-116x")


def record():
    """A-R4 v3's snapshot step (the guard first, then both verdicts, then the row re-verified), without v2's ready/clean checks."""
    q("delete from public.k1_rebaseline_check_snapshot")
    c = connect()
    c.autocommit = False
    cur = c.cursor()
    cur.execute("select public.k1_rebaseline_guard(%s, %s::date, %s::date)", (SEASON, LAST, DSTAR))
    guard = cur.fetchone()[0]
    cur.execute(R_COMPUTE)
    r = cur.fetchone()[0]
    cur.execute(I_COMPUTE)
    i = cur.fetchone()[0]
    # A-R4' re-verification: the re-baseline row carries the fingerprint verified now (an earlier case may have
    # changed the consumed rows on purpose).
    cur.execute("update public.ranking_readiness_rebaseline set verified_fingerprint = %s, recorded_at = now() "
                "where season_id = %s", (i["fingerprint"], SEASON))
    cur.execute("insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness, input_check, "
                "guard) values (%s, %s::date, %s::date, %s, %s, %s)",
                (SEASON, LAST, DSTAR, json.dumps(r), json.dumps(i), json.dumps(guard)))
    c.commit()
    c.close()
    if not q(VALID):
        now = q(f"select public.k1_rebaseline_guard({SEASON}, date '{LAST}', date '{DSTAR}')")
        diff = {k: (guard[k], now[k]) for k in now if guard.get(k) != now[k]}
        raise AssertionError(f"fresh snapshot is not valid; guard parts that moved: {diff}")
    return r, i


# 2. With the snapshot: E2's four calls in E2's order, with E2's own writes between them.
r_snap, i_snap = record()
assert r_snap == q(R_COMPUTE) and i_snap == q(I_COMPUTE)
calls = []
calls.append(("C1 input check before the claim", *api(INPUT_CHECK)))
write(f"insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, prior_cutoff) "
      f"values ({SEASON}, date '{DSTAR}', 'manual_pair', 'running', 'claim', date '{LAST}')")
calls.append(("C2 readiness after the claim", *api(READINESS)))
write(f"update public.ranking_publication_dispatches set stage = 'building', evidence = evidence || '{{\"x\":1}}' "
      f"where target_date = date '{DSTAR}' and mode = 'manual_pair' and status = 'running'")
calls.append(("C3 readiness after the build", *api(READINESS)))
calls.append(("C4 input check before publish", *api(INPUT_CHECK)))
# Each api() call opens a fresh backend (the worst case: catalog and function caches cold). PostgREST keeps a pool, so
# also time the same four calls on one warm backend.
w = connect(); w.autocommit = False; wc = w.cursor()
def warm(sql):
    wc.execute("begin isolation level read committed read only"); wc.execute("set local role service_role")
    wc.execute(f"set local statement_timeout = '{LIMIT_MS}ms'")
    t0 = time.monotonic(); wc.execute(sql); v = wc.fetchone()[0]; ms = (time.monotonic() - t0) * 1000; w.rollback()
    return ms, v
warm(INPUT_CHECK); warm(READINESS)
warm_calls = [(l, *warm(INPUT_CHECK if "input" in l else READINESS)) for l, _, _ in calls]
w.close()
HOISTED_HALF_MS = 60000 / 116 / 2  # b' inside v6: 12.0.2 hoists the wrappers' 60 s (../bprime/postgrest-test.sh)
for (label, ms, v), (_, wms, wv) in zip(calls, warm_calls):
    want = i_snap if "input" in label else r_snap
    assert v == want and wv == want, (label, str(v)[:200])
    assert ms <= HOISTED_HALF_MS, (label, ms)   # half the limit the API applies (60 s, hoisted)
    assert ms < LIMIT_MS, (label, ms)           # and inside 8 s even if hoisting were lost
    assert wms <= MARGIN_MS, (label, wms)       # warm (pooled) backend: half of 8 s
print("ok  with A-R4 v3's snapshot, E2's four calls in E2's order (its claim and stage writes between them) return exactly "
      "the compute functions' results. Fresh backend each (cold, worst case): "
      + ", ".join(f"{l.split()[0]} {ms:.1f} ms" for l, ms, _ in calls)
      + f", each <= {HOISTED_HALF_MS:.0f} ms (half of 60 s/116, b' hoisted) and < {LIMIT_MS} ms (8 s/116 without b'). "
      "Warm pooled backend: " + ", ".join(f"{l.split()[0]} {ms:.1f} ms" for l, ms, _ in warm_calls)
      + f", each <= {MARGIN_MS} ms (half of 8 s/116); total cold {sum(ms for _, ms, _ in calls):.0f} ms of E2's 230 s budget")
write(f"update public.ranking_publication_dispatches set status = 'failed', finished_at = clock_timestamp() "
      f"where target_date = date '{DSTAR}' and mode = 'manual_pair' and status = 'running'")


def one_row(table, where="true"):
    return f"(select ctid from public.{table} where {where} limit 1)"


def first_col(table):
    return q("select column_name::text from information_schema.columns where table_schema = 'public' and table_name = %s "
             "order by ordinal_position limit 1", table)


in_range = f"\"seasonId\" = {SEASON} and type = 2 and date > date '{LAST}' and date <= date '{DSTAR}'"
game_in = f"(select id from public.games where {in_range} order by id limit 1)"
NEGATIVE = []
for t in ("nst_gamelog_5v5_counts", "nst_gamelog_5v5_counts_oi", "nst_gamelog_5v5_rates", "wgo_skater_stats"):
    col = first_col(t)
    NEGATIVE.append((f"bare no-op UPDATE of one {t} row (no ledger, no audit)",
                     f"update public.{t} set \"{col}\" = \"{col}\" where ctid = {one_row(t)}"))
# K-55: an input the first guard missed. A pipeline line-step write with no audit row yet (its audit lands at the end).
NEGATIVE.append(("bare no-op UPDATE of one powerPlayCombinations row (no audit row)",
                 'update public."powerPlayCombinations" set "gameId" = "gameId" where ctid = '
                 '(select ctid from public."powerPlayCombinations" limit 1)'))
BASELINE = (f"entity_type = 'skater' and season_id = {SEASON} and snapshot_date = date '{LAST}' and strength_state = '5v5' "
            "and window_type = 'season' and window_size = 0 and metric_key = 'points_per_60' "
            "and peer_group_type = 'all_skaters' and peer_group_key = 'all'")
# The Nov 19 baseline: step 2's guard_ranking_pair_ranking_rows refuses any write to an issued edition, so an ordinary
# write cannot change it. The v6 guard must still see a change made with triggers bypassed (replica role, owner only).
BASELINE_ROW = one_row("entity_metric_rankings", BASELINE)
NEGATIVE.append(("UPDATE of one Nov 19 published-baseline row with triggers bypassed (session_replication_role = replica)",
                 f"set session_replication_role = replica; update public.entity_metric_rankings set entity_id = entity_id "
                 f"where ctid = {BASELINE_ROW}"))
REQUIRED = {"bare no-op UPDATE of one powerPlayCombinations row (no audit row)",
            "UPDATE of one Nov 19 published-baseline row with triggers bypassed (session_replication_role = replica)"}
for t in ("rolling_player_game_metrics", "rolling_player_metric_support_payloads"):
    NEGATIVE.append((f"bare DELETE of one {t} row (no ledger, no audit)", f"delete from public.{t} where ctid = {one_row(t)}"))
NEGATIVE += [
    ("UPDATE of an in-scope games row", f"update public.games set game_state_observed_at = "
     f"coalesce(game_state_observed_at, now()) + interval '1 second' where id = {game_in}"),
    ("UPDATE of an in-scope boxscore snapshot head", f"update public.nhl_api_game_payload_snapshot_heads set updated_at = "
     f"updated_at + interval '1 second' where endpoint = 'boxscore' and game_id in (select id from public.games where {in_range})"
     f" and ctid = (select ctid from public.nhl_api_game_payload_snapshot_heads where endpoint = 'boxscore' and game_id in "
     f"(select id from public.games where {in_range}) limit 1)"),
    ("UPDATE of an in-scope boxscore raw row", f"update public.nhl_api_game_payloads_raw set fetched_at = fetched_at + "
     f"interval '1 second' where ctid = {one_row('nhl_api_game_payloads_raw', f'season_id = {SEASON} and endpoint = ' + chr(39) + 'boxscore' + chr(39) + f' and game_date > date {chr(39)}{LAST}{chr(39)} and game_date <= date {chr(39)}{DSTAR}{chr(39)}')}"),
    ("a new audit row of a watched job (update-nst-gamelog)", "insert into public.cron_job_audit (job_name, run_time, status, "
     "rows_affected, details) values ('update-nst-gamelog', now(), 'success', 0, '{}')"),
    ("UPDATE of a rolling_forge_pipeline daily state", "update public.projection_pipeline_state set updated_at = updated_at + "
     "interval '1 second' where ctid = " + one_row("projection_pipeline_state",
                                                   "pipeline_key = 'rolling_forge_pipeline' and scope_key like 'daily_incremental:%'")),
]
POSITIVE = [
    ("a games row outside the scope", f"update public.games set game_state_observed_at = coalesce(game_state_observed_at, now()) "
     f"+ interval '1 second' where ctid = {one_row('games', f'date <= date {chr(39)}{LAST}{chr(39)}')}"),
    ("an audit row of an unrelated job", "insert into public.cron_job_audit (job_name, run_time, status, rows_affected, details) "
     "values ('update-yahoo-players', now(), 'success', 0, '{}')"),
    ("E2's own dispatch row", f"update public.ranking_publication_dispatches set evidence = evidence || '{{\"y\":1}}' "
     f"where target_date = date '{DSTAR}'"),
]
try:
    write(f"update public.entity_metric_rankings set entity_id = entity_id where ctid = {BASELINE_ROW}")
    raise AssertionError("step 2 did not refuse a write to the issued Nov 19 baseline")
except psycopg2.errors.InsufficientPrivilege as e:
    assert "immutable" in str(e), e
print("ok  an ordinary write to the issued Nov 19 baseline is refused by step 2 (guard_ranking_pair_ranking_rows: immutable)")
skipped = []
for label, sql in NEGATIVE:
    record()
    n = write(sql)
    if n == 0:
        skipped.append(label)
        continue
    assert not q(VALID), f"snapshot still valid after {label}"
    ms, v = api(READINESS)
    ms2, v2 = api(INPUT_CHECK)
    assert v == "57014" and v2 == "57014", (label, ms, ms2)
for label, sql in POSITIVE:
    record()
    assert write(sql) >= 1, label
    assert q(VALID), f"snapshot invalid after {label}"
    ms, v = api(READINESS)
    assert v == r_snap and ms <= MARGIN_MS, (label, ms)
done = [l for l, _ in NEGATIVE if l not in skipped]
print(f"ok  {len(done)} input writes each invalidate the snapshot, and both calls then compute and time out: " + "; ".join(done))
if skipped:
    print("NOTE the load holds no row for: " + "; ".join(skipped))
assert not (REQUIRED & set(skipped)), f"the load holds no row for a required case: {REQUIRED & set(skipped)}"
print(f"ok  {len(POSITIVE)} writes outside the inputs leave it valid and fast: " + "; ".join(l for l, _ in POSITIVE))
record()
write("truncate public.nst_gamelog_5v5_rates")
assert not q(VALID)
print("ok  TRUNCATE of an input table (nst_gamelog_5v5_rates) invalidates it (new relfilenode)")
record()
q(f"delete from public.ranking_readiness_rebaseline where season_id = {SEASON}")
assert not q(VALID)
assert api(READINESS, None)[1] == q(R_COMPUTE)
print("ok  the A-R4 rollback (delete the re-baseline row) invalidates it: readiness computes again (invalid_scope)")

# A guarded table that does not resolve raises (a constant null counter would never invalidate).
c = connect(); c.autocommit = False
cur = c.cursor()
cur.execute('alter table public."powerPlayCombinations" rename to k1_ppc_renamed')
try:
    cur.execute(f"select public.k1_rebaseline_guard({SEASON}, date '{LAST}', date '{DSTAR}')")
    raise AssertionError("guard did not raise for a missing table")
except psycopg2.errors.RaiseException as e:
    assert "k1_rebaseline_guard_missing_table" in str(e), e
c.rollback(); c.close()
print("ok  a guarded table that does not resolve (renamed) makes the guard raise k1_rebaseline_guard_missing_table")

# The real A-R4 v3 text at production scale (K-55): its duration against its own 100 s, and each verdict computed once.
import os, subprocess
fn_calls = lambda: dict(q("select coalesce(jsonb_object_agg(funcname, calls), '{}') from pg_stat_user_functions "
                          "where funcname in ('k1_readiness_compute', 'k1_input_check_compute', 'k1_rebaseline_guard')"))
q("select pg_stat_clear_snapshot()")
before = fn_calls()
env = dict(os.environ, PGOPTIONS="-c track_functions=all")
t = time.monotonic()
r = subprocess.run([f"{os.environ['PGBIN']}/psql", "-X", "-h", SOCK, "-U", "postgres", "-d", "base",
                    "-v", f"cutoff={DSTAR}", "-v", "approval_ref=fixture", "-v", f"fingerprint={fp}",
                    "-f", str(HERE / "A-R4-record-rebaseline.v3.sql")], env=env, capture_output=True, text=True)
ar4_ms = (time.monotonic() - t) * 1000
time.sleep(1.2)
q("select pg_stat_clear_snapshot()")
after = fn_calls()
delta = {k: after.get(k, 0) - before.get(k, 0) for k in ("k1_readiness_compute", "k1_input_check_compute", "k1_rebaseline_guard")}
err = next((l for l in r.stderr.splitlines() if "ERROR:" in l), "")[:200]
assert delta == {"k1_readiness_compute": 1, "k1_input_check_compute": 1, "k1_rebaseline_guard": 1}, (delta, err)
print(f"ok  A-R4 v3 (the real text, psql, owner) at production scale: {ar4_ms:.0f} ms here; the guard, readiness and the "
      f"input check each ran once ({delta}); outcome: {'committed' if r.returncode == 0 else 'refused by its own checks on this fixture: ' + err}. Projected at 34-116x: "
      f"{ar4_ms * 34 / 1000:.0f}-{ar4_ms * 116 / 1000:.0f} s against its 100 s statement limit")
q(f"delete from public.k1_rebaseline_check_snapshot where season_id = {SEASON}")
q(f"delete from public.ranking_readiness_rebaseline where season_id = {SEASON}")

# 3. The hold trigger.
q("insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref, "
  "verified_fingerprint) values (%s, %s::date, %s::date, 'TJ', 'fixture', %s)", SEASON, LAST, DSTAR, fp)
holds = lambda: q("select count(*) from public.ranking_readiness_rebaseline_holds")
for reason, want in (("input_check_unavailable", 0), ("stale_inputs", 1)):
    before = holds()
    write(f"insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, prior_cutoff) "
          f"values ({SEASON}, date '{DSTAR}', 'manual_pair', 'running', 'claim', date '{LAST}')")
    write(f"update public.ranking_publication_dispatches set status = 'blocked', reason = '{reason}', "
          f"finished_at = clock_timestamp() where target_date = date '{DSTAR}' and mode = 'manual_pair' and status = 'running'")
    assert holds() - before == want, (reason, holds() - before)
print("ok  hold trigger: a blocked input_check_unavailable records no hold; a blocked stale_inputs still records one")

# 4. Rollback and re-apply.
owner.cursor().execute((HERE / "rollback-v6.sql").read_text())
assert q(MD5) == step4_md5, (q(MD5), step4_md5)
assert q("select to_regclass('public.k1_rebaseline_check_snapshot') is null and "
         "to_regprocedure('public.k1_rebaseline_guard(integer,date,date)') is null and "
         "to_regprocedure('public.k1_rebaseline_snapshot(integer,date,date)') is null and "
         "to_regprocedure('public.k1_readiness_compute(integer,date,date)') is null and "
         "to_regprocedure('public.k1_input_check_compute(date)') is null")
owner.cursor().execute((HERE / "20261212090000_rankings_k1_input_check_rules.sql").read_text())
print(f"ok  rollback-v6.sql restores step 4's readiness, input check and hold trigger (md5 {step4_md5}) and drops v6's "
      "objects; v6 re-applies")
