#!/usr/bin/env bash
# Offline rehearsal of the physically atomic five-marker Rankings publish and rollback
# (supabase/migrations/20261201150000_rankings_atomic_pair_publication.sql).
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash supabase/tests/rankings_atomic_pair.sh
#   PGBIN=/opt/homebrew/opt/postgresql@17/bin bash supabase/tests/rankings_atomic_pair.sh
# Disposable cluster in a temp dir, Unix socket only, synthetic rows at production scale
# (796 skaters x 17 metrics x 4 windows; served 2026-11-19, target 2026-11-29). No hosted database.
# Every step is its own connection. Observations during an open publish/rollback transaction use
# advisory-lock barriers (mutation done -> observer checks -> commit), never sleep timing.
set -euo pipefail
cd "$(dirname "$0")/../.."
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C

pgbin=${PGBIN:-$(pg_config --bindir)}
scratch=$(mktemp -d /tmp/rankings-atomic-pair.XXXXXX)
trap '"$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT
"$pgbin/initdb" -D "$scratch/data" -A trust -U postgres --no-locale >/dev/null
"$pgbin/pg_ctl" -D "$scratch/data" -o "-c listen_addresses='' -k $scratch" -l "$scratch/postgres.log" -w start >/dev/null
psql=("$pgbin/psql" -X -q -v VERBOSITY=terse -v ON_ERROR_STOP=1 -h "$scratch" -U postgres)
run() { echo "== $1"; shift; "${psql[@]}" "$@"; }

# Output tables exactly as the checked-in baseline defines them (no foreign keys, no triggers).
python3 -I - <<'PY' > "$scratch/schema.sql"
from pathlib import Path
import re
baseline = Path("supabase/migrations/20260716112908_production_schema_baseline.sql").read_text()
print("create role anon; create role authenticated; create role service_role bypassrls;")
for table in ("entity_metric_rankings", "skater_composite_ratings"):
    print(re.search(rf"CREATE TABLE public\.{table} \(.*?\n\);", baseline, re.S)[0])
    print(re.search(rf"ALTER TABLE ONLY public\.{table}\n    ADD CONSTRAINT {table}_pkey [^;]+;", baseline)[0])
PY

run "schema and migrations in production order" -f "$scratch/schema.sql" \
  -f supabase/migrations/20261115210000_ranking_publications.sql \
  -f supabase/migrations/20261118160000_rankings_daily_dispatch.sql \
  -f supabase/migrations/20261201150000_rankings_atomic_pair_publication.sql \
  -f supabase/tests/rankings_atomic_pair_helpers.sql

# The baseline extract omits grants. Exercise the same application role for
# the two scoped stage RPCs, publish and rollback, using only fixture grants
# for the extracted output tables and the synthetic dispatch-ID lookup.
run "fixture grants and private staging permissions" <<'SQL'
grant select,insert,update on public.entity_metric_rankings,public.skater_composite_ratings to service_role;
grant select on public.fx_state to service_role;
select public.fx_expect(not has_table_privilege('service_role','public.ranking_pair_stage_receipts','INSERT')
  and not has_schema_privilege('anon','rankings_internal','USAGE')
  and not has_schema_privilege('authenticated','rankings_internal','USAGE'), 'unexpected staging privileges');
SQL

L=2026-11-19
D=2026-11-29
publish="select public.publish_ranking_pair(public.fx_dispatch(), 20262027, date '$D')"
token="(select (evidence->>'publishToken')::timestamptz from public.ranking_publication_dispatches where id = public.fx_dispatch())"
evidence="'{\"operator\":\"fixture\",\"receipt\":\"offline rehearsal\"}'"
rollback="select public.rollback_ranking_pair(public.fx_dispatch(), $token, $evidence)"

# barrier <label> <hold-file> <observer-file>: session A runs the mutation, signals, and waits for the
# observer before COMMIT; session B observes while A's transaction is open, then releases A.
barrier() {
  echo "== $1 (barrier: A mutates, B observes before A commits)"
  "${psql[@]}" -f "$3" > "$scratch/observer.out" 2>&1 &
  local observer=$!
  "${psql[@]}" -f "$2" > "$scratch/actor.out" 2>&1 &
  local actor=$!
  local failed=0
  wait "$observer" || failed=1
  wait "$actor" || failed=1
  cat "$scratch/observer.out" "$scratch/actor.out"
  [ "$failed" = 0 ] || { echo "barrier step failed: $1"; exit 1; }
}

