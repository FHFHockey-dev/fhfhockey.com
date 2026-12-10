#!/usr/bin/env bash
# Offline test of K-70's b'' forms on a disposable cluster: the output tables from the checked-in baseline and the three
# migrations in production order (as the atomic-pair harness loads them), plus the Supabase ledger with step 2 recorded.
#   A. forms: guards, apply, refusals, rollback, re-apply; body, owner, SECURITY INVOKER and grants never change;
#      the definition md5 leaves MIG-VERIFY-STEP2's pin only while b'' is applied.
#   B. behaviour: the sealed atomic-pair harness (rankings_atomic_pair.sh, production scale) runs unchanged except that
#      APPLY-B2PP.sql runs right after the migrations; every assertion must still pass.
#   PGBIN=/opt/homebrew/opt/postgresql@17/bin bash b2pp-test.sh
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd); pgbin=${PGBIN:?}
harness="$here/../../../rebaseline/harness-dec04"
s=$(mktemp -d "${TMPDIR:-/tmp}/k1-b2pp.XXXXXX")
trap '"$pgbin/pg_ctl" -D "$s/d" -m fast stop >/dev/null 2>&1 || true; rm -rf "$s"' EXIT
python3 -I "$here/build_b2pp.py" check
cmp -s "$harness/supabase/migrations/20261201150000_rankings_atomic_pair_publication.sql" \
  "$here/../../../../../Code/fhfhockey.com/supabase/migrations/20261201150000_rankings_atomic_pair_publication.sql" 2>/dev/null \
  || cmp -s "$harness/supabase/migrations/20261201150000_rankings_atomic_pair_publication.sql" \
  /Users/tim/Code/fhfhockey.com/supabase/migrations/20261201150000_rankings_atomic_pair_publication.sql
echo "ok  harness step 2 migration = the repo's 20261201150000"
LEDGER="create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
insert into supabase_migrations.schema_migrations (version, name) values ('20261201150000', 'rankings_atomic_pair_publication');"
"$pgbin/initdb" -D "$s/d" -A trust -U postgres --no-locale -E UTF8 >/dev/null
"$pgbin/pg_ctl" -D "$s/d" -o "-c listen_addresses='' -k $s" -l "$s/log" -w start >/dev/null
P=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$s" -U postgres)
( cd "$harness" && python3 -I - <<'PY'
from pathlib import Path
import re
b = Path("supabase/migrations/20260716112908_production_schema_baseline.sql").read_text()
print("create role anon; create role authenticated; create role service_role bypassrls;")
for t in ("entity_metric_rankings", "skater_composite_ratings"):
    print(re.search(rf"CREATE TABLE public\.{t} \(.*?\n\);", b, re.S)[0])
    print(re.search(rf"ALTER TABLE ONLY public\.{t}\n    ADD CONSTRAINT {t}_pkey [^;]+;", b)[0])
PY
) > "$s/schema.sql"
m="$harness/supabase/migrations"
"${P[@]}" -f "$s/schema.sql" -f "$m/20261115210000_ranking_publications.sql" -f "$m/20261118160000_rankings_daily_dispatch.sql" \
  -f "$m/20261201150000_rankings_atomic_pair_publication.sql" -c "$LEDGER" >/dev/null
