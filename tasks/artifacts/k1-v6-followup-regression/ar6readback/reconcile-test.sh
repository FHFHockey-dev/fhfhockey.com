#!/usr/bin/env bash
# Offline proof of A-R5-RECONCILE and check_ar6.py's reconciled rule 1 (K-71 item 4). Disposable PostgreSQL only.
#   PGBIN=/opt/homebrew/opt/postgresql@17/bin bash reconcile-test.sh
# Runs the sealed atomic-pair rehearsal (rebaseline/harness-dec04, production scale, the real 20261201150000 publish) on
# a temporary copy with two changes: Dec 5's dispatch, after its real publish committed, is recorded `ambiguous` at
# stage publishing (E2's lost acknowledgement) instead of `complete` at readback; and the cluster stays up. Then:
#   - A-R6 for Dec 5 says FAIL on rule 1; the form refuses while the claim is fresh (writer_recent);
#   - with the 5-minute wait pinned to 0 s (the test's only change to the form), it settles Dec 5 `complete`; A-R6 PASS;
#   - a second run refuses (no_open_claim); a Dec 6 claim that staged rows but never published settles `failed`, no
#     markers, served still Dec 5, no hold; another session holding the pair lock, or running a pair statement, refuses.
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "$here/../../rebaseline/harness-dec04" && pwd)
pgbin=${PGBIN:-$(pg_config --bindir)}
tmp=$(mktemp -d /tmp/k1-rec.XXXXXX)
for d in 2026-12-11 2026-12-12; do
  python3 -I "$here/build_reconcile.py" "$d" "$tmp"; cmp -s "$tmp/A-R5-RECONCILE-$d.sql" "$here/A-R5-RECONCILE-$d.sql" || { echo "FAILED: $d reconcile form"; exit 1; }
  python3 -I "$here/build_ar6.py" "$d" "$tmp"; cmp -s "$tmp/A-R6-READBACK-$d.sql" "$here/A-R6-READBACK-$d.sql" || { echo "FAILED: $d A-R6 form"; exit 1; }
done
echo "ok  the Dec 11 and Dec 12 reconcile and A-R6 forms regenerate byte for byte"
cp -R "$src" "$tmp/h"
t="$tmp/h/supabase/tests/rankings_atomic_pair.sh"
python3 -I - "$t" "$tmp" <<'PY'
import sys
from pathlib import Path
p, tmp = Path(sys.argv[1]), sys.argv[2]
s = p.read_text()
o = "select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'readback', 'complete', null, '{}');"
assert s.count(o) == 2
i = s.rindex(o)
s = s[:i] + s[i:].replace(o, "select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'publishing', 'ambiguous', 'fetch failed: lost acknowledgement', '{}');")
o = """trap '"$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT"""
assert s.count(o) == 1
s = s.replace(o, f'echo "$scratch" > {tmp}/scratch')
p.write_text(s)
PY
scratch=""
trap '[ -n "$scratch" ] && { "$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"; }; rm -rf "$tmp"' EXIT
PGBIN="$pgbin" bash "$t" > "$tmp/harness.txt" 2>&1 || { tail -20 "$tmp/harness.txt"; exit 1; }
scratch=$(cat "$tmp/scratch")
grep -q "^Rankings atomic pair rehearsal passed" "$tmp/harness.txt"
echo "ok  the sealed rehearsal passed on the copy; Dec 5 published, then recorded ambiguous (a lost acknowledgement)"
psql=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$scratch" -U postgres)
q() { "${psql[@]}" -At -c "$1"; }
for d in 2026-12-05 2026-12-06; do
  python3 -I "$here/build_reconcile.py" "$d" "$tmp"
  sed "s/v_quiet constant interval := interval '5 minutes';/v_quiet constant interval := interval '0 seconds';/" "$tmp/A-R5-RECONCILE-$d.sql" > "$tmp/R0-$d.sql"
  [ "$(diff "$tmp/A-R5-RECONCILE-$d.sql" "$tmp/R0-$d.sql" | grep -c '^[<>]')" = 2 ]
done
ar6() { python3 -I "$here/build_ar6.py" "$1" "$tmp"; "${psql[@]}" -At -F $'\t' -f "$tmp/A-R6-READBACK-$1.sql" > "$tmp/$1.txt"
  python3 -I -c 'import json,sys; f,v=open(sys.argv[1]).read().rstrip("\n").split("\t"); json.dump([{"form":f,"readback":json.loads(v)}], open(sys.argv[2],"w"))' "$tmp/$1.txt" "$tmp/$1.json"
  set +e; python3 -I "$here/check_ar6.py" "$1" "$tmp/$1.json" > "$tmp/$1.v"; local rc=$?; set -e; echo "$rc $(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["verdict"])' "$tmp/$1.v")"; }