run "seed the served pair L=$L (legacy timing: windows complete before the composite starts)" <<SQL
select public.fx_write_rankings(date '$L');
select public.fx_write_composite(date '$L');
begin;
select set_config('rankings.pair_marker_writer', 'atomic', true);
insert into public.ranking_publications (surface, season_id, snapshot_date, strength_state, window_type, window_size,
  peer_group_type, peer_group_key, metric_set, min_gp, min_toi_seconds, methodology_version, status, expected_rows,
  db_written_rows, expected_entities, written_entities, started_at, completed_at)
select 'entity_metric_rankings', 20262027, date '$L', '5v5', w.t, w.s, 'all_skaters', 'all', public.fx_metrics(), 1, 300,
  'contextual_rankings_v1', 'complete', 13532, 13532, 796, 796, timestamptz '2026-11-20 13:46:00+00',
  timestamptz '2026-11-20 13:46:10+00'
from (values ('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)) w(t, s)
union all
select 'skater_composite_ratings', 20262027, date '$L', '5v5', 'season', 0, 'all_skaters', 'all', '{}', 1, 300,
  'contextual_rankings_v1', 'complete', 796, 796, 796, 796, timestamptz '2026-11-20 13:46:20+00',
  timestamptz '2026-11-20 13:46:30+00';
commit;
select public.fx_observe(date '$L', date '$L', 5, 'seed');
SQL

run "G1 guard: R0, direct completes and old per-window flips are refused; pre-2026-27 seasons are untouched" <<SQL
select public.fx_expect_error(\$\$update public.ranking_publications set status = 'writing'
  where snapshot_date = date '$L' and surface = 'skater_composite_ratings'\$\$, 'only through publish_ranking_pair');
select public.fx_expect_error(\$\$update public.ranking_publications set updated_at = now()
  where snapshot_date = date '$L'\$\$, 'only through publish_ranking_pair');
select public.fx_expect_error(\$\$insert into public.ranking_publications (surface, season_id, snapshot_date, strength_state,
  window_type, window_size, peer_group_type, peer_group_key, min_gp, min_toi_seconds, methodology_version, status,
  expected_rows, db_written_rows, expected_entities, written_entities, completed_at)
  values ('entity_metric_rankings', 20262027, date '$D', '5v5', 'season', 0, 'all_skaters', 'all', 1, 300, 'v', 'complete',
  13532, 13532, 796, 796, now())\$\$, 'only through publish_ranking_pair');
select public.fx_expect_error(\$\$insert into public.ranking_publications (surface, season_id, snapshot_date, strength_state,
  window_type, window_size, peer_group_type, peer_group_key, min_gp, min_toi_seconds, methodology_version, status,
  expected_rows, expected_entities) values ('entity_metric_rankings', 20262027, date '$D', '5v5', 'last_5', 5,
  'all_skaters', 'all', 1, 300, 'v', 'writing', 13532, 796)\$\$, 'only through publish_ranking_pair');
select public.fx_expect_error(\$\$delete from public.ranking_publications where snapshot_date = date '$L'
  and surface = 'skater_composite_ratings'\$\$, 'only through publish_ranking_pair');
insert into public.ranking_publications (surface, season_id, snapshot_date, strength_state, window_type, window_size,
  peer_group_type, peer_group_key, min_gp, min_toi_seconds, methodology_version, status, expected_rows, db_written_rows,
  expected_entities, written_entities, completed_at)
values ('entity_metric_rankings', 20252026, date '2026-04-16', '5v5', 'season', 0, 'all_skaters', 'all', 1, 300, 'v',
  'complete', 6, 6, 3, 3, now());
select public.fx_expect((select count(*) from public.ranking_publications where snapshot_date = date '$D') = 0,
  'D must start with completely absent public markers');
select public.fx_snapshot('before');
SQL

# ---- Attempt 1: first date from absent public markers; injected failure before the composite.
run "A1 claim, freeze, stage the four Rankings windows (private receipts only)" <<SQL
select public.fx_claim(date '$D');
set role service_role;
select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics());
select public.fx_expect_error(\$\$select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics())\$\$,
  'already froze');
select public.fx_expect_error(\$\$select public.stage_ranking_pair_receipt(public.fx_dispatch(), 'entity_metric_rankings',
  'season', 0, 'v', null, 13532, 13532, 796, 796)\$\$, 'disagrees with the frozen scope');
