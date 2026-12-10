#!/usr/bin/env bash
# A-R3a through pg_net: the stand-in rehearsal (K-66). Offline. A disposable PostgreSQL over a Unix socket (no TCP),
# with pg_net, Vault and pg_cron stand-ins (standin.sql), a pg_net worker stand-in (worker.py) that refuses any origin
# but https://fhfhockey.com and rewrites it to a loopback mock of the NST route (mock_nst.py). Nothing reaches the
# internet. Forms run the way the connector runs them (runform.py: one call, last statement's rows).
# A canary stands in for the Vault secret; every form result, checker output and the server log (log_statement = all)
# must not contain it.
#   PGBIN=/opt/homebrew/opt/postgresql@17/bin bash ar3a-test.sh
set -euo pipefail
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd); pgbin=${PGBIN:?}
repo=/Users/tim/Code/fhfhockey.com
s=$(mktemp -d "${TMPDIR:-/tmp}/k1ar3a.XXXXXX"); f=$s/forms
"$pgbin/initdb" -D "$s/data" -U postgres -A trust >/dev/null
"$pgbin/pg_ctl" -D "$s/data" -o "-k $s -c listen_addresses= -c log_statement=all -c logging_collector=off" -l "$s/server.log" -w start >/dev/null
mock=""; trap '[ -n "$mock" ] && kill $mock 2>/dev/null; "$pgbin/pg_ctl" -D "$s/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$s"' EXIT
P=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$s" -U postgres -d postgres)
"${P[@]}" -f "$here/standin.sql" >/dev/null
canary="k1canary$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"; wrong="k1wrong$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
setsecret() { printf "set log_statement = 'none'; delete from vault.secrets; %s" "$1" | "${P[@]}" >/dev/null; }
setsecret "insert into vault.secrets values ('cron_secret', '$canary');"
printf %s "$canary" > "$s/secret"; echo '{"mode":"ok"}' > "$s/ctl"
python3 -I "$here/mock_nst.py" "$s" postgres "$s/port" "$s/ctl" "$s/secret" & mock=$!
for i in $(seq 50); do [ -s "$s/port" ] && break; sleep 0.1; done; port=$(cat "$s/port")
mkdir -p "$f"; python3 -I "$here/build_ar3a.py" send "$f" >/dev/null; python3 -I "$here/build_ar3a.py" facts "$f" >/dev/null
cmp "$f/A-R3a-PGNET-SEND.sql" "$here/A-R3a-PGNET-SEND.sql"; cmp "$f/PGNET-FACTS-READ.sql" "$here/PGNET-FACTS-READ.sql"
echo "forms: the committed SEND and FACTS forms are byte-equal to a fresh build"
run() { python3 -I "$here/runform.py" "$s" postgres "$@"; }
q() { "${P[@]}" -At -c "$1"; }
ok() { echo "ok  $*"; }
fail() { echo "FAIL $*"; exit 1; }
nqueue() { q "select count(*) from net.http_request_queue"; }
clean() { q "delete from public.cron_job_audit; delete from net.http_request_queue; delete from net._http_response" >/dev/null; }
m=$(( 10#$(date -u +%H) * 60 + 10#$(date -u +%M) ))
if (( (m >= 495 && m <= 670) || (m >= 710 && m <= 755) || (m >= 820 && m <= 832) )); then echo "now is inside a SEND window; rerun later"; exit 9; fi
# Readback forms are built per case (request id); sent_at is shifted 6 minutes back in the saved SEND answer so the
# checker's 5-minute rule can be exercised without waiting (test only; the audit and response times are real).
shift6() { python3 -I -c 'import json,sys,datetime as d; j=json.load(open(sys.argv[1])); r=j["rows"][0]
t=d.datetime.fromisoformat(r["sent_at"])-d.timedelta(minutes=int(sys.argv[2])); r["sent_at"]=t.isoformat(); print(json.dumps(j))' "$1" "${2:-6}"; }
since6() { python3 -I -c 'import sys,datetime as d; print((d.datetime.now(d.timezone.utc)-d.timedelta(minutes=int(sys.argv[1]))).isoformat())' "${1:-6}"; }
readback() { python3 -I "$here/build_ar3a.py" readback --request-id "$1" --sent-at "$2" "$f" >/dev/null; run "$f/A-R3a-PGNET-READBACK-$1.sql" || true; }
send_ok() { run "$f/A-R3a-PGNET-SEND.sql" > "$s/send.raw" || fail "SEND refused: $(cat "$s/send.raw")"; shift6 "$s/send.raw" > "$s/send.json"
  rid=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["rows"][0]["request_id"])' "$s/send.json")
  sat=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["rows"][0]["sent_at"])' "$s/send.json"); }
check() { python3 -I "$here/check_ar3a.py" "$@"; }
verdict() { python3 -I -c 'import json,sys; print(json.loads(sys.stdin.read())["verdict"])'; }

# 1. Guards: each refuses inside the DO, and the implicit transaction leaves nothing queued.
refuse() { local want=$1; shift; out=$(run "$f/A-R3a-PGNET-SEND.sql" "$@" || true)
  echo "$out" | grep -q "\"error\": \"ERROR:  k1_ar3a_$want" || fail "guard $want: $out"; [ "$(nqueue)" = 0 ] || fail "guard $want queued"; ok "guard $want refuses; nothing queued"; }
q "create role k1_not_postgres nologin; grant usage on schema vault, net to k1_not_postgres" >/dev/null
refuse role "set role k1_not_postgres;"
sed "s/v_minute between 8 \* 60 + 15 and 11 \* 60 + 10/v_minute between $m and $m/" "$f/A-R3a-PGNET-SEND.sql" > "$f/win.sql"
out=$(run "$f/win.sql" || true); echo "$out" | grep -q "k1_ar3a_window" || fail "window: $out"; [ "$(nqueue)" = 0 ]
ok "guard window refuses (the form with its first window moved onto this minute; the only change)"
q "insert into public.cron_job_audit values ('update-nst-gamelog', '2026-12-10 02:00Z', 'failure', null, '{\"rankingsSourceDate\":\"2026-11-30\"}')" >/dev/null
refuse already_ran; clean
q "insert into public.cron_job_audit values ('update-nst-gamelog', '2026-12-10 02:00Z', 'success', null, '{\"nstProgress\":{\"scope\":\"{\\\"version\\\":2,\\\"runMode\\\":\\\"incremental\\\",\\\"dates\\\":[\\\"2026-11-30\\\"],\\\"x\\\":1}\"}}')" >/dev/null
refuse already_ran; clean
q "insert into public.cron_job_audit values ('update-nst-gamelog', now() - interval '5 minutes', 'success', null, '{}')" >/dev/null
refuse nst_recent; clean
# K-75 page zero, before already_ran's Dec 10 floor: a chain of the exact scope (the Dec 1 pipeline's call has v1's
# scope), or any other Nov 30 incremental overwrite=false queue, refuses; an overwrite=true chain or another date does not.
pz() {  # pz <run_time> <scope json text> <nextIndex>
  q "insert into public.cron_job_audit values ('update-nst-gamelog', '$1', 'continued', null, jsonb_build_object('nstProgress', jsonb_build_object('scope', '$2', 'state', 'continuation_required', 'continuation', jsonb_build_object('version', 1, 'nextIndex', $3, 'totalUrls', 20, 'blocked', false))))" >/dev/null; }
pzread() { python3 -I "$here/build_ar3a.py" pagezero "$f" >/dev/null; run "$f/A-R3a-PAGE-ZERO-READ.sql" > "$s/pz.raw"; python3 -I -c 'import json,sys; json.dump(json.load(open(sys.argv[1]))["rows"], open(sys.argv[2], "w"))' "$s/pz.raw" "$s/pz.json"; set +e; python3 -I "$here/check_page_zero.py" "$s/pz.json" > "$s/pz.out"; echo $? > "$s/pz.rc"; set -e; }
pzread; [ "$(cat "$s/pz.rc")" = 0 ] && grep -q '"PAGE_ZERO"' "$s/pz.out" || fail "page-zero read on an empty history: $(cat "$s/pz.out")"
ok "page-zero read, no Nov 30 chain: PAGE_ZERO (exit 0)"
pz '2026-12-01 10:30Z' '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"32911a3493d2dbf3697d039d54f2b6c1ea123c74da5129b83fba0a9ba22b1edf"}' 7
refuse not_page_zero
pzread; [ "$(cat "$s/pz.rc")" = 2 ] && grep -q '"nextIndex": 7' "$s/pz.out" || fail "page-zero read, exact chain: $(cat "$s/pz.out")"; clean
ok "page-zero read with an exact-scope chain at nextIndex 7 (Dec 1): NOT_PAGE_ZERO (exit 2), the continuation printed"
pz '2026-11-30 23:00Z' '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"00"}' 20
refuse not_page_zero
pzread; [ "$(cat "$s/pz.rc")" = 2 ] || fail "page-zero read, other queue"; clean
ok "a finished chain of another Nov 30 queue (Nov 30 23:00Z, no time floor): refused; the read says NOT_PAGE_ZERO"
pz '2026-12-02 10:30Z' '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":true,"allowHistoricalDatedRequests":false,"queue":"00"}' 7
pz '2026-12-01 10:30Z' '{"version":2,"runMode":"incremental","dates":["2026-12-01"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"00"}' 7
pzread; [ "$(cat "$s/pz.rc")" = 0 ] || fail "page-zero read with other scopes: $(cat "$s/pz.out")"
run "$f/A-R3a-PGNET-SEND.sql" > "$s/v3.raw" || fail "send refused over other scopes: $(cat "$s/v3.raw")"
[ "$(nqueue)" = 1 ] || fail "send did not queue"; grep -q 'overwrite' "$s/v3.raw" && fail "v3 URL carries overwrite"; clean
ok "an overwrite=true Nov 30 chain and a Dec 1 chain do not block (other scopes): PAGE_ZERO, and the send queues v1's URL"
q "insert into net.http_request_queue (method, url, headers, timeout_milliseconds) values ('GET', 'https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30', '{}', 1)" >/dev/null
out=$(run "$f/A-R3a-PGNET-SEND.sql" || true); echo "$out" | grep -q k1_ar3a_queued || fail "queued: $out"; [ "$(nqueue)" = 1 ]; clean; ok "guard queued refuses; nothing added"
q "alter function net.http_get(text, jsonb, jsonb, integer) rename to http_get_hidden" >/dev/null
refuse pg_net_missing; q "alter function net.http_get_hidden(text, jsonb, jsonb, integer) rename to http_get" >/dev/null
setsecret ""; refuse secret
setsecret "insert into vault.secrets values ('cron_secret', '$canary'), ('cron_secret', '$canary');"; refuse secret
setsecret "insert into vault.secrets values ('cron_secret', 'short');"; refuse secret
setsecret "insert into vault.secrets values ('cron_secret', 'has a space in it 1234');"; refuse secret
setsecret "insert into vault.secrets values ('cron_secret', '$canary');"

# 2. The happy path: one call returns exactly request_id, sent_at and the URL; the queue row is committed (seen from
#    another session); PENDING before the worker; RECEIPT_OK after the route's audit lands.
send_ok
python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1]))["rows"]; assert len(r)==1 and sorted(r[0])==["request_id","sent_at","url"], r' "$s/send.raw"
[ "$(nqueue)" = 1 ] || fail "queue row not committed"; ok "SEND returns one row (request_id, sent_at, url) and its queue row is committed"
readback "$rid" "$sat" > "$s/rb1.json"; check --sent "$s/send.json" "$s/rb1.json" > "$s/c1.out" || true; cat "$s/c1.out"; v=$(verdict < "$s/c1.out"); [ "$v" = PENDING ] || fail "pending: $v $(cat "$s/rb1.json")"; ok "readback before delivery: PENDING (exit 3)"
python3 -I "$here/worker.py" "$s" postgres "$port"
readback "$rid" "$sat" > "$s/rb2.json"; check --sent "$s/send.json" "$s/rb2.json"; ok "readback after delivery: RECEIPT_OK"
cp "$s/rb2.json" "$s/rb-ok.json"; out=$(run "$f/A-R3a-PGNET-SEND.sql" || true)
echo "$out" | grep -Eq "k1_ar3a_(nst_recent|already_ran)" || fail "second send after success: $out"; ok "a second SEND right after is refused (already_ran from Dec 10 on, which is checked first; nst_recent before)"

