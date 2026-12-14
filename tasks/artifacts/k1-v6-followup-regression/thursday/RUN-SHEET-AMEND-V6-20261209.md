# Thursday run sheet, amendment: the follow-up is v6 (K-58, Wed Dec 9 ~18:40Z)

**What this replaces:** rows 3.11–3.14 of `THURSDAY-AR0-AR2-RUN-SHEET.md`, the follow-up line in its §4 rollback list, and the note about when the follow-up reaches the repository. Rows 3.1–3.10 and everything else stand.

**Approval:** TJ approved APPLY-V6 once on Thursday, after step 4 is VERIFIED and before A-R4 (pop-up relayed by Chef, K-58). ROLLBACK-V6 needs its own yes.

**Production assumptions:** read once at ~17:55Z with TJ's yes.
- Sent text: `followup-v6/V6-PROD-ASSUMPTIONS-READ.sql` `b0d76419`, cmp-equal.
- Result: `chef/k1-v6-20261209/V6-PROD-ASSUMPTIONS-READ-RESULT.json`.
- Checker: `followup-v6/check_v6_prod_assumptions.py` `9e60ccde`, which exited 0: P3–P8, scope and cache all PASS. Receipt `followup-v6/V6-PROD-ASSUMPTIONS-CHECK-20261209.txt` `b82c69d8`.

## Rows

| # | When | Send / do | Judge | Pass |
|---|---|---|---|---|
| 3.11 | After 3.9 is VERIFIED (and 3.10), before any A-R4 step. Never 09:55–11:05Z or 13:40–13:52Z (the form refuses) | `followup-v6/forms/APPLY-V6.sql` (`e2a30bb4`): one `DO`, one `execute_sql` call, retries 0. It runs migration `4b53259a` byte for byte | — | no error |
| 3.12 | Right after 3.11, whatever 3.11 returned (error, timeout and no answer included) | `followup-v6/forms/MIG-VERIFY-V6.sql` (`33bd3bd7`), read only, sent once; save the rows verbatim | `python3 -I followup-v6/forms/check_v6_verify.py <result.json>` (`02d58214`; it reads `pins-v6.json` `99b571c7`) | VERIFIED (exit 0) |
| 3.13 | K1, after 3.12 VERIFIED | `python3 -I <prestage>/authority-flip/flip_authority.py --repo . --step 5 --applied-at <3.11 time> --verify-at <3.12 time> --receipt <Chef's path>` (`d1e7a7d5`), with **no** `--add-from` (the row and file have been at HEAD since `c61bb102`). Then `cd web && npm test -- --run lib/supabase/supportedBaselineMigration.test.ts` | flip prints `pending -> applied`; test PASS | PASS |
| 3.14 | K1, with TJ's yes, **after 17:00Z** (no commits Thu 13:00–17:00Z) | One pathspec commit to octoberBranch, no push, no attribution, `git status` first: `git commit -m "Record K1 A-R0 steps 2-4 and the v6 follow-up applied" -- tasks/TASKS/repository-audit-remediation/migration-authority.json tasks/TASKS/super-goal/super-goal-final-summary.md web/lib/supabase/supportedBaselineMigration.test.ts` | `git show --stat HEAD`: exactly those three files | — |

**What MIG-VERIFY-V6 checks:**
- the K1 ledger is exactly steps 2–4 plus `20261212090000`;
- v6's seven function md5s and EXECUTE grants, and the snapshot table (exists, RLS on, no API-role privilege), equal `pins-v6.json` "after".

The pins are identical with and without Supabase's default privileges (four forms runs, PG15 and PG17).

## Stop rules

1. **3.11 errors, times out or gives no answer.** Do not re-send. Run 3.12 once:
   - **VERIFIED** means it landed: go on to 3.13.
   - **DIFFERS** showing the steps 2–4 state (ledger without `20261212090000`, the v6 objects absent) means it did not land and nothing changed. Stop the follow-up and send K1 the error.
   - **Any other DIFFERS,** or no answer: stop everything and send K1 the `differs` list. After a timeout, a read showing the untouched state is not final until the statement is known to have ended.
