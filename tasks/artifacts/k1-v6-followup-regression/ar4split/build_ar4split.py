"""Build A-R4 as two connector calls, PRE then REC (K-59, Chef's decision; supersedes ../ar4connector). Offline.

  python3 -I build_ar4split.py --cutoff YYYY-MM-DD --approval-ref <ref> --fingerprint <64 hex> --out <dir>

Why: A-R4 v3 computes the input check and readiness in one statement, about 63-88 s in production against the
connector's 125 s gateway. Split, each call computes one verdict under its own 115 s limit.

Both forms: begin; set local lock_timeout 2s; set local statement_timeout 115s; ONE DO that first re-checks the
statement_timeout (the echo check) and the role (postgres); commit. Any refusal raises inside the DO: nothing changes.

PRE (A-R4-PRE-<D*>.sql):
  refuses unless Nov 19 is still served, no re-baseline row exists, and no hold is open for D*;
  reads the write guard FIRST, then computes the input check once; refuses unless it is clean with exactly the
  G-R2-verified fingerprint given here; replaces the season's snapshot with: the input check, the guard, readiness
  {"status": "pending", "preAt": <clock>, "preMs": PRE's own elapsed ms}, and recorded_at -infinity.
  Never servable: k1_rebaseline_snapshot needs a re-baseline row recorded no later than the snapshot, and nothing is
  recorded no later than -infinity; with no row E2 also stops before its claim (rebaseline_not_recorded).
REC (A-R4-REC-<D*>.sql):
  refuses unless the snapshot is exactly PRE's for this D* and fingerprint (pending, -infinity, clean), PRE is at most
  2 h old, and the guard now equals PRE's (any write to an input since PRE, audited or not: rerun PRE);
  then does v3's steps: insert the re-baseline row, compute readiness once, and v3's five checks byte for byte (the
  input check is PRE's, by the unchanged guard); then sets the snapshot's readiness and recorded_at (now) in the same
  transaction. Only then can the snapshot be served.
Neither compute body reads the clock (checked): correctness rests on the guard; 2 h only bounds how stale PRE may be.
Flush lag: a counter-table write not yet flushed when REC reads the guard passes REC, but the snapshot keeps PRE's
guard, so the write invalidates the snapshot once flushed and E2 then computes; A-R5 waits for a RECORDED readback
taken at least 60 s after REC returns.
Read each result with A-R4-SPLIT-READBACK.sql and check_ar4split_readback.py (pre|rec)."""
import argparse, datetime, hashlib, re
from pathlib import Path

here = Path(__file__).resolve().parent
V3 = here.parent / "followup-v6/A-R4-record-rebaseline.v3.sql"
V3_SHA = "901c78c17ed1321e773cdd29765ee8f65b832bb806b39eb690f9599a3ff7b03d"
LIMIT, PRE_MAX = "115s", "2 hours"
SNAP_INSERT = """  insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness, input_check, guard)
  values (20262027, date '2026-11-19', v_cutoff, r, inputs,
    v_guard);
"""


def frame(kind, cutoff, ref, fp, body):
    tag = f"k1_ar4{kind}"
    return f"""-- A-R4 {kind.upper()} (K-59: A-R4 as two connector calls, PRE then REC) for D* {cutoff}. PROPOSED; needs its own TJ yes.
-- Built by build_ar4split.py from A-R4 v3 (sha256 901c78c1): approval_ref {ref}, fingerprint {fp}.
-- ONE connector call: execute_sql(project_id, query = this whole file). Retries 0. Never re-send after an error, a
-- timeout or no response: run A-R4-SPLIT-READBACK.sql once and decide with check_ar4split_readback.py {kind}.
-- Statement limit {LIMIT} (gateway 125 s), checked inside the DO before anything runs. Role postgres.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '{LIMIT}';
do ${tag}$
declare
  v_cutoff constant date := date '{cutoff}';
  v_t0 constant timestamptz := pg_catalog.clock_timestamp();
  v_guard jsonb;
  v_pre public.k1_rebaseline_check_snapshot;
  r jsonb;
  inputs jsonb;
begin
  if current_setting('statement_timeout') <> '{LIMIT}' then
    raise exception '{tag}_statement_timeout: % (expected {LIMIT}); nothing recorded', current_setting('statement_timeout');
  end if;
  if current_user <> 'postgres' then
    raise exception '{tag}_role: %; nothing recorded', current_user;
  end if;
{body}end ${tag}$;
commit;
"""


