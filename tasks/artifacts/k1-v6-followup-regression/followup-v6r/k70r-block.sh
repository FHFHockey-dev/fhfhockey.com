# --- K-75 v6r block (replaces k70-block.sh in the v6r copy; runs after k59-cases.sh's GO check; D* = Dec 10) ---
q1() { "${psql[@]}" -At -c "$1"; }
lines_audit() {  # lines_audit <run_time sql> <status> <response text> [url]: the */25 job's own audit shape
  q1 "insert into public.cron_job_audit (job_name, run_time, status, details) values ('/api/v1/db/update-line-combinations', $1, '$2',
    jsonb_build_object('method', 'GET', 'url', '${4:-/api/v1/db/update-line-combinations?count=10}', 'statusCode', 200,
      'response', \$r\$$3\$r\$, 'responseTruncated', ${5:-false}))" >/dev/null
}
UPTODATE='{"success":true,"message":"Recent current-season line combination data are up to date."}'
NOELIG='{"repairMode":"recent","message":"No current-season games were eligible for line-combo updates.","success":true}'
EMPTYLIST='{"success":true,"repairMode":"recent","candidateWindow":200,"eligibleGames":40,"requestedScope":{"count":10,"seasonId":20262027},"processed":0,"attempted":0,"skipped":0,"message":"Successfully updated the line combinations for these games []"}'
PZERO='{"success":true,"repairMode":"historical_backfill","message":"No games matched the requested historical line-combination backfill scope.","gameIds":[],"processed":0}'
BEFOREWRITE='{"message":"TypeError: fetch failed","success":false}'
OLDFAILED='{"success":false,"message":"Failed to update line combinations."}'
listed() {  # listed <failed> <processed> <skipped> <game ids...>: the route's scheduled-path 500 shape
  local failed=$1 processed=$2 skipped=$3; shift 3; local items="" g
  for g in "$@"; do items="$items${items:+,}{\"gameId\":$g,\"message\":\"Gamecenter play-by-play HTTP 500: \\\"Internal\\\"\"}"; done
  echo "{\"success\":false,\"repairMode\":\"recent\",\"candidateWindow\":200,\"eligibleGames\":40,\"requestedScope\":{\"count\":10,\"seasonId\":20262027},\"processed\":$processed,\"attempted\":$failed,\"skipped\":$skipped,\"skippedGameIds\":[],\"failed\":$failed,\"failures\":[$items],\"message\":\"Updated line combinations for $processed game(s). Failed $failed game(s): x.\"}"
}
ic() { q1 "select (v->>'status') || ' ' || (v->'inconclusive')::text || ' ' || left(v->>'fingerprint', 12) from (select public.k1_input_check_compute('2026-12-10') v) x"; }
cls() { q1 "select public.k1_line_response_class(\$r\$$1\$r\$, false)"; }
snap() { q1 "select public.k1_rebaseline_snapshot(20262027, '2026-11-19', '2026-12-10') is not null"; }
verdicts() {  # what E2 reads: readiness status and the input check's status, inconclusive list, stale dates, fingerprint
  q1 "select md5(jsonb_build_object('r', $1->'readiness'->'status', 'ic', jsonb_build_object('s', $1->'inputCheck'->'status',
    'i', $1->'inputCheck'->'inconclusive', 'a', $1->'inputCheck'->'affectedInputDates', 'f', $1->'inputCheck'->'fingerprint'))::text)"; }
live='jsonb_build_object('"'"'readiness'"'"', public.k1_readiness_compute(20262027, '"'"'2026-11-19'"'"', '"'"'2026-12-10'"'"'), '"'"'inputCheck'"'"', public.k1_input_check_compute('"'"'2026-12-10'"'"'))'
snapv='public.k1_rebaseline_snapshot(20262027, '"'"'2026-11-19'"'"', '"'"'2026-12-10'"'"')'
# 0. The classifier on the route's real shapes (web/pages/api/v1/db/update-line-combinations/index.ts, b8fe1072ed).
[ "$(cls "$UPTODATE")" = up_to_date ] && [ "$(cls "$NOELIG")" = no_eligible_games ] && [ "$(cls "$BEFOREWRITE")" = failed_before_write ] \
  && [ "$(cls '{"message":"a \"quoted\" error","success":false}')" = failed_before_write ] \
  && [ "$(cls "$(listed 2 0 0 2026020350 2026020420)")" = failed_listed ] && [ "$(cls "$OLDFAILED")" = failed ] \
  && [ "$(cls "$(listed 2 1 0 2026020350 2026020420)")" = failed ] && [ "$(cls "$(listed 11 0 0 2026020350 2026020420)")" = failed ] \
  && [ "$(cls "$(listed 2 0 1 2026020350 2026020420)")" = failed ] && [ "$(cls '{"message":"x","success":false,"extra":1}')" = failed ] \
  && [ "$(q1 "select public.k1_line_response_class(\$r\$$BEFOREWRITE\$r\$, true)")" = truncated ] \
  || { echo "K70R: classifier"; exit 1; }
