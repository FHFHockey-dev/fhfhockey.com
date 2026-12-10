#!/usr/bin/env bash
# K-74: b'' through PostgREST 12.0.2 itself, offline (TJ: "Yes, run it offline (Recommended)"). No production contact:
# disposable PostgreSQL over a Unix socket; PostgREST on 127.0.0.1 only; throwaway JWT secret and token made here.
#   PGBIN=... PGRST=<postgrest 12.0.2> PGRST_LIBPQ=<x86_64 libpq dir> bash b2pp-postgrest-test.sh
# The call is E2's own: POST /rpc/publish_ranking_pair {p_dispatch, p_season, p_date} as service_role, the real step-2
# function (VOLATILE, SECURITY INVOKER) on the sealed atomic-pair harness at production scale. Production's roles (K-54):
# authenticator statement_timeout 8 s, service_role none. The function body is held past 8 s the way production would
# hold it: another session holds the pair lock (pg_advisory_xact_lock(1481197138, 20261118), the publish's first step)
# for a set time, so the wait is inside the function body. Proves:
#   1. before b'': a body held 12 s is cancelled at the authenticator's 8 s (57014); nothing published;
#   2. APPLY-B2PP.sql (the sealed form, psql as postgres) then the same call held 12 s: 200, published (5 markers);
#   3. with b'', a body held 70 s is cancelled at 60 s (57014); nothing published for that date;
#   4. ROLLBACK-B2PP.sql: a body held 12 s is cancelled at 8 s again.
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "$here/../../../rebaseline/harness-dec04" && pwd)
pgbin=${PGBIN:?}; pgrst=${PGRST:?}; libpq=${PGRST_LIBPQ:?}
v=$(DYLD_LIBRARY_PATH="$libpq" "$pgrst" --version)
[ "$v" = "PostgREST 12.0.2 (a4e00ff)" ] || { echo "not 12.0.2: $v"; exit 1; }
[ "$(shasum -a 256 "$pgrst" | cut -d' ' -f1)" = daaba6a6356a3faee2fdccf229684f3d5a5b0054a93d2d0a68fed6479b1f23da ]
echo "ok  binary: $v, sha256 daaba6a6 (the Dec 9 build)"
[ "$(shasum -a 256 "$here/APPLY-B2PP.sql" | cut -c1-8)" = 55320739 ] && [ "$(shasum -a 256 "$here/ROLLBACK-B2PP.sql" | cut -c1-8)" = 78881f9b ]
echo "ok  APPLY-B2PP 55320739 and ROLLBACK-B2PP 78881f9b are the vetted files"
tmp=$(mktemp -d /tmp/k1-b2pg.XXXXXX)
cp -R "$src" "$tmp/h"
t="$tmp/h/supabase/tests/rankings_atomic_pair.sh"
python3 -I - "$t" "$tmp" <<'PY'
import sys
from pathlib import Path
p, tmp = Path(sys.argv[1]), sys.argv[2]
s = p.read_text()
o = """trap '"$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT"""
assert s.count(o) == 1
p.write_text(s.replace(o, f'echo "$scratch" > {tmp}/scratch'))
PY
scratch=""; pid=""
trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; [ -n "$scratch" ] && { "$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"; }; rm -rf "$tmp"' EXIT
PGBIN="$pgbin" bash "$t" > "$tmp/harness.txt" 2>&1 || { tail -20 "$tmp/harness.txt"; exit 1; }
scratch=$(cat "$tmp/scratch")
grep -q "^Rankings atomic pair rehearsal passed" "$tmp/harness.txt"
echo "ok  the sealed atomic-pair rehearsal passed on the copy (production scale); Dec 5 is served"
psql=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$scratch" -U postgres)
q() { "${psql[@]}" -At -c "$1"; }
# Production's API roles (K-54) and Supabase's default table grants to service_role; the Supabase ledger with step 2.
q "create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;
   alter role authenticator set statement_timeout = '8s';
   grant usage on schema public to anon, authenticated, service_role;
   grant all on all tables in schema public to service_role; grant all on all sequences in schema public to service_role;
   create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
   insert into supabase_migrations.schema_migrations (version, name) values ('20261201150000', 'rankings_atomic_pair_publication');" >/dev/null
[ "$(q "select proconfig::text || provolatile::text || prosecdef::text from pg_proc where oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure")" = '{"search_path=\"\""}vfalse' ]
[ "$(q "select has_function_privilege('service_role', 'public.publish_ranking_pair(uuid,integer,date)', 'execute')")" = t ]
echo "ok  publish_ranking_pair as step 2 made it: VOLATILE, SECURITY INVOKER, config {search_path=\"\"}; service_role may execute"
secret=$(python3 -I -c 'import secrets; print(secrets.token_hex(32))')
token=$(python3 -I - "$secret" <<'PY'
import base64, hashlib, hmac, json, sys
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=").decode()
h = b(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()); p = b(json.dumps({"role": "service_role"}).encode())
print(f"{h}.{p}.{b(hmac.new(sys.argv[1].encode(), f'{h}.{p}'.encode(), hashlib.sha256).digest())}")
PY
)
port=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
cat > "$tmp/pgrst.conf" <<CONF
db-uri = "postgres://authenticator@/postgres?host=$scratch"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$secret"
server-host = "127.0.0.1"
server-port = $port
db-pool = 2
CONF
DYLD_LIBRARY_PATH="$libpq" "$pgrst" "$tmp/pgrst.conf" > "$tmp/pgrst.log" 2>&1 &
pid=$!
ready=""
for i in $(seq 150); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" = 200 ] && { ready=1; break; }
  python3 -I -c 'import time; time.sleep(0.2)'
