"""Build A-R4 v3's connector variant (K-57). Offline.

  python3 -I build_ar4c.py --cutoff YYYY-MM-DD --approval-ref <ref> --fingerprint <64 hex> --out <file>

A-R4 v3 (../followup-v6/A-R4-record-rebaseline.v3.sql, sha256 901c78c1) is a psql script: psql variables, a 100 s
limit, separate statements. Chef has no psql login and TJ may not be at a terminal on Saturday, so this variant runs
through the Supabase connector (execute_sql, one call, retries 0):
  begin; set local lock_timeout 2s; set local statement_timeout 115s (under the connector's 125 s gateway);
  ONE DO that first re-checks the statement_timeout it runs under (raises unless 115s: the echo check) and the role,
  then does exactly v3's steps in v3's order (guard first, delete the snapshot, insert the row, compute readiness and
  the input check once each, v3's five checks byte for byte, insert the snapshot); commit.
A failure anywhere raises inside the DO, so the transaction (explicit or the transport's) commits nothing.
The three values are validated and substituted here; nothing else differs from v3. Read the result with
A-R4-CONNECTOR-READBACK.sql and check_ar4c_readback.py."""
import argparse, datetime, hashlib, re
from pathlib import Path

here = Path(__file__).resolve().parent
V3 = here.parent / "followup-v6/A-R4-record-rebaseline.v3.sql"
V3_SHA = "901c78c17ed1321e773cdd29765ee8f65b832bb806b39eb690f9599a3ff7b03d"
LIMIT = "115s"


def build(cutoff, ref, fp):
    datetime.date.fromisoformat(cutoff)
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", cutoff), cutoff
    assert re.fullmatch(r"[0-9a-f]{64}", fp), "fingerprint must be 64 lowercase hex"
    assert re.fullmatch(r"[A-Za-z0-9 ._:/-]{1,120}", ref), "approval ref: letters, digits, space . _ : / - only"
    v3 = V3.read_text()
    assert hashlib.sha256(v3.encode()).hexdigest() == V3_SHA, "A-R4 v3 is not 901c78c1"
    a = v3.index("begin\n  if public.latest_ranking_publication_cutoff(")
    b = v3.index("end $$;\ncommit;\n")
    checks = v3[a + len("begin\n"):b]
    assert checks.count("current_setting('fhfh.a_r4_cutoff')::date") == 2
    assert checks.count("current_setting('fhfh.a_r4_guard')::jsonb") == 1
    checks = (checks.replace("current_setting('fhfh.a_r4_cutoff')::date", "v_cutoff")
                    .replace("current_setting('fhfh.a_r4_cutoff')", "v_cutoff::text")
                    .replace("current_setting('fhfh.a_r4_guard')::jsonb", "v_guard"))
    assert "fhfh.a_r4" not in checks and "$k1_ar4c$" not in checks
    text = f"""-- A-R4 v3, connector variant (K-57): record the one-time K1 re-baseline row and the A-R5 snapshot for D* {cutoff}.
-- PROPOSED; needs its own TJ yes. Built by build_ar4c.py from A-R4 v3 (sha256 901c78c1) with the values substituted:
-- cutoff {cutoff}, approval_ref {ref}, fingerprint {fp} (G-R2's verified input-check fingerprint).
-- ONE connector call: execute_sql(project_id, query = this whole file). Retries 0. Never re-send after an error,
-- a timeout or no response: run A-R4-CONNECTOR-READBACK.sql once and send K1 the result instead.
-- Statement limit {LIMIT} (the connector gateway allows 125 s), checked inside the DO before anything runs. Role postgres.
-- Commits only if, in this one transaction: readiness is ready for exactly (20262027, 2026-11-19, {cutoff}), the input
-- check is clean, its fingerprint equals the one above, Nov 19 is still served and no hold is open. Otherwise it raises,
-- rolls back and nothing is written. The write guard is read first, so any later write invalidates the snapshot.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '{LIMIT}';
do $k1_ar4c$
declare
  v_cutoff constant date := date '{cutoff}';
  v_guard jsonb;
  r jsonb;
  inputs jsonb;
begin
  if current_setting('statement_timeout') <> '{LIMIT}' then
    raise exception 'k1_ar4c_statement_timeout: % (expected {LIMIT}); nothing recorded', current_setting('statement_timeout');
  end if;
  if current_user <> 'postgres' then
    raise exception 'k1_ar4c_role: %; nothing recorded', current_user;
  end if;
  v_guard := public.k1_rebaseline_guard(20262027, date '2026-11-19', v_cutoff);
  delete from public.k1_rebaseline_check_snapshot where season_id = 20262027;
  insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref,
    verified_fingerprint)
  values (20262027, date '2026-11-19', v_cutoff, 'TJ', '{ref}', '{fp}');
  r := public.k1_readiness_compute(20262027, date '2026-11-19', v_cutoff);
  inputs := public.k1_input_check_compute(v_cutoff);
{checks}end $k1_ar4c$;
commit;
"""
    assert text.isascii()
    return text


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--cutoff", required=True); ap.add_argument("--approval-ref", required=True)
    ap.add_argument("--fingerprint", required=True); ap.add_argument("--out", required=True)
    a = ap.parse_args()
    t = build(a.cutoff, a.approval_ref, a.fingerprint)
    Path(a.out).write_text(t)
    print(Path(a.out).name, hashlib.sha256(t.encode()).hexdigest())
