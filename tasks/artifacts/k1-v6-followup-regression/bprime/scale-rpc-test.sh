#!/usr/bin/env bash
# E2's four calls through PostgREST 12.0.2 at production scale (K-54, RULE-1209). Local only (Unix-socket PostgreSQL;
# PostgREST on 127.0.0.1; throwaway JWT secret). Loads A-R1 v5's production-sized database (sealed load e7cbe764 on
# the sealed premig harness a03e81bf), applies steps 2-4 and follow-up v5 by psql, records the re-baseline row, starts
# PostgREST 12.0.2 with production's roles (authenticator 8 s for PostgREST's own schema load; service_role carries the
# scaled API limit, which 12.0.2 applies per request, postgrest-test.sh step 6). Then rpc_cases.py.
#   PGBIN=... PGRST=... PGRST_LIBPQ=... bash scale-rpc-test.sh <RK-prime export>
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd)
prestage=$(cd "$here/.." && pwd)
kit="$prestage/../ebuild/g-r1-premig"
harness="$kit/gr1-premig-test.sh"
scale="$prestage/ar1v4/ar1v5-scale.sh"
pgrst=${PGRST:?}; libpq=${PGRST_LIBPQ:?}
[ "$(DYLD_LIBRARY_PATH="$libpq" "$pgrst" --version)" = "PostgREST 12.0.2 (a4e00ff)" ] || { echo "not 12.0.2"; exit 1; }
[ "$(shasum -a 256 "$harness" | cut -d' ' -f1)" = a03e81bf9ec8ee4d0422ab2f038bb632374eb655a02353e48c44137a644d65b5 ] || exit 1
[ "$(shasum -a 256 "$scale" | cut -d' ' -f1)" = e7cbe7647ba4fbda27311732267ab300fd13e0139a030b0e6f61304287642127 ] || exit 1
base_setup=$(mktemp /tmp/k1-rpc-setup.XXXXXX)
awk '/^set -euo pipefail$/{f=1;next} f{print} /^echo "ok  base is R/{exit}' "$harness" | sed '1,4d' > "$base_setup"
load=$(mktemp /tmp/k1-rpc-load.XXXXXX)
awk '/^start=\$\(date \+%s\)$/{f=1} f{print} /^echo "ok  production-sized load/{exit}' "$scale" > "$load"
kit=$(cd "$kit" && pwd); post_kit=$(cd "$prestage/../ebuild/g-r1" && pwd); reb=$(cd "$prestage/../rebaseline" && pwd)
export_dir=$(cd "$1" && pwd)
cd "$export_dir"
source "$base_setup"; rm -f "$base_setup"
trap '"$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT
source "$load"; rm -f "$load"
for f in 20261201150000_rankings_atomic_pair_publication 20261207100000_rolling_stamp_integrity \
         20261207090000_rankings_k1_one_time_rebaseline; do
  "${psql[@]}" -d base -v ON_ERROR_STOP=1 -f "supabase/migrations/$f.sql" >/dev/null
done
"${psql[@]}" -d base -v ON_ERROR_STOP=1 -f "$prestage/followup-v5/20261212090000_rankings_k1_input_check_rules.sql" >/dev/null
"${psql[@]}" -d base -v ON_ERROR_STOP=1 -c "analyze" >/dev/null
"${psql[@]}" -d base -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login noinherit; end if;
end $$;
grant anon, authenticated, service_role to authenticator;
grant usage on schema public to anon, authenticated, service_role;
alter role authenticator set statement_timeout = '8s';
SQL
echo "ok  production-sized database: steps 2-4 and follow-up v5 by psql; production's API roles (authenticator 8 s)"
secret=$(python3 -I -c 'import secrets; print(secrets.token_hex(32))')
port=$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
cat > "$scratch/pgrst.conf" <<CONF
db-uri = "postgres://authenticator@/base?host=$scratch"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$secret"
server-host = "127.0.0.1"
server-port = $port
db-pool = 4
CONF
export K1_PGRST_PORT=$port K1_PGRST_SECRET=$secret K1_SOCK=$scratch K1_V6="$prestage/followup-v6" K1_PGRST="$pgrst" K1_LIBPQ="$libpq" K1_CONF="$scratch/pgrst.conf"
python3 -I "$here/rpc_cases.py" "${DSTAR:-2026-12-08}"
echo "Scale RPC test passed on $("${psql[@]}" -d postgres -At -c 'select version()' | cut -d' ' -f1-2)."
