# --- K-59 cases, on the ready/clean fixture, then the sealed commit as PRE then REC (flush-lag variant) ---
# K-61 chain: the one-statement G-R2 connector form gives the fingerprint PRE is then given
"${psql[@]}" -c "create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key);
  insert into supabase_migrations.schema_migrations values ('20261201150000'), ('20261207090000'), ('20261207100000'), ('20261212090000')" >/dev/null
python3 -I -c '
import re
b = open("supabase/migrations/20260716112908_production_schema_baseline.sql").read()
print(re.search(r"CREATE TABLE public.\"lineCombinations\" \(.*?\n\);", b, re.S)[0])
print(re.search(r"GRANT [^;]+ ON TABLE public.\"lineCombinations\" TO service_role;", b)[0])' > "@TMP@/lc.sql"
"${psql[@]}" -f "@TMP@/lc.sql" >/dev/null   # G2 reads lineCombinations (empty here), as the premig fixture adds it
"${psql[@]}" -c "insert into public.\"lineCombinations\" select g, t, '{}', '{}', '{}' from unnest(array[2026020350, 2026020420, 2026020500]::bigint[]) g, unnest(array[1, 2]::smallint[]) t" >/dev/null
python3 -I "@GR2C@/build_gr2c.py" 2026-12-10 "@TMP@/g" >/dev/null
gv=$(python3 -I - "$scratch" "@TMP@" "@GR2C@" "$fp" "@PINS@" <<'PY'
import json, subprocess, sys
import psycopg2
sock, tmp, gr2c, fp, pins = sys.argv[1:6]
c = psycopg2.connect(host=sock, dbname="postgres", user="postgres"); c.autocommit = True
cur = c.cursor(); cur.execute(open(f"{tmp}/g/G-R2-CONNECTOR-2026-12-10.sql").read())
row = dict(zip([x.name for x in cur.description], cur.fetchone()))
json.dump([row], open(f"{tmp}/g/r.json", "w"), default=str)
r = subprocess.run([sys.executable, "-I", f"{gr2c}/check_gr2c.py", "2026-12-10", pins, f"{tmp}/g/r.json"], capture_output=True, text=True)
v = json.loads(r.stdout)
assert row["g3"]["fingerprint"] == fp == v["fingerprint"], (row["g3"].get("fingerprint"), fp)
assert row["g1"]["status"] == "ready" and row["g3"]["status"] == "clean"
assert v["verdict"] == "GO" and r.returncode == 0, v
print(f"{v['verdict']} exit {r.returncode}")
PY
)
echo "ok  G-R2 connector form at D* Dec 10 on the ready/clean fixture: readiness ready, inputs clean, the fingerprint PRE is given; two line rows per game added: check_gr2c says $gv"
pre 2026-12-10 fixture "$fp" >/dev/null
[ "$(rb pre 2026-12-10 "$fp")" = PRE_OK ] && [ "$(rows)" = 0 ]
echo "ok  PRE: pending snapshot (clean, this fingerprint, -infinity), no row; readback PRE_OK"
[ "$("${psql[@]}" -At -c "set role service_role;
  select (select count(*) from public.ranking_readiness_rebaseline) = 0
    and public.read_rankings_publication_readiness(20262027, '2026-11-19', '2026-12-10') = public.k1_readiness_compute(20262027, '2026-11-19', '2026-12-10')
    and public.read_rankings_publication_readiness(20262027, '2026-11-19', '2026-12-10')->>'status' is distinct from 'pending'
    and public.read_k1_rebaseline_input_check('2026-12-10') = public.k1_input_check_compute('2026-12-10')" | tail -1)" = t ]
[ "$("${psql[@]}" -At -c "begin;
  insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref, verified_fingerprint)
    values (20262027, '2026-11-19', '2026-12-10', 'TJ', 'hand', '$fp');
  set local role service_role;
  select public.k1_rebaseline_snapshot(20262027, '2026-11-19', '2026-12-10') is null
    and public.read_rankings_publication_readiness(20262027, '2026-11-19', '2026-12-10')->>'status' is distinct from 'pending';
  rollback;" | grep -E '^(t|f)$')" = t ]
