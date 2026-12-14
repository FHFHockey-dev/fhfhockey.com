#!/usr/bin/env bash
# K-63: does Sustainability's b' (sustainability/p6r/s85-bprime/apply-prod-bprime.sql d39f6842: ledger row 20261212130000
# and capture_sustainability_score_cycle's proconfig) trip any K1 form or check? Offline; disposable PostgreSQL only.
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash k63-test.sh <RK-prime export holding supabase/migrations>
# Base: the K-37 apply-forms fixture (sealed premig harness, Supabase default privileges). Database f gets b' first
# (a stub capture function with config {search_path=pg_catalog}, then b''s own ALTER FUNCTION and ledger INSERT,
# extracted byte for byte from d39f6842); database c is the control without it. On both, in Thursday's and Saturday's
# order: APPLY-STEP2/3/4 each with MIG-VERIFY-STEPn, APPLY-V6 with MIG-VERIFY-V6, the G-R2c gate read (Dec 11), A-R7
# with MIG-VERIFY-AR7, then K-37's ROLLBACK-STEP3 and -STEP2. Every form must behave identically on f and c, every
# verify must give the same verdict, G-R2c must return equal G0-G6, and b''s row and proconfig must stay untouched.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
prestage=$(cd "$here/.." && pwd)
lane=$(cd "$prestage/.." && pwd)
kit="$lane/ebuild/g-r1-premig"
reb="$lane/rebaseline"
harness="$kit/gr1-premig-test.sh"
[ "$(shasum -a 256 "$harness" | cut -d' ' -f1)" = a03e81bf9ec8ee4d0422ab2f038bb632374eb655a02353e48c44137a644d65b5 ] \
  || { echo "gr1-premig-test.sh is not the sealed a03e81bf"; exit 1; }
mode=${2:-check}
base_setup=$(mktemp /tmp/k1-apply-setup.XXXXXX)
awk '/^set -euo pipefail$/{f=1;next} f{print} /^echo "ok  base is R/{exit}' "$harness" | sed '1,4d' > "$base_setup"
cd "$1"
source "$base_setup"
rm -f "$base_setup"
P=("${psql[@]}")
"${P[@]}" -d base -c "alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
  alter table supabase_migrations.schema_migrations add column statements text[], add column name text" >/dev/null
