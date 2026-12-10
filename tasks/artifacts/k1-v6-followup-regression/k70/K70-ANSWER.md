# K-70: the Lines */25 job and v6's guard, the publish cap, and a 75 KB transport probe

K1, Thu 2026-12-10, 00:50–01:15Z (`date -u`). Everything here is offline: disposable PostgreSQL 15.19 and 17.11 over a Unix socket. No production reads, no connector, nothing sent.

## (1) Reproductions, then recommendation: (b), keep v6

`k70-test.sh` (`e2d91122`) with `k70-block.sh` (`a994e309`) reuses the sealed A-R4 split rehearsal. That is the ready/clean fixture with v6 and D* = Dec 10, where k59-cases' G-R2c check says GO. After that GO check it runs the block below. It passed on PG15 (`a550db1c`) and PG17 (`a9474b7a`). Each audit uses the */25 job's own audit shape (`/api/v1/db/update-line-combinations?count=10`).

| Case | Result |
|---|---|
| K70-1a: Lines `up_to_date` audit between PRE and REC | REC refused `k1_ar4rec_inputs_moved`; readback `RERUN_PRE`; nothing recorded |
| K70-1b: a fresh PRE/REC pair | RECORDED; snapshot served |
| K70-2: Lines `up_to_date` audit after REC | snapshot **miss**. The live readiness plus input check are **byte-equal** to the snapshot (md5 `26f7bcfe1e43`); input check clean, fingerprint unchanged (`50c5da212bde`) |
| K70-3: one **failed** unnamed Lines audit at floor + 1 h, which is before D* | input check `inconclusive ["provider_audit_names_no_input"]`; G-R2c **HOLD** (exit 2) |
| K70-3b: a later `up_to_date` audit | still inconclusive. It stays until the floor (oldest consumed `built_at`) moves past it |
| K70-4a: manual_pair `running → blocked`, `input_check_unavailable` | no hold; `hold_open` false (v6) |
| K70-4b: the same with `inconclusive_inputs` | one hold; `hold_open` true |

### What this shows

**1. Benign Lines audits never change a verdict.** The input-check fingerprint does not include them (K70-2 and K70-3b show the same fingerprint). So they cannot cause `inputs_drifted_after_verification`, and cannot cause a hold. They have only two effects:
- REC refuses. RERUN_PRE already handles that (K-59, up to 3 pairs).
- The snapshot misses. E2 then recomputes live, and the result is the same answer (K70-2).

**2. The hold needs a non-clean input check in `beforePublish`.** That check runs after the claim and the build (`dailyPublicationDispatch.ts` ~l.176). E2's pre-claim check (`rebaselineInputsDrift`) returns blocked with **no dispatch and no hold**.
- A failed Lines audit that lands before A-R5 therefore ends at that pre-claim check, with no hold.
- Only one that lands during E2's build window writes a hold.
- Either way D* is already lost. The failed audit counts from the floor, not from D*, and K70-3b shows it persists.
- So option (a)'s "no hold on inconclusive_inputs" rescues nothing, and it loosens TJ's hard stop.

**3. Production exposure.** From the Dec 8 A-R1 v5 read (`chef/k1-ar1-20261207/A-R1-V5-CHECK.txt`):
- Lines classes since Oct 19: 1 failed out of 3,636 audits.
- After the window floor (2026-11-23 10:12Z): 1,095 `up_to_date`, 13 `written_ids_listed`, **0 failed**.
- So today is clean. The residual risk is one new failure before A-R5. Neither (a) nor (b) removes that risk: it would need a rule-N change, which is TJ's call and outside K-70.

**4. Why a snapshot hit still matters: E2's time budget.** On a miss, E2 runs everything live:
- the input check twice (before the claim, and in `beforePublish`);
- readiness twice (before and after the build);
- the build itself;
- all inside `RUN_BUDGET_MS` = 230 s.

Readiness took 17.3 s in production. The input check's production time is unknown until Thursday's timing probe (`f52f1794`). A miss is correct but slow, so (b)'s quiet gap is worth having.

