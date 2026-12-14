# v6 with b′ inside: gate changes, what still blocks a stale publish, production assumptions (K-55)

**Status:** proposed and offline only. Nothing has been applied. Applying v6 needs its own TJ yes.

v6 is migration 20261212090000. It replaces v5's text under the same version. It is applied on Thursday after step 4 and before A-R3c and A-R4. RK′ (E2's code) is unchanged.

## 1. What changes at the gate, in plain words

**(a) C1–C4 return A-R4's recorded answer while no input has changed.**
- A-R4 v3 is run by hand as the database owner, with a 100 s limit. It reads a write guard first, then computes readiness and the input check once each, and records both answers in one row.
- E2's four calls (input check, readiness, readiness, input check) return that recorded row only while all of these hold:
  - the re-baseline row still matches it: same scope, same fingerprint, recorded no later;
  - the guard reads exactly as it did when A-R4 ran.
- The guard changes when any of these happens:
  - **Any committed insert, update or delete, or a TRUNCATE or table rewrite,** on a table either verdict reads in full: the three NST game-log tables, `powerPlayCombinations`, the two rolling tables and `wgo_skater_stats`. It doesn't matter who wrote it or whether an audit row exists. These come from PostgreSQL's write counters, so the residual lag below applies.
  - **Any change to the specific rows the verdicts read:**
    - the regular-season games in (Nov 19, D*];
    - their boxscore heads and raw rows;
    - the Nov 19 published baseline readiness reads (step 2 already refuses ordinary writes to that issued edition; the guard catches even a trigger-bypassed change);
    - every `rolling_forge_pipeline` daily state;
    - any new or changed audit row, from D* 00:00Z, of a job either verdict reads.
- If the row doesn't match or the guard has moved, the call computes live exactly as before (b′, below).
- Every other caller always computes, because its scope differs. That includes the daily dispatch and G-R2.

**b′.**
- The two functions E2 calls carry `SET statement_timeout = '60s'`. Production's PostgREST 12.0.2 applies that to the request in place of the 8 s limit. This is proven with the real 12.0.2 binary (`../bprime`).
- Only RPC calls to these two functions get 60 s. The rest of the API keeps 8 s.

**(b) A failed input-check read no longer records a hold.**
- RK′ has one producer of `input_check_unavailable`: `dailyPublicationDispatch.ts:88`, which returns it when the `read_k1_rebaseline_input_check` RPC returns an error or no data. That covers a timeout, a permission error, a schema-cache miss, or the guard's own missing-table error.
- That dispatch still ends blocked and nothing is published. The difference: no hold row is written, so D* is not lost to a timeout, and a later run can try again.
- A blocked `stale_inputs`, `inconclusive_inputs` or `inputs_drifted_after_verification` still records a hold, exactly as in step 4.

## 2. What still blocks a stale publish

1. **A-R4 v3 records nothing unless v2's checks pass in that same transaction:**
   - readiness is ready for exactly (Nov 19, D*);
   - the input check is clean;
   - its fingerprint equals G-R2's;
   - Nov 19 is still served;
   - no hold is open.
2. **A recorded answer is served only while the guard is unchanged.** A change to any input listed above sends the call to the live check.
3. **The live check is step 4 and v5 byte for byte.**
   - Stale, inconclusive or drifted inputs block, and a hold is recorded.
   - An unanswered check blocks: C1 makes no claim; C2 and C3 fail; C4 is blocked with no hold.
4. **RK′'s own checks are unchanged:**
   - C3's `sourceDigest` must equal C2's;
   - the served cutoff and the hold check run before the claim;
   - the database refuses a claim while a hold is open.

**What the guard does not see (the residuals).**
- **Write-counter lag.**
  - PostgreSQL 15 publishes a session's write counts when the session goes idle: at most about every 1 s, within 10 s for a session left idle, and within 60 s under lock contention. A procedure that commits mid-call publishes only when it returns.
  - So a write to one of the counter tables, committed shortly before a call and not yet published, is unseen for that call. The row-level parts (games, heads, raw rows, baseline, pipeline, audits) have no lag.
  - A pipeline write is also caught by its audit row once that lands, because audits are row-level.
  - Mitigation: run A-R5 outside the job windows, as planned.
  - These are source constants, not measured on production 15.1.
- **Old audit rows.** An update or delete of an audit row dated before D* 00:00Z is not guarded. RK′'s code and migrations have no such writer. The proposed read lists any cron job whose command touches `cron_job_audit`.
- **The fallback for the input check.**
  - When the recorded answer can't be used, the input check computes under 60 s.
  - At production's measured readiness factor (116×) that call hits the cap; at 34× it takes about 26 s (`../bprime/scale-rpc-*`).
  - The input check's own production factor is unmeasured; v4's 46 s whole read bounds it near 35×.
  - So the fallback is proven for readiness, and only likely for the input check. If it times out, the result is a blocked dispatch with no hold, never a stale publish.

## 2b. Timing margins (production-scale rehearsal, v6-pg15.txt and v6-pg17.txt)

