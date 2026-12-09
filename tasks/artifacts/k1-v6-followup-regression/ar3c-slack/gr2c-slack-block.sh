# --- K-66 slack block (inserted by gr2c-slack.sh after k59-cases.sh's GO check, which it reuses verbatim) ---
slack_gr2c() {  # slack_gr2c <label> -> prints "<verdict> exit <rc> g1=<status> g3=<status> rebuilt=<n> reasons=<...>"
python3 -I - "$scratch" "@TMP@" "@GR2C@" "@PINS@" "$1" <<'PY'
import json, subprocess, sys
import psycopg2
sock, tmp, gr2c, pins, label = sys.argv[1:6]
c = psycopg2.connect(host=sock, dbname="postgres", user="postgres"); c.autocommit = True
cur = c.cursor(); cur.execute(open(f"{tmp}/g/G-R2-CONNECTOR-2026-12-10.sql").read())
row = dict(zip([x.name for x in cur.description], cur.fetchone()))
json.dump([row], open(f"{tmp}/g/s.json", "w"), default=str)
r = subprocess.run([sys.executable, "-I", f"{gr2c}/check_gr2c.py", "2026-12-10", pins, f"{tmp}/g/s.json"], capture_output=True, text=True)
v = json.loads(r.stdout)
g3 = row["g3"]
print(f"{v['verdict']} exit {r.returncode} g1={row['g1'].get('status')} g3={g3.get('status')} "
      f"rebuilt={(g3.get('followupRules') or {}).get('rebuiltRows')} g1why={json.dumps({k: row['g1'][k] for k in row['g1'] if k in ('reason', 'details')}, default=str)[:400]} g3why={json.dumps(g3.get('inconclusive'))}")
PY
}
# The ready/clean fixture has every player's latest game after Nov 21. So two synthetic players are added whose only
# game is a pre-Nov 20 game: copies (new player ids 990000001-2) of two existing players' WGO appearance and both 5v5
# rows on their latest game dated Nov 19 or earlier, and their Nov 19 published rows. Nothing in readiness's slate
# (Nov 19, D*] changes.
"${psql[@]}" -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
create temp table pick as
  select r.player_id, max(r.game_date) as d from public.rolling_player_game_metrics r
    join public.rolling_player_metric_support_payloads s on s.player_id = r.player_id and s.game_date = r.game_date
      and s.strength_state = '5v5' and s.season = 20262027
    join public.wgo_skater_stats w on w.player_id = r.player_id and w.date = r.game_date and w.games_played = 1 and w.season_id = 20262027
    where r.game_date <= '2026-11-19' and r.strength_state = '5v5' and r.season = 20262027
    group by r.player_id order by r.player_id limit 2;
create temp table idmap as select player_id, d, 990000000 + row_number() over (order by player_id) as nid from pick;
set session_replication_role = replica;
create temp table w1 as select w.* from public.wgo_skater_stats w join idmap m on w.player_id = m.player_id and w.date = m.d
  and w.games_played = 1 and w.season_id = 20262027;
update w1 set player_id = m.nid, id = (select max(id) from public.wgo_skater_stats) + m.nid - 990000000 from idmap m where w1.player_id = m.player_id;
insert into public.wgo_skater_stats select * from w1;
create temp table r1 as select r.* from public.rolling_player_game_metrics r join idmap m on r.player_id = m.player_id
  and r.game_date = m.d and r.strength_state = '5v5' and r.season = 20262027;
update r1 set player_id = m.nid from idmap m where r1.player_id = m.player_id;
insert into public.rolling_player_game_metrics select * from r1;
create temp table s1 as select s.* from public.rolling_player_metric_support_payloads s join idmap m on s.player_id = m.player_id
  and s.game_date = m.d and s.strength_state = '5v5' and s.season = 20262027;
update s1 set player_id = m.nid from idmap m where s1.player_id = m.player_id;
insert into public.rolling_player_metric_support_payloads select * from s1;
-- Readiness's baseline cohort is every player with a WGO game on or before Nov 19 and must equal the Nov 19 published
-- cohort, so each synthetic player also gets a copy of his source player's Nov 19 published row.
create temp table e1 as select r.* from public.entity_metric_rankings r join idmap m on r.entity_id = m.player_id
  where r.entity_type = 'skater' and r.season_id = 20262027 and r.snapshot_date = '2026-11-19';
