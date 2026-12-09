#!/usr/bin/env bash
# Offline proof of A-R7's guarded form (K-57, G3). Disposable PostgreSQL over a Unix socket only.
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash ar7-test.sh <RK-prime export holding supabase/migrations> [nodefpriv]
# Base: as ../followup-v6/forms/forms-v6-test.sh (sealed premig fixture, Supabase's default privileges unless
# K1_NO_DEFAULT_PRIVS=1, ledger columns, steps 2-4 by psql = s4), then v6 by its APPLY-V6 form, a recorded re-baseline
# row, a snapshot and a hold (A-R5's aftermath). Proves: the forms regenerate byte for byte; MIG-VERIFY-AR7 says
# NOT_RETIRED before; refusals (v6 absent, the three windows, service_role, a running dispatch, a hand-changed v6
# function, one source byte) change nothing; A-R7 then retires: K1 ledger exactly steps 2 and 3, readiness md5 the
# shipped e0784708, every re-baseline/hold/input-check/v6 object gone, steps 2 and 3 intact, MIG-VERIFY-AR7 RETIRED;
# a second run is refused; and K-37's ROLLBACK-STEP3 then ROLLBACK-STEP2 still unwind the rest.
set -euo pipefail
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd)
prestage=$(cd "$here/.." && pwd)
lane=$(cd "$prestage/.." && pwd)
kit="$lane/ebuild/g-r1-premig"
harness="$kit/gr1-premig-test.sh"
[ "$(shasum -a 256 "$harness" | cut -d' ' -f1)" = a03e81bf9ec8ee4d0422ab2f038bb632374eb655a02353e48c44137a644d65b5 ] \
  || { echo "gr1-premig-test.sh is not the sealed a03e81bf"; exit 1; }
mode=${2:-check}
base_setup=$(mktemp /tmp/k1-v6f-setup.XXXXXX)
awk '/^set -euo pipefail$/{f=1;next} f{print} /^echo "ok  base is R/{exit}' "$harness" | sed '1,4d' > "$base_setup"
post_kit=$(cd "$lane/ebuild/g-r1" && pwd)
reb="$lane/rebaseline"
cd "$1"
source "$base_setup"
rm -f "$base_setup"
P=("${psql[@]}")
# K1_NO_DEFAULT_PRIVS=1: the same proof without the emulated Supabase default privileges; the pins must not move.
if [ -z "${K1_NO_DEFAULT_PRIVS:-}" ]; then
  "${P[@]}" -d base -c "alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role" >/dev/null
  echo "ok  emulated Supabase default privileges for postgres in public"
else
  [ "$mode" = check ] || { echo "build only with the default privileges"; exit 1; }
  echo "ok  WITHOUT the emulated default privileges (K1_NO_DEFAULT_PRIVS=1)"