select public.fx_stage_rankings(date '$D');
SQL
run "A1 independent session: public markers byte-for-byte unchanged before the composite" <<SQL
select public.fx_expect_hash('before', 'after four staged windows');
select public.fx_observe(date '$D', date '$L', 0, 'staged, no composite');
SQL
run "A1 publishing without the composite receipt is refused" <<SQL
select public.fx_expect_error(\$\$$publish\$\$, '4 of 5 staging receipts');
SQL
run "A1 injected writer failure before the composite: claim recorded ambiguous, then reconciled failed" <<SQL
select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'publishing', 'ambiguous',
  'injected failure before the composite', '{}');
select public.fx_expect_error(\$\$$publish\$\$, 'is not a running pair claim');
select public.reconcile_ranking_publication_dispatch(public.fx_dispatch(), 'ambiguous',
  (select updated_at from public.ranking_publication_dispatches where id = public.fx_dispatch()), 'failed',
  '{"operator":"fixture","receipt":"injected failure","writerQuiescent":true,"databaseQuiescent":true}');
insert into public.fx_state values ('failed_dispatch', public.fx_dispatch()::text);
SQL
run "A1 independent session after the failure: public markers byte-for-byte unchanged, L served" <<SQL
select public.fx_expect_hash('before', 'after injected failure');
select public.fx_observe(date '$D', date '$L', 0, 'after injected failure');
SQL

# ---- Attempt 2: reattempt under a new claim; drift refusals; atomic publish behind a barrier.
run "A2 new claim; the failed claim's receipts do not count" <<SQL
select public.fx_claim(date '$D');
select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics());
select public.fx_expect_error(\$\$$publish\$\$, '0 of 5 staging receipts');
select public.fx_stage_rankings(date '$D');
select public.fx_stage_composite(date '$D');
select public.fx_expect_error(\$\$select public.stage_ranking_pair_receipt(public.fx_dispatch(), 'skater_composite_ratings',
  'season', 0, 'contextual_rankings_v1', '{}', 796, 796, 796, 796)\$\$, 'already staged');
select public.fx_expect_error(\$\$select public.stage_ranking_pair_receipt(public.fx_dispatch(), 'entity_metric_rankings',
  'last_40', 40, 'contextual_rankings_v1', public.fx_metrics(), 13532, 13532, 796, 796)\$\$, 'disagrees with the frozen scope');
select public.fx_expect_error(\$\$select public.stage_ranking_pair_receipt(public.fx_dispatch(), 'entity_metric_rankings',
  'season', 0, 'contextual_rankings_v1', public.fx_metrics(), 13532, 13531, 796, 796)\$\$, 'disagrees with the frozen scope');
select public.fx_expect_hash('before', 'after full staging');
SQL

run "A2 drift: every physical or scope mismatch is refused and public markers stay unchanged" <<SQL
-- Extra (stale) skater in one window.
insert into public.entity_metric_rankings (entity_type, entity_id, season_id, snapshot_date, window_type, window_size,
  window_semantics, strength_state, metric_key, peer_group_type, peer_group_key)
values ('skater', 999, 20262027, date '$D', 'last_10', 10, 'player_last_n_games_played', '5v5', 'points_per_60', 'all_skaters', 'all');
select public.fx_expect_error(\$\$$publish\$\$, 'last_10 has 13533 rows');
delete from public.entity_metric_rankings where entity_id = 999;
-- One missing (player, metric) row.
insert into public.fx_hold select * from public.entity_metric_rankings
  where snapshot_date = date '$D' and window_type = 'last_20' and entity_id = 8470102 and metric_key = 'metric_09';
delete from public.entity_metric_rankings
  where snapshot_date = date '$D' and window_type = 'last_20' and entity_id = 8470102 and metric_key = 'metric_09';
select public.fx_expect_error(\$\$$publish\$\$, 'last_20 has 13531 rows');
insert into public.entity_metric_rankings select * from public.fx_hold; delete from public.fx_hold;
-- A metric outside the frozen set.
insert into public.entity_metric_rankings (entity_type, entity_id, season_id, snapshot_date, window_type, window_size,
  window_semantics, strength_state, metric_key, peer_group_type, peer_group_key)
