#!/usr/bin/env bash
# Offline proof of v6's connector forms (K-55). Disposable PostgreSQL over a Unix socket only.
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash forms-v6-test.sh <RK-prime export holding supabase/migrations> [build]
# Base: as ../../followup-v5/followup-test.sh (the sealed premig fixture, Supabase's default privileges, the ledger's
# statements and name columns), steps 2-4 by psql (s4). Measures the state document on s4 (before) and on s4 + v6
# (after) into pins-v6.json, builds the forms with those pins, and proves: they regenerate byte for byte; apply gives
# exactly the after state and VERIFIED; refusals (second apply, before step 4, the two windows, service_role, one source
# byte, a hand-changed function) change nothing; rollback restores exactly steps 2-4's state; apply again; rollback
# order with the sealed K-37 forms.
set -euo pipefail
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd)
prestage=$(cd "$here/../.." && pwd)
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

out="$scratch/v6f"; mkdir "$out"
"${P[@]}" -d postgres -c "create database probe template s4" >/dev/null
"${P[@]}" -d probe -v ON_ERROR_STOP=1 -f "$here/../20261212090000_rankings_k1_input_check_rules.sql" >/dev/null
state_sql=$(python3 -I -c 'import sys; sys.path.insert(0, sys.argv[1]); import importlib.util as u
s = u.spec_from_file_location("b", sys.argv[1] + "/build_forms_v6.py"); m = u.module_from_spec(s); s.loader.exec_module(m); print(m.STATE)' "$here")
before=$("${P[@]}" -d s4 -At -c "select $state_sql")
after=$("${P[@]}" -d probe -At -c "select $state_sql")
python3 -I -c 'import json,sys; print(json.dumps({"before": json.loads(sys.argv[1]), "after": json.loads(sys.argv[2])}, indent=1, sort_keys=True))' \
  "$before" "$after" > "$out/pins-v6.json"
python3 -I "$here/build_forms_v6.py" "$out/pins-v6.json" "$out" >/dev/null
gr2=$(python3 -I -c 'import json,sys; p=json.load(open(sys.argv[1])); a=json.load(open(sys.argv[2]))["after"]
p["inputCheckMd5"]=a["public.read_k1_rebaseline_input_check(date)"]["md5"]; p["readinessMd5"]=a["public.read_rankings_publication_readiness(integer,date,date)"]["md5"]
print(json.dumps(p))' "$post_kit/pins.json" "$out/pins-v6.json")
echo "$gr2" > "$out/pins-gr2-after-v6.json"
for f in pins-v6.json pins-gr2-after-v6.json APPLY-V6.sql ROLLBACK-V6.sql MIG-VERIFY-V6.sql; do
  if [ "$mode" = build ]; then cp "$out/$f" "$here/$f"; fi
  cmp -s "$out/$f" "$here/$f" || { echo "$f does not regenerate byte for byte"; exit 1; }
done
echo "ok  pins-v6.json, pins-gr2-after-v6.json and the three forms regenerate byte for byte (G-R2 after v6: $gr2)"

python3 -I - "$scratch" "$here" "$prestage" <<'PY'
import json, subprocess, sys
import psycopg2
sock, here, prestage = sys.argv[1:4]
K1 = ("20261201150000", "20261207100000", "20261207090000", "20261205130000", "20261212090000")
pins = json.load(open(f"{here}/pins-v6.json"))
STATE = subprocess.run([sys.executable, "-I", "-c", "import importlib.util as u, sys\ns = u.spec_from_file_location('b', sys.argv[1]); m = u.module_from_spec(s); s.loader.exec_module(m); print(m.STATE)",
                        f"{here}/build_forms_v6.py"], capture_output=True, text=True, check=True).stdout.strip()
def connect(db):
    c = psycopg2.connect(host=sock, dbname=db, user="postgres"); c.autocommit = True; return c
admin = connect("postgres")
def fresh(name, template="s4"):
    admin.cursor().execute(f"create database {name} template {template}")
    return connect(name)
def state(c):
    cur = c.cursor()
    cur.execute("select coalesce(array_agg(version order by version), '{}') from supabase_migrations.schema_migrations "
                "where version in %s", (K1,))
    ledger = cur.fetchone()[0]
    cur.execute(f"select {STATE}")
    return ledger, cur.fetchone()[0]
def form(name, at):
    text = open(f"{here}/{name}").read()
    old = "v_now constant timestamptz := pg_catalog.now();"
    assert text.count(old) == 1
    return text.replace(old, f"v_now constant timestamptz := timestamptz '{at}';")
def run(c, name, at="2026-12-10 14:30Z", text=None):
    try:
        c.cursor().execute(text or form(name, at)); return "ok"
    except psycopg2.Error as e:
        return e.diag.message_primary.split(":")[0]
def verify(c):
    cur = c.cursor(); cur.execute(open(f"{here}/MIG-VERIFY-V6.sql").read())
    names = [d.name for d in cur.description]; row = dict(zip(names, cur.fetchone())); cur.execute("rollback")
    p = f"{sock}/verify.json"; json.dump([row], open(p, "w"), default=str)
    r = subprocess.run([sys.executable, "-I", f"{here}/check_v6_verify.py", p], capture_output=True, text=True)
    return json.loads(r.stdout)["verdict"], r.returncode
def ok(cond, msg):
    if not cond: raise SystemExit(f"FAILED: {msg}")
    print(f"ok  {msg}")
three = ["20261201150000", "20261207090000", "20261207100000"]
four = sorted(three + ["20261212090000"])
A, B = pins["after"], pins["before"]

# The pinned after state, read as plain facts.
svc = lambda f: (A[f]["anon"], A[f]["authenticated"], A[f]["service_role"]) == (False, False, True)
ok(all(svc(f) for f in ("public.read_k1_rebaseline_input_check(date)", "public.read_rankings_publication_readiness(integer,date,date)",
                        "public.k1_input_check_compute(date)", "public.k1_readiness_compute(integer,date,date)",
                        "public.k1_rebaseline_snapshot(integer,date,date)"))
   and (A["public.k1_rebaseline_guard(integer,date,date)"]["anon"], A["public.k1_rebaseline_guard(integer,date,date)"]["authenticated"],
        A["public.k1_rebaseline_guard(integer,date,date)"]["service_role"]) == (False, False, False)
   and A["public.k1_rebaseline_check_snapshot"] == {"exists": True, "rls": True, "anon": False, "authenticated": False, "service_role": False},
   "after state: wrappers, compute and snapshot functions EXECUTE by service_role only; the guard by none; the snapshot table RLS on, no API-role privilege")
ok(all(B[f]["md5"] is None for f in ("public.k1_input_check_compute(date)", "public.k1_readiness_compute(integer,date,date)",
                                     "public.k1_rebaseline_guard(integer,date,date)", "public.k1_rebaseline_snapshot(integer,date,date)"))
   and B["public.k1_rebaseline_check_snapshot"]["exists"] is False
   and B["public.read_k1_rebaseline_input_check(date)"]["md5"] == "e27e75ad263ed6971b44ae92042f7a15"
   and B["public.read_rankings_publication_readiness(integer,date,date)"]["md5"] == "aef0e5c2046b9e6153997deda858af18",
   "before state: steps 2-4 (G-R2's two md5s), none of v6's new objects")
c = fresh("a1")
cur = c.cursor()
ok(verify(c) == ("DIFFERS", 2), "before v6, MIG-VERIFY-V6 says DIFFERS (exit 2)")
ok(run(c, "APPLY-V6.sql") == "ok" and state(c) == (four, A), "apply form: ledger gains 20261212090000; state = the after pins")
for f in ("public.read_k1_rebaseline_input_check(date)", "public.read_rankings_publication_readiness(integer,date,date)"):
    cur.execute(f"select pg_get_functiondef('{f}'::regprocedure) ~ 'SET statement_timeout TO ''60s'''")
    ok(cur.fetchone()[0], f"{f.split('(')[0]} carries SET statement_timeout TO '60s' (b' inside v6)")
ok(verify(c) == ("VERIFIED", 0), "MIG-VERIFY-V6: VERIFIED (exit 0)")
ok(run(c, "APPLY-V6.sql") == "k1_apply_v6_ledger_state" and state(c) == (four, A), "a second apply is refused, nothing changes")
c3 = fresh("a3", "s3"); before = state(c3)
ok(run(c3, "APPLY-V6.sql") == "k1_apply_v6_ledger_state" and state(c3) == before, "an apply before step 4 is refused, nothing changes")
c2 = fresh("a2"); before = state(c2)
ok(run(c2, "APPLY-V6.sql", "2026-12-10 13:45Z") == "k1_apply_v6_window" and state(c2) == before, "an apply at 13:45Z is refused, nothing changes")
ok(run(c2, "APPLY-V6.sql", "2026-12-11 10:30Z") == "k1_apply_v6_window", "an apply at 10:30Z is refused")
ok(run(c2, "APPLY-V6.sql", "2026-12-13 08:30Z") == "k1_apply_v6_window", "an apply on Sunday 08:30Z is refused")
c2.cursor().execute("set role service_role")
ok(run(c2, "APPLY-V6.sql") == "k1_apply_v6_role", "an apply as service_role is refused")
c2.cursor().execute("reset role")
bad = form("APPLY-V6.sql", "2026-12-10 14:30Z").replace("v6 (K-51/K-52, Dec 9)", "v6 (K-51/K-52,  Dec 9)", 1)
ok(run(c2, None, text=bad) == "k1_apply_v6_source" and state(c2) == before, "one byte changed in the source is refused (k1_apply_v6_source), nothing changes")
c2.cursor().execute("alter function public.read_k1_rebaseline_input_check(date) set statement_timeout = '60s'")
before = state(c2)
ok(run(c2, "APPLY-V6.sql") == "k1_apply_v6_state_before" and state(c2) == before,
   "a hand-changed function (ALTER FUNCTION ... SET on step 4's input check) is refused (state_before), nothing changes")
ok(run(c, "ROLLBACK-V6.sql") == "ok" and state(c) == (three, B), "rollback form: the ledger row goes; state = steps 2-4 exactly")
ok(verify(c) == ("DIFFERS", 2), "after the rollback, MIG-VERIFY-V6 says DIFFERS")
ok(run(c, "ROLLBACK-V6.sql") == "k1_rollback_v6_ledger_state", "a second rollback is refused")
ok(run(c, "APPLY-V6.sql") == "ok" and verify(c) == ("VERIFIED", 0), "after the rollback v6 applies and verifies again")

def k37(c, name, at="2026-12-11 14:30Z"):
    text = open(f"{prestage}/applyforms/{name}").read()
    old = "v_now constant timestamptz := pg_catalog.now();"
    assert text.count(old) == 1
    return run(c, None, text=text.replace(old, f"v_now constant timestamptz := timestamptz '{at}';"))
c = fresh("ro_good")
ok(run(c, "APPLY-V6.sql") == "ok", "rollback order: v6 applied on s4")
r = [run(c, "ROLLBACK-V6.sql"), k37(c, "ROLLBACK-STEP3.sql"), k37(c, "ROLLBACK-STEP4.sql"), k37(c, "ROLLBACK-STEP2.sql")]
ok(r == ["ok"] * 4 and state(c)[0] == [], f"rollback order: ROLLBACK-V6, then K-37's 3, 4, 2: {r}; K1 ledger empty")
c = fresh("ro_bad")
run(c, "APPLY-V6.sql")
r = [k37(c, "ROLLBACK-STEP3.sql"), run(c, "ROLLBACK-V6.sql")]
ok(r[1] == "k1_rollback_v6_ledger_state", f"wrong order: after K-37's step 3 rollback, ROLLBACK-V6 is refused ({r})")
r4 = k37(c, "ROLLBACK-STEP4.sql")
print(f"note: wrong order, then K-37's step 4 rollback: {r4}; ledger {state(c)[0]} (v6 goes first, as planned)")
PY
echo "v6 forms test passed on $("${P[@]}" -d postgres -At -c 'select version()' | cut -d' ' -f1-2)."