# 3. Readiness's selection: a newer Nov 30 row on the rankingsSourceDate arm alone is what readiness judges, so FAILED.
q "insert into public.cron_job_audit values ('update-nst-gamelog', clock_timestamp(), 'failure', null, '{\"rankingsSourceDate\":\"2026-11-30\"}')" >/dev/null
readback "$rid" "$sat" > "$s/rb3.json"; v=$(check --sent "$s/send.json" "$s/rb3.json" | verdict || true); [ "$v" = FAILED ] || fail "selection: $v"
ok "a newer rankingsSourceDate-only row is picked, as readiness picks it: FAILED"
# An older qualifying row (before the send) does not count.
q "update public.cron_job_audit set run_time = now() - interval '1 hour'" >/dev/null
q "delete from public.cron_job_audit where status = 'failure'" >/dev/null
readback "$rid" "$sat" > "$s/rb4.json"; v=$(check --sent "$s/send.json" "$s/rb4.json" | verdict || true); [ "$v" = FAILED ] || fail "older: $v"
ok "a qualifying row from before the send does not count: FAILED (final HTTP answer, no audit since)"
clean

# 4. Continuation (207): CONTINUATION with the resume query. Unresolved source: FAILED.
echo '{"mode":"continuation"}' > "$s/ctl"; send_ok; python3 -I "$here/worker.py" "$s" postgres "$port"
readback "$rid" "$sat" > "$s/rb5.json"; out=$(check --sent "$s/send.json" "$s/rb5.json" || true); echo "$out" | grep -q '"CONTINUATION"' && echo "$out" | grep -q "maxRequests=30&cursor=7" || fail "continuation: $out"
ok "207: CONTINUATION, resume query printed"; clean
echo '{"mode":"unresolved"}' > "$s/ctl"; send_ok; python3 -I "$here/worker.py" "$s" postgres "$port"
readback "$rid" "$sat" > "$s/rb6.json"; out=$(check --sent "$s/send.json" "$s/rb6.json" || true); echo "$out" | grep -q '"FAILED"' && echo "$out" | grep -q unresolvedCount || fail "unresolved: $out"
ok "unresolvedCount 1: FAILED"; clean; echo '{"mode":"ok"}' > "$s/ctl"