form() { set +e; "${psql[@]}" -At -F '|' -f "$1" > "$tmp/out" 2> "$tmp/err"; local rc=$?; set -e; echo $rc; }
st() { q "select status || '/' || stage from public.ranking_publication_dispatches where target_date = '$1' and mode = 'manual_pair' order by started_at desc limit 1"; }
snap() { q "select md5(string_agg(id::text || status || stage || updated_at::text, ',' order by id)) || (select count(*) from public.ranking_publications)::text from public.ranking_publication_dispatches"; }
[ "$(ar6 2026-12-05)" = "2 FAIL" ] && grep -q '"1: dispatch ambiguous/publishing' "$tmp/2026-12-05.v"
echo "ok  A-R6 before reconciling: FAIL on rule 1 (ambiguous/publishing)"
s0=$(snap)
python3 -I "$here/build_reconcile.py" 2026-12-05 "$tmp" >/dev/null
[ "$(form "$tmp/A-R5-RECONCILE-2026-12-05.sql")" = 3 ] && grep -q k1_reconcile_writer_recent "$tmp/err" && [ "$(snap)" = "$s0" ]
echo "ok  the form as sealed, right after the lost acknowledgement: refused (writer_recent), nothing changed"
( "${psql[@]}" -c "select pg_advisory_lock(1481197138, 20261118), pg_sleep(4)" >/dev/null & ); sleep 1
[ "$(form "$tmp/R0-2026-12-05.sql")" = 3 ] && grep -q k1_reconcile_publish_lock "$tmp/err" && [ "$(snap)" = "$s0" ]
sleep 4
echo "ok  another session holding the pair lock: refused (publish_lock), nothing changed"
( "${psql[@]}" -c "with w as (update public.ranking_publications set updated_at = updated_at where false returning 1) select pg_sleep(4)" >/dev/null & ); sleep 1
[ "$(form "$tmp/R0-2026-12-05.sql")" = 3 ] && grep -q k1_reconcile_writer_active "$tmp/err" && [ "$(snap)" = "$s0" ]
sleep 4
echo "ok  another session running a write on a pair table: refused (writer_active), nothing changed"
( "${psql[@]}" -c "select pg_sleep(4) where 'publish_ranking_pair' is not null" >/dev/null & ); sleep 1
[ "$(form "$tmp/R0-2026-12-05.sql")" = 3 ] && grep -q k1_reconcile_writer_active "$tmp/err" && [ "$(snap)" = "$s0" ]
sleep 4
echo "ok  another session whose statement names a pair RPC: refused (writer_active), nothing changed"
( "${psql[@]}" -c "select pg_sleep(6) from public.ranking_publications, public.skater_composite_ratings limit 1" >/dev/null & ); sleep 1
[ "$(form "$tmp/R0-2026-12-05.sql")" = 0 ] && grep -q '"resolution": "complete"' "$tmp/out" && [ "$(st 2026-12-05)" = "complete/operator_reconciliation" ]
echo "ok  a reader on the pair tables does not block (a page read running at the same time)"; sleep 6
echo "ok  reconciled: Dec 5 complete/operator_reconciliation ($(cut -c1-120 "$tmp/out" | tr '\n' ' ')...)"
[ "$(ar6 2026-12-05)" = "0 PASS" ]
echo "ok  A-R6 after reconciling: PASS (rule 1 accepts A-R5-RECONCILE's complete; rules 2-5 hold on the markers)"
python3 -I - "$here/check_ar6.py" "$tmp" <<'PY'
import copy, json, subprocess, sys
chk, tmp = sys.argv[1:3]
base = json.load(open(f"{tmp}/2026-12-05.json"))
def v(mut):
    b = copy.deepcopy(base); mut(b[0]["readback"]["dispatch"][-1]); json.dump(b, open(f"{tmp}/m.json", "w"))
    return subprocess.run([sys.executable, "-I", chk, "2026-12-05", f"{tmp}/m.json"], capture_output=True).returncode
assert v(lambda x: x["reconciliation"].update(k1Form="hand")) == 2
assert v(lambda x: x["reconciliation"].update(served="2026-11-19")) == 2
assert v(lambda x: x["reconciliation"].update(issued=False)) == 2
assert v(lambda x: x.update(reconciliation=None)) == 2
assert v(lambda x: x.update(status="failed")) == 2
print("ok  rule 1 refuses a hand reconciliation, a wrong served date, issued false, no evidence, or a failed settlement")
PY
[ "$(form "$tmp/R0-2026-12-05.sql")" = 3 ] && grep -q k1_reconcile_no_open_claim "$tmp/err"
echo "ok  a second run: refused (no_open_claim)"
q "select public.fx_claim(date '2026-12-06'); select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics()); select public.fx_stage_rankings(date '2026-12-06');
   select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'publishing', 'ambiguous', 'fetch failed', '{}')" >/dev/null
[ "$(form "$tmp/R0-2026-12-06.sql")" = 0 ] && grep -q '"resolution": "failed"' "$tmp/out" && [ "$(st 2026-12-06)" = "failed/operator_reconciliation" ]
[ "$(q "select public.latest_ranking_publication_cutoff(20262027)")" = 2026-12-05 ] && [ "$(q "select count(*) from public.ranking_publications where snapshot_date = '2026-12-06'")" = 0 ]
echo "ok  Dec 6, staged but never published: reconciled failed; no markers; served still Dec 5"
[ "$(q "select count(*) from public.ranking_publication_dispatches where status in ('running','ambiguous')")" = 0 ]
echo "ok  no open claim remains: the single-writer index is free"
echo "A-R5-RECONCILE test passed on $("$pgbin/postgres" --version | cut -d' ' -f3)."
