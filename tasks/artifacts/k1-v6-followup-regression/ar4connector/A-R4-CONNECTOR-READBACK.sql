-- A-R4 connector readback (K-57): read only, one SELECT. Run once after A-R4-CONNECTOR-<D*>.sql (success, error,
-- timeout or no response alike) and decide with check_ar4c_readback.py <D*> <fingerprint> <result.json>.
begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
select current_setting('transaction_read_only') as ro,
  (select pg_catalog.jsonb_build_object('cutoff', r.cutoff, 'fingerprint', r.verified_fingerprint,
      'approval_ref', r.approval_ref, 'recorded_at', r.recorded_at)
    from public.ranking_readiness_rebaseline as r where r.season_id = 20262027) as rebaseline_row,
  (select pg_catalog.jsonb_build_object('cutoff', s.cutoff, 'last_served', s.last_served,
      'readiness_status', s.readiness->>'status', 'input_status', s.input_check->>'status',
      'fingerprint', s.input_check->>'fingerprint', 'recorded_at', s.recorded_at,
      'guard_unchanged', s.guard = public.k1_rebaseline_guard(s.season_id, s.last_served, s.cutoff),
      'valid', public.k1_rebaseline_snapshot(s.season_id, s.last_served, s.cutoff) is not null)
    from public.k1_rebaseline_check_snapshot as s where s.season_id = 20262027) as snapshot;
