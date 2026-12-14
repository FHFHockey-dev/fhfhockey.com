"""Build the input-check timing probe (K-59): the one measured production number before Saturday's PRE. Offline.

  python3 -I build_probe.py <D* YYYY-MM-DD> <out dir>

Nothing before PRE computes v6's input check in production: the function exists only from Thursday's 3.11;
MIG-VERIFY-V6 reads md5s; E2 calls it only after A-R4; G-R2 (Saturday) runs in a psql session; the ar5timing probes
time v5's inlined body and their receipts are not evidence. So: ONE read-only connector call after 3.12 is VERIFIED,
as postgres (PRE's role), statement limit 115 s (PRE's), that calls public.k1_input_check_compute(D*) once and returns
its elapsed milliseconds measured inside the statement, plus its status and fingerprint (information only). D* is the
latest completed hockey day when it runs. Decide with check_probe.py: over 57.5 s (half of PRE's 115 s; Chef's
threshold) or a timeout is STOP; at most that is FITS."""
import datetime, hashlib, sys
from pathlib import Path


def build(dstar):
    datetime.date.fromisoformat(dstar)
    t = f"""-- K1 input-check timing probe at D* = {dstar} (K-59). PROPOSED; needs its own TJ yes. Read only; nothing is written.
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
cross join lateral (select public.k1_input_check_compute(date '{dstar}') as v, a.t0 offset 0) as b;
"""
    assert t.isascii()
    return t


if __name__ == "__main__":
    out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    t = build(sys.argv[1]); f = out / f"INPUT-CHECK-TIMING-{sys.argv[1]}.sql"; f.write_text(t)
    print(f.name, hashlib.sha256(t.encode()).hexdigest())