2. **3.11 refuses** (an error naming `k1_apply_v6_*`): nothing changed, as proven in `forms-v6-*.txt`.
   - `ledger_state`: step 4 isn't recorded, or v6 is already there.
   - `state_before`: a v6 or step-4 function differs from the pins.
   - `window`, `role`, `source`.
   - Stop and send K1 the error. Never edit the form.
3. **3.12 not VERIFIED:**
   - Do not flip step 5.
   - Commit the steps 2–4 rows alone (three files, after 17:00Z, TJ's yes).
   - **A-R4 waits.** A-R4's two connector calls (`ar4split/`, PRE then REC, K-59) need v6: they call its compute and guard functions and write its snapshot table.
4. **MIG-VERIFY-STEP4 after 3.11** says DIFFERS on the input check and readiness. That is by design: run 3.9 before 3.11, as ordered.
5. **Rollback, if TJ decides, each its own yes, in this order:**
   1. `followup-v6/forms/ROLLBACK-V6.sql` (`5e007b0c`, restores step 4's texts; then MIG-VERIFY-V6 says DIFFERS and MIG-VERIFY-STEP4 VERIFIED);
   2. `ROLLBACK-STEP3`, `ROLLBACK-STEP4` and `ROLLBACK-STEP2`, as in §4.

   After a step-5 flip, a rollback puts the row back with `flip_authority.py --step 5 --revert` (built for A-R7, rehearsed).
6. **The timing probe (K-59), its own TJ yes:** after 3.12 is VERIFIED, outside 09:55–11:05Z and 13:40–13:52Z, send `ar4split/INPUT-CHECK-TIMING-2026-12-11.sql` (`f52f1794`) once, and judge it with `ar4split/check_probe.py`.
   - Its D\* is Saturday's D\* (Dec 11), the same call PRE will make.
   - The input check reads every row dated up to D\*, and on Thursday the latest rows are Dec 9's. So the -09, -10 and -11 probes would all read the same rows on Thursday.
   - -11 is also the identical function call. The -09 and -10 files are withdrawn. **STOP** if it reports over 57.5 s (exit 2), or on an error or timeout: come back to Chef before PRE.
7. **The G-R2c projection (K-62), from the same probe; no extra read:**
   - `check_probe.py` also reports `gr2c_projected_ms` = 1.8 × `input_check_ms`.
   - 1.8 is the largest G-R2c-to-probe ratio measured at production size, rounded up: `gr2connector/gr2c-scale-pg15.txt` 1.42–1.64 and `-pg17.txt` 1.45–1.77 per run, medians 1.52 and 1.53.
   - **A projection over 57.5 s is STOP (exit 2) as well,** which means a probe over about 31.9 s.
   - That means rework before Saturday, for example G-R2c split into two reads. Saturday does not start on a projection known to miss. Come back to Chef.
8. **Saturday's A-R7** is `ar7form/A-R7-RETIRE-REBASELINE.sql` (`88c3ffa5`), not ROLLBACK-V6 plus ROLLBACK-STEP4. It removes v6 and step 4 together and deletes both ledger rows.

## Changed note: the repository

The migration file and its pending row have been on octoberBranch since `c61bb102` (Chef, K-56). That supersedes the earlier note "the follow-up reaches the repository at 3.13–3.14; never in any Friday tree".

**Check (Chef):** whether a Friday release tree is cut from a commit at or after `c61bb102`. The file is inert there: a pending row, applied only by APPLY-V6. It changes the tree's authority test pins, though: 209 rows and 29 pending at `c61bb102`, and 210 rows, 151/30/29 since Sustainability's `66e97b064` added row 210. `flip_authority.py` recounts from the file, so 3.13 needs no change; rehearsed at `66e97b064` in `authority-flip/REHEARSAL-20261209-210ROWS.txt` (K-65).
