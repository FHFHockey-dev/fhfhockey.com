# Thursday Dec 10: A-R2 capture, A-R0 steps 2–4 and the follow-up apply (K-41). Offline; nothing has run

**Status: vetted by Chef (Dec 8, K-41), with the fixes below.** Every step below has its own TJ yes on the day, unless it says otherwise. Times are UTC, with ET in brackets.

**Blocked windows, enforced by every write form:** 09:55–11:05Z (the daily rolling run, 10:05–10:55Z), 13:40–13:52Z (publication, 13:46–13:51Z), Sunday 08:00–09:30Z.

**After any error, timeout or no response: never re-send.** Run that step's verify read once and send K1 the result. Retries are 0 everywhere.

## 0. What Wednesday's re-read changes, and what it does not

**Chef's decision (Dec 8):** re-read on Wed Dec 9 after 12:00Z (after P6's ticks), with TJ's yes at the time.

**The form: `ar1v4/A-R1-CONNECTOR-2026-12-08.v5.sql` (`396a727a`), decided by Chef on Dec 8.** D\* must be the latest completed hockey day (`rebaseline/PLAN.md` §3), and on Wednesday morning that is Dec 8. The Dec 9 form (`2443c104`) is only for Thu 11:00–13:00Z, if ever needed.

**Judge it:** `python3 -I ar1v4/check_ar1_v5.py <D*> <result.json> > <check.json>`. The candidate is `N+P+G+opt1`.

**It changes only A-R2's `--repair-dates`** (section 1), and the expected A-R3c and A-R3b sizes. It changes no form, no sha and no step below.
- **Today's list (D\* = Dec 7):** 15 repair dates. Nov 21 is the collector's seed, always captured and never named, so 14 are sent: Nov 22–25, Nov 27–30 and Dec 1–6.
- **A later D\* adds value dates** (Dec 7, perhaps Dec 8) if players' latest appearances move into them. Readiness dates move only if G-R1's readiness answer changes.
- **If the re-read is not PLAN for `N+P+G+opt1`, or not capturable, stop.** A-R2 does not run, and the step goes back to Chef and TJ. `ar2_dates.py` refuses in that case.

## 1. A-R2: the one-time capture, at the Mac (TJ)

**When:** Wed after the re-read, or Thu 11:00–13:00Z (6:00–8:00 a.m. ET). Avoid 09:55–11:05Z and 13:40–13:52Z. Before A-R0, so the capture's snapshot is the pre-migration state.

**Who:** TJ, in his own terminal, with his saved service `rankings_k1_export` (`~/.pg_service.conf`, `~/.pgpass`; preflight and smoke passed Dec 8 02:30Z). No agent reads the login.

**Commands** (from the K1 capture folder `~/fhfh-release-evidence-20261204/k1/ebuild/capture`):
```
DATES=$(python3 -I ../../prestage/thursday/ar2_dates.py <the re-read's check.json>)
echo "$DATES"
/opt/anaconda3/bin/python3 -I capture-rebaseline.py --approved-sha256 70bad492a56582bda7bbe8c36fa4883e1f98b2189be71b2f93067fd44a318bdf --clocks on --repair-dates "$DATES" --preflight
/opt/anaconda3/bin/python3 -I capture-rebaseline.py --approved-sha256 70bad492a56582bda7bbe8c36fa4883e1f98b2189be71b2f93067fd44a318bdf --clocks on --repair-dates "$DATES"
```
- `ar2_dates.py` prints the dates line on stdout, and the cutoff, count and estimate on stderr. Chef checks the dates against the re-read before TJ says yes.
- **Preflight first:** it makes no connection.
- **The capture:**
  - one read-only, repeatable-read session;
  - a 240 s wall clock and a cap of 16,000 before-image rows;
  - output to `~/Library/Application Support/FHFHockey/local-research/rankings-k1-repair/2026-11-21-and-<last date>-before-images/`, owner-only, kept until A-R7 or Dec 21.
- **One attempt.** Any `Stopped:` or `capture rejected; no retry` ends A-R2; send K1 the last line. A second run refuses on an existing receipt.
- **Send Chef:** the last line printed, and the manifest's `repair_dates`, `players` and `absent_pairs` (no row data).