echo "E2 between the calls (service_role): no row (rebaseline_not_recorded), both wrappers compute, never 'pending'; even with a hand-inserted row (rolled back) the pending snapshot is not served"
echo "ok  between the calls: E2's path is never served the pending snapshot"
"${psql[@]}" -c "update public.wgo_skater_stats set player_id = player_id where ctid = (select ctid from public.wgo_skater_stats limit 1)" >/dev/null
sleep 1
refused "k1_ar4rec_inputs_moved" rec 2026-12-10 fixture "$fp"
[ "$(rb rec 2026-12-10 "$fp")" = RERUN_PRE ] && [ "$(rows)" = 0 ]
echo "ok  a write between the calls (wgo_skater_stats, counted): REC refused (inputs_moved), readback RERUN_PRE (exit 4), no row"
pre 2026-12-10 fixture "$fp" >/dev/null
"${psql[@]}" -c "insert into public.cron_job_audit (job_name, run_time, status, details) values ('/api/v1/db/update-games', '2026-12-12 09:30Z', 'success', '{}')" >/dev/null
refused "k1_ar4rec_inputs_moved" rec 2026-12-10 fixture "$fp"
[ "$(rb rec 2026-12-10 "$fp")" = RERUN_PRE ]
"${psql[@]}" -c "delete from public.cron_job_audit where run_time = '2026-12-12 09:30Z'" >/dev/null
[ "$(rows)" = 0 ]
echo "ok  a write between the calls (an update-games audit row after D*): REC refused (inputs_moved), no row"
pre 2026-12-10 fixture "$fp" >/dev/null
"${psql[@]}" -c "update public.k1_rebaseline_check_snapshot set readiness = jsonb_set(readiness, '{preAt}', to_jsonb(clock_timestamp() - interval '2 hours 1 minute'))" >/dev/null
refused "k1_ar4rec_pre_stale" rec 2026-12-10 fixture "$fp"
[ "$(rb rec 2026-12-10 "$fp")" = NOT_RECORDED ] && [ "$(rows)" = 0 ]
echo "ok  PRE older than 2 h: REC refused (pre_stale), PRE's state stands (readback NOT_RECORDED), no row"
pre 2026-12-10 fixture "$fp" >/dev/null
refused "k1_ar4rec_no_pre" rec 2026-12-11 fixture "$fp"
refused "k1_ar4rec_no_pre" rec 2026-12-10 fixture "$(printf 'c%.0s' $(seq 64))"
[ "$(rb rec 2026-12-10 "$fp")" = NOT_RECORDED ] && [ "$(rows)" = 0 ]
echo "ok  REC for another D* or another fingerprint than PRE's: refused (no_pre), nothing written"
"${psql[@]}" -c "begin; lock table public.k1_rebaseline_check_snapshot in access exclusive mode; select pg_sleep(4); commit;" >/dev/null &
lk=$!; sleep 1
refused "lock timeout" rec 2026-12-10 fixture "$fp"
wait $lk
[ "$(rb rec 2026-12-10 "$fp")" = NOT_RECORDED ] && [ "$(rows)" = 0 ]
echo "ok  REC stopped by its 2 s lock timeout (a held lock): nothing written, PRE's state intact (readback NOT_RECORDED, PENDING)"
"${psql[@]}" -c "delete from public.k1_rebaseline_check_snapshot" >/dev/null
refused "k1_ar4rec_no_pre" rec 2026-12-10 fixture "$fp"
[ "$(rb rec 2026-12-10 "$fp")" = NOT_RECORDED ]
echo "ok  REC with no PRE: refused (no_pre), readback NOT_RECORDED (NONE)"
pre 2026-12-10 fixture "$fp" -1 > "@TMP@/w.txt" 2>&1
[ "$(rb pre 2026-12-10 "$fp")" = PRE_OK ]
"${psql[@]}" -c "update public.wgo_skater_stats set player_id = player_id where ctid = (select ctid from public.wgo_skater_stats limit 1)" >/dev/null
sleep 1
refused "k1_ar4rec_inputs_moved" rec 2026-12-10 fixture "$fp" -1
[ "$(rows)" = 0 ]
echo "ok  wrapped in the transport's own transaction (psql -1): PRE commits (PRE_OK); a refused REC writes nothing"
pre 2026-12-10 fixture "$fp" >/dev/null
[ "$(rb pre 2026-12-10 "$fp")" = PRE_OK ]
pms=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["pre_ms"])' "@TMP@/rbv.json")
echo "ok  PRE records its own elapsed time in the snapshot: preMs $pms"
# flush lag: a write in a session that has just flushed stays unflushed while that session is busy
"${psql[@]}" -c "select count(*) from public.games" -c "update public.wgo_skater_stats set player_id = player_id where ctid = (select ctid from public.wgo_skater_stats limit 1)" -c "select pg_sleep(8)" >/dev/null &
bg=$!; sleep 1
rec 2026-12-10 fixture "$fp" >/dev/null
