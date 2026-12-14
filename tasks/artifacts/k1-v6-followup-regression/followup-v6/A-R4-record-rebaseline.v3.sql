-- A-R4 v3 (K-52, follow-up v6): v2 (740f096d) plus the A-R5 snapshot. Same checks, computed by the compute
-- functions; the write guard is read FIRST, so any write after it, audited or not, makes the snapshot invalid.
-- Any earlier snapshot is deleted. Commits only if every v2 check passes.
-- A-R4: record the one-time K1 re-baseline row (v2, K-42: statement limit 100 s, was 30 s, because its DO runs
-- readiness and the follow-up input check, estimated 14-46 s for G3 alone in production; otherwise byte-equal to the
-- sealed rebaseline/A-R4-record-rebaseline.sql 9c0adaf1). PROPOSED; separate approval. Run as the database owner
-- after every repair and migration step, and immediately before the manual pair claim:
--   psql -X -v ON_ERROR_STOP=1 -v cutoff=YYYY-MM-DD -v approval_ref='<TJ approval id>' \
--     -v fingerprint=<G-R2 input-check fingerprint> -f A-R4-record-rebaseline.sql
-- One transaction. It writes one row and commits only if, in that same snapshot, readiness is 'ready' for
-- exactly (20262027, 2026-11-19, :cutoff), the input check is 'clean' (no stale or inconclusive input
-- evidence, TJ Q2) and its fingerprint equals the one G-R2 verified; otherwise it raises, rolls back and
-- nothing is written.
-- Re-verification after a hold (K-13, its own approval): `delete from public.ranking_readiness_rebaseline`
-- (the A-R4 rollback), then G-R2 over the repaired inputs, then this script with the new fingerprint.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '2s';
set local statement_timeout = '100s';
select set_config('fhfh.a_r4_cutoff', :'cutoff', true);
select set_config('fhfh.a_r4_guard', public.k1_rebaseline_guard(20262027, date '2026-11-19',
  :'cutoff'::date)::text, true);
delete from public.k1_rebaseline_check_snapshot where season_id = 20262027;
insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref,
  verified_fingerprint)
values (20262027, date '2026-11-19', :'cutoff'::date, 'TJ', :'approval_ref', :'fingerprint');
do $$
declare r jsonb := public.k1_readiness_compute(20262027, date '2026-11-19',
  current_setting('fhfh.a_r4_cutoff')::date);
  inputs jsonb := public.k1_input_check_compute(current_setting('fhfh.a_r4_cutoff')::date);
begin
  if public.latest_ranking_publication_cutoff(20262027) is distinct from date '2026-11-19' then
    raise exception 'served cutoff is not 2026-11-19; nothing recorded';
  end if;
  if r->>'status' is distinct from 'ready' then
    raise exception 'not ready with the re-baseline row; rolled back, Nov 19 stays served: %', r;
  end if;
  if inputs->>'status' is distinct from 'clean' then
    raise exception 'upstream inputs are % for the consumed rows; rolled back, Nov 19 stays served: %',
      inputs->>'status', inputs;
  end if;
  if inputs->>'fingerprint' is distinct from (select verified_fingerprint from public.ranking_readiness_rebaseline
      where season_id = 20262027) then
    raise exception 'consumed rows drifted after G-R2 verification; rolled back, Nov 19 stays served';
  end if;
  -- K-13: a blocked dispatch for this date stays terminal unless this row carries new verified inputs.
  if public.k1_rebaseline_hold_open(20262027, current_setting('fhfh.a_r4_cutoff')::date) then
    raise exception 'a blocked dispatch held % on these exact inputs; repair, run G-R2 again, then record the new fingerprint',
      current_setting('fhfh.a_r4_cutoff');
  end if;
  insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness, input_check, guard)
  values (20262027, date '2026-11-19', current_setting('fhfh.a_r4_cutoff')::date, r, inputs,
    current_setting('fhfh.a_r4_guard')::jsonb);
end $$;
commit;