- **Each E2 call's limit under v6 is 60 s.** 12.0.2 applies the wrappers' SET to the request (proven on the binary). The recorded-answer path is checked three ways:
  - each call on a **fresh backend** (cold caches, the worst case) must be at most half of 60 s/116 (258 ms) and under the plain 8 s/116 (69 ms), so it fits even if hoisting were lost;
  - each call on a **warm pooled backend** (how PostgREST serves) must be at most half of 8 s/116 (34.5 ms);
  - measured (final receipts): cold 13.7–36.6 ms per call (one earlier PG17 run: 44 ms), warm 4.0–5.5 ms. Cold calls fit 8 s/116 but not always half of it; the half-of-limit margin holds through b′ (60 s) for every call, and through the plain 8 s only on warm backends.
- **A-R4 v3** (the real text, run by psql as owner) takes about 0.9 s here and computes each verdict once. At 34–116× that is 30–110 s against its own 100 s limit.
  - On retained production numbers (readiness 17.3 s, v4's whole input-check read 46 s) it is about 65 s: inside 100 s but above half.
  - **Decision (Chef/TJ):** raise A-R4 v3's own `statement_timeout` to 200 s. That limit covers one owner transaction in TJ's terminal and nothing else; it is not an API limit.

## 3. Production-only assumptions v6 adds (RULE-1209)

"Read" refers to `V6-PROD-ASSUMPTIONS-READ.sql`: one read-only SELECT, proposed, needing its own approval.

| # | Assumption | If wrong | Evidence or read |
|---|---|---|---|
| P1 | PostgREST is 12.0.2 (a4e00ff), which hoists a function's statement_timeout | b′ gives no 60 s; snapshot path unaffected | Retained: `chef/reads-20261209/postgrest-version-RESULT.json`. Hoisting proven on that exact build: `../bprime/postgrest-pg15.txt`, `-pg17.txt` |
| P2 | API roles: authenticator 8 s, service_role unset | Scaled limits in the rehearsal would be wrong | Retained: K-54 read |
| P3 | `track_counts` is on | Counters never move: writes to the seven counter tables go unseen (fails open) | Read: `track_counts`, plus per-table `writes_counted` > 0 |
| P4 | `postgres` (the guard's owner) can execute `pg_stat_get_tuples_*` and `pg_relation_filenode`, and can read every guarded table | The guard errors, so A-R4 v3 fails loudly and C1–C4 block with no hold (fails closed) | Read: `stat_functions`, `guard_tables.postgres_select`, `postgres_role` |
| P5 | The definer guard sees every row (no RLS that hides rows from `postgres`) | A hidden row change goes unseen | Read: `guard_tables.rls` and `force_rls`, `postgres_role.bypassrls` |
| P6 | No stats reset or restart between A-R4 and A-R5 | Counters change, the recorded answer is dropped, and the calls compute (fails closed) | Read before A-R5: `postmaster_start`, `db_stats_reset`, to explain an invalidation |
| P7 | No job updates or deletes audit rows older than D* | That change goes unseen | Read: `audit_cron_jobs` (expected empty or purge-only older than Nov 19) |
| P8 | PostgREST reloads its schema cache after APPLY, which it needs to see the 60 s setting | Without the reload, the fallback keeps 8 s; the recorded-answer path is unaffected | APPLY sends `NOTIFY pgrst, 'reload schema'`. Read: `event_triggers` (Supabase's `pgrst_ddl_watch`) |
| P9 | The Data API gateway lets a 60 s request finish | The fallback is cut short; the recorded-answer path is unaffected | No offline evidence. Supabase documents function-level timeouts with the Data API. Unproven; it matters only on the fallback path |
| P10 | The production factor for the input check (≤ about 35×) | The fallback times out, giving a blocked dispatch with no hold | Retained: v4's 46 s whole read. Unmeasured directly |
| P11 | A-R4 v3 finishes inside its own 100 s in production | A-R4 refuses and nothing is recorded (fails closed) | Measured at production scale offline (v6-test): see `v6-pg15.txt`. Projected at 34–116× |

## 4. Files (shas in `SHA256SUMS`)

- **Migration and rollback:** `20261212090000_rankings_k1_input_check_rules.sql`, `rollback-v6.sql`, `A-R4-record-rebaseline.v3.sql`. Generated by `build_v6.py`, whose `coverage()` fails the build if either verdict reads a relation or a job the guard does not cover.
- **Forms:** `forms/APPLY-V6.sql`, `forms/ROLLBACK-V6.sql`, `forms/MIG-VERIFY-V6.sql` with `forms/check_v6_verify.py`, plus `forms/pins-v6.json` and `forms/pins-gr2-after-v6.json` (G-R2's two md5s after v6).
  - Proof: `forms/forms-v6-test.sh` on PG15 and PG17, with and without Supabase's emulated default privileges. The pins are identical in all four runs.
- **Rehearsals:**
  - `v6-test.sh` with `v6_cases.py`: production scale; E2's path, negatives and positives, missing table, real A-R4 v3, hold trigger, rollback.
  - `ar4v3-test.sh`: A-R4 v3 on the sealed fixture.
  - `../bprime/postgrest-test.sh` and `../bprime/scale-rpc-test.sh`: the 12.0.2 binary.
- **Read:** `V6-PROD-ASSUMPTIONS-READ.sql`.
