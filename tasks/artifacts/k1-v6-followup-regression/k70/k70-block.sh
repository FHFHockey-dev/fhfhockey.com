# --- K-70 block (inserted by k70-test.sh after k59-cases.sh's GO check, which it reuses verbatim; D* = Dec 10) ---
q1() { "${psql[@]}" -At -c "$1"; }
lines_audit() {  # lines_audit <run_time sql> <status> <response text>: the */25 job's own audit shape (withCronJobAudit)
  q1 "insert into public.cron_job_audit (job_name, run_time, status, details) values ('/api/v1/db/update-line-combinations', $1, '$2',
    jsonb_build_object('method', 'GET', 'url', '/api/v1/db/update-line-combinations?count=10', 'statusCode', 200,
      'response', \$r\$$3\$r\$, 'responseTruncated', false))" >/dev/null
}
UPTODATE='{"success":true,"message":"Recent current-season line combination data are up to date."}'
FAILED='{"success":false,"message":"Failed to update line combinations."}'
ic() { q1 "select (v->>'status') || ' ' || (v->'inconclusive')::text || ' ' || left(v->>'fingerprint', 12) from (select public.k1_input_check_compute('2026-12-10') v) x"; }
snap() { q1 "select public.k1_rebaseline_snapshot(20262027, '2026-11-19', '2026-12-10') is not null"; }
# 1. PRE -> a Lines up_to_date audit -> REC: refused, RERUN_PRE (the */25 job between the calls).
pre 2026-12-10 fixture "$fp" >/dev/null
lines_audit "clock_timestamp()" success "$UPTODATE"
refused "k1_ar4rec_inputs_moved" rec 2026-12-10 fixture "$fp"
[ "$(rb rec 2026-12-10 "$fp")" = RERUN_PRE ] && [ "$(rows)" = 0 ]
echo "ok  K70-1a: a Lines up_to_date audit between PRE and REC: REC refused (inputs_moved), readback RERUN_PRE, nothing recorded"
pre 2026-12-10 fixture "$fp" >/dev/null; rec 2026-12-10 fixture "$fp" >/dev/null; sleep 2
[ "$(rb rec 2026-12-10 "$fp")" = RECORDED ] && [ "$(snap)" = t ] || { echo "K70: no snapshot hit after RECORDED"; exit 1; }
echo "ok  K70-1b: a fresh PRE/REC pair then records; the snapshot is served"
# 2. A Lines up_to_date audit after REC: the snapshot misses; live answers equal the snapshot's (digest-neutral).
sr=$(q1 "select md5((public.k1_rebaseline_snapshot(20262027, '2026-11-19', '2026-12-10'))::text)")
lines_audit "clock_timestamp()" success "$UPTODATE"; sleep 1
[ "$(snap)" = f ] || { echo "K70: snapshot still served"; exit 1; }
live=$(q1 "select md5(jsonb_build_object('readiness', public.k1_readiness_compute(20262027, '2026-11-19', '2026-12-10'), 'inputCheck', public.k1_input_check_compute('2026-12-10'))::text)")
[ "$live" = "$sr" ] || { echo "K70: live answers differ from the snapshot ($live vs $sr)"; exit 1; }
echo "ok  K70-2: a Lines up_to_date audit after REC: snapshot MISS; the live readiness and input check equal the snapshot byte for byte (md5 ${sr:0:12}); input check: $(ic)"
# 3. A failed unnamed Lines audit, dated BEFORE D* (after the floor): inconclusive, permanently; G-R2c says HOLD.
floor=$(q1 "select public.k1_input_check_compute('2026-12-10')->>'oldestBuild'")
lines_audit "timestamptz '$floor' + interval '1 hour'" failure "$FAILED"
[[ "$(ic)" == "inconclusive [\"provider_audit_names_no_input\"]"* ]] || { echo "K70: not inconclusive: $(ic)"; exit 1; }
gv=$(python3 -I - "$scratch" "@TMP@" "@GR2C@" "@PINS@" <<'PY'
import json, subprocess, sys
import psycopg2
sock, tmp, gr2c, pins = sys.argv[1:5]
c = psycopg2.connect(host=sock, dbname="postgres", user="postgres"); c.autocommit = True
cur = c.cursor(); cur.execute(open(f"{tmp}/g/G-R2-CONNECTOR-2026-12-10.sql").read())
row = dict(zip([x.name for x in cur.description], cur.fetchone()))
json.dump([row], open(f"{tmp}/g/k70.json", "w"), default=str)
r = subprocess.run([sys.executable, "-I", f"{gr2c}/check_gr2c.py", "2026-12-10", pins, f"{tmp}/g/k70.json"], capture_output=True, text=True)
print(f"{json.loads(r.stdout)['verdict']} exit {r.returncode}")
PY
)
[ "$gv" = "HOLD exit 2" ] || { echo "K70: G-R2c did not hold: $gv"; exit 1; }
echo "ok  K70-3: one failed unnamed Lines audit at the floor + 1 h (before D*): input check inconclusive [provider_audit_names_no_input], G-R2c HOLD; it stays until the floor moves past it (a later rebuild of every consumed row)"
lines_audit "clock_timestamp()" success "$UPTODATE"
[[ "$(ic)" == inconclusive* ]] && echo "ok  K70-3b: a later up_to_date audit does not clear it: $(ic)"
# 4. The hold: E2 ends a claimed manual_pair dispatch running -> blocked. input_check_unavailable writes no hold (v6);
#    inconclusive_inputs writes one, and hold_open is then true.
# This fixture predates step 2, whose mode list adds manual_pair (20261201150000 l.39); the same constraint is set here.
q1 "alter table public.ranking_publication_dispatches drop constraint ranking_publication_dispatches_mode_check,
  add constraint ranking_publication_dispatches_mode_check check (mode in ('scheduled', 'manual_rankings', 'manual_composites', 'manual_pair', 'rollback'))" >/dev/null