### Recommendation: (b), keep v6 (`e2a30bb4`) and use a Lines quiet gap

- **Gaps.** `*/25` fires at :00, :25 and :50, so the usable gaps are **:01–:24 and :26–:49**. The :51–:59 gap is too short.
  - Start PRE once that tick's Lines audit has landed (a `run_time` at or after the tick), by about :03 or :28.
  - PRE → REC → readback → A-R5 must end before :24 or :49. E2 itself takes at most 230 s.
- **A-R5's yes is in hand before PRE,** so nothing waits inside the gap.
- **No new "no failed Lines audit" form is needed before A-R5.** E2's own pre-claim check is exactly that check, and it writes no hold (`dailyPublicationDispatch.ts` l.120–121).
- **Other jobs, per `cron-schedule.md`** (the repo snapshot, not a production read):
  - Saturday daytime after 11:05Z has no other regex-matched job. BLSH 12:05 and 12:20 is `blsh-native-capture`, which does not match.
  - `update-stats-job` (`*/20`) matches no regex. Its direct `.from` calls touch no guard table (`games` is a select).
  - Keep the `/db` route runner (`route-runner-tick`, every minute) empty during the window.
  - Any stray write to the 7 counter tables only causes a miss, which K70-2 shows gives the same answer.

**Why not (a):**
- It changes nothing about correctness (points 1 to 3).
- It costs a new sha, re-runs of v6-test, forms-v6, ar4split, gr2c-slack, k70 and the flip/A-R7 rehearsals on both majors, Chef's vet, and TJ's new yes.
- If hardening is wanted later: exclude from the guard's `audits` hash only the Lines classes `up_to_date`, `no_eligible_games` and `processed_zero`. Keep `written_ids_listed`, because it names games and feeds the stale test. Keep the hold.

**Latest a revised v6 could apply:**
- 3.11's own rules: after 3.9/3.10, before any A-R4 step, never 09:55–11:05Z or 13:40–13:52Z.
- It must be **3.12 VERIFIED before the P6 freeze, Thu 17:35Z**, which is the activation's "K1 follow-up VERIFIED" gate. So the send is no later than about **17:15Z**, with the 3.13 flip and the 3.14 commit (after 17:00Z) behind it.
- Realistic path: a rebuild and both-major re-rehearsal of about 4 h, ready by about 05:30Z if started now. Then Chef's vet, and TJ's yes on the new sha once the Mac is reachable (from 08:30Z).

## (2) publish_ranking_pair's cap is real: b″ is built

**The cap.** Chef's Dec 9 read (`chef/reads-20261209/postgrest-version-RESULT.json`): `service_role` has no settings, and `authenticator` has `statement_timeout=8s`. E2 and the daily path call it as service_role through PostgREST (`createDailyPublicationClients`: service key, `/rest/v1/` only). The function has no SET of its own, so **8 s applies**.

**Local time.** Full output in `publish-timing.txt`, from the atomic-pair harness at production scale:
- with two dates in the table: 63–82 ms;
- with 60 earlier dates (3.25 M ranking rows, analyzed): 71–78 ms. The partial index `ranking_dispatch_existing_5v5_rows` holds.
- Projection: ×34 gives 2.1–2.8 s; **×116 gives 7.3–9.5 s**. ×116 is a ceiling, because it was calibrated on readiness's cold scans.

**The failure mode is severe.** A cancelled publish throws with `publishing = true`, so the dispatch ends `ambiguous`. That holds `ranking_dispatch_single_writer` (running or ambiguous) until an operator reconciles it, and no Rankings dispatch runs until then.

**b″, a separate form like b′ (`b2pp/`):**

| File | sha256 |
|---|---|
| Proposed migration `20261212140000_rankings_publish_pair_statement_timeout.sql` | `768bb790` |
| `APPLY-B2PP.sql` | `55320739` |
| `ROLLBACK-B2PP.sql` | `78881f9b` |
| `READBACK-B2PP.sql` | `e68f340b` |
| `build_b2pp.py` | `b2557b42` (regenerates byte for byte) |

