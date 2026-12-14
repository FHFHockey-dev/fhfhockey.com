#!/usr/bin/env bash
# b' mechanism proof through PostgREST 12.0.2 itself (K-53/K-54, RULE-1209). Local only: disposable PostgreSQL over a
# Unix socket; PostgREST listens on 127.0.0.1 only; the JWT secret and token are throwaway test values made here.
#   PGBIN=... PGRST=<postgrest 12.0.2 binary> PGRST_LIBPQ=<x86_64 libpq dir> bash postgrest-test.sh
# Production's roles (K-54 read): authenticator statement_timeout 8s, service_role none. Scaled here to 1 s with
# 2 s functions. Proves, as service_role through POST /rpc:
#   1. a function with no setting is cancelled at the authenticator's limit (the 8 s case);
#   2. the same function with SET statement_timeout = '5s' (sql and plpgsql; ALTER FUNCTION ... SET, as b' would do)
#      completes: 12.0.2 hoists the function's setting into the transaction before the call;
#   3. a psql-style call without hoisting (same role chain, the function's own SET only) is still cancelled;
#   4. ALTER FUNCTION ... RESET statement_timeout (b' rollback) restores 1;
#   5. a function SET shorter than the role's limit (500 ms) cancels at 500 ms (the hoisted value is what applies);
#   6. with authenticator at 8 s and service_role at 1 s, a plain call is cancelled at 1 s (12.0.2 applies the
#      impersonated role's setting) and a function SET of 5 s still wins (used by scale-rpc-test.sh).
set -euo pipefail
export LC_ALL=C TZ=UTC
pgbin=${PGBIN:?}; pgrst=${PGRST:?}; libpq=${PGRST_LIBPQ:?}
v=$(DYLD_LIBRARY_PATH="$libpq" "$pgrst" --version)
[ "$v" = "PostgREST 12.0.2 (a4e00ff)" ] || { echo "not 12.0.2: $v"; exit 1; }
echo "ok  binary: $v (the version production reported, K-54)"
s=$(mktemp -d /tmp/k1-pgrst.XXXXXX)
pid=""
trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; "$pgbin/pg_ctl" -D "$s/d" -m fast stop >/dev/null 2>&1 || true; rm -rf "$s"' EXIT
"$pgbin/initdb" -D "$s/d" -U postgres -A trust >/dev/null
"$pgbin/pg_ctl" -D "$s/d" -o "-k $s -c listen_addresses=''" -l "$s/log" -w start >/dev/null
psql=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$s" -U postgres -d postgres)
"${psql[@]}" <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create role authenticator login noinherit;
grant anon, authenticated, service_role to authenticator;
alter role authenticator set statement_timeout = '1s';
alter role anon set statement_timeout = '3s'; alter role authenticated set statement_timeout = '8s';
create function public.slow_sql(p integer) returns integer language sql stable
  as $$ select p from (select pg_sleep(2)) s $$;
create function public.slow_plpgsql(p integer) returns integer language plpgsql stable
  as $$ begin perform pg_sleep(2); return p; end $$;
revoke all on function public.slow_sql(integer), public.slow_plpgsql(integer) from public;
grant execute on function public.slow_sql(integer), public.slow_plpgsql(integer) to service_role;
SQL
secret=$(python3 -I -c 'import secrets; print(secrets.token_hex(32))')
token=$(python3 -I - "$secret" <<'PY'
import base64, hashlib, hmac, json, sys
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=").decode()
h = b(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()); p = b(json.dumps({"role": "service_role"}).encode())
print(f"{h}.{p}.{b(hmac.new(sys.argv[1].encode(), f'{h}.{p}'.encode(), hashlib.sha256).digest())}")
PY
)
port=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
cat > "$s/pgrst.conf" <<CONF
db-uri = "postgres://authenticator@/postgres?host=$s"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$secret"
server-host = "127.0.0.1"
server-port = $port
db-pool = 2
CONF
DYLD_LIBRARY_PATH="$libpq" "$pgrst" "$s/pgrst.conf" > "$s/pgrst.log" 2>&1 &
pid=$!
ready=""
for i in $(seq 100); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" = 200 ] && { ready=1; break; }
  python3 -I -c 'import time; time.sleep(0.2)'