update e1 set entity_id = m.nid from idmap m where e1.entity_id = m.player_id;
insert into public.entity_metric_rankings select * from e1;
SQL
old=$("${psql[@]}" -At -c "with w as (select distinct on (player_id) player_id, date as game_date from public.wgo_skater_stats
  where season_id = 20262027 and games_played = 1 and date <= '2026-12-10' and game_id / 1000000 = 2026
    and game_id / 10000 % 100 = 2 order by player_id, date desc)
  select count(*) from w where game_date < '2026-11-21'")
echo "slack: consumed rows dated before Nov 21 at D* Dec 10 in this fixture: $old"
[ "$old" -gt 0 ] || { echo "slack: the fixture has no pre-Nov 21 consumed rows"; exit 1; }
acr3c() {  # acr3c <timestamptz>: what A-R3c leaves for each consumed pre-Nov 21 row: both rows restamped at T (paired),
           # and the rolling route's own audit at T + 1 s (durationMs 800), shaped as the rebuild rule reads it
  "${psql[@]}" -v ON_ERROR_STOP=1 >/dev/null <<SQL
set session_replication_role = replica;
create temp table l as select distinct on (player_id) player_id, date as game_date from public.wgo_skater_stats
  where season_id = 20262027 and games_played = 1 and date <= '2026-12-10' order by player_id, date desc;
delete from l where game_date >= '2026-11-21';
update public.rolling_player_game_metrics r set updated_at = timestamptz '$1' from l
  where r.player_id = l.player_id and r.game_date = l.game_date and r.strength_state = '5v5' and r.season = 20262027;
update public.rolling_player_metric_support_payloads s set updated_at = timestamptz '$1' from l
  where s.player_id = l.player_id and s.game_date = l.game_date and s.strength_state = '5v5' and s.season = 20262027;
delete from public.cron_job_audit where job_name = '/api/v1/db/update-rolling-player-averages' and details->>'k66' = 'acr3c';
insert into public.cron_job_audit (job_name, run_time, status, details)
  select '/api/v1/db/update-rolling-player-averages', timestamptz '$1' + interval '1 second', 'success', jsonb_build_object(
    'k66', 'acr3c', 'method', 'GET', 'statusCode', 200, 'durationMs', 800,
    'url', '/api/v1/db/update-rolling-player-averages?playerId=' || player_id || '&season=20262027&startDate=' || game_date
      || '&endDate=' || game_date || '&strength=5v5',
    'responseOutcome', jsonb_build_object('dryRunUpsert', false,
      'runSummary', jsonb_build_object('stoppedReason', 'complete', 'freshnessBlockers', 0, 'rowsUpserted', 1)))
  from l;
SQL
}
before=$(slack_gr2c before); echo "slack: before any A-R3c (fixture as is): $before"
acr3c "2026-12-11 20:00Z"; a=$(slack_gr2c dstar1); echo "slack: A-R3c at D*+1 20:00Z (before D*+2, the planned case): $a"
acr3c "2026-12-12 20:00Z"; b=$(slack_gr2c sat); echo "slack: A-R3c at D*+2 20:00Z (Saturday evening, for D* Dec 11): $b"
acr3c "2026-12-13 07:30Z"; c=$(slack_gr2c sun); echo "slack: A-R3c at D*+3 07:30Z (Sunday 07:30Z, for D* Dec 11): $c"
for x in "$a" "$b" "$c"; do [[ "$x" == "GO exit 0 g1=ready g3=clean"* ]] || { echo "slack: FAIL ($x)"; exit 1; }; done
# Control (reported, not asserted): the same Sunday stamps without the rebuild audits. rebuiltRows drops to 0; GO here
# then rests on the restamp alone, as for A-R3c's unpaired rows. Rows A-R3c leaves unstamped (paired, values unchanged)
# depend on the rebuild rule, which ar3c-slack.sh shows counts after D*+2.
"${psql[@]}" -c "delete from public.cron_job_audit where details->>'k66' = 'acr3c'" >/dev/null
d=$(slack_gr2c control); echo "slack: control, the same Sunday stamps without the rebuild audits: $d"
echo "ok  SLACK-GR2C: G-R2c (readiness + input check) says GO with A-R3c's rows and audits at D*+1, D*+2 20:00Z and D*+3 07:30Z"
exit 0