done
[ -n "$ready" ] || { echo "FAILED: PostgREST not ready"; cat "$tmp/pgrst.log"; exit 1; }
echo "ok  PostgREST 12.0.2 up on 127.0.0.1 (authenticator 8 s, service_role none: production's settings)"
stage() {  # a manual_pair claim for $1, frozen and staged like the harness's own dates; prints the dispatch id
  q "select public.fx_claim(date '$1'); select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics());
     select public.fx_stage_rankings(date '$1'); select public.fx_stage_composite(date '$1');" >/dev/null
  q "select public.fx_dispatch()"; }
hold() { ( "${psql[@]}" -c "select pg_advisory_lock(1481197138, 20261118), pg_sleep($1)" >/dev/null 2>&1 & ); python3 -I -c 'import time; time.sleep(1)'; }
publish() {  # publish <dispatch> <date> -> "<http code> <ms> <body>"
  python3 -I - "$port" "$token" "$1" "$2" <<'PY'
import json, sys, time, urllib.request, urllib.error
port, token, d, date = sys.argv[1:5]
req = urllib.request.Request(f"http://127.0.0.1:{port}/rpc/publish_ranking_pair", method="POST",
  data=json.dumps({"p_dispatch": d, "p_season": 20262027, "p_date": date}).encode(),
  headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
t = time.monotonic()
try:
    with urllib.request.urlopen(req, timeout=120) as r: code, body = r.status, r.read().decode()
except urllib.error.HTTPError as e: code, body = e.code, e.read().decode()
print(code, round((time.monotonic() - t) * 1000), body.replace("\n", " ")[:140])
PY
}
markers() { q "select count(*) filter (where status = 'complete') from public.ranking_publications where snapshot_date = '$1'"; }
served() { q "select public.latest_ranking_publication_cutoff(20262027)"; }
ms() { echo "$1" | cut -d' ' -f2; }
cancel_at() {  # cancel_at <result> <low ms> <high ms> <label>
  case "$1" in 5*" "*57014*) ;; *) echo "FAILED: $4 expected 57014: $1"; exit 1;; esac
  [ "$(ms "$1")" -ge "$2" ] && [ "$(ms "$1")" -le "$3" ] || { echo "FAILED: $4 cancelled at $(ms "$1") ms"; exit 1; }; }
d6=$(stage 2026-12-06)
hold 13; r=$(publish "$d6" 2026-12-06); python3 -I -c 'import time; time.sleep(5)'
cancel_at "$r" 7000 9500 "1"
[ "$(markers 2026-12-06)" = 0 ] && [ "$(served)" = 2026-12-05 ]
echo "ok  1. before b'': the publish body held 12 s is cancelled at the authenticator's 8 s ($(echo "$r" | cut -c1-90)); nothing published, served Dec 5"
"${psql[@]}" -At -f "$here/APPLY-B2PP.sql" > "$tmp/apply.out"
grep -q '|{"search_path=\\"\\"",statement_timeout=60s}|' "$tmp/apply.out" || grep -q 'statement_timeout=60s' "$tmp/apply.out"
python3 -I -c 'import time; time.sleep(2)'
echo "ok  APPLY-B2PP.sql (sealed) applied: config {search_path=\"\",statement_timeout=60s}; it sends NOTIFY pgrst so the schema cache reloads"
hold 13; r=$(publish "$d6" 2026-12-06)
case "$r" in "200 "*) ;; *) echo "FAILED: 2 expected 200: $r"; exit 1;; esac
[ "$(ms "$r")" -ge 11000 ] && [ "$(ms "$r")" -le 20000 ]
[ "$(markers 2026-12-06)" = 5 ] && [ "$(served)" = 2026-12-06 ]
echo "ok  2. with b'': the same call held 12 s completes in $(ms "$r") ms (200); 5 markers complete; served Dec 6"
q "select public.record_ranking_publication_dispatch('$d6'::uuid, 'readback', 'complete', null, '{}')" >/dev/null
d7=$(stage 2026-12-07)
hold 72; r=$(publish "$d7" 2026-12-07)
cancel_at "$r" 59000 62500 "3"
[ "$(markers 2026-12-07)" = 0 ] && [ "$(served)" = 2026-12-06 ]
python3 -I -c 'import time; time.sleep(13)'
echo "ok  3. with b'': a body held 70 s is cancelled at 60 s ($(ms "$r") ms, 57014); nothing published for Dec 7; served still Dec 6"
"${psql[@]}" -At -f "$here/ROLLBACK-B2PP.sql" > "$tmp/rollback.out"
[ "$(q "select proconfig::text from pg_proc where oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure")" = '{"search_path=\"\""}' ]
python3 -I -c 'import time; time.sleep(2)'
hold 13; r=$(publish "$d7" 2026-12-07); python3 -I -c 'import time; time.sleep(5)'
cancel_at "$r" 7000 9500 "4"
[ "$(markers 2026-12-07)" = 0 ]
echo "ok  4. after ROLLBACK-B2PP.sql: the body held 12 s is cancelled at 8 s again ($(ms "$r") ms)"
echo "b'' PostgREST 12.0.2 test passed on PostgreSQL $("$pgbin/postgres" --version | cut -d' ' -f3)."