done
[ -n "$ready" ] || { echo "FAILED: PostgREST not ready"; cat "$s/pgrst.log"; exit 1; }
echo "ok  PostgREST 12.0.2 up on 127.0.0.1 with its schema cache loaded"
rpc() {  # rpc <function> -> "<http code> <ms> <body>"
  python3 -I - "$port" "$token" "$1" <<'PY'
import json, sys, time, urllib.request, urllib.error
port, token, fn = sys.argv[1:4]
req = urllib.request.Request(f"http://127.0.0.1:{port}/rpc/{fn}", data=json.dumps({"p": 7}).encode(), method="POST",
  headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
t = time.monotonic()
try:
    with urllib.request.urlopen(req, timeout=30) as r: code, body = r.status, r.read().decode()
except urllib.error.HTTPError as e: code, body = e.code, e.read().decode()
print(code, round((time.monotonic() - t) * 1000), body.replace("\n", " ")[:160])
PY
}
expect_cancel() { case "$1" in 5*" "*57014*) ;; *) echo "FAILED: $2 expected 57014: $1"; exit 1;; esac; }
expect_ok() { case "$1" in "200 "*" 7") ;; *) echo "FAILED: $2 expected 200 and 7: $1"; exit 1;; esac; }
for f in slow_sql slow_plpgsql; do
  r=$(rpc $f); expect_cancel "$r" "$f, no setting"; echo "ok  1. $f (2 s), no function setting: $r" | cut -c1-170
done
"${psql[@]}" -c "alter function public.slow_sql(integer) set statement_timeout = '5s'; alter function public.slow_plpgsql(integer) set statement_timeout = '5s'; notify pgrst, 'reload schema'"
python3 -I -c 'import time; time.sleep(1.5)'
for f in slow_sql slow_plpgsql; do
  r=$(rpc $f); expect_ok "$r" "$f, SET 5s"; echo "ok  2. $f with ALTER FUNCTION ... SET statement_timeout = '5s': $r (12.0.2 hoisted it)"
done
for f in slow_sql slow_plpgsql; do
  out=$("$pgbin/psql" -X -h "$s" -U authenticator -d postgres -c "set role service_role" -c "select public.$f(7)" 2>&1 || true)
  echo "$out" | grep -q "canceling statement due to statement timeout" || { echo "FAILED: psql-style $f was not cancelled: $out"; exit 1; }
done
echo "ok  3. psql-style call as authenticator -> service_role without hoisting: both still cancelled at 1 s (the function's own SET does not lift the caller's limit)"
"${psql[@]}" -c "alter function public.slow_sql(integer) set statement_timeout = '500ms'; alter function public.slow_plpgsql(integer) reset statement_timeout; notify pgrst, 'reload schema'"
python3 -I -c 'import time; time.sleep(1.5)'
r=$(rpc slow_plpgsql); expect_cancel "$r" "after RESET"; echo "ok  4. after ALTER FUNCTION ... RESET statement_timeout: cancelled again: $r" | cut -c1-170
r=$(rpc slow_sql); expect_cancel "$r" "SET 500ms"; ms=$(echo "$r" | cut -d' ' -f2)
[ "$ms" -lt 950 ] || { echo "FAILED: SET 500ms cancelled only after $ms ms"; exit 1; }
echo "ok  5. SET statement_timeout = '500ms' cancels at $ms ms, before the role's 1 s: the hoisted value applies"
"${psql[@]}" -c "alter role authenticator set statement_timeout = '8s'; alter role service_role set statement_timeout = '1s'; alter function public.slow_sql(integer) set statement_timeout = '5s'; notify pgrst, 'reload schema'; notify pgrst, 'reload config'"
kill "$pid"; wait "$pid" 2>/dev/null || true
DYLD_LIBRARY_PATH="$libpq" "$pgrst" "$s/pgrst.conf" > "$s/pgrst2.log" 2>&1 &
pid=$!
for i in $(seq 100); do [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/")" = 200 ] && break; python3 -I -c 'import time; time.sleep(0.2)'; done
r=$(rpc slow_plpgsql); expect_cancel "$r" "service_role 1s"; echo "ok  6. authenticator 8 s, service_role 1 s (restarted): a call with no function setting is cancelled at ~1 s: 12.0.2 applies the impersonated role's setting: $r" | cut -c1-200
r=$(rpc slow_sql); expect_ok "$r" "service_role 1s + SET 5s"; echo "ok  6. ...and a function SET of 5 s still wins over it: $r"
echo "PostgREST 12.0.2 hoisting proof passed on PostgreSQL $("$pgbin/postgres" --version | cut -d' ' -f3)."
