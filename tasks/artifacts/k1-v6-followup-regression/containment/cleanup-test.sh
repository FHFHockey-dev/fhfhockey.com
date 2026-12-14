#!/usr/bin/env bash
# Offline proof of A-R5-COMPOSITE-CLEANUP (K-75). Disposable PostgreSQL only.   PGBIN=... bash cleanup-test.sh
# Runs the sealed atomic-pair rehearsal (rebaseline/harness-dec04, production scale, the real 20261201150000) on a copy
# that keeps the cluster up, then: shows the leak (a staged, unpublished date is what playerMatrix's fallback query
# returns); every refusal; the cleanup after a failed publish and after a lost answer settled failed by A-R5-RECONCILE;
# and that a published-then-rolled-back date is sealed (refused).
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "$here/../../rebaseline/harness-dec04" && pwd)
pgbin=${PGBIN:-$(pg_config --bindir)}
tmp=$(mktemp -d /tmp/k1-cln.XXXXXX)
for d in 2026-12-11 2026-12-12; do
  python3 -I "$here/build_cleanup.py" "$d" "$tmp"; cmp -s "$tmp/A-R5-COMPOSITE-CLEANUP-$d.sql" "$here/A-R5-COMPOSITE-CLEANUP-$d.sql" || { echo "FAILED: $d form"; exit 1; }