- It changes only proconfig: `{search_path=""}` becomes `{search_path="",statement_timeout=60s}`. Body `cc750a34`, owner, SECURITY INVOKER and grants are unchanged.
- **Apply guard:** the definition md5 must equal `c11b603a`, which is MIG-VERIFY-STEP2's own pin; step 2 must be recorded; ledger row 20261212140000 must be absent.
- **Order:**
  1. MIG-VERIFY-STEP2 VERIFIED;
  2. b″ (its definition md5 becomes `1b066809`, so a later re-run of MIG-VERIFY-STEP2 would say DIFFERS);
  3. readback;
  4. then the first `publish_ranking_pair` call on any path.
- **Rollback:** run ROLLBACK-B2PP before ROLLBACK-STEP2 (which drops the function and would orphan the ledger row).
- **Trips nothing else:** every other ledger check filters to K1's versions, and no other form pins this function.

**`b2pp-test.sh` (`8d08953e`)** passed on PG15 (`ae8416ba`) and PG17 (`b8abe375`):
- **A0–A8:** guards, apply, readback, refusals, a drift refusal, and a rollback back to the exact before-state, then a re-apply.
- **B:** the sealed atomic-pair harness, with b″ applied right after the migrations, passes all 19 steps unchanged. That covers publish, barriers, rollback and republish.

**Not proven offline:** that PostgREST 12.0.2 hoists *this* function's setting. It is the same mechanism S-85 proved, through the real 12.0.2 binary, for b′.
- A b″-specific PostgREST run would need the S-86 binary (another lane's scratch) and its own TJ yes.
- Chef: did b′'s first production capture run past 8 s?

**Landing it** needs its own TJ yes, and the repo migration plus the authority register, the same as b′'s 20261212130000.

## (3) A 75 KB transport probe, and the fallback

**`probe75/TRANSPORT-PROBE-75K.sql`** (`d48004a0`, 75,103 B; `build_probe75.py` `01ecc3de` regenerates it byte for byte):
- It uses the proven frame `begin transaction isolation level repeatable read read only; … final select`, with no COMMIT.
- APPLY-V6's exact 71,436 bytes travel as one dollar-quoted literal (`$k70probe$`, asserted absent from APPLY-V6), followed by 2,864 B of padding.
- It returns `octet_length` and `md5` of each literal, and of `current_query()`.
- Expected values (`expected.json` `35f9747d`): apply 71,438 B, md5 `759262ac…` (LF + APPLY-V6 + LF); pad 2,864 B, md5 `fb00fb0a…`.

**`check_probe75.py`** (`0a7154c3`) gives one of three verdicts:
- `TRANSPORT_OK`, exit 0: both literals are exact, and the transaction is read only. The whole-text check is reported but does not decide, since a sender may re-frame the text.
- `TRANSPORT_ALTERED`, exit 2.
- `MALFORMED`, exit 1.

**`probe75-test.sh`** (`6375a6f0`) passed on PG15 (`c7402ac4`) and PG17 (`e9d7cf8c`):
- one-string send: OK, whole text exact;
- `psql -f`: OK, whole text reported as re-framed;
- one changed byte: ALTERED;
- collapsed blank lines: ALTERED;
- empty result: MALFORMED.

**It needs its own TJ yes.** Run it once before 3.11. An error, timeout or no response means STOP, with no retry.

**Fallback,** if the connector rejects it, alters it, or the probe fails: TJ sends APPLY-V6 at his terminal with `psql "service=<A-R2 service>" -X -v ON_ERROR_STOP=1 -f followup-v6/forms/APPLY-V6.sql`, then 3.12 as usual.
- `fallback/psql-fallback-test.sh` (`839c5ca4`) runs the sealed forms-v6 test unchanged, plus one appended case. It passed on PG15 (`c8e74dce`) and PG17 (`a09e4213`):
  - `psql -f` APPLY-V6 exits 0, and the state equals the after pins;
  - MIG-VERIFY-V6 then says VERIFIED;
  - a second psql run is refused (`k1_apply_v6_ledger_state`, exit 3) with the state unchanged.
- The Mac is on Thu 08:30–23:00Z.