# 5. A wrong secret: the route answers 401 before its audit; FAILED with http 401.
setsecret "insert into vault.secrets values ('cron_secret', '$wrong');"; send_ok; python3 -I "$here/worker.py" "$s" postgres "$port"
readback "$rid" "$sat" > "$s/rb7.json"; out=$(check --sent "$s/send.json" "$s/rb7.json" || true); echo "$out" | grep -q '"FAILED"' && echo "$out" | grep -q '"http": 401' || fail "401: $out"
[ "$(q "select count(*) from public.cron_job_audit")" = 0 ] || fail "401 wrote an audit"; ok "wrong Vault secret: 401, no audit, FAILED"
clean; setsecret "insert into vault.secrets values ('cron_secret', '$canary');"

# 6. pg_net times out first (300 s) while the route finishes later (240 s deadline): PENDING, then RECEIPT_OK.
send_ok; python3 -I "$here/worker.py" "$s" postgres "$port" --timeout-all
readback "$rid" "$sat" > "$s/rb8.json"; v=$(check --sent "$s/send.json" "$s/rb8.json" | verdict || true); [ "$v" = PENDING ] || fail "timeout: $v"
shift6 "$s/send.raw" 16 > "$s/send16.json"; sat16=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["rows"][0]["sent_at"])' "$s/send16.json")
readback "$rid" "$sat16" > "$s/rb8b.json"; v=$(check --sent "$s/send16.json" "$s/rb8b.json" | verdict || true); [ "$v" = NO_TRACE ] || fail "timeout 16 min: $v"
python3 -I - "$port" "$s/secret" <<'PY'
import sys, urllib.request
port, sec = sys.argv[1], open(sys.argv[2]).read().strip()
u = f"http://127.0.0.1:{port}/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30"
urllib.request.urlopen(urllib.request.Request(u, headers={"Authorization": "Bearer " + sec}), timeout=10).read()
PY
readback "$rid" "$sat" > "$s/rb9.json"; check --sent "$s/send.json" "$s/rb9.json" >/dev/null
ok "pg_net timed out: PENDING at 6 min, NO_TRACE at 16 min with nothing (from read_at, not a count); the route's later audit gives RECEIPT_OK"; clean