values ('skater', 8470001, 20262027, date '$D', 'season', 0, 'season_to_date', '5v5', 'hits_per_60', 'all_skaters', 'all');
select public.fx_expect_error(\$\$$publish\$\$, 'season has 13533 rows');
delete from public.entity_metric_rankings where metric_key = 'hits_per_60';
-- Composite drift: extra player, missing player, no MCM score.
insert into public.skater_composite_ratings (player_id, season_id, snapshot_date, window_type, window_size, window_semantics,
  strength_state, peer_group_type, peer_group_key, mcm_score)
values (999, 20262027, date '$D', 'season', 0, 'season_to_date', '5v5', 'all_skaters', 'all_skaters', 50);
select public.fx_expect_error(\$\$$publish\$\$, 'season composites have 797 rows');
delete from public.skater_composite_ratings where player_id in (999, 8470796) and snapshot_date = date '$D';
select public.fx_expect_error(\$\$$publish\$\$, 'season composites have 795 rows');
select public.fx_write_composite(date '$D');
update public.skater_composite_ratings set mcm_score = null where snapshot_date = date '$D';
select public.fx_expect_error(\$\$$publish\$\$, '0 scored');
update public.skater_composite_ratings set mcm_score = 50 where snapshot_date = date '$D';
-- Served cutoff moved after the claim; wrong claim; wrong date; failed claim.
update public.ranking_publication_dispatches set prior_cutoff = date '2026-11-18' where id = public.fx_dispatch();
select public.fx_expect_error(\$\$$publish\$\$, 'differs from the claim');
update public.ranking_publication_dispatches set prior_cutoff = date '$L' where id = public.fx_dispatch();
select public.fx_expect_error(\$\$select public.publish_ranking_pair(gen_random_uuid(), 20262027, date '$D')\$\$,
  'is not a running pair claim');
select public.fx_expect_error(\$\$select public.publish_ranking_pair(public.fx_dispatch(), 20262027, date '2026-11-28')\$\$,
  'is not the claim for');
select public.fx_expect_error(\$\$select public.publish_ranking_pair(
  (select v::uuid from public.fx_state where k = 'failed_dispatch'), 20262027, date '$D')\$\$, 'is not a running pair claim');
select public.fx_expect_hash('before', 'after drift refusals');
select public.fx_observe(date '$D', date '$L', 0, 'after drift refusals');
SQL

cat > "$scratch/publish-actor.sql" <<SQL
select public.fx_wait_lock(900002);
begin;
set local role service_role;
$publish;
select pg_advisory_lock(900001);
select pg_advisory_lock(900002);
commit;
SQL
cat > "$scratch/publish-observer.sql" <<SQL
select pg_advisory_lock(900002);
select public.fx_wait_lock(900001);
select public.fx_expect_hash('before', 'publish transaction open, not committed');
select public.fx_observe(date '$D', date '$L', 0, 'publish uncommitted');
select pg_advisory_unlock(900002);
SQL
barrier "P1 atomic publish" "$scratch/publish-actor.sql" "$scratch/publish-observer.sql"

run "P1 after commit: D served; all five public markers created by the one statement" <<SQL
select public.fx_observe(date '$D', date '$D', 5, 'published');
select public.fx_expect((select count(*) from public.ranking_publications where snapshot_date = date '$D') = 5,
  'publish did not create exactly five public markers');
select public.fx_expect((select count(*) from public.ranking_publications where snapshot_date = date '$D'
  and completed_at = $token and updated_at = $token) = 5, 'the five markers do not all carry the publish token');
select public.fx_expect((select bool_and(db_written_rows = expected_rows and expected_rows = case
  when surface = 'entity_metric_rankings' then 13532 else 796 end and written_entities = 796)
  from public.ranking_publications where snapshot_date = date '$D'), 'counts are not the exact physical counts');
select public.fx_expect((select started_at = completed_at from public.ranking_publications
  where snapshot_date = date '$D' and surface = 'skater_composite_ratings'), 'composite start differs from the publish token');
select public.fx_expect_error(\$\$$publish\$\$, 'is not a newer past date');
select public.fx_snapshot('published');
SQL

run "R1 rollback guards: active writer, wrong token, failed claim, tampered marker, missing operator" <<SQL
select public.fx_expect_error(\$\$$rollback\$\$, 'writer is active');
select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'readback', 'complete', null, '{}');
select public.fx_expect_error(\$\$select public.rollback_ranking_pair(public.fx_dispatch(), now(), $evidence)\$\$,
  'not a completed pair publish with this token');