fi
"${P[@]}" -d base -c "alter table supabase_migrations.schema_migrations add column statements text[], add column name text" >/dev/null
"${P[@]}" -d postgres -c "create database s1 template base" >/dev/null
prev=s1
for s in 2:20261201150000_rankings_atomic_pair_publication 3:20261207100000_rolling_stamp_integrity \
         4:20261207090000_rankings_k1_one_time_rebaseline; do
  n=${s%%:*}; f=${s#*:}
  "${P[@]}" -d postgres -c "create database s$n template $prev" >/dev/null
  "${P[@]}" -d "s$n" -f "supabase/migrations/$f.sql" -c "insert into supabase_migrations.schema_migrations (version) values ('${f%%_*}')" >/dev/null
  prev=s$n
done
fnmd5() { "${P[@]}" -d "$1" -At -c "select md5(pg_get_functiondef('$2'::regprocedure))"; }
[ "$(fnmd5 s4 'public.read_k1_rebaseline_input_check(date)')" = e27e75ad263ed6971b44ae92042f7a15 ] \
  && [ "$(fnmd5 s4 'public.read_rankings_publication_readiness(integer,date,date)')" = aef0e5c2046b9e6153997deda858af18 ] \
  || { echo "s4 is not the post-kit pins (G-R2 pins.json)"; exit 1; }
echo "ok  R-prime fixture; s4 = steps 2-4 by psql; input check e27e75ad and readiness aef0e5c2 (G-R2 pins)"
out="$scratch/ar7"; mkdir "$out"
python3 -I "$here/build_ar7.py" "$out" >/dev/null
for f in A-R7-RETIRE-REBASELINE.sql MIG-VERIFY-AR7.sql; do
  if [ "$mode" = build ]; then cp "$out/$f" "$here/$f"; fi
  cmp -s "$out/$f" "$here/$f" || { echo "$f does not regenerate byte for byte"; exit 1; }
done
echo "ok  A-R7-RETIRE-REBASELINE.sql and MIG-VERIFY-AR7.sql regenerate byte for byte"
python3 -I - "$scratch" "$here" "$prestage" <<'PY'
import json, subprocess, sys
import psycopg2
sock, here, prestage = sys.argv[1:4]
fh = f"{prestage}/followup-v6/forms"
K1 = ("20261201150000", "20261207100000", "20261207090000", "20261205130000", "20261212090000")
def connect(db):
    c = psycopg2.connect(host=sock, dbname=db, user="postgres"); c.autocommit = True; return c
admin = connect("postgres")
def fresh(name, template):
    admin.cursor().execute(f"create database {name} template {template}"); return connect(name)
def q(c, sql):
    cur = c.cursor(); cur.execute(sql); return cur.fetchone()[0] if cur.description else None
def timed(path, at):
    t = open(path).read(); old = "v_now constant timestamptz := pg_catalog.now();"
    assert t.count(old) == 1; return t.replace(old, f"v_now constant timestamptz := timestamptz '{at}';")
def run(c, text):
    try:
        c.cursor().execute(text); return "ok"
    except psycopg2.Error as e:
        return e.diag.message_primary.split(":")[0]
AT = "2026-12-12 15:00Z"  # Saturday afternoon
ar7 = lambda at=AT: timed(f"{here}/A-R7-RETIRE-REBASELINE.sql", at)
def ledger(c):
    return q(c, f"select coalesce(array_agg(version order by version), '{{}}') from supabase_migrations.schema_migrations where version in {K1}")
def verify(c):
    cur = c.cursor(); cur.execute(open(f"{here}/MIG-VERIFY-AR7.sql").read())
    names = [d.name for d in cur.description]; row = dict(zip(names, cur.fetchone())); cur.execute("rollback")
    p = f"{sock}/v.json"; json.dump([row], open(p, "w"), default=str)
    r = subprocess.run([sys.executable, "-I", f"{here}/check_ar7_verify.py", p], capture_output=True, text=True)
    return json.loads(r.stdout)["verdict"], r.returncode
def ok(cond, msg):
    if not cond: raise SystemExit(f"FAILED: {msg}")
    print(f"ok  {msg}")
def snap(c):
    return (ledger(c), q(c, "select md5(pg_get_functiondef('public.read_rankings_publication_readiness(integer,date,date)'::regprocedure))"),
            q(c, "select to_regclass('public.ranking_readiness_rebaseline') is not null and to_regclass('public.k1_rebaseline_check_snapshot') is not null"))

s4 = connect("s4")
ok(run(s4, timed(f"{fh}/APPLY-V6.sql", "2026-12-10 14:30Z")) == "ok", "v6 applied on s4 by its APPLY-V6 form (template v6)")
fp = q(s4, "select public.k1_input_check_compute('2026-12-11')->>'fingerprint'")
s4.cursor().execute(f"""insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref, verified_fingerprint)
  values (20262027, '2026-11-19', '2026-12-11', 'TJ', 'fixture', '{fp}');
insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness, input_check, guard)
  values (20262027, '2026-11-19', '2026-12-11', '{{"status":"ready"}}', '{{"status":"clean"}}', public.k1_rebaseline_guard(20262027, '2026-11-19', '2026-12-11'));
insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, prior_cutoff)
  values (20262027, '2026-12-11', 'manual_pair', 'running', 'claim', '2026-11-19');
update public.ranking_publication_dispatches set status = 'blocked', reason = 'stale_inputs', finished_at = clock_timestamp()
  where target_date = '2026-12-11' and status = 'running'""")
ok(q(s4, "select count(*) from public.ranking_readiness_rebaseline_holds") == 1, "A-R5's aftermath: a re-baseline row, a snapshot and one hold (a blocked stale_inputs)")
s4.close()
admin.cursor().execute("create database v6 template s4")

c = fresh("a1", "v6"); before = snap(c)
ok(verify(c) == ("NOT_RETIRED", 3), "MIG-VERIFY-AR7 before A-R7: NOT_RETIRED (exit 3)")
cs4 = fresh("a_s4", "s3")
ok(run(cs4, ar7()) == "k1_ar7_ledger_state", "on steps 2-3 only (v6 and step 4 never applied): refused (ledger_state)")
for at in ("2026-12-12 13:45Z", "2026-12-12 10:30Z", "2026-12-13 08:30Z"):
    ok(run(c, ar7(at)) == "k1_ar7_window" and snap(c) == before, f"at {at}: refused (window), nothing changes")
c.cursor().execute("set role service_role")
ok(run(c, ar7()) == "k1_ar7_role", "as service_role: refused")
c.cursor().execute("reset role")
c.cursor().execute("insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, prior_cutoff) values (20262027, '2026-12-12', 'manual_pair', 'running', 'claim', '2026-11-19')")
ok(run(c, ar7()) == "k1_ar7_dispatch_in_flight" and snap(c) == before, "with a running dispatch: refused, nothing changes")
c.cursor().execute("delete from public.ranking_publication_dispatches where target_date = '2026-12-12'")
c.cursor().execute("alter function public.k1_rebaseline_guard(integer,date,date) set work_mem = '8MB'")
ok(run(c, ar7()) == "k1_ar7_v6_state" and snap(c) == before, "a hand-changed v6 function: refused (v6_state), nothing changes")
c.cursor().execute("alter function public.k1_rebaseline_guard(integer,date,date) reset work_mem")
bad = ar7().replace("drop table public.ranking_readiness_rebaseline;", "drop table  public.ranking_readiness_rebaseline;", 1)
ok(run(c, bad) == "k1_ar7_source" and snap(c) == before, "one source byte changed: refused (source), nothing changes")
ok(run(c, ar7()) == "ok", "A-R7: ok")
ok(ledger(c) == ["20261201150000", "20261207100000"], "K1 ledger exactly steps 2 and 3")
ok(q(c, "select md5(pg_get_functiondef('public.read_rankings_publication_readiness(integer,date,date)'::regprocedure))") == "e0784708949e33c198af29d449deb215",
   "readiness is the shipped e0784708 again")
ok(q(c, "select count(*) from pg_trigger where tgname like 'ranking_dispatch_k1_rebaseline%'") == 0
   and q(c, "select to_regclass('public.ranking_readiness_rebaseline_holds') is null and to_regclass('public.k1_rebaseline_check_snapshot') is null"),
   "re-baseline, hold and v6 objects gone, including the hold triggers and the snapshot table (with their rows)")
ok(verify(c) == ("RETIRED", 0), "MIG-VERIFY-AR7: RETIRED (exit 0)")
ok(run(c, ar7()) == "k1_ar7_ledger_state", "a second A-R7 is refused (ledger_state)")
def k37(c, name, at="2026-12-13 12:00Z"):
    return run(c, timed(f"{prestage}/applyforms/{name}", at))
ok([k37(c, "ROLLBACK-STEP3.sql"), k37(c, "ROLLBACK-STEP2.sql")] == ["ok", "ok"] and ledger(c) == [],
   "afterwards K-37's ROLLBACK-STEP3 then ROLLBACK-STEP2 still unwind the rest; K1 ledger empty")
PY
echo "A-R7 form test passed on $("${P[@]}" -d postgres -At -c 'select version()' | cut -d' ' -f1-2)."