echo "ok  K70R-0: classifier: up_to_date, no_eligible_games; {message,success:false} only -> failed_before_write (escaped quotes too); the 500 shape with processed 0, skipped 0 and every failed game listed -> failed_listed; a success count above 0, 11 failed with 2 listed, a skipped game, an extra key, or the old fixture shape -> failed; truncated stays truncated"
# 1. PRE -> zero-write Lines audits -> REC: REC records (v6 refused: K70-1a).
pre 2026-12-10 fixture "$fp" >/dev/null
lines_audit "clock_timestamp()" success "$UPTODATE"
rec 2026-12-10 fixture "$fp" >/dev/null; sleep 2
[ "$(rb rec 2026-12-10 "$fp")" = RECORDED ] && [ "$(snap)" = t ] || { echo "K70R: up_to_date between PRE and REC did not record"; exit 1; }
echo "ok  K70R-1: a Lines up_to_date audit between PRE and REC: REC records, readback RECORDED, the snapshot is served (v6: inputs_moved, RERUN_PRE)"
# 2. Zero-write ticks after REC: the snapshot stays; its verdicts equal the live verdicts.
sr=$(verdicts "$snapv")
[ "$(cls "$PZERO")" = processed_zero ] && [ "$(cls "$EMPTYLIST")" = written_ids_listed ] || { echo "K70R: classes"; exit 1; }
for r in "$UPTODATE" "$NOELIG" "$PZERO" "$EMPTYLIST" "$BEFOREWRITE"; do lines_audit "clock_timestamp()" "$([[ $r == *'"success":false'* ]] && echo failure || echo success)" "$r"; done
sleep 1
[ "$(snap)" = t ] || { echo "K70R: a zero-write tick moved the guard"; exit 1; }
[ "$(verdicts "$live")" = "$sr" ] || { echo "K70R: live verdicts differ from the snapshot"; exit 1; }
echo "ok  K70R-2: after REC, up_to_date, no_eligible_games, processed_zero, a success listing no games, and failed_before_write audits: snapshot still served; live readiness status and input-check status, inconclusive, stale dates and fingerprint equal the snapshot's ($(ic))"
# 3. Audits that still move the guard: a Lines tick that names a game; one that wrote lines; a failure with games.
lines_audit "clock_timestamp()" success "$UPTODATE" "/api/v1/db/update-line-combinations/2026020350"; sleep 1
[ "$(snap)" = f ] || { echo "K70R: a Lines audit naming a game left the guard"; exit 1; }
echo "ok  K70R-3a: an up_to_date Lines audit whose url names a game: snapshot MISS (the guard's naming test is wider than the input check's)"
q1 "delete from public.cron_job_audit where job_name = '/api/v1/db/update-line-combinations' and details->>'url' like '%/2026020350'" >/dev/null
[ "$(snap)" = t ] || { echo "K70R: snapshot not back after removing it"; exit 1; }
lines_audit "clock_timestamp()" success '{"success":true,"message":"Successfully updated the line combinations for these games [2026029999]"}'; sleep 1
[ "$(snap)" = f ] && [[ "$(ic)" == clean* ]] || { echo "K70R: written_ids_listed (unconsumed game)"; exit 1; }
echo "ok  K70R-3b: a Lines audit that wrote lines (game 2026029999, not consumed): snapshot MISS; the live check computes, and is clean: $(ic)"
q1 "delete from public.cron_job_audit where job_name = '/api/v1/db/update-line-combinations' and details->>'response' like '%2026029999%'" >/dev/null
lines_audit "clock_timestamp()" failure "$(listed 1 0 0 2026029999)"; sleep 1
[ "$(snap)" = f ] && [[ "$(ic)" == clean* ]] || { echo "K70R: failed_listed (unconsumed)"; exit 1; }
echo "ok  K70R-3c: a failed_listed audit (game 2026029999, not consumed): snapshot MISS (the guard keeps failures with games); live check clean: $(ic)"
q1 "delete from public.cron_job_audit where job_name = '/api/v1/db/update-line-combinations' and status = 'failure'" >/dev/null
[ "$(snap)" = t ] || { echo "K70R: snapshot not back"; exit 1; }
# 4. A real input change still stops: an NST audit for D* and a bare write to a consumed table, each after REC.
q1 "insert into public.cron_job_audit (job_name, run_time, status, rows_affected, details) values ('update-nst-gamelog', clock_timestamp(), 'success', 1,
  jsonb_build_object('rankingsSourceDate', '2026-12-10', 'k70r', true))" >/dev/null; sleep 1
