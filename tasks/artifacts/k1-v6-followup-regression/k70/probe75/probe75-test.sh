#!/usr/bin/env bash
# Offline test of the K-70 transport probe on a disposable cluster: one-string submission (as a connector sends it)
# gives TRANSPORT_OK with the whole text exact; psql -f (which splits statements) gives TRANSPORT_OK with the whole
# text re-framed; a one-byte change and a stripped trailing newline give TRANSPORT_ALTERED; nothing is written.
#   PGBIN=/opt/homebrew/opt/postgresql@17/bin bash probe75-test.sh
set -euo pipefail
export TZ=UTC LC_ALL=C
here=$(cd "$(dirname "$0")" && pwd); pgbin=${PGBIN:?}; s=$(mktemp -d "${TMPDIR:-/tmp}/k1-p75.XXXXXX")
trap '"$pgbin/pg_ctl" -D "$s/d" -m fast stop >/dev/null 2>&1 || true; rm -rf "$s"' EXIT
"$pgbin/initdb" -D "$s/d" -A trust -U postgres --no-locale -E UTF8 >/dev/null
"$pgbin/pg_ctl" -D "$s/d" -o "-c listen_addresses='' -k $s" -l "$s/log" -w start >/dev/null
python3 -I "$here/build_probe75.py" check
run1() { python3 -I - "$s" "$1" "$2" <<'PY'
import json, sys, psycopg2
c = psycopg2.connect(host=sys.argv[1], dbname="postgres", user="postgres"); c.autocommit = True
cur = c.cursor(); cur.execute(open(sys.argv[2], "rb").read().decode())
json.dump([dict(zip([d.name for d in cur.description], cur.fetchone()))], open(sys.argv[3], "w"))
cur.execute("select pg_catalog.txid_current_if_assigned() is null, current_setting('transaction_read_only')")
PY
}
chk() { set +e; python3 -I "$here/check_probe75.py" "$1" > "$s/v.json"; rc=$?; set -e; echo "$rc $(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["verdict"])' "$s/v.json")"; }
run1 "$here/TRANSPORT-PROBE-75K.sql" "$s/a.json"; [ "$(chk "$s/a.json")" = "0 TRANSPORT_OK" ] && grep -q '"wholeText": "exact"' "$s/v.json"
echo "ok  one-string submission: TRANSPORT_OK, whole text exact ($(wc -c < "$here/TRANSPORT-PROBE-75K.sql" | tr -d ' ') B)"
"$pgbin/psql" -X -q -h "$s" -U postgres -At -F '|' -f "$here/TRANSPORT-PROBE-75K.sql" | tail -1 > "$s/p.txt"
python3 -I -c 'import json,sys; v=open(sys.argv[1]).read().strip().split("|"); k=["ro","run_as","apply_bytes","apply_md5","pad_bytes","pad_md5","query_bytes","query_md5"]; json.dump([dict(zip(k,v))], open(sys.argv[2],"w"))' "$s/p.txt" "$s/p.json"
[ "$(chk "$s/p.json")" = "0 TRANSPORT_OK" ] && grep -q 're-framed' "$s/v.json"
echo "ok  psql -f (statements split): TRANSPORT_OK, whole text reported as re-framed"
python3 -I -c 'import sys; b=open(sys.argv[1],"rb").read(); i=b.index(b"k1_rebaseline_guard"); open(sys.argv[2],"wb").write(b[:i]+b"K"+b[i+1:])' "$here/TRANSPORT-PROBE-75K.sql" "$s/x.sql"
run1 "$s/x.sql" "$s/x.json"; [ "$(chk "$s/x.json")" = "2 TRANSPORT_ALTERED" ]
echo "ok  one byte changed in the carried APPLY-V6: TRANSPORT_ALTERED"
python3 -I -c 'import sys; b=open(sys.argv[1],"rb").read().replace(b";\n\n", b";\n"); open(sys.argv[2],"wb").write(b)' "$here/TRANSPORT-PROBE-75K.sql" "$s/y.sql"
cmp -s "$here/TRANSPORT-PROBE-75K.sql" "$s/y.sql" && { echo "no blank line to collapse"; exit 1; }
run1 "$s/y.sql" "$s/y.json"; [ "$(chk "$s/y.json")" = "2 TRANSPORT_ALTERED" ]
echo "ok  blank lines collapsed by a sender: TRANSPORT_ALTERED"
echo '[]' > "$s/e.json"; [ "$(chk "$s/e.json")" = "1 MALFORMED" ] && echo "ok  empty result: MALFORMED"
echo "probe75 test passed on PostgreSQL $("$pgbin/postgres" --version | awk '{print $3}')."