hid() { q1 "insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, prior_cutoff) values (20262027, '2026-12-10', 'manual_pair', 'running', 'claim', '2026-11-19') returning id"; }
d1=$(hid); q1 "update public.ranking_publication_dispatches set status = 'blocked', reason = 'input_check_unavailable', finished_at = clock_timestamp() where id = '$d1'" >/dev/null
[ "$(q1 "select count(*) from public.ranking_readiness_rebaseline_holds")" = 0 ] && [ "$(q1 "select public.k1_rebaseline_hold_open(20262027, '2026-12-10')")" = f ]
echo "ok  K70-4a: running -> blocked (input_check_unavailable): no hold (v6), hold_open false"
d2=$(hid); q1 "update public.ranking_publication_dispatches set status = 'blocked', reason = 'inconclusive_inputs', finished_at = clock_timestamp() where id = '$d2'" >/dev/null
[ "$(q1 "select count(*) || ' ' || min(reason) from public.ranking_readiness_rebaseline_holds")" = "1 inconclusive_inputs" ] && [ "$(q1 "select public.k1_rebaseline_hold_open(20262027, '2026-12-10')")" = t ]
echo "ok  K70-4b: running -> blocked (inconclusive_inputs): a hold, hold_open true (terminal for Dec 10 until a new G-R2 and A-R4)"
# 5. A Lines tick that WROTE lines (written_ids_listed) for a consumed game, after the build: the input check goes stale
#    (a touch after the consumed row was built), so E2's beforePublish would return stale_inputs and write a hold.
q1 "delete from public.cron_job_audit where job_name = '/api/v1/db/update-line-combinations' and status = 'failure'" >/dev/null
[[ "$(ic)" == clean* ]] || { echo "K70: not clean again after removing the failed audit: $(ic)"; exit 1; }
gid=$(q1 "select w.game_id from public.wgo_skater_stats w where w.season_id = 20262027 and w.games_played = 1 and w.date = '2026-12-10' order by w.game_id limit 1")
[ -n "$gid" ] || { echo "K70: no D* game"; exit 1; }
lines_audit "greatest(clock_timestamp(), (select max(updated_at) from public.rolling_player_game_metrics) + interval '1 minute')" success "{\"success\":true,\"message\":\"Successfully updated the line combinations for these games [$gid]\"}"
r5=$(ic)
[[ "$r5" == stale* ]] || { echo "K70: written_ids_listed for D* WGO game $gid did not make the check stale: $r5"; exit 1; }
echo "ok  K70-5: a Lines audit that wrote lines for D* game $gid after the build: input check $r5 -> beforePublish stale_inputs -> a hold (as K70-4b); a writing tick is not benign"
echo "ok  K70 reproductions done"
exit 0
