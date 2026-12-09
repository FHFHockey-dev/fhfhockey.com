#!/usr/bin/env bash
# Offline proof of the one-statement G-R2 connector form (K-61). Disposable PostgreSQL over a Unix socket only.
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash gr2c-test.sh <RK-prime export holding supabase/migrations>
# Proves: (1) the sealed psql-kit test ../gr2kit/gr2kit-test.sh still reproduces its sealed receipt gr2kit-pg<v>.txt
# line for line; (2) the connector forms for Dec 11 and Dec 12 regenerate byte for byte, and each carries the kit's
# seven statements byte for byte; (3) on the sealed premig fixture with steps 2-4 and v6 applied (by psql, as s4 is
# built), the kit (psql, as service_role) and the connector form (one message, as postgres) return equal values for
# every G (G3's fingerprint included), and check_gr1 gate (kit) and check_gr2c.py (form) give the same verdict, holds
# and fingerprint with v6's pins, with and without a fingerprint argument; (4) the checker refuses (exit 1) the form
# sent without its 115 s line (echo check), a result as service_role, and a malformed row.
set -euo pipefail
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd)
prestage=$(cd "$here/.." && pwd)
lane=$(cd "$prestage/.." && pwd)
v=$("${PGBIN:-$(pg_config --bindir)}/postgres" --version | sed -E 's/.* ([0-9]+)\..*/\1/')
sealed_out=$(mktemp /tmp/k1-gr2c-sealed.XXXXXX)
bash "$prestage/gr2kit/gr2kit-test.sh" "$1" > "$sealed_out" 2>&1
diff <(grep -v "passed on PostgreSQL" "$sealed_out") <(grep -v -e "passed on PostgreSQL" -e "^exit 0$" "$prestage/gr2kit/gr2kit-pg$v.txt") >/dev/null \
  || { echo "the sealed kit test no longer reproduces gr2kit-pg$v.txt"; diff "$sealed_out" "$prestage/gr2kit/gr2kit-pg$v.txt" | head; exit 1; }
rm -f "$sealed_out"
echo "ok  the sealed psql-kit test still reproduces gr2kit-pg$v.txt line for line"
kit="$lane/ebuild/g-r1-premig"
harness="$kit/gr1-premig-test.sh"
[ "$(shasum -a 256 "$harness" | cut -d' ' -f1)" = a03e81bf9ec8ee4d0422ab2f038bb632374eb655a02353e48c44137a644d65b5 ] \
  || { echo "gr1-premig-test.sh is not the sealed a03e81bf"; exit 1; }
base_setup=$(mktemp /tmp/k1-gr2c-setup.XXXXXX)
awk '/^set -euo pipefail$/{f=1;next} f{print} /^echo "ok  base is R/{exit}' "$harness" | sed '1,4d' > "$base_setup"
kit=$(cd "$kit" && pwd); reb=$(cd "$lane/rebaseline" && pwd)
cd "$1"
reb=$(cd "$lane/rebaseline" && pwd); source "$base_setup"
rm -f "$base_setup"
P=("${psql[@]}")
for d in 2026-12-11 2026-12-12; do
  python3 -I "$here/build_gr2c.py" $d "$scratch/c" >/dev/null
  cmp -s "$scratch/c/G-R2-CONNECTOR-$d.sql" "$here/G-R2-CONNECTOR-$d.sql" || { echo "G-R2-CONNECTOR-$d.sql does not regenerate"; exit 1; }
done
echo "ok  G-R2-CONNECTOR-2026-12-11.sql and -12.sql regenerate byte for byte (each carries the sealed kit's seven statements verbatim)"
"${P[@]}" -d postgres -c "create database t0 template base" >/dev/null
for f in 20261201150000_rankings_atomic_pair_publication 20261207100000_rolling_stamp_integrity \
         20261207090000_rankings_k1_one_time_rebaseline; do
  "${P[@]}" -d t0 -f "supabase/migrations/$f.sql" -c "insert into supabase_migrations.schema_migrations (version) values ('${f%%_*}')" >/dev/null
done
"${P[@]}" -d t0 -f "$prestage/followup-v6/20261212090000_rankings_k1_input_check_rules.sql" \
  -c "insert into supabase_migrations.schema_migrations (version) values ('20261212090000')" >/dev/null
echo "ok  fixture: sealed premig base, steps 2-4 and v6 applied, ledger rows recorded"
for d in 2026-12-11 2026-12-12; do
  "${P[@]}" -d t0 -f "$prestage/gr2kit/G-R2-$d.sql" > "$scratch/kit-$d.txt"
  python3 -I - "$scratch" "$here" "$lane" "$prestage" "$d" "$scratch" <<'PY'
import importlib.util, json, subprocess, sys
import psycopg2
sock, here, lane, prestage, d, scratch = sys.argv[1:7]
pins = f"{prestage}/followup-v6/forms/pins-gr2-after-v6.json"
def run_form(text, role=None):
    c = psycopg2.connect(host=sock, dbname="t0", user="postgres"); c.autocommit = True
    cur = c.cursor()
    if role: cur.execute(f"set role {role}")
    cur.execute(text)
    names = [x.name for x in cur.description]; row = dict(zip(names, cur.fetchone())); c.close()
    return row