# 7. No answer from SEND: the --since readback decides on the audit alone.
python3 -I "$here/build_ar3a.py" readback --since "$(since6)" "$f" >/dev/null; t0=$(sed -n 's/.*noted time \(.*\)\. Read only.*/\1/p' "$f/A-R3a-PGNET-READBACK-SINCE.sql")
run "$f/A-R3a-PGNET-SEND.sql" >/dev/null; python3 -I "$here/worker.py" "$s" postgres "$port"
run "$f/A-R3a-PGNET-READBACK-SINCE.sql" > "$s/rb10.json"; check --since "$t0" "$s/rb10.json" >/dev/null; ok "--since readback: RECEIPT_OK without a request id"; clean
run "$f/A-R3a-PGNET-READBACK-SINCE.sql" > "$s/rb11.json"; v=$(check --since "$t0" "$s/rb11.json" | verdict || true); [ "$v" = PENDING ] || fail "since pending: $v"
python3 -I "$here/build_ar3a.py" readback --since "$(since6 16)" "$f" >/dev/null; t16=$(sed -n 's/.*noted time \(.*\)\. Read only.*/\1/p' "$f/A-R3a-PGNET-READBACK-SINCE.sql")
run "$f/A-R3a-PGNET-READBACK-SINCE.sql" > "$s/rb12.json"; v=$(check --since "$t16" "$s/rb12.json" | verdict || true); [ "$v" = NO_TRACE ] || fail "since no trace: $v"
ok "--since readback with nothing sent: PENDING at 6 min, NO_TRACE at 16 min"

