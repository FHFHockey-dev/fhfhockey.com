# K1 follow-up v6 regression (Dec 9, K-53 to K-56)

Copies of K1's offline proof for migration `supabase/migrations/20261212090000_rankings_k1_input_check_rules.sql` (v6, sha256 `4b53259a…`). The live copies sit in `~/fhfh-release-evidence-20261204/k1/prestage/`; the scripts run from there, because they check the sealed lane kits by sha (the premig harness `a03e81bf`, A-R1 v5's scale load `e7cbe764`, the A-R0 forms). Saved here per RULE-1209: the last failure cases are regression tests.

**Status:** pending. Nothing here has been applied in production. Applying it needs TJ's own yes, by `forms/APPLY-V6.sql`, after step 4 is VERIFIED.

## What v6 does

E2 (A-R5) calls readiness and the input check four times as service_role RPCs. Under the API's 8 s limit they time out in production (readiness took 17.3 s on Dec 5).

v6 makes these changes:
- **A-R4 v3** records both verdicts with a write guard.
- **The two RPC functions** return that recorded answer while the guard is unchanged, and compute exactly as before otherwise.
- **The same two functions** carry `SET statement_timeout = '60s'`. Production's PostgREST 12.0.2 applies that to the request.
- **The hold trigger** records no hold when the input-check read fails.

See `V6-DECISION-NOTES.md`.

## Files

**followup-v6:**
- `build_v6.py`: builds the migration, `rollback-v6.sql` and `A-R4-record-rebaseline.v3.sql`. Its `coverage()` fails the build if a verdict reads an unguarded relation or job.
- `v6-test.sh` with `v6_cases.py`: production-scale rehearsal.
- `ar4v3-test.sh`: A-R4 v3 on the sealed fixture.
- `forms/`: `build_forms_v6.py`, `forms-v6-test.sh`, the APPLY, ROLLBACK and MIG-VERIFY forms, `check_v6_verify.py` and the pins.
- `V6-PROD-ASSUMPTIONS-READ.sql`: the proposed read-only check.
- Receipts: `*-pg15.txt`, `*-pg17.txt`.

**bprime:**
- `postgrest-test.sh`: the 12.0.2 hoisting proof.
- `scale-rpc-test.sh` with `rpc_cases.py`: E2 through 12.0.2 at scale.
- `README.md`: how to rebuild the binary, with checksums.
- Receipts.

**authority-flip:**
- `flip_authority.py`, now with step 5 on v6 and `--pending-only`.
- `rehearse-v6.sh` and its receipt.

## Added Dec 9 (K-57 to K-60)

- **`ar4split/`: A-R4 as two connector calls, PRE then REC (Chef's decision, K-59).**
  - Contents: the forms' builder, the readback and its checker, the input-check timing probe and its checker, and the rehearsal (`ar4split-test.sh` with `k59-cases.sh` and `k59-after.sh`).
  - Receipts: PG15 and PG17 both PASS.
  - See `ar4split/README.md`.
- **`gr2connector/`: G-R2, the A-R4 gate, as one connector statement (K-61).**
  - It keeps the sealed psql kit's seven statements byte for byte, with a 115 s echo check, and `check_gr2c.py` runs `check_gr1`'s gate.
  - Proof: `gr2c-pg15/17.txt` PASS, value for value equal to the kit.
- **`ar4split/SATURDAY-A-R4-RUN-SHEET.md`:** Saturday's rows: G-R2, then at most 3 PRE+REC pairs, then a RECORDED readback at least 60 s after REC before A-R5. The timing probe is `INPUT-CHECK-TIMING-2026-12-11.sql`.
- **K-71 to K-73:**
  - `k70/K71-ANSWER.md` and `k70/K72-K73-ANSWER.md` hold the answers.
  - `ar3a-pgnet/` now holds SEND v2 (`overwrite=yes` plus a guard; it needs a new yes).
  - **`ar6readback/`:** the A-R6 readback, the A-R5-RECONCILE form, and their tests.
- **`k70/`: K-70.** The answer is `K70-ANSWER.md`.
  - `k70-test.sh`: the Lines */25 job against v6's guard, and the hold (PG15/17).
  - `b2pp/`: b″ forms that give `publish_ranking_pair` its own 60 s, with `b2pp-test.sh`.
  - `probe75/`: the 75 KB read-only transport probe and its checker.
  - `fallback/`: APPLY-V6 sent by psql at TJ's terminal, then VERIFIED.
- **K-66:**
  - **`ar3a-pgnet/`:** A-R3a sent through pg_net with Vault's cron_secret: the send, readback and facts forms, their checkers, and the stand-in rehearsal (`ar3a-test.sh`, PG15/17).
  - **`ar3c-slack/`:** the proof that the D*+2 rule does not bind A-R3c's rebuilds, and the slack and privacy note.
- **K-62, K-63:**
  - **`gr2connector/gr2c-scale.sh` and its receipts:** G-R2c runs 1.42–1.77 times the probe at production size. Thursday's probe projects G-R2c at 1.8×, and says STOP over 57.5 s (amendment stop rule 7).
  - **`thursday/RUN-SHEET-AMEND-V6-20261209.md`:** a copy of the Thursday amendment.
  - **`ar3c/PGNET-EVALUATION-K62.md`:** A-R3a and A-R3c off TJ's terminal through pg_net.
  - **`k63/`:** Sustainability's b′ trips no K1 form (PG15 and PG17).
- **`ar4connector/`:** the single-call variant (K-57). Superseded by `ar4split/`; kept as evidence.
- **`ar7form/`: A-R7, retiring the one-time re-baseline.**
  - It runs rollback-v6 and the sealed step-4 rollback, then deletes ledger rows 20261212090000 and 20261207090000.
  - The verify read has a checker. `ar7-test.sh` passes 4/4: PG15 and PG17, with and without default privileges. Chef vetted it (K-60).
- **`authority-flip/`:** `flip_authority.py --revert`, for steps 5 then 4 after A-R7, and the rehearsal receipt `REHEARSAL-20261209-V6-AR7.txt`.

## Run (from the evidence folder; disposable PostgreSQL over a Unix socket; nothing remote)

```bash
cd ~/fhfh-release-evidence-20261204/k1/prestage/followup-v6
LC_ALL=C TZ=UTC PGBIN=/opt/homebrew/opt/postgresql@15/bin bash v6-test.sh <RK-prime 384858513 export of supabase/>
PGBIN=/opt/homebrew/opt/postgresql@15/bin bash forms/forms-v6-test.sh <export>
```

Repeat each with `postgresql@17`. `bprime/` additionally needs the 12.0.2 binary; see its README.
