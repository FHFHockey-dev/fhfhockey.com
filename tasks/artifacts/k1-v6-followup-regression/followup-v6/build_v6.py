"""Build K1's follow-up v6 (K-51/K-52, RULE-1209): the input-check rules (v5) plus the A-R5 snapshot. Offline.

  python3 -I build_v6.py <RK-prime export holding supabase/migrations> <out dir>

Why: E2 (A-R5) makes four heavy calls (input check, readiness, readiness, input check) as service_role RPCs under
PostgREST's 8 s statement timeout. Retained: the shipped readiness took 17.3 s in production (Dec 5, A1 S2), and a
function's own SET statement_timeout cannot lift the caller's limit. E2 and RK' stay unchanged: E2 calls both
functions by name, so v6 replaces them in the database only.

What v6 does (one migration, version 20261212090000, replacing v5's text):
  k1_input_check_compute(date)              v5's read_k1_rebaseline_input_check body, byte for byte (5ce6ae74)
  k1_readiness_compute(integer,date,date)   step 4's read_rankings_publication_readiness body, byte for byte (b203457d)
  k1_rebaseline_check_snapshot              one row, written only by A-R4 v3 (owner): both verdicts and the guard
  k1_rebaseline_guard(season, last, cutoff) the write guard (security definer):
      counters   inserts + updates + deletes and the relfilenode (TRUNCATE) of every input table read whole:
                 nst_gamelog_5v5_counts/_counts_oi/_rates, "powerPlayCombinations", rolling_player_game_metrics,
                 rolling_player_metric_support_payloads, wgo_skater_stats (wgo_skater_date_digest reads it). Any
                 committed write counts, whatever wrote it. A table that does not resolve raises.
      baseline   md5 of the Nov 19 published baseline readiness reads from entity_metric_rankings (its exact filter;
                 entity_id and xmin, so any insert, update or delete of those rows)
      games      md5 of the season's regular-season games rows dated (last, cutoff]
      payloads   md5 of the boxscore snapshot heads of those games and of the season's boxscore raw rows in (last, cutoff]
                 (raw rows with xmin, so an in-place update counts)
      audits     md5 of every cron_job_audit row from cutoff 00:00Z whose job matches nst|wgo|rolling|line-comb|
                 power-play|update-games|forge-pipeline (job, time, status, rows, details)
      pipeline   md5 of projection_pipeline_state rows of rolling_forge_pipeline daily_incremental scopes
  k1_rebaseline_snapshot(season, last, cutoff)  the snapshot row only if the recorded re-baseline row matches it
                 (same scope, fingerprint, recorded no later) and the guard is unchanged; else null
  read_rankings_publication_readiness / read_k1_rebaseline_input_check  thin wrappers: the snapshot if valid, else the
                 compute function. Every other call (the daily dispatch, G-R2) computes exactly as before.
  k1_rebaseline_record_hold()  step 4's trigger body plus one line: reason input_check_unavailable records no hold
                 (a timeout says nothing about the inputs).
Writes: rollback-v6.sql (step 4's three texts back, verbatim; v6's objects dropped) and A-R4-record-rebaseline.v3.sql.
"""
import hashlib
import re
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
prestage = here.parent
STEP4 = "supabase/migrations/20261207090000_rankings_k1_one_time_rebaseline.sql"
STEP4_SHA = "b203457dfffe5e9975c75bf4dbf0662ac2516e76f627487466f59655e247f002"
V5 = prestage / "followup-v5/20261212090000_rankings_k1_input_check_rules.sql"
V5_SHA = "5ce6ae74956dd622a06d81396090436d69cd09129e633dda27df474adcf67a78"
V5_ROLLBACK = prestage / "followup-v5/rollback-k1-input-check-rules.sql"
AR4_V2 = prestage / "ar4record/A-R4-record-rebaseline.v2.sql"
AR4_V2_SHA8 = "740f096d"


def sha(b):
    return hashlib.sha256(b).hexdigest()


def cut(text, start, end):
    i = text.index(start)
    j = text.index(end, i) + len(end)
    return text[i:j]


