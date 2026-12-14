# Thursday run sheet, amendment 2: the transport probe and b″ (K-74, Thu Dec 10 ~02:30Z)

**What this adds:** two rows before 3.11 and after 3.13 of `RUN-SHEET-AMEND-V6-20261209.md`, and a new file and row in 3.14. Everything else in `THURSDAY-AR0-AR2-RUN-SHEET.md` and the v6 amendment stands.

**Approvals (`chef/thu-batch-20261209/TJ-APPROVAL.md`):**
- **#11, the probe:** "Yes, run it once first (Recommended)".
- **#12, b″:** "Yes, Thursday after step 2 (Recommended)". APPLY once, then READBACK once, after step 2 is VERIFIED, before 17:15Z, never 13:40–13:52Z. ROLLBACK needs its own yes.
- **#8, 3.14:** the commit after 17:00Z.

## Rows, in order (times UTC)

| # | When | Send / do | Judge | Pass |
|---|---|---|---|---|
| P.1 | Once, after the Mac is ON (08:30Z) and **before 3.11** (approval #11). Best before 3.1 (13:10Z), so a failure leaves the morning for the fallback. It is read only, and no window applies | `k70/probe75/TRANSPORT-PROBE-75K.sql` (`d48004a0`, 75,103 B), one `execute_sql` call, retries 0. Save the row verbatim | `python3 -I k70/probe75/check_probe75.py <row.json>` (`0a7154c3`) | TRANSPORT_OK (exit 0) |
| 3.1–3.10 | As written | Steps 2–4 | as written | as written |
| 3.11–3.13 | As in the v6 amendment | APPLY-V6, MIG-VERIFY-V6, flip step 5 | as written | as written |
| B.1 | After 3.12 has an answer (VERIFIED, or a stop under rule 3 that leaves steps 2–4 in place), **before 17:15Z, never 13:40–13:52Z** | `k70/b2pp/APPLY-B2PP.sql` (`55320739`), one `execute_sql` call, retries 0. Save the row verbatim | — | no error; the row shows config `{search_path="",statement_timeout=60s}` and ledger_rows 1 |
| B.2 | Right after B.1, whatever B.1 returned (an error, a timeout and no answer included) | `k70/b2pp/READBACK-B2PP.sql` (`e68f340b`), read only, once. Save the row verbatim | `python3 -I k70/b2pp/check_b2pp.py <row.json>` (sha in `k70/SHA256SUMS`) | APPLIED (exit 0) |
| B.3 | K1, after B.2 APPLIED | `python3 -I <prestage>/authority-flip/flip_authority.py --repo . --step 6 --add-from <prestage>/k70/b2pp/DRAFT-AUTHORITY-ROW-B2PP.json --source <prestage>/k70/b2pp/20261212140000_rankings_publish_pair_statement_timeout.sql --applied-at <B.1 time> --verify-at <B.2 time> --receipt <Chef's path>`. Then `cd web && npm test -- --run lib/supabase/supportedBaselineMigration.test.ts` | prints `added … order 211` and `pending -> applied`; test PASS | — |
| 3.14 | K1, TJ's yes, **after 17:00Z** | As in the v6 amendment, with **one more path** in the pathspec: `supabase/migrations/20261212140000_rankings_publish_pair_statement_timeout.sql`. Message: `Record K1 A-R0 steps 2-4, the v6 follow-up and b'' applied`. After B.3 the pins read 211/211/156/30/25 (rehearsed: `authority-flip/REHEARSAL-20261210-B2PP.txt`) | `git show --stat HEAD` lists exactly those files | — |

**Why B.1 goes after 3.12:**
- b″ needs only step 2. It doesn't touch any v6 object, ledger list or pin: APPLY-V6, MIG-VERIFY-V6, the A-R4 forms, G-R2c's G0, A-R6 and A-R7 all filter on their own versions.
- Running it after 3.12 keeps K1's DDL strictly one at a time, and still leaves about three hours before 17:15Z (3.4 opens at 13:52Z).
- b″ and v6 are proven to work together in both orders (`k70/fallback/psql-fallback-test.sh`).

## Item 1 (K-74): the daily path can't reach `publish_ranking_pair` between step 2 and b″

- **Window.** `runDailyRankingPublication` opens only 13:46–13:50Z (`dailyPublicationPolicy.ts`, `opening = date + T13:46:00Z`). Step 2 lands 13:10–13:40Z and b″ after 3.12, so Thursday's 13:46Z is the only daily window in that gap.
- **No caller in the repo, and the env was off.**
  - `web/vercel.json` has no cron for the route (`K16-APP-FIRST.md` §1.1, Gate A).
  - The env was recorded unset on Nov 21. Only TJ can read it now.
- **Even with the env on, readiness blocks before any publish.**
  - The 13:46Z target is Dec 9. The scheduled path asks readiness for Nov 19 → Dec 9, which spans 20 days.
  - No re-baseline row exists before Saturday's REC, and that row names D\*, not Dec 9.
  - So `k1_readiness_compute` returns `invalid_scope` (more than 14 days), and the dispatch is blocked before staging and before `publish_ranking_pair`.
  - The only trace would be a `scheduled` ledger row for Dec 9, as `K16-APP-FIRST.md` describes.
- **So nothing publishes before b″.** The first publish is Saturday's A-R5 (manual_pair, D\*), long after b″.

## Stop rules

1. **P.1 errors, times out or gives no answer: STOP.**
   - Do not send it again and do not send APPLY-V6 by the connector.
   - Come back to Chef. The fallback (K-70) is psql through the A-R2 service. First confirm the service still exists and logs in as `postgres`: `psql service=rankings_k1_export -c 'select current_user'`.
   - P.1 exit 2 (TRANSPORT_ALTERED) leads to the same fallback. Exit 1 (MALFORMED): STOP, and send K1 the row.
2. **B.1 errors, times out or gives no answer.** Don't re-send. Run B.2 once:
   - **APPLIED:** it landed; go on to B.3.
   - **NOT_APPLIED** (exit 3, step 2's exact state): it didn't land and nothing changed.
     - Don't retry on Thursday; tell K1.
     - Saturday then runs without b″, and the K-72 fallback applies: a publish over 8 s ends 57014, the dispatch is **ambiguous**, nothing publishes, and `ar6readback/A-R5-RECONCILE` settles it `failed`.
   - **DIFFERS, or no answer:** stop and send K1 the row. After a timeout, a NOT_APPLIED read isn't final until the statement is known to have ended.
3. **B.1 refuses** (`K70-b2pp refused: …`): nothing changed (`b2pp-pg15/17.txt`). Send K1 the error and never edit the form.
4. **MIG-VERIFY-STEP2 after B.1 says DIFFERS** on publish_ranking_pair's definition md5. That's by design: b″ changes the function's config. Don't re-run it after B.1, and don't treat that DIFFERS as a stop.
5. **If B.2 isn't APPLIED, skip B.3.** 3.14 then commits without the b″ file and row.
6. **Rollback order, each with its own yes:**
   - `k70/b2pp/ROLLBACK-B2PP.sql` (`78881f9b`) goes **before** `ROLLBACK-STEP2`. ROLLBACK-STEP2 drops the function but leaves ledger row `20261212140000` behind, and ROLLBACK-B2PP then refuses.
   - ROLLBACK-B2PP is independent of v6, ROLLBACK-V6 and A-R7, so it can go before or after them.
   - After a 3.14 that carries the row, put the row back to pending by hand in a later commit. `flip_authority.py --revert` covers steps 4 and 5 only.

## Evidence (K-74 item 3, and K-72)

**`k70/b2pp/b2pp-postgrest-test.sh`** sends E2's own call through the real PostgREST 12.0.2 binary (`daaba6a6`). It's offline: a disposable cluster, 127.0.0.1 only, and a throwaway JWT. The call is `POST /rpc/publish_ranking_pair` as `service_role`, with production's roles: authenticator 8 s, and service_role with no setting of its own. It runs the real step-2 function (VOLATILE, SECURITY INVOKER) on the sealed atomic-pair harness at production scale.

The body is held past 8 s by another session holding the pair advisory lock, the publish's first statement. So the time counts inside the function. PG17 results; the PG15 and PG17 receipts are `b2pp-postgrest-pg15/17.txt`:

1. **Before b″:** a body held 12 s is cancelled at 8,057 ms (57014). Nothing published.
2. **After APPLY-B2PP:** the same call completes in 12,035 ms (200). 5 markers are complete and Dec 6 is served.
3. **With b″:** a body held 70 s is cancelled at 60,023 ms (57014). Nothing published.
4. **After ROLLBACK-B2PP:** cancelled at 8,022 ms again.

**Re K-72:** in production, b′ has never run past 8 s (the capture was disarmed). This offline proof is the evidence that PostgREST 12.0.2 hoists a VOLATILE INVOKER function's `statement_timeout` on E2's exact call. TJ's production proof (#14) would confirm the deployed stack.