select public.fx_expect_error(\$\$select public.rollback_ranking_pair((select v::uuid from public.fx_state
  where k = 'failed_dispatch'), $token, $evidence)\$\$, 'not a completed pair publish with this token');
select public.fx_expect_error(\$\$select public.rollback_ranking_pair(public.fx_dispatch(), $token, '{"receipt":"x"}')\$\$,
  'operator and receipt');
-- A marker changed since publish (only possible by bypassing the guard) breaks the token on one of five.
begin;
select set_config('rankings.pair_marker_writer', 'atomic', true);
update public.ranking_publications set updated_at = updated_at + interval '1 microsecond'
  where snapshot_date = date '$D' and window_type = 'last_5';
commit;
select public.fx_expect_error(\$\$$rollback\$\$, '4 of 5 markers carry the publish token');
begin;
select set_config('rankings.pair_marker_writer', 'atomic', true);
update public.ranking_publications set updated_at = updated_at - interval '1 microsecond'
  where snapshot_date = date '$D' and window_type = 'last_5';
commit;
select public.fx_expect_hash('published', 'after refused rollbacks');
SQL

cat > "$scratch/rollback-actor.sql" <<SQL
select public.fx_wait_lock(900004);
begin;
set local role service_role;
$rollback;
select pg_advisory_lock(900003);
select pg_advisory_lock(900004);
commit;
SQL
cat > "$scratch/rollback-observer.sql" <<SQL
select pg_advisory_lock(900004);
select public.fx_wait_lock(900003);
select public.fx_expect_hash('published', 'rollback transaction open, not committed');
select public.fx_observe(date '$D', date '$D', 5, 'rollback uncommitted');
select pg_advisory_unlock(900004);
SQL
barrier "R2 atomic rollback" "$scratch/rollback-actor.sql" "$scratch/rollback-observer.sql"

run "R2 after commit: exactly the recorded prior cutoff is served; all five at D writing; receipts recorded" <<SQL
select public.fx_observe(date '$D', date '$L', 0, 'rolled back');
select public.fx_expect(public.latest_ranking_publication_cutoff(20262027) = (select prior_cutoff
  from public.ranking_publication_dispatches where id = public.fx_dispatch()), 'served cutoff is not the recorded prior');
select public.fx_expect((select count(*) from public.ranking_publications where snapshot_date = date '$D'
  and status = 'writing' and completed_at is null) = 5, 'not all five markers returned to writing');
select public.fx_expect((select count(*) from public.ranking_publication_dispatches where mode = 'rollback'
  and status = 'complete' and evidence->>'publishDispatch' = public.fx_dispatch()::text) = 1, 'rollback receipt missing');
select public.fx_expect_error(\$\$$rollback\$\$, 'not a completed pair publish with this token');
SQL

run "S1 an issued date is never reissued: claims (target and write date), forged publish, row writes and truncate refused" <<SQL
select public.fx_snapshot('rolled_back');
select public.fx_expect((x->>'outcome', x->>'reason') = ('protected',
  'This date was already issued; an edition date is never reissued. Publish a later date.'), format('reissue claim: %s', x))
from (select public.claim_ranking_publication_dispatch(20262027, date '$D', 'manual_pair', true, array[date '$D']) x) c;
select public.fx_expect((x->>'outcome', x->>'reason') = ('protected',
  'This date was already issued; an edition date is never reissued. Publish a later date.'), format('target-only claim: %s', x))
from (select public.claim_ranking_publication_dispatch(20262027, date '$D', 'manual_pair', true, array[date '2026-12-01']) x) c;
-- A running claim for D that bypassed the claim refusal (inserted directly), frozen: publish still refuses.
insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, prior_cutoff)
values (20262027, date '$D', 'manual_pair', 'running', 'claim', date '$L');
insert into public.fx_state select 'dispatch', id::text from public.ranking_publication_dispatches
  where status = 'running' on conflict (k) do update set v = excluded.v;
select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics());
select public.fx_expect_error(\$\$$publish\$\$, '2026-11-29 was already issued; an edition date is never reissued');
update public.ranking_publication_dispatches set status = 'failed', finished_at = clock_timestamp() where id = public.fx_dispatch();
-- Rows: paired scope, other pools and windows Matrix also reads, both tables; L as well; truncate.
select public.fx_expect_error(\$\$update public.entity_metric_rankings set percentile = 1
  where snapshot_date = date '$D' and entity_id = 8470001\$\$, 'issued 2026-27 5v5 edition 2026-11-29 are immutable');