**Then R-R** (offline replay at the Mac, K1 and Chef) runs Thu evening into Fri. It does not block A-R0.

## 2. Before A-R0

| Check | When | Who |
|---|---|---|
| K1's go/no-go on the rankings release | Before Thu 08:00Z (3:00 a.m. ET) | Chef |
| The site is on RK′ `384858513` only. The save fix ships Friday at the earliest | Before 13:10Z | Chef |
| The three authority files are clean: `git status --short -- tasks/TASKS/repository-audit-remediation/migration-authority.json tasks/TASKS/super-goal/super-goal-final-summary.md web/lib/supabase/supportedBaselineMigration.test.ts` prints nothing | Before step 2 | K1 |

**An unrelated ledger row changes nothing.** The Lines grant (`20261208153500`) was applied to production Dec 8 at 15:45Z without its ledger row. That row may be recorded before or during Thursday. Every K1 form reads the ledger by the K1 versions' names only; see `../ledger-extra/README.md` (proof on PG15 and PG17).

## 3. A-R0: steps 2–4, then the follow-up (Chef sends each through the connector; TJ yes each)

Each write form is one `DO` statement, sent whole in one call, with retries 0. Each verify read is sent once, saved verbatim and judged offline.

| # | When | Send | Judge | Pass |
|---|---|---|---|---|
| 3.1 | From 13:10Z (8:10 a.m. ET), finished before 13:40Z | `applyforms/APPLY-STEP2.sql` (`75f4ca08`) | — | no error |
| 3.2 | Right after | `migverify/MIG-VERIFY-STEP2.sql` (`1b60c1ca`) | `python3 -I migverify/check_mig_verify.py step2 <result.json>` | VERIFIED (exit 0) |
| 3.3 | K1 | `authority-flip/flip_authority.py --repo . --step 2 --applied-at <3.1 time> --verify-at <3.2 time> --receipt <Chef's path>`, then the baseline test | — | test PASS |
| — | **13:40–13:52Z** | **Nothing.** Every form refuses | | |
| 3.4 | From 13:52Z | `migverify/ROLLING-WRITER-CHECK.sql` (`beb411d5`) | `check_mig_verify.py writer <result.json>` | CLEAR |
| 3.5 | Within 10 min of the CLEAR | `applyforms/APPLY-STEP3.sql` (`817f2c10`) | — | no error. It refuses a live `rolling_forge_pipeline` lease, and stops after 5 s on a held lock |
| 3.6 | Right after | `migverify/MIG-VERIFY-STEP3.sql` (`f316a8a9`) | `check_mig_verify.py step3` | VERIFIED |
| 3.7 | K1 | flip step 3, then the test | — | PASS |
| 3.8 | Next | `applyforms/APPLY-STEP4.sql` (`a5d6bab3`, 47,459 bytes; the size probe passed Dec 6) | — | no error |
| 3.9 | Right after, **and before 3.11** | `migverify/MIG-VERIFY-STEP4.sql` (`c4e256c7`) | `check_mig_verify.py step4` | VERIFIED. After the follow-up it says DIFFERS on the input check, by design |
| 3.10 | K1 | flip step 4, then the test | — | PASS |
| 3.11 | After 3.9 | `followup-v5/APPLY-FOLLOWUP.sql` (`9d762e68`) | — | no error |
| 3.12 | Right after | `followup-v5/MIG-VERIFY-FOLLOWUP.sql` (`5bd9168d`) | `python3 -I followup-v5/check_followup_verify.py <result.json>` | VERIFIED; md5 `12f73005` |
| 3.13 | K1, after 3.12 VERIFIED | `flip_authority.py --repo . --step 5 --add-from <prestage>/followup-v5/DRAFT-AUTHORITY-ROW.json --source <prestage>/followup-v5/20261212090000_rankings_k1_input_check_rules.sql --applied-at <3.11 time> --verify-at <3.12 time> --receipt <Chef's path>`, then the test. It copies the migration file (byte-equal to what APPLY ran: it refuses any other sha), adds the row in version order and marks it applied | — | PASS |
| 3.14 | K1, **with TJ's yes** | **One pathspec commit** to octoberBranch, no push, no attribution: `git commit -m "Record K1 A-R0 steps 2-4 and the input-check follow-up applied" -- tasks/TASKS/repository-audit-remediation/migration-authority.json tasks/TASKS/super-goal/super-goal-final-summary.md web/lib/supabase/supportedBaselineMigration.test.ts supabase/migrations/20261212090000_rankings_k1_input_check_rules.sql` (the new file needs `git add supabase/migrations/20261212090000_rankings_k1_input_check_rules.sql` first) | `git show --stat HEAD`: exactly those four files | — |