done
echo "ok  the Dec 11 and Dec 12 cleanup forms regenerate byte for byte"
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
scratch=""
trap '[ -n "$scratch" ] && { "$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"; }; rm -rf "$tmp"' EXIT
PGBIN="$pgbin" bash "$t" > "$tmp/harness.txt" 2>&1 || { tail -20 "$tmp/harness.txt"; exit 1; }
scratch=$(cat "$tmp/scratch")
grep -q "^Rankings atomic pair rehearsal passed" "$tmp/harness.txt"
echo "ok  the sealed atomic-pair rehearsal passed on the copy; Dec 5 is served"
psql=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$scratch" -U postgres)
q() { "${psql[@]}" -At -c "$1"; }
form() { python3 -I "$here/build_cleanup.py" "$1" "$tmp" >/dev/null; set +e; "${psql[@]}" -At -f "$tmp/A-R5-COMPOSITE-CLEANUP-$1.sql" > "$tmp/out" 2> "$tmp/err"; local rc=$?; set -e; echo $rc; }
# playerMatrix's fallback read (fetchCompositeRatingsByPlayerId): the date, the window, the strength and the pool only.
leak() { q "select count(*) from public.skater_composite_ratings where season_id = 20262027 and snapshot_date = '$1'
  and window_type = 'season' and window_size = 0 and strength_state = '5v5' and peer_group_type = 'all_skaters' and peer_group_key = 'all_skaters'"; }
served() { q "select public.latest_ranking_publication_cutoff(20262027)"; }
stage() { q "select public.fx_claim(date '$1'); select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics());
  select public.fx_stage_rankings(date '$1'); select public.fx_stage_composite(date '$1');" >/dev/null; }
d5=$(leak 2026-12-05); e5=$(q "select count(*) from public.entity_metric_rankings where snapshot_date = '2026-12-05'")
stage 2026-12-06
[ "$(leak 2026-12-06)" = 796 ] && [ "$(served)" = 2026-12-05 ]
echo "ok  the leak: Dec 6 staged and unpublished (served Dec 5); the fallback's own query at Dec 6 returns 796 composite rows"
[ "$(form 2026-12-06)" = 3 ] && grep -q k1_cleanup_open_claim "$tmp/err" && [ "$(leak 2026-12-06)" = 796 ]
echo "ok  while the claim is running: refused (open_claim), nothing changed"
( "${psql[@]}" -c "select pg_advisory_lock(1481197138, 20261118), pg_sleep(4)" >/dev/null & ); sleep 1
q "select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'publishing', 'failed', 'publish failed', '{}')" >/dev/null 2>&1 || true
[ "$(form 2026-12-06)" = 3 ] && grep -q k1_cleanup_publish_lock "$tmp/err" && [ "$(leak 2026-12-06)" = 796 ]
sleep 4
echo "ok  another session holding the pair lock: refused (publish_lock), nothing changed"
[ "$(q "select status from public.ranking_publication_dispatches where target_date = '2026-12-06' order by started_at desc limit 1")" = failed ] \
  || q "select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'publishing', 'failed', 'publish failed', '{}')" >/dev/null
q "insert into public.skater_composite_ratings select (jsonb_populate_record(null::public.skater_composite_ratings, to_jsonb(c) || '{\"strength_state\":\"all\"}')).*
  from public.skater_composite_ratings c where snapshot_date = '2026-12-06' and strength_state = '5v5' order by player_id limit 1" >/dev/null
e6=$(q "select count(*) from public.entity_metric_rankings where snapshot_date = '2026-12-06'")
[ "$(form 2026-12-06)" = 0 ] && grep -q '"deleted": 796' "$tmp/out" && [ "$(leak 2026-12-06)" = 0 ] && [ "$(served)" = 2026-12-05 ]
[ "$(leak 2026-12-05)" = "$d5" ] && [ "$(q "select count(*) from public.entity_metric_rankings where snapshot_date = '2026-12-05'")" = "$e5" ]
[ "$(q "select count(*) from public.entity_metric_rankings where snapshot_date = '2026-12-06'")" = "$e6" ]
[ "$(q "select count(*) from public.skater_composite_ratings where snapshot_date = '2026-12-06' and strength_state = 'all'")" = 1 ] && grep -q '"otherShapesUntouched": 1' "$tmp/out"
echo "ok  after a failed publish: cleaned (a strength-'all' row at Dec 6, another shape, untouched) ($(cut -c1-150 "$tmp/out")); the fallback query at Dec 6 returns 0; Dec 5's rows and Dec 6's ranking rows untouched; served Dec 5"
[ "$(form 2026-12-06)" = 3 ] && grep -q k1_cleanup_no_rows "$tmp/err"
echo "ok  a second run: refused (no_rows)"
[ "$(form 2026-12-05)" = 3 ] && grep -q k1_cleanup_issued "$tmp/err" && [ "$(leak 2026-12-05)" = "$d5" ]
echo "ok  the served Dec 5: refused (issued), nothing changed"
# A lost answer: ambiguous -> refused; A-R5-RECONCILE (its 5-minute wait pinned to 0 s) settles it failed -> cleaned.
stage 2026-12-07
q "select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'publishing', 'ambiguous', 'fetch failed', '{}')" >/dev/null
[ "$(form 2026-12-07)" = 3 ] && grep -q k1_cleanup_open_claim "$tmp/err"
python3 -I "$here/../ar6readback/build_reconcile.py" 2026-12-07 "$tmp" >/dev/null
sed "s/v_quiet constant interval := interval '5 minutes';/v_quiet constant interval := interval '0 seconds';/" "$tmp/A-R5-RECONCILE-2026-12-07.sql" > "$tmp/R0.sql"
"${psql[@]}" -At -f "$tmp/R0.sql" | grep -q '"resolution": "failed"'
[ "$(form 2026-12-07)" = 0 ] && grep -q '"deleted": 796' "$tmp/out" && [ "$(leak 2026-12-07)" = 0 ]
echo "ok  a lost answer: refused while ambiguous; after A-R5-RECONCILE settles it failed, cleaned (fallback query at Dec 7: 0)"
# Published, then rolled back: the date stays issued, its rows are sealed: refused.
stage 2026-12-08
q "select public.publish_ranking_pair(public.fx_dispatch(), 20262027, date '2026-12-08')" >/dev/null
q "select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'readback', 'complete', null, '{}')" >/dev/null
tok=$(q "select evidence->>'publishToken' from public.ranking_publication_dispatches where id = public.fx_dispatch()")
q "select public.rollback_ranking_pair(public.fx_dispatch(), '$tok'::timestamptz, '{\"operator\":\"k1-test\",\"receipt\":\"cleanup-test\"}')" >/dev/null
[ "$(served)" = 2026-12-05 ] && [ "$(leak 2026-12-08)" = 796 ]
[ "$(form 2026-12-08)" = 3 ] && grep -q k1_cleanup_issued "$tmp/err" && [ "$(leak 2026-12-08)" = 796 ]
echo "ok  published then rolled back (served back to Dec 5): Dec 8 stays issued and sealed; refused (issued); its 796 rows remain readable by the fallback at Dec 8"
# K-78: the composite count read and its checker, on this state: Dec 5 published; Dec 6 holds one other-shape row;
# Dec 7 cleaned; Dec 4 (by the rehearsal itself) and Dec 8 published then rolled back (796 staged-shape rows, markers no longer complete).
count() { "${psql[@]}" -At -f "$here/COMPOSITE-COUNT-READ.sql" | python3 -I -c 'import json,sys
r, m, b = sys.stdin.read().rstrip("\n").rsplit("|", 2); json.dump([{"result": r, "result_md5": m, "result_bytes": int(b)}], open(sys.argv[1], "w"))' "$tmp/cc.json"
  set +e; python3 -I "$here/check_composite_count.py" "$tmp/cc.json" > "$tmp/cc.out"; echo $? > "$tmp/cc.rc"; set -e; }
count
[ "$(cat "$tmp/cc.rc")" = 2 ] && grep -q '"UNPUBLISHED_ROWS"' "$tmp/cc.out" && [ "$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["unpublishedDates"])' "$tmp/cc.out")" = "['2026-12-04', '2026-12-08']" ] \
  || { echo "FAILED: count read: $(cat "$tmp/cc.out")"; exit 1; }
python3 -I -c 'import json,sys
d = {x[0]: x[1:] for x in json.load(open(sys.argv[1]))["dates"]}
assert d["2026-12-05"] == [796, 796, True] and d["2026-12-06"] == [1, 0, False] and "2026-12-07" not in d and d["2026-12-08"] == [796, 796, False] and d["2026-12-04"] == [796, 796, False], d' "$tmp/cc.out"
echo "ok  K-78 count read: Dec 5 796 rows with a complete marker; Dec 6 one other-shape row; Dec 7 none; Dec 4 (the rehearsal's own rolled-back date) and Dec 8 796 staged-shape rows each, no complete marker: UNPUBLISHED_ROWS ['2026-12-04', '2026-12-08'] (exit 2)"
[ "$("${psql[@]}" -At -c "show transaction_read_only")" = off ] && grep -q '"runAs": "postgres"' "$tmp/cc.out"
python3 -I -c 'import json,sys; j=json.load(open(sys.argv[1])); j[0]["result"] = j[0]["result"].replace("796", "795", 1); json.dump(j, open(sys.argv[1], "w"))' "$tmp/cc.json"
set +e; python3 -I "$here/check_composite_count.py" "$tmp/cc.json" > "$tmp/cc.out"; rc=$?; set -e
[ "$rc" = 1 ] && grep -q "result_md5" "$tmp/cc.out" || { echo "FAILED: altered text not caught"; exit 1; }
echo "ok  K-78 checker: one changed digit in the saved text is MALFORMED (md5), exit 1"
q "set session_replication_role = replica; delete from public.skater_composite_ratings where snapshot_date in ('2026-12-04', '2026-12-08')" >/dev/null
count; [ "$(cat "$tmp/cc.rc")" = 0 ] && grep -q '"NO_UNPUBLISHED_ROWS"' "$tmp/cc.out" || { echo "FAILED: clean state: $(cat "$tmp/cc.out")"; exit 1; }
echo "ok  K-78 count read with Dec 4's and Dec 8's rows removed (test only, seal bypassed in the fixture): NO_UNPUBLISHED_ROWS (exit 0)"
echo "A-R5-COMPOSITE-CLEANUP test passed on $("$pgbin/postgres" --version | cut -d' ' -f3)."