# 8. In flight: once the worker has taken the request (queue row gone, no response, no audit yet), a second SEND
#    passes every guard. Nothing in the database can see an in-flight pg_net request by URL; see README.
send_ok; q "delete from net.http_request_queue" >/dev/null
out=$(run "$f/A-R3a-PGNET-SEND.sql" || true); echo "$out" | grep -q request_id || fail "in-flight case: $out"
ok "IN-FLIGHT GAP shown: a second SEND while the first is in flight is NOT refused by the form (README: procedure + NST admission)"; clean

# 9. The facts read runs unchanged as a role with no Vault access, so it cannot read the secret.
vj=$repo/web/vercel.json
# The stand-in cannot install pg_net, so the one literal 'pg_net' in the extension probe reads plpgsql instead (the only change).
sed "s/e.extname = 'pg_net'/e.extname = 'plpgsql'/" "$f/PGNET-FACTS-READ.sql" > "$f/facts-standin.sql"
[ "$(diff "$f/PGNET-FACTS-READ.sql" "$f/facts-standin.sql" | grep -c '^[<>]')" = 2 ] || fail "facts variant changed more than one line"
facts() { run "$f/facts-standin.sql" "set role k1_facts_probe;" > "$s/facts.json" || fail "facts read: $(cat "$s/facts.json")"; python3 -I "$here/check_pgnet_facts.py" "$s/facts.json" "$vj" > "$s/facts.out" || true; verdict < "$s/facts.out"; }
q "insert into cron.job (jobname, schedule, command) values ('pp', '*/5 * * * *', 'select net.http_get(url:=''https://fhfhockey.com/api/v1/db/update-player-underlying-stats'', headers:=jsonb_build_object(''Authorization'', ''Bearer ''||(select decrypted_secret from vault.decrypted_secrets where name=''cron_secret'')))')" >/dev/null
[ "$(facts)" = INCONCLUSIVE ] || fail "facts empty"; ok "facts: no evidence -> INCONCLUSIVE"
q "insert into net._http_response (id, status_code, content, timed_out) values (900, 200, '{\"status\":\"x\"}', false)" >/dev/null
q "insert into public.cron_job_audit values ('/api/v1/db/update-player-underlying-stats', now() - interval '1 hour', 'success', null, '{\"statusCode\":200}')" >/dev/null
q "insert into public.cron_job_audit values ('forge-served-capture', now() - interval '3 hours', 'success', null, '{\"statusCode\":200}')" >/dev/null
[ "$(facts)" = LIKELY_EQUAL ] && grep -q '"forge-served-capture"' "$s/facts.out" || fail "facts S"
ok "facts: a forge-served-capture success audit (cron-only route, caller not tied) -> LIKELY_EQUAL"
q "delete from public.cron_job_audit where job_name = 'forge-served-capture'" >/dev/null
[ "$(facts)" = LIKELY_EQUAL ] || fail "facts A: $(tr -d "\n" < "$s/facts.out" | head -c 600)"; ok "facts: pg_net delivering + an adminOnly route success from a Vault-signed cron -> LIKELY_EQUAL"
q "insert into forge_pregame_capture.live_requests (game_id, stage, request_id, fired_at) values (1, 'capture', 901, now() - interval '2 hours')" >/dev/null
q "insert into net._http_response (id, status_code, content, timed_out) values (901, 503, '{\"status\":\"other\"}', false)" >/dev/null
[ "$(facts)" = LIKELY_EQUAL ] || fail "facts 503 other"; ok "facts: a URL-tied 503 without a post-auth status proves nothing"
q "update net._http_response set content = '{\"status\":\"release_unpinned\"}' where id = 901" >/dev/null
[ "$(facts)" = EQUAL ] || fail "facts T"; ok "facts: a URL-tied 503 release_unpinned (answered after invokedByCron) -> EQUAL"
q "insert into forge_pregame_capture.live_requests (game_id, stage, request_id, fired_at) values (1, 'publish', 902, now() - interval '1 hour')" >/dev/null
q "insert into net._http_response (id, status_code, content, timed_out) values (902, 401, '{\"status\":\"unauthorized\"}', false)" >/dev/null
[ "$(facts)" = MISMATCH ] || fail "facts 401"; ok "facts: a newer URL-tied 401 unauthorized -> MISMATCH"
q "create schema forge_served_capture; create table forge_served_capture.dispatches (dispatch_id bigint generated always as identity, fired_at timestamptz not null default clock_timestamp(), served_date date not null, request_id bigint, refused text); grant usage on schema forge_served_capture to k1_facts_probe; grant select on forge_served_capture.dispatches to k1_facts_probe" >/dev/null
q "insert into forge_served_capture.dispatches (served_date, request_id, fired_at) values ('2026-12-09', 903, now() - interval '30 minutes')" >/dev/null
q "insert into net._http_response (id, status_code, content, timed_out) values (903, 200, '{\"status\":\"recorded\"}', false)" >/dev/null
[ "$(facts)" = EQUAL ] || fail "facts served"; ok "facts: a newer URL-tied forge-served-capture 200 -> EQUAL again"
q "drop schema forge_served_capture cascade" >/dev/null
q "drop table forge_pregame_capture.live_requests" >/dev/null
[ "$(facts)" = LIKELY_EQUAL ] || fail "facts absent table"; ok "facts: parses with forge-live's and forge-served-capture's tables absent"
grep -q decrypted_secret "$s/facts.json" && fail "facts returned cron command text"; ok "facts output carries no cron command text"

# 10. The canary is nowhere: form answers, readbacks, checker outputs, the server log.
cat "$s"/*.json "$s"/*.raw "$s/facts.out" > "$s/all-out.txt"
! grep -q "$canary" "$s/all-out.txt" || fail "canary in an output"
! grep -q "$canary" "$s/server.log" || fail "canary in the server log"
grep -q "net.http_get" "$s/server.log" || fail "the server log did not record statements"
ok "the Vault stand-in secret appears in no form answer, checker output or the server log ($(wc -l < "$s/server.log" | tr -d ' ') log lines)"
echo "A-R3a pg_net test passed on PostgreSQL $("$pgbin/postgres" -V | grep -oE '[0-9]+' | head -1)."