**Notes:**
- **`flip_authority.py` is `73b8906e`.** The queue's line naming `7ab90bf4` is older: `73b8906e` adds the summary-sentence fix of Dec 7.
- **Rehearsed today on the current HEAD** (`authority-flip/REHEARSAL-20261208.txt`, HEAD `cf3b39c8a`, 206 rows, including the Lines row as pending): the test passed at baseline and after each flip; only rows 188, 200 and 201 changed; a second flip refused. Thursday's counts will differ if another lane adds or marks rows first. The script counts from the file.
- **The follow-up reaches the repository at 3.13–3.14 (Chef, Dec 8):** only after its apply is VERIFIED, committed alongside the steps 2–4 flips. It reaches master in a TJ-approved release after Friday's three (FORGE, alias, SFR), so their rehearsed trees stay unchanged. **Never in any Friday tree.** Until Thursday it stays a draft in prestage.
- **If the follow-up stops** (3.11 errors, or 3.12 is not VERIFIED), skip 3.13 and commit the steps 2–4 rows alone (three files).
- **3.11 needs step 4 VERIFIED first,** and its apply refuses unless the ledger holds exactly steps 2–4 among the K1 versions and the input check's md5 is step 4's `e27e75ad`.

## 4. Stop rules and rollback

- **A step that errors or times out:** run its verify read once. VERIFIED means it landed: carry on. DIFFERS or no answer: stop A-R0 and send K1 the result. Never re-send a write form.
- **A refused form changes nothing** (proven in `applyforms-pg15.txt`): read its error, and fix the cause or stop.
- **Rollback, if TJ decides** (each its own yes): `followup-v5/ROLLBACK-FOLLOWUP.sql` (`1ff2f8f7`) first, then `applyforms/ROLLBACK-STEP3.sql` (`5b845968`), `ROLLBACK-STEP4.sql` (`95582895`) and `ROLLBACK-STEP2.sql` (`6c6be1bc`). The ledger enforces that order. Use the rollback forms, never the raw files, so the ledger stays true.
- **An authority row flips only after VERIFIED.** If A-R0 stops partway, commit the rows already marked, naming the steps (TJ's yes).
- **If the follow-up is rolled back after 3.14,** its row goes back to a state TJ decides, by hand in a later commit. `flip_authority.py` only marks rows applied.

## 5. After Thursday

- **The site stays on the rankings release** until steps 2–4 are VERIFIED and Friday's 10:05–10:55Z run is clean (AT-MAC-QUEUE).
- **G-R2 reads inconclusive** until A-R3b and A-R3c finish. That is expected; do not use it as a check before Saturday.
- **Next:** A-R3a Fri (the Nov 30 NST backfill), A-R3b Fri–Sat, A-R3c and A-R4 Sat (`../ar3c/SPAN1-TIMELINE.md`).

## Decisions and labels

- **Decided (Chef, Dec 8):** Wednesday's form is Dec 8 (`396a727a`); the follow-up's repository path is 3.13–3.14.
- **Work now (Chef):** vet the step 5 change to `flip_authority.py` (`authority-flip/README.md`, rehearsal `REHEARSAL-20261208.txt`).
- **Ship when approved (TJ):** the Wed re-read; A-R2; each of 3.1, 3.4–3.5, 3.8 and 3.11; the commit at 3.14; any rollback.
- **Observe at a time:** the go/no-go before Thu 08:00Z.
- **Blocked by one named prerequisite:** A-R2, by a PLAN and capturable re-read; 3.11, by 3.9 VERIFIED.