[ "$(snap)" = f ] || { echo "K70R: an NST audit left the guard"; exit 1; }
q1 "delete from public.cron_job_audit where job_name = 'update-nst-gamelog' and details ? 'k70r'" >/dev/null
[ "$(snap)" = t ] || { echo "K70R: snapshot not back after the NST audit"; exit 1; }
q1 "update public.rolling_player_game_metrics set updated_at = updated_at where ctid = (select ctid from public.rolling_player_game_metrics limit 1)" >/dev/null; sleep 1
[ "$(snap)" = f ] || { echo "K70R: a write to rolling_player_game_metrics left the guard"; exit 1; }
echo "ok  K70R-4: a real input change still stops: an NST audit after REC and a bare UPDATE of a rolling_player_game_metrics row each make the snapshot MISS"
# 5. Failures in the input check (dated at the floor + 1 h, before D*).
floor=$(q1 "select public.k1_input_check_compute('2026-12-10')->>'oldestBuild'")
at="timestamptz '$floor' + interval '1 hour'"
clear_f() { q1 "delete from public.cron_job_audit where job_name = '/api/v1/db/update-line-combinations' and status = 'failure'" >/dev/null; }
lines_audit "$at" failure "$OLDFAILED"
[[ "$(ic)" == "inconclusive [\"provider_audit_names_no_input\"]"* ]] || { echo "K70R: old shape not inconclusive: $(ic)"; exit 1; }
echo "ok  K70R-5a: a failure of unknown shape (v6's fixture) is still inconclusive: $(ic)"
clear_f; lines_audit "$at" failure "$BEFOREWRITE"
[[ "$(ic)" == clean* ]] || { echo "K70R: failed_before_write not clean: $(ic)"; exit 1; }
echo "ok  K70R-5b: a failed_before_write audit (wrote nothing, names nothing): not inconclusive: $(ic)"
clear_f; lines_audit "$at" failure "$(listed 2 0 0 2026029998 2026029999)"
[[ "$(ic)" == clean* ]] || { echo "K70R: failed_listed unconsumed not clean: $(ic)"; exit 1; }
echo "ok  K70R-5c: a failed_listed audit naming two games no consumed row embeds: clean: $(ic)"
gid=$(q1 "select w.game_id from public.wgo_skater_stats w where w.season_id = 20262027 and w.games_played = 1 and w.date = '2026-12-10' order by w.game_id limit 1")
clear_f; lines_audit "greatest(clock_timestamp(), (select max(updated_at) from public.rolling_player_game_metrics) + interval '1 minute')" failure "$(listed 2 0 0 2026029999 "$gid")"
[[ "$(ic)" == stale* ]] || { echo "K70R: failed_listed naming consumed game $gid not stale: $(ic)"; exit 1; }
echo "ok  K70R-5d: a failed_listed audit that names consumed D* game $gid, after the build: stale (it may have written one team's lines): $(ic)"
clear_f
for r in "$(listed 2 1 0 2026029998 2026029999)" "$(listed 11 0 0 2026029998 2026029999)" "$(listed 2 0 1 2026029998 2026029999)"; do
  lines_audit "$at" failure "$r"
  [[ "$(ic)" == "inconclusive [\"provider_audit_names_no_input\"]"* ]] || { echo "K70R: not inconclusive: $r"; exit 1; }
  clear_f
done
lines_audit "$at" failure "$BEFOREWRITE" "" true
q1 "update public.cron_job_audit set details = jsonb_set(details, '{url}', '\"/api/v1/db/update-line-combinations?count=10\"') where status = 'failure'" >/dev/null
[[ "$(ic)" == inconclusive* ]] || { echo "K70R: truncated not inconclusive"; exit 1; }
clear_f
[[ "$(ic)" == clean* ]] || { echo "K70R: not clean at the end: $(ic)"; exit 1; }
echo "ok  K70R-5e: still inconclusive: a failure with a success count above 0 (successes unnamed), 11 failed with 10 or fewer listed, a skipped game, or a truncated response"
echo "ok  K70R cases done"
echo "ok  K70 reproductions done"
exit 0