form = open(f"{here}/G-R2-CONNECTOR-{d}.sql").read()
row = run_form(form)
res = f"{scratch}/form-{d}.json"; json.dump([row], open(res, "w"), default=str)
spec = importlib.util.spec_from_file_location("g", f"{lane}/ebuild/g-r1/check_gr1.py")
g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)
kit = g.values(open(f"{scratch}/kit-{d}.txt").read())
con = {t: json.loads(json.dumps(row[t.lower()], default=str)) for t in g.TAGS}
diff = [t for t in g.TAGS if json.loads(json.dumps(kit[t], default=str)) != con[t]]
assert not diff, f"values differ for {diff}"
fp = kit["G3"].get("fingerprint")
assert fp and fp == con["G3"].get("fingerprint")
def verdict(cmd):
    r = subprocess.run([sys.executable, "-I"] + cmd, capture_output=True, text=True)
    return r.returncode, json.loads(r.stdout)
first = None
for extra in ([], [fp], ["d" * 64]):
    a = verdict([f"{lane}/ebuild/g-r1/check_gr1.py", "gate", d, pins, f"{scratch}/kit-{d}.txt"] + extra)
    b = verdict([f"{here}/check_gr2c.py", d, pins, res] + extra)
    assert a == b, (a, b)
    first = first if extra else a
print(f"ok  {d}: kit (psql, service_role) and connector form (one message, postgres) equal on G0-G6; fingerprint "
      f"{fp[:12]}... in both; check_gr1 gate and check_gr2c agree with no, the same and another fingerprint "
      f"(no fingerprint: {first[1]['verdict']}, exit {first[0]}, holds {[h[:50] for h in first[1]['hold']]}, from the fixture's readiness)")
nolimit = "\n".join(l for l in form.splitlines() if not l.startswith("set local statement_timeout")) + "\n"
json.dump([run_form(nolimit)], open(f"{scratch}/nl.json", "w"), default=str)
rc, out = verdict([f"{here}/check_gr2c.py", d, pins, f"{scratch}/nl.json"])
assert rc == 1 and "stmt_timeout" in out["malformed"], out
try:
    sr = run_form(form, "service_role")
    json.dump([sr], open(f"{scratch}/sr.json", "w"), default=str)
    rc, out = verdict([f"{here}/check_gr2c.py", d, pins, f"{scratch}/sr.json"])
    assert rc == 1 and "run_as" in out["malformed"], out
    why = "the checker refuses run_as service_role"
except psycopg2.Error as e:
    why = f"the read itself fails ({e.diag.message_primary[:50]})"
row2 = dict(row); row2.pop("g3")
json.dump([row2], open(f"{scratch}/bad.json", "w"), default=str)
rc, _ = verdict([f"{here}/check_gr2c.py", d, pins, f"{scratch}/bad.json"])
assert rc == 1
print(f"ok  {d}: refused (exit 1) without its 115 s line (echo check), as service_role ({why}), and with a column missing")
# K-62: a timeout records nothing and cannot trip a hold
def state():
    c = psycopg2.connect(host=sock, dbname="t0", user="postgres"); c.autocommit = True; cur = c.cursor()
    cur.execute("""select md5(coalesce((select string_agg(t::text, ',' order by t::text) from public.ranking_readiness_rebaseline_holds t), ''))
      || md5(coalesce((select string_agg(t::text, ',' order by t::text) from public.ranking_publication_dispatches t), ''))
      || md5(coalesce((select string_agg(t::text, ',' order by t::text) from public.k1_rebaseline_check_snapshot t), ''))
      || md5(coalesce((select string_agg(t::text, ',' order by t::text) from public.ranking_readiness_rebaseline t), ''))""")
    v = cur.fetchone()[0]; c.close(); return v
before = state()
short = form.replace("set local statement_timeout = '115s';", "set local statement_timeout = '1ms';")
assert short != form
try:
    run_form(short); raise SystemExit("FAILED: no timeout at 1 ms")
except psycopg2.errors.QueryCanceled:
    pass
w = form.rstrip().rstrip(";") + ";\ninsert into public.ranking_readiness_rebaseline_holds (dispatch_id, season_id, target_date, held_at, reason, fingerprint) values (gen_random_uuid(), 20262027, date '2026-12-11', now(), 'x', 'x');\n"
try:
    run_form(w); raise SystemExit("FAILED: a write ran inside the read")
except psycopg2.errors.ReadOnlySqlTransaction:
    pass
assert state() == before
print(f"ok  {d}: a timeout (57014, forced at 1 ms) changes nothing (holds, dispatches, snapshot, re-baseline rows unchanged); "
      "the read is READ ONLY, so even a write appended to it is refused (25006), and holds come only from a dispatch-row update")
PY
done
echo "G-R2 connector test passed on $("${P[@]}" -d postgres -At -c 'select version()' | cut -d' ' -f1-2)."