# Every relation the two compute bodies read, and how the guard covers it (K-55, checked by coverage() at build time).
COVERAGE = {
    "nst_gamelog_5v5_counts": "counter", "nst_gamelog_5v5_counts_oi": "counter", "nst_gamelog_5v5_rates": "counter",
    '"powerPlayCombinations"': "counter", "rolling_player_game_metrics": "counter",
    "rolling_player_metric_support_payloads": "counter", "wgo_skater_stats": "counter",
    "wgo_skater_date_digest": "function over wgo_skater_stats (sql, invoker): covered by its counter",
    "games": "row md5: the season's regular-season games in (last, cutoff], the rows readiness's slate reads",
    "nhl_api_game_payload_snapshot_heads": "row md5: boxscore heads of those games",
    "nhl_api_game_payloads_raw": "row md5 with xmin: boxscore raw rows in (last, cutoff]",
    "entity_metric_rankings": "row md5 with xmin: the Nov 19 baseline under readiness's exact filter",
    "projection_pipeline_state": "row md5: every rolling_forge_pipeline daily_incremental row",
    "cron_job_audit": "row md5: watched-job rows from cutoff 00:00Z; EXEMPT: update or delete of an older audit row "
                      "(no writer in RK' code or migrations; proposed production read of cron.job)",
    "ranking_readiness_rebaseline": "the snapshot joins the recorded row (scope, fingerprint, recorded no later)",
}
AUDIT_PATTERN = "(nst|wgo|rolling|line-comb|power-play|update-games|forge-pipeline)"


def coverage(migration):
    for name in ("k1_input_check_compute", "k1_readiness_compute"):
        a = migration.index(f"create or replace function public.{name}")
        body = migration[a:migration.index("\n$$;", a)]
        refs = set(re.findall(r'public\.("[^"]+"|[A-Za-z_][A-Za-z_0-9]*)', body)) - {name}
        assert refs <= set(COVERAGE), f"{name} reads relations the guard does not cover: {sorted(refs - set(COVERAGE))}"
        for lit in re.findall(r"job_name\s*(?:=|like|in)\s*\(?((?:'[^']*'(?:,\s*)?)+)", body):
            for job in re.findall(r"'([^']*)'", lit):
                assert re.search(AUDIT_PATTERN, job, re.I), f"{name}: job {job!r} is outside the guard's audit pattern"
    g = migration[migration.index("create function public.k1_rebaseline_guard"):]
    assert AUDIT_PATTERN in g
    for rel, how in COVERAGE.items():
        if how == "counter":
            assert f"'{rel.strip(chr(34))}'" in g[:g.index("execute format")], f"{rel} has no counter"