"${P[@]}" -d postgres -c "create database s1 template base" >/dev/null
prev=s1
for s in 2:20261201150000_rankings_atomic_pair_publication 3:20261207100000_rolling_stamp_integrity \
         4:20261207090000_rankings_k1_one_time_rebaseline; do
  n=${s%%:*}; f=${s#*:}
  "${P[@]}" -d postgres -c "create database s$n template $prev" >/dev/null
  "${P[@]}" -d "s$n" -f "supabase/migrations/$f.sql" -c "insert into supabase_migrations.schema_migrations (version) values ('${f%%_*}')" >/dev/null
  prev=s$n
done
echo "ok  R-prime fixture + Supabase default privileges; reference states s2..s4 = migration files by psql in packet order"
hits=$( { grep -c -iE "schema_migrations|proconfig|pg_proc|sustainability" "$prestage/ar4split/build_ar4split.py" "$prestage/ar4split/A-R4-SPLIT-READBACK.sql" \
  "$prestage/followup-v6/A-R4-record-rebaseline.v3.sql" "$prestage/followup-v6/20261212090000_rankings_k1_input_check_rules.sql" || true; } | awk -F: '{s+=$2} END {print s}')
[ "$hits" = 0 ] || { echo "A-R4 PRE/REC or v6's functions mention the ledger, pg_proc or proconfig"; exit 1; }
echo "ok  A-R4 PRE/REC (builder, v3 checks, readback) and every v6 function (compute, guard, snapshot, wrappers): no read of the ledger, pg_proc, proconfig or any sustainability object"
python3 -I - "$scratch" "$here" "$prestage" "$lane" <<'PY'
import hashlib, json, subprocess, sys
import psycopg2
sock, here, prestage, lane = sys.argv[1:5]
ev = lane.rsplit("/k1", 1)[0]
BP = f"{ev}/sustainability/p6r/s85-bprime/apply-prod-bprime.sql"
bp = open(BP).read()
assert hashlib.sha256(bp.encode()).hexdigest().startswith("d39f6842"), "b' form is not d39f6842"
a = bp.index("ALTER FUNCTION public.capture_sustainability_score_cycle"); b = bp.index("']);\n", a) + len("']);\n")
bprime = bp[a:b]
assert bprime.count("insert into supabase_migrations.schema_migrations") == 1
CLOCK = "v_now constant timestamptz := pg_catalog.now();"
def connect(db):
    c = psycopg2.connect(host=sock, dbname=db, user="postgres"); c.autocommit = True; c.set_client_encoding("UTF8"); return c
admin = connect("postgres")
def one(db, q):
    c = connect(db); cur = c.cursor(); cur.execute(q); r = cur.fetchone(); c.close(); return r[0] if r else None
def run(db, text):
    c = connect(db)
    try:
        c.cursor().execute(text); return "ok"
    except psycopg2.Error as e:
        return e.diag.message_primary
    finally:
        c.close()
def timed(path, at):
    t = open(path).read(); assert t.count(CLOCK) == 1, path
    return t.replace(CLOCK, f"v_now constant timestamptz := timestamptz '{at}';")
def read(db, path):
    c = connect(db); cur = c.cursor(); cur.execute(open(path).read())
    row = dict(zip([d.name for d in cur.description], cur.fetchone())); c.close(); return row
def judge(cmd, row):
    p = f"{sock}/r.json"; json.dump([row], open(p, "w"), default=str)
    r = subprocess.run([sys.executable, "-I"] + cmd + [p], capture_output=True, text=True)
    v = json.loads(r.stdout); return r.returncode, v.get("verdict")
def foreign(db):
    return one(db, """select jsonb_build_object('ledger', (select count(*) from supabase_migrations.schema_migrations where version = '20261212130000'),
      'config', (select proconfig::text from pg_proc where oid = 'public.capture_sustainability_score_cycle(date,integer,text)'::regprocedure))""")
for db in ("f", "c"):
    admin.cursor().execute(f"create database {db} template base")
run("f", "create function public.capture_sustainability_score_cycle(date, integer, text) returns jsonb language sql "
         "security definer set search_path = pg_catalog as $$ select '{}'::jsonb $$")
assert run("f", bprime) == "ok"
want = {"ledger": 1, "config": "{search_path=pg_catalog,statement_timeout=30s}"}
assert foreign("f") == want, foreign("f")
print(f"ok  f: b''s ALTER FUNCTION and ledger INSERT (byte for byte from d39f6842) applied: {want}; c: control without it")
AF, MV, FV = f"{prestage}/applyforms", f"{prestage}/migverify", f"{prestage}/followup-v6/forms"
STEPS = [("APPLY-STEP2.sql", "2026-12-10 13:15Z", "step2"), ("APPLY-STEP3.sql", "2026-12-10 13:55Z", "step3"),
         ("APPLY-STEP4.sql", "2026-12-10 13:58Z", "step4")]
for form, at, step in STEPS:
    res = {db: run(db, timed(f"{AF}/{form}", at)) for db in ("f", "c")}
    ver = {db: judge([f"{MV}/check_mig_verify.py", step], read(db, f"{MV}/MIG-VERIFY-STEP{step[-1]}.sql")) for db in ("f", "c")}
    assert res == {"f": "ok", "c": "ok"} and ver["f"] == ver["c"] == (0, "VERIFIED"), (form, res, ver)
    print(f"ok  {form} applies on f and c; MIG-VERIFY-STEP{step[-1]} VERIFIED on both")
res = {db: run(db, timed(f"{FV}/APPLY-V6.sql", "2026-12-10 14:30Z")) for db in ("f", "c")}
ver = {db: judge([f"{FV}/check_v6_verify.py"], read(db, f"{FV}/MIG-VERIFY-V6.sql")) for db in ("f", "c")}
assert res == {"f": "ok", "c": "ok"} and ver["f"] == ver["c"] == (0, "VERIFIED"), (res, ver)
print("ok  APPLY-V6 (3.11) applies on f and c; MIG-VERIFY-V6 (3.12) VERIFIED on both")
g = {db: read(db, f"{prestage}/gr2connector/G-R2-CONNECTOR-2026-12-11.sql") for db in ("f", "c")}
norm = lambda r: json.loads(json.dumps({k: v for k, v in r.items() if k.startswith("g")}, default=str))
assert norm(g["f"]) == norm(g["c"]), "G-R2c differs with b'"
pins = f"{FV}/pins-gr2-after-v6.json"
vg = {db: judge([f"{prestage}/gr2connector/check_gr2c.py", "2026-12-11", pins], g[db]) for db in ("f", "c")}
assert vg["f"] == vg["c"]
print(f"ok  G-R2c (Dec 11): G0-G6 equal on f and c (G0 migrations {g['f']['g0']['migrations']}); check_gr2c the same verdict on both {vg['f']}")
res = {db: run(db, timed(f"{prestage}/ar7form/A-R7-RETIRE-REBASELINE.sql", "2026-12-12 15:00Z")) for db in ("f", "c")}
ver = {db: judge([f"{prestage}/ar7form/check_ar7_verify.py"], read(db, f"{prestage}/ar7form/MIG-VERIFY-AR7.sql")) for db in ("f", "c")}
assert res == {"f": "ok", "c": "ok"} and ver["f"] == ver["c"] == (0, "RETIRED"), (res, ver)
print("ok  A-R7 retires on f and c; MIG-VERIFY-AR7 RETIRED on both")
res = {db: [run(db, timed(f"{AF}/ROLLBACK-STEP{n}.sql", "2026-12-13 12:00Z")) for n in (3, 2)] for db in ("f", "c")}
assert res == {"f": ["ok", "ok"], "c": ["ok", "ok"]}, res
print("ok  K-37 ROLLBACK-STEP3 then -STEP2 succeed on f and c")
assert foreign("f") == want
assert one("f", "select array_agg(version order by version) from supabase_migrations.schema_migrations where version like '202612%'") == ["20261212130000"]
print("ok  b''s ledger row and proconfig are untouched by every K1 form; the only December row left on f is 20261212130000")
PY
echo "K-63 test passed on $("${P[@]}" -d postgres -At -c 'select version()' | cut -d' ' -f1-2)."