select public.fx_expect_error(\$\$insert into public.entity_metric_rankings (entity_type, entity_id, season_id, snapshot_date,
  window_type, window_size, window_semantics, strength_state, metric_key, peer_group_type, peer_group_key)
  values ('skater', 8470001, 20262027, date '$D', 'season', 0, 'season_to_date', '5v5', 'points_per_60', 'deployment', 'PP1')\$\$,
  'issued 2026-27 5v5 edition 2026-11-29 are immutable');
select public.fx_expect_error(\$\$select public.fx_write_composite(date '$D')\$\$, 'issued 2026-27 5v5 edition 2026-11-29 are immutable');
select public.fx_expect_error(\$\$insert into public.skater_composite_ratings (player_id, season_id, snapshot_date, window_type,
  window_size, window_semantics, strength_state, peer_group_type, peer_group_key, mcm_score)
  values (8470001, 20262027, date '$D', 'last_5', 5, 'player_last_n_games_played', '5v5', 'position', 'F', 1)\$\$,
  'issued 2026-27 5v5 edition 2026-11-29 are immutable');
select public.fx_expect_error(\$\$delete from public.skater_composite_ratings where snapshot_date = date '$L'\$\$,
  'issued 2026-27 5v5 edition 2026-11-19 are immutable');
select public.fx_expect_error(\$\$truncate public.entity_metric_rankings\$\$, 'cannot be truncated');
select public.fx_expect_error(\$\$truncate public.skater_composite_ratings\$\$, 'cannot be truncated');
-- Outside the seal: another season on the same date stays writable.
insert into public.entity_metric_rankings (entity_type, entity_id, season_id, snapshot_date, window_type, window_size,
  window_semantics, strength_state, metric_key, peer_group_type, peer_group_key)
values ('skater', 8470001, 20252026, date '$D', 'season', 0, 'season_to_date', '5v5', 'points_per_60', 'all_skaters', 'all');
delete from public.entity_metric_rankings where season_id = 20252026 and snapshot_date = date '$D';
select public.fx_expect_hash('rolled_back', 'after refused reissue');
select public.fx_observe(date '$D', date '$L', 0, 'reissue refused');
SQL

run "S2 a correction lands on a later date, updating pre-existing writing markers, from the restored L" <<SQL
begin;
select set_config('rankings.pair_marker_writer', 'atomic', true);
insert into public.ranking_publications (surface, season_id, snapshot_date, strength_state, window_type, window_size,
  peer_group_type, peer_group_key, metric_set, min_gp, min_toi_seconds, methodology_version, status, expected_rows,
  expected_entities, started_at)
select 'entity_metric_rankings', 20262027, date '2026-11-30', '5v5', w.t, w.s, 'all_skaters', 'all', public.fx_metrics(), 1, 300,
  'contextual_rankings_v1', 'writing', 13532, 796, now() from (values ('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)) w(t, s)
union all select 'skater_composite_ratings', 20262027, date '2026-11-30', '5v5', 'season', 0, 'all_skaters', 'all', '{}', 1, 300,
  'contextual_rankings_v1', 'writing', 796, 796, now();
commit;
select public.fx_claim(date '2026-11-30');
select public.freeze_ranking_pair(public.fx_dispatch(), public.fx_ids(), public.fx_metrics());
select public.fx_stage_rankings(date '2026-11-30');
select public.fx_stage_composite(date '2026-11-30');
select public.publish_ranking_pair(public.fx_dispatch(), 20262027, date '2026-11-30');
select public.fx_observe(date '2026-11-30', date '2026-11-30', 5, 'later date published');
select public.fx_expect((select count(*) from public.ranking_publications where snapshot_date = date '2026-11-30') = 5,
  'publish did not update the five existing writing markers in place');
select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'readback', 'complete', null, '{}');
select public.fx_expect_error(\$\$update public.entity_metric_rankings set percentile = 1
  where snapshot_date = date '2026-11-30' and entity_id = 8470001\$\$, 'issued 2026-27 5v5 edition 2026-11-30 are immutable');
SQL

echo "Rankings atomic pair rehearsal passed on $("$pgbin/postgres" --version)."