def main(export, out):
    step4 = (Path(export) / STEP4).read_bytes()
    assert sha(step4) == STEP4_SHA, "step 4 is not b203457d"
    step4 = step4.decode()
    v5 = V5.read_bytes()
    assert sha(v5) == V5_SHA, "v5 is not 5ce6ae74"
    v5 = v5.decode()
    assert sha(AR4_V2.read_bytes())[:8] == AR4_V2_SHA8

    readiness = cut(step4, "create or replace function public.read_rankings_publication_readiness(\n", "\n$$;\n")
    readiness_grants = cut(step4, "revoke all on function public.read_rankings_publication_readiness(integer, date, date)\n",
                           "  to service_role;\n")
    hold = cut(step4, "create function public.k1_rebaseline_record_hold() returns trigger\n", "end $$;\n")
    ic_v5 = cut(v5, "create or replace function public.read_k1_rebaseline_input_check(p_cutoff date) returns jsonb\n", "\n$$;\n")

    readiness_compute = readiness.replace("function public.read_rankings_publication_readiness(",
                                          "function public.k1_readiness_compute(", 1)
    ic_compute = ic_v5.replace("function public.read_k1_rebaseline_input_check(p_cutoff date)",
                               "function public.k1_input_check_compute(p_cutoff date)", 1)
    assert readiness_compute.count("k1_readiness_compute") == 1 and ic_compute.count("k1_input_check_compute") == 1
    hold_v6 = hold.replace("create function", "create or replace function", 1).replace(
        "as $$\nbegin\n",
        "as $$\nbegin\n  -- K1 follow-up v6: a check that could not answer (timeout) says nothing about the inputs: no hold.\n"
        "  if new.reason = 'input_check_unavailable' then\n    return null;\n  end if;\n", 1)
    assert hold_v6 != hold and "input_check_unavailable" in hold_v6

    migration = f"""-- K1 follow-up to 20261207090000, v6 (K-51/K-52, Dec 9). PROPOSED; not applied. Its apply needs its own TJ yes, after
-- step 4 and before A-R3c and A-R4. Generated by build_v6.py from step 4 (b203457d) and v5 (5ce6ae74).
--
-- v5's input-check rules (TJ's P+G+N with option 1) are unchanged: their function body moves byte for byte into
-- k1_input_check_compute. New in v6: E2 (A-R5) runs readiness and the input check as service_role RPCs under the API's
-- 8 s statement timeout, and production readiness alone took 17.3 s (Dec 5, A1 S2). A-R4 v3 (owner, 100 s) records
-- both verdicts with a write guard; the two public functions return that snapshot while the re-baseline row matches it
-- and no input changed, and compute exactly as before otherwise, with 60 s through the API (b'). A blocked
-- input_check_unavailable records no hold.
--
-- Rollback: rollback-v6.sql (step 4's texts verbatim; v6's objects dropped).

-- 1. The compute functions: v5's input check and step 4's readiness, bodies byte for byte.
{ic_compute}revoke all on function public.k1_input_check_compute(date) from public, anon, authenticated;
grant execute on function public.k1_input_check_compute(date) to service_role;

{readiness_compute}revoke all on function public.k1_readiness_compute(integer, date, date) from public, anon, authenticated;
grant execute on function public.k1_readiness_compute(integer, date, date) to service_role;

-- 2. The snapshot A-R4 v3 records (one row; no direct access for any API role).
create table public.k1_rebaseline_check_snapshot (
  season_id integer primary key,
  last_served date not null,
  cutoff date not null,
  readiness jsonb not null,
  input_check jsonb not null,
  guard jsonb not null,
  recorded_at timestamptz not null default clock_timestamp()
);
alter table public.k1_rebaseline_check_snapshot enable row level security;
revoke all on table public.k1_rebaseline_check_snapshot from public, anon, authenticated, service_role;

-- 3. The write guard over every input of both verdicts.
create function public.k1_rebaseline_guard(p_season integer, p_last_served date, p_cutoff date) returns jsonb
language plpgsql stable security definer set search_path = '' set timezone = 'UTC' as $$
declare
  g jsonb;
  c jsonb;
  missing boolean;
begin
  -- Write counters (inserts + updates + deletes, and the relfilenode for TRUNCATE or a rewrite) of the tables read
  -- whole. A table that does not resolve raises: a constant null counter would never invalidate.
  select pg_catalog.jsonb_object_agg(t.name, pg_catalog.jsonb_build_array(
      pg_catalog.pg_stat_get_tuples_inserted(t.oid) + pg_catalog.pg_stat_get_tuples_updated(t.oid)
        + pg_catalog.pg_stat_get_tuples_deleted(t.oid), pg_catalog.pg_relation_filenode(t.oid))),
    pg_catalog.bool_or(t.oid is null)
  into c, missing
  from (select n as name, pg_catalog.to_regclass(pg_catalog.format('public.%I', n))::oid as oid
        from unnest(array['nst_gamelog_5v5_counts', 'nst_gamelog_5v5_counts_oi', 'nst_gamelog_5v5_rates',
          'powerPlayCombinations', 'rolling_player_game_metrics', 'rolling_player_metric_support_payloads',
          'wgo_skater_stats']) n) t;
  if missing or c is null then
    raise exception 'k1_rebaseline_guard_missing_table';
  end if;
  -- One dynamic statement with the values as literals, so every call is planned with constants (a generic plan
  -- seq-scans cron_job_audit: 134 ms at production scale against 0.5 ms).
  execute format($q$
  select jsonb_build_object(
    'games', (select md5(coalesce(string_agg(g::text, '|' order by g.id), '')) from public.games g
      where g."seasonId" = %1$L::integer and g.type = 2 and g.date > %2$L::date and g.date <= %3$L::date),
    'heads', (select md5(coalesce(string_agg(h::text, '|' order by h.game_id), '')) from public.games g
      join public.nhl_api_game_payload_snapshot_heads h on h.game_id = g.id and h.endpoint = 'boxscore'
      where g."seasonId" = %1$L::integer and g.type = 2 and g.date > %2$L::date and g.date <= %3$L::date),
    'raw', (select md5(coalesce(string_agg(concat_ws(',', r.id, r.game_id, r.payload_hash, r.fetched_at, r.game_date, r.xmin),
        '|' order by r.id), '')) from public.nhl_api_game_payloads_raw r
      where r.season_id = %1$L::integer and r.endpoint = 'boxscore' and r.game_date > %2$L::date and r.game_date <= %3$L::date),
    'baseline', (select md5(coalesce(string_agg(concat_ws(',', r.entity_id, r.xmin), '|' order by r.entity_id, r.xmin::text), ''))
      from public.entity_metric_rankings r
      where r.entity_type = 'skater' and r.season_id = %1$L::integer and r.snapshot_date = %2$L::date
        and r.strength_state = '5v5' and r.window_type = 'season' and r.window_size = 0
        and r.metric_key = 'points_per_60' and r.peer_group_type = 'all_skaters' and r.peer_group_key = 'all'),
    'audits', (select md5(coalesce(string_agg(concat_ws(',', a.job_name, a.run_time, a.status, a.rows_affected,
        md5(coalesce(a.details::text, ''))), '|' order by a.run_time, a.job_name, md5(coalesce(a.details::text, ''))), ''))
      from public.cron_job_audit a
      where a.run_time >= %3$L::date::timestamptz
        and a.job_name ~* '(nst|wgo|rolling|line-comb|power-play|update-games|forge-pipeline)'),
    'pipeline', (select md5(coalesce(string_agg(s::text, '|' order by s.scope_key, s.operation_key), ''))
      from public.projection_pipeline_state s
      where s.pipeline_key = 'rolling_forge_pipeline' and s.scope_key like 'daily_incremental:%%'))
  $q$, p_season, p_last_served, p_cutoff) into g;
  return g || pg_catalog.jsonb_build_object('counters', c);
end;
$$;
revoke all on function public.k1_rebaseline_guard(integer, date, date) from public, anon, authenticated, service_role;

-- 4. The snapshot, only while the recorded re-baseline row matches it and no input changed.
create function public.k1_rebaseline_snapshot(p_season integer, p_last_served date, p_cutoff date) returns jsonb
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select jsonb_build_object('readiness', s.readiness, 'inputCheck', s.input_check)
  from public.k1_rebaseline_check_snapshot s
  join public.ranking_readiness_rebaseline r on r.season_id = s.season_id and r.last_served = s.last_served
    and r.cutoff = s.cutoff and r.verified_fingerprint = s.input_check->>'fingerprint' and r.recorded_at <= s.recorded_at
  where s.season_id = p_season and s.last_served = p_last_served and s.cutoff = p_cutoff
    and s.guard = public.k1_rebaseline_guard(p_season, p_last_served, p_cutoff)
$$;
revoke all on function public.k1_rebaseline_snapshot(integer, date, date) from public, anon, authenticated;
grant execute on function public.k1_rebaseline_snapshot(integer, date, date) to service_role;

-- 5. The two functions E2 calls by name: the snapshot if valid, else compute (unchanged for every other call).
--    b' (K-55): each carries statement_timeout 60s. PostgREST 12.0.2 (production's) hoists a function's setting into
--    the transaction before the call, so an RPC that must compute gets 60 s (the Data API's cap) instead of the
--    authenticator's 8 s. A direct SQL caller keeps its own limit (a function's SET cannot lift the caller's).
create or replace function public.read_rankings_publication_readiness(
  p_season integer,
  p_last_served date,
  p_cutoff date
) returns jsonb
language plpgsql stable security invoker
set search_path = ''
set timezone = 'UTC'
set statement_timeout = '60s'
as $$
declare
  snap jsonb := public.k1_rebaseline_snapshot(p_season, p_last_served, p_cutoff);
begin
  if snap is not null then
    return snap->'readiness';
  end if;
  return public.k1_readiness_compute(p_season, p_last_served, p_cutoff);
end;
$$;

create or replace function public.read_k1_rebaseline_input_check(p_cutoff date) returns jsonb
language plpgsql stable security invoker set search_path = '' set timezone = 'UTC' set statement_timeout = '60s' as $$
declare
  snap jsonb := public.k1_rebaseline_snapshot(20262027, date '2026-11-19', p_cutoff);
begin
  if snap is not null then
    return snap->'inputCheck';
  end if;
  return public.k1_input_check_compute(p_cutoff);
end;
$$;
revoke all on function public.read_k1_rebaseline_input_check(date) from public, anon, authenticated;
grant execute on function public.read_k1_rebaseline_input_check(date) to service_role;
{readiness_grants}
-- 6. No hold for a check that could not answer.
{hold_v6}"""

    v5_rb = V5_ROLLBACK.read_text()
    ic_step4 = cut(v5_rb, "create or replace function public.read_k1_rebaseline_input_check(p_cutoff date) returns jsonb\n",
                   "grant execute on function public.read_k1_rebaseline_input_check(date) to service_role;\n")
    assert ic_step4 in step4.replace("create function public.read_k1_rebaseline_input_check",
                                     "create or replace function public.read_k1_rebaseline_input_check")
    rollback = f"""-- Rollback of follow-up v6 (20261212090000): restores step 4's readiness, input check and hold-trigger texts verbatim
-- (cut from 20261207090000, RK-prime sha b203457d) and drops v6's objects. Generated by build_v6.py.
begin;
{readiness}{ic_step4}
{hold.replace("create function", "create or replace function", 1)}
drop function public.k1_rebaseline_snapshot(integer, date, date);
drop function public.k1_rebaseline_guard(integer, date, date);
drop table public.k1_rebaseline_check_snapshot;
drop function public.k1_readiness_compute(integer, date, date);
drop function public.k1_input_check_compute(date);
commit;
"""
    ar4 = AR4_V2.read_text()
    head_old = ar4[:ar4.index("\\set ON_ERROR_STOP on\n")]
    ar4_v3 = ("-- A-R4 v3 (K-52, follow-up v6): v2 (740f096d) plus the A-R5 snapshot. Same checks, computed by the compute\n"
              "-- functions; the write guard is read FIRST, so any write after it, audited or not, makes the snapshot invalid.\n"
              "-- Any earlier snapshot is deleted. Commits only if every v2 check passes.\n" + head_old)
    body = ar4[len(head_old):]
    o1 = "insert into public.ranking_readiness_rebaseline"
    body = body.replace(o1, "select set_config('fhfh.a_r4_cutoff', :'cutoff', true);\n"
                        "select set_config('fhfh.a_r4_guard', public.k1_rebaseline_guard(20262027, date '2026-11-19',\n"
                        "  :'cutoff'::date)::text, true);\n"
                        "delete from public.k1_rebaseline_check_snapshot where season_id = 20262027;\n" + o1, 1)
    o2 = "select set_config('fhfh.a_r4_cutoff', :'cutoff', true);\ndo $$"
    assert body.count(o2) == 1
    body = body.replace(o2, "do $$", 1)
    for a, b in (("public.read_rankings_publication_readiness(20262027", "public.k1_readiness_compute(20262027"),
                 ("public.read_k1_rebaseline_input_check(current_setting", "public.k1_input_check_compute(current_setting")):
        assert body.count(a) == 1, a
        body = body.replace(a, b)
    o3 = "end $$;\ncommit;"
    assert body.count(o3) == 1
    body = body.replace(o3, "  insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness,"
                        " input_check, guard)\n  values (20262027, date '2026-11-19', current_setting('fhfh.a_r4_cutoff')::date,"
                        " r, inputs,\n    current_setting('fhfh.a_r4_guard')::jsonb);\nend $$;\ncommit;")
    coverage(migration)
    out = Path(out)
    out.mkdir(exist_ok=True)
    (out / "20261212090000_rankings_k1_input_check_rules.sql").write_text(migration)
    (out / "rollback-v6.sql").write_text(rollback)
    (out / "A-R4-record-rebaseline.v3.sql").write_text(ar4_v3 + body)


if __name__ == "__main__":
    main(*sys.argv[1:3])