def build(cutoff, ref, fp):
    datetime.date.fromisoformat(cutoff)
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", cutoff), cutoff
    assert re.fullmatch(r"[0-9a-f]{64}", fp), "fingerprint must be 64 lowercase hex"
    assert re.fullmatch(r"[A-Za-z0-9 ._:/-]{1,120}", ref), "approval ref: letters, digits, space . _ : / - only"
    v3 = V3.read_text()
    assert hashlib.sha256(v3.encode()).hexdigest() == V3_SHA, "A-R4 v3 is not 901c78c1"
    a = v3.index("begin\n  if public.latest_ranking_publication_cutoff(")
    b = v3.index("end $$;\ncommit;\n")
    checks = (v3[a + len("begin\n"):b].replace("current_setting('fhfh.a_r4_cutoff')::date", "v_cutoff")
              .replace("current_setting('fhfh.a_r4_cutoff')", "v_cutoff::text")
              .replace("current_setting('fhfh.a_r4_guard')::jsonb", "v_guard"))
    assert "fhfh.a_r4" not in checks and checks.count(SNAP_INSERT) == 1 and checks.endswith(SNAP_INSERT)
    checks = checks[: -len(SNAP_INSERT)]
    pre = f"""  if public.latest_ranking_publication_cutoff(20262027) is distinct from date '2026-11-19' then
    raise exception 'k1_ar4pre_served: served cutoff is not 2026-11-19; nothing recorded';
  end if;
  if exists (select 1 from public.ranking_readiness_rebaseline where season_id = 20262027) then
    raise exception 'k1_ar4pre_row_exists: a re-baseline row is already recorded; nothing recorded';
  end if;
  if public.k1_rebaseline_hold_open(20262027, v_cutoff) then
    raise exception 'k1_ar4pre_hold_open: a blocked dispatch holds %; nothing recorded', v_cutoff;
  end if;
  v_guard := public.k1_rebaseline_guard(20262027, date '2026-11-19', v_cutoff);
  inputs := public.k1_input_check_compute(v_cutoff);
  if inputs->>'status' is distinct from 'clean' then
    raise exception 'k1_ar4pre_inputs: upstream inputs are % for the consumed rows; nothing recorded: %',
      inputs->>'status', inputs;
  end if;
  if inputs->>'fingerprint' is distinct from '{fp}' then
    raise exception 'k1_ar4pre_fingerprint: consumed rows drifted after G-R2 verification (%); nothing recorded',
      inputs->>'fingerprint';
  end if;
  delete from public.k1_rebaseline_check_snapshot where season_id = 20262027;
  insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness, input_check, guard,
    recorded_at)
  values (20262027, date '2026-11-19', v_cutoff,
    pg_catalog.jsonb_build_object('status', 'pending', 'preAt', pg_catalog.clock_timestamp(),
      'preMs', pg_catalog.round(pg_catalog.date_part('epoch', pg_catalog.clock_timestamp() - v_t0) * 1000)),
    inputs, v_guard,
    '-infinity');
"""
    rec = f"""  select * into v_pre from public.k1_rebaseline_check_snapshot where season_id = 20262027;
  if v_pre.season_id is null or v_pre.cutoff is distinct from v_cutoff or v_pre.last_served <> date '2026-11-19'
     or v_pre.readiness->>'status' is distinct from 'pending' or v_pre.recorded_at <> '-infinity'::timestamptz
     or v_pre.input_check->>'status' is distinct from 'clean' or v_pre.input_check->>'fingerprint' is distinct from '{fp}' then
    raise exception 'k1_ar4rec_no_pre: no PRE snapshot for % with this fingerprint; run PRE; nothing recorded', v_cutoff;
  end if;
  if pg_catalog.clock_timestamp() - (v_pre.readiness->>'preAt')::timestamptz > interval '{PRE_MAX}' then
    raise exception 'k1_ar4rec_pre_stale: PRE ran at % (more than {PRE_MAX} ago); rerun PRE; nothing recorded',
      v_pre.readiness->>'preAt';
  end if;
  v_guard := public.k1_rebaseline_guard(20262027, date '2026-11-19', v_cutoff);
  if v_guard is distinct from v_pre.guard then
    raise exception 'k1_ar4rec_inputs_moved: an input changed since PRE; rerun PRE; nothing recorded';
  end if;
  inputs := v_pre.input_check;
  insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref,
    verified_fingerprint)
  values (20262027, date '2026-11-19', v_cutoff, 'TJ', '{ref}', '{fp}');
  r := public.k1_readiness_compute(20262027, date '2026-11-19', v_cutoff);
{checks}  update public.k1_rebaseline_check_snapshot set readiness = r, recorded_at = pg_catalog.clock_timestamp()
  where season_id = 20262027 and recorded_at = '-infinity'::timestamptz;
  if not found then
    raise exception 'k1_ar4rec_snapshot_update; nothing recorded';
  end if;
"""
    out = {f"A-R4-PRE-{cutoff}.sql": frame("pre", cutoff, ref, fp, pre),
           f"A-R4-REC-{cutoff}.sql": frame("rec", cutoff, ref, fp, rec)}
    for t in out.values():
        assert t.isascii()
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--cutoff", required=True); ap.add_argument("--approval-ref", required=True)
    ap.add_argument("--fingerprint", required=True); ap.add_argument("--out", required=True)
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    for n, t in build(a.cutoff, a.approval_ref, a.fingerprint).items():
        (out / n).write_text(t)
        print(n, hashlib.sha256(t.encode()).hexdigest())
