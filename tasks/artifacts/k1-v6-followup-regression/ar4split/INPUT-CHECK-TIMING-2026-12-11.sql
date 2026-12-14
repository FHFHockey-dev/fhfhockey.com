-- K1 input-check timing probe at D* = 2026-12-11 (K-59). PROPOSED; needs its own TJ yes. Read only; nothing is written.
-- Run ONCE through the connector after Thursday's MIG-VERIFY-V6 is VERIFIED, outside 09:55-11:05Z and 13:40-13:52Z;
-- save the returned row verbatim; decide with check_probe.py. An error, a timeout or no response: STOP, no retry.
begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local statement_timeout = '115s';
select current_setting('transaction_read_only') as ro, current_user as run_as,
  current_setting('statement_timeout') as stmt_timeout,
  pg_catalog.round(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp() - a.t0) * 1000) as input_check_ms,
  b.v->>'status' as status, b.v->>'fingerprint' as fingerprint
from (select pg_catalog.clock_timestamp() as t0 offset 0) as a
cross join lateral (select public.k1_input_check_compute(date '2026-12-11') as v, a.t0 offset 0) as b;