st() { "${P[@]}" -At -F '|' -c "select md5(pg_get_functiondef(p.oid)), encode(sha256(convert_to(prosrc,'UTF8')),'hex'), proconfig::text, prosecdef, proowner::regrole, proacl::text,
  (select count(*) from supabase_migrations.schema_migrations where version = '20261212140000') from pg_proc p where oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure"; }
form() { set +e; "${P[@]}" -At -f "$here/$1" > "$s/out" 2> "$s/err"; local rc=$?; set -e; echo "$rc"; }
B=cc750a340c7a23fcadc85163d7d8d4aeaf8874b31f2ff7bbc651c8b1627918d1
before=$(st); IFS='|' read -r md body cfg sec own acl n <<< "$before"
[ "$md" = c11b603a395e8a077272763fe4e7f68b ] && [ "$body" = $B ] && [ "$cfg" = '{"search_path=\"\""}' ] && [ "$n" = 0 ]
echo "ok  A0 before: definition md5 c11b603a (MIG-VERIFY-STEP2's pin), body cc750a34, config {search_path=\"\"}, secdef $sec, owner $own, acl $acl"
[ "$(form ROLLBACK-B2PP.sql)" = 3 ] && grep -q "rollback refused" "$s/err" && [ "$(st)" = "$before" ]
echo "ok  A1 rollback before any apply: refused, nothing changed"
[ "$(form APPLY-B2PP.sql)" = 0 ]; after=$(st); IFS='|' read -r md2 body2 cfg2 sec2 own2 acl2 n2 <<< "$after"
[ "$body2" = $B ] && [ "$cfg2" = '{"search_path=\"\"",statement_timeout=60s}' ] && [ "$sec2|$own2|$acl2" = "$sec|$own|$acl" ] && [ "$n2" = 1 ] && [ "$md2" != "$md" ]
grep -q "|768bb790f5863f7a85f4a8c47b873c799ef0a4a49e85e3258d6785c8f66410b7$" "$s/out"
echo "ok  A2 apply: config {search_path=\"\",statement_timeout=60s}; body, secdef, owner and acl unchanged; ledger 1 with the migration's sha256 (768bb790); definition md5 now ${md2:0:8} (MIG-VERIFY-STEP2 would say DIFFERS: run it first)"
"${P[@]}" -At -c "begin transaction read only;" -f "$here/READBACK-B2PP.sql" > "$s/rb" 2>&1
grep -q "^on|${md2}|${B}|" "$s/rb"
echo "ok  A3 readback (read only) returns the applied state"
[ "$(form APPLY-B2PP.sql)" = 3 ] && grep -q "K70-b2pp refused: publish_ranking_pair is not step 2" "$s/err" && [ "$(st)" = "$after" ]
echo "ok  A4 second apply: refused, nothing changed"
[ "$(form ROLLBACK-B2PP.sql)" = 0 ] && [ "$(st)" = "$before" ]
[ "$(form ROLLBACK-B2PP.sql)" = 3 ] && [ "$(st)" = "$before" ]
echo "ok  A5 rollback: state equals the before state exactly (md5 c11b603a, ledger 0); a second rollback is refused"
"${P[@]}" -c "delete from supabase_migrations.schema_migrations where version = '20261201150000'" >/dev/null
[ "$(form APPLY-B2PP.sql)" = 3 ] && grep -q "step 2 (20261201150000) is not recorded" "$s/err" && [ "$(st)" = "$before" ]
"${P[@]}" -c "insert into supabase_migrations.schema_migrations (version, name) values ('20261201150000', 'rankings_atomic_pair_publication')" >/dev/null
echo "ok  A6 step 2 not recorded: apply refused, nothing changed"
"${P[@]}" -c "alter function public.publish_ranking_pair(uuid, integer, date) set work_mem = '8MB'" >/dev/null
[ "$(form APPLY-B2PP.sql)" = 3 ] && grep -q "is not step 2" "$s/err"
"${P[@]}" -c "alter function public.publish_ranking_pair(uuid, integer, date) reset work_mem" >/dev/null; [ "$(st)" = "$before" ]
echo "ok  A7 a drifted function (extra config): apply refused"
[ "$(form APPLY-B2PP.sql)" = 0 ] && [ "$(st)" = "$after" ]
echo "ok  A8 re-apply after rollback: the same applied state"
"$pgbin/pg_ctl" -D "$s/d" -m fast stop >/dev/null
# B: the sealed atomic-pair harness, with b'' applied right after the migrations.
cp -R "$harness" "$s/h"
python3 -I - "$s/h/supabase/tests/rankings_atomic_pair.sh" "$here/APPLY-B2PP.sql" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1]); t = p.read_text()
a = "  -f supabase/tests/rankings_atomic_pair_helpers.sql\n"
assert t.count(a) == 1
ledger = ("\\nrun \"K-70 b'' on top of step 2\" -c \"create schema supabase_migrations; create table supabase_migrations.schema_migrations "
          "(version text primary key, statements text[], name text); insert into supabase_migrations.schema_migrations (version, name) "
          "values ('20261201150000', 'rankings_atomic_pair_publication')\" -f " + sys.argv[2] + "\n")
t = t.replace(a, a + ledger.replace("\\n", "\n", 1))
p.write_text(t)
PY
( cd "$s/h" && PGBIN="$pgbin" bash supabase/tests/rankings_atomic_pair.sh ) > "$s/h.out" 2>&1 || { tail -20 "$s/h.out"; exit 1; }
grep -q "K-70 b'' on top of step 2" "$s/h.out"
echo "ok  B  the atomic-pair harness passes with b'' applied ($(grep -c '^== ' "$s/h.out") steps, production scale): publish, barriers, rollback and republish unchanged"
echo "b2pp test passed on PostgreSQL $("$pgbin/postgres" --version | awk '{print $3}')."
