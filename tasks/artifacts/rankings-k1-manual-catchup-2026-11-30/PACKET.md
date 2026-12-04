# Guarded manual paired catch-up

## December 1 cutoff decision

**Recommend a forward publication under the existing readiness rule.** November 30 is the first candidate and adds just six scheduled games. The publisher owner confirmed that November 29 came from the newest final slate in the diagnostic. No consumer contract, promised edition or other fixed-date need was identified. The November 19 pair remains the last verified serving pair, with 784 skaters and five complete markers. K1 stays off. [Original cutoff selection and serving readback](../rankings-k1-readonly-packet-2026-11-30/RESULTS.md)

| Path | Effect of the November 21 gap | Evidence retained and smallest missing proof |
|---|---|---|
| Forward from November 19 | Every official appearance after the served cutoff enters readiness, in addition to the latest appearance of each cohort skater. All 426 missing November 21 pairs still block, even if every one of the 18 pinned skaters plays again. The failed November 22 upstream stage makes the whole-date repair receipt relevant. | Finals, boxscore/WGO agreement and source checks are retained through November 29. For November 30 the retained calendar showed six scheduled games. First establish that all six have a settled disposition, valid heads for the finals, exact official/WGO identities, and qualifying NST, WGO and rolling evidence. Verify the latest qualifying receipts and paired rows across the full gap, then derive the actual cutoff cohort. The 796 skaters were pinned for November 29. |
| Preserve November 29 | The same 426 pairs, rollback and later-value checks are required. Its scoped repair had to finish **before December 1 at 00:00 UTC**. A new write with its real completion time cannot satisfy that predicate. | The pin already establishes 796 skaters, four missing counts of 18, and 18 unique November 21 keys missing both rows. No qualifying historical whole-date repair is evidenced. A special admission rule would first need a concrete November 29 product obligation, then separate review of a single historical admission using the actual completion time. The owner found no such obligation. No exception is proposed. |

**November 21 producer evidence.** The WGO receipt records 504 rows. The original FORGE investigation also retained the actual successful NST audit projection at **November 22 10:06:05.569194 UTC**, covering November 21 alone in incremental mode. Its 20 planned requests all persisted, with zero unresolved outcomes, no source outage, no early stop and an unblocked cursor at 20 of 20. The recovered object is the complete NST array entry from the query executed at 14:08 UTC, before its output was truncated in the following pipeline section. Its source is FORGE session `9996b7b8-0993-4e49-a556-916ce61715cc`, tool result message `90c30dd2-8e25-4121-ac41-d7f869115366`. SHA-256 of the extracted JSON is `9e0a8af8d9053357cff67885f477c33800c5aa26f4e05c4eb13e6710ff4cf68b`. [Recovered NST projection](retained-nov21-nst.json) · [Acceptance receipt](../daily-offday-release-2026-11-21/acceptance/prod-route/result-20261122.json)

**Smallest remaining provider check.** Establish which matching November 21 NST audit is newest in the chosen readiness snapshot and whether it carries either top-level persistence flag set to `not_confirmed`. The old SELECT returned the entire `nstProgress` object, status and timestamp, but did not select `details.auditPersistence` or `details.writePersistence`. The archived success writer at `53f1929a1` omits both on this path. Private PG15.19 and PG17.11 checks using the shipped NST selector on the recovered fields returned the original timestamp with the two fields omitted. Either explicit `not_confirmed` flag blocked. A later matching failure blocked, while a later failure for another date preserved the original timestamp. These controls pin the outstanding evidence to the actual latest row and its two flags. If it is a different row, qualify its full contents. The separately retained WGO result likewise needs to remain the qualifying latest match. [Readiness selector](../../../supabase/migrations/20261122145409_rankings_readiness_standalone_wgo.sql)

**Whole-date repair feasibility.** Reuse a qualifying repair receipt if one is found. A qualifying 504-skater run must start after both providers finish. Its own elapsed time must be **at most 240 seconds**, and its audit must land before the cutoff deadline. A retained March 12 benchmark processed 504 players in 104.182 seconds on the daily profile, writing 2,016 rows across all, EV, PP and PK. An earlier direct run took 128.986 seconds on that same slate. Both measured an older worker directly, outside the November true-5v5 route and its audited terminal response. They establish comparable population size only. A timed rehearsal of the intended writer on the actual data is still needed. The writer must resolve to the targeted repair profile and meet its terminal conditions. [Writer conditions](../../../web/pages/api/v1/db/update-rolling-player-averages.ts) · [504-player timing](../archive/rpgm-pass-history/rolling-player-pass-2-runtime-budget-check-2026-03-14.md) · [Earlier run and strength scope](../archive/rpgm-pass-history/rolling-player-pass-2-daily-runtime-benchmark-2026-03-14.md)

For November 30 the exclusive receipt deadline is **December 1 at 7 p.m. Eastern**. December 1, 2 and 3 cutoffs have deadlines one, two and three days later respectively. These deadlines govern the recorded repair completion. If the first target cannot qualify, consider the next fully evidenced date inside that range. December 3 is the 14-day limit from November 19. Stop if none qualifies. The prior 10-day production readiness call timed out at 30 seconds. The manual publisher must obtain matching readiness digests before and after preparation within its execution budget. An offline timing check at the candidate’s actual cardinality is still needed before planning a hosted attempt. [Recorded timeout and scope limit](../rankings-k1-readonly-packet-2026-11-30/RESULTS.md) · [Manual publisher](../../../web/lib/rankings/dailyPublicationDispatch.ts)

**Readiness timing on a synthetic forward slate.** On private PostgreSQL 15.19, two consecutive calls to the unchanged readiness function as `service_role` returned `ready` in **60.773 ms** and **53.915 ms**. Each returned the same 389,748-byte JSON text, MD5 `edaa89ea9c5569d78c3da5339031e51b`. The fixture used 784 baseline players, 15,680 synthetic pre-baseline WGO rows, the retained game counts through November 29, and six assumed finals for November 30. Across 77 games it had 2,772 synthetic appearances and 796 cutoff skaters. It included the standalone WGO digest path on the eight played dates following November 21. The calls used the fixture’s indexed schema, compact rows and an idle local server. They cover database execution only. The hosted 30-second timeout still governs planning, and actual forward counts, hosted access plans and the complete dispatch budget remain unverified.

**Repair and publication evidence.** The spent read verified the 504-player WGO digest and presence of all three November 21 NST source families. It found 78 complete pairs, 426 absent, and zero of the 1,615 later appearances through November 29 predating the initial inserts. Exact inputs, the 156 before-images and the absence manifest are still needed for repair rehearsal and rollback. An input revision record or a stored-value replay must resolve later re-scrapes. A forward target also needs evidence for the affected appearances **after** November 29 through that cutoff. The shelved export ends on November 29. Reuse verifiable producer records for the extension and scope any residual to those dates and keys. Keep the two off-day producer outcomes and the separate November 21 pre-digest acceptance open. After qualification, a separately approved atomic publication still needs consumer readback of all four windows and the composite at the same cutoff and cohort. [Spent source check and repair gate](REPAIR-GATE.md) · [Off-day evidence](OFFDAY-RULE-PROPOSAL.md) · [Atomic publisher review](ATOMIC-PAIR.md)

**Offline comparison.** Private PostgreSQL 15.19 and 17.11 fixtures used the shipped readiness function with November 19 served, November 30 as cutoff, and one skater appearing on both November 21 and 30. Both versions gave the same results. The clean control was ready. Removing the November 21 pair blocked on `rolling_5v5_source_missing` despite both November 30 rows. Restoring it with the original stage failed blocked on `rolling_receipt_missing`. With valid providers and a synthetic whole-date receipt using the database clock on December 1 (16:13:46Z and 16:13:59Z), the forward cutoff was ready. Invalidating the November 21 NST audit then blocked on both rolling and upstream receipts. This exercises admission logic with synthetic records. Actual 504-player writer duration, full-range readiness and production consumer readback remain unverified. The existing five-marker failure, publish and rollback receipts were reused. [Exclusive-deadline control and five-marker rehearsals](ATOMIC-PAIR.md)

## Original November 30 plan

The original November 30 plan and its successive execution receipts follow. Approval A rev 2 and the pin have been consumed. The amended diagnostic and the manual catch-up SQL each need a new, exact approval if used.

K1 and its scheduler stay **off**. The Nov 19 → Nov 29 readiness timeout counts as **unknown, not a refusal**. Nothing here calls readiness, retries it, or runs Q12–Q15.

There are two approvals, in order:
- **A. One read-only diagnostic, revision 2** (3 SELECTs, ≤ 60 s, sha256 `89051441…`). It picks the cutoff D_m or rules every candidate out. Needs a new approval.
- **B. The catch-up itself** at D_m: dry runs first, then the writes. Asked only after A, with D_m filled in.

Files:
- [diagnostic.sql](diagnostic.sql) (A).
- [catchup.sql](catchup.sql): B's pins, gate, readback and rollback.

**Offline self-check, Nov 30:**
- Both files ran on PG 15 and PG 17 clusters built from the repo migrations and seeded with the readiness fixture. C1, C2, P1, P2 and G1 returned rows.
- The rollback, R0, was run on seeded markers: the served cutoff moved from the newer pair back to the older one (Nov 17 → Nov 14), with UPDATE 1.

## 1. What retained evidence says about each candidate cutoff

L is Nov 19, served and verified Dec 1 at 00:57Z (Q4/Q5: 5 complete markers, 784 skaters). Every candidate is a date after L whose games were all final on Dec 1 (Q7).

| Date | Games | WGO rows | 5v5 rolling | Daily pipeline (11 stages) | Producer digest |
|---|---:|---|---|---|---|
| Nov 21 | 14 | 504; official boxscores matched all 504 keys (Codex, Nov 22) | **73 rows** (08:15–08:18Z Nov 22, partial weekly job 278); the Nov 22 upstream stage **failed** | failed (job 429) | none (contract shipped Nov 22 15:41Z) |
| Nov 22 | 5 | 180 | not checked | succeeded (run 0203c9b0, Nov 23) | Nov 22 recorded md5 `9e2957fa…` = current (Nov 23 read) |
| Nov 23 | 7 | — | — | job 433 result **not recorded** | — |
| Nov 24 | 1 | — | — | **PASS** 11/11, all stages (job 434) | — |
| Nov 25 | 14 | — | — | none retained | — |
| Nov 26 | 0 | — | — | off-day PASS (job 430) | — |
| Nov 27 | 15 | — | — | none retained | — |
| Nov 28 | 13 | — | — | none retained | — |
| Nov 29 | 2 | — | — | none retained | — |

**Verdict: no cutoff qualifies on retained evidence.**
- A Rankings snapshot at D uses every skater's latest appearance on or before D. So the cohort at any D in Nov 21–29 includes skaters whose latest game was Nov 21 (or Nov 23, Nov 25, …).
- Nov 21's rolling rows were last seen at 73 of 504, and nothing retained shows them repaired.
- Rolling completeness for Nov 23 and Nov 25–29 is unrecorded.
- Choosing a date now would be an assumption.

**The smallest missing check is C1:** rolling and support coverage of each candidate D's whole cohort. C2 and C3 ride in the same diagnostic so that source eligibility and producer digests are pinned in the same read.

## 2. Approval A: the diagnostic, revision 2 (fail-closed)

**Identity.** [diagnostic.sql](diagnostic.sql), 228 lines:
- sha256 `890514413cf871e2a23c94a2aec01e0a540d54248480db6155c917b8fd7465a6`;
- git blob `da597396c73efbf3f58de9cb1a0e1f46bdf6997c`.

**The earlier "Approve diagnostic A" (Nov 30) covered revision 1 only and does not cover this file.** Revision 1 never ran, so there is no receipt to keep.

**Scope:**
- Pinned in the SQL: L = **2026-11-19**, candidate cutoffs **2026-11-20 … 2026-11-29**, producer-audit window ending **2026-12-01 00:00Z**, digest contract go-live **2026-11-22 15:40:56Z**. No parameters.
- One psql session via the session pooler `aws-0-us-east-1.pooler.supabase.com:5432`. `default_transaction_read_only=on`, 20 s statement timeout and 2 s lock timeout are set in-file and shown.
- **Caps unchanged from revision 1:** 3 SELECTs, 20 s each, 60 s total.
- No writes, no app requests, no LIMIT anywhere.

**Stops:**
- any error or timeout;
- the guards not shown;
- any statement returning other than **exactly 10 rows**, one per date.

No retry, no widening.

| # | One row per date in 2026-11-20 … 29 | Fails closed on |
|---|---|---|
| C1 | Cohort of each candidate D: the latest WGO appearance per skater on or before D. Reports `join_duplicates`, `no_rolling`, `no_support`, `game_mismatch`, `version_mismatch`, `far_stamp` (> 10 min), `near_stamp`, `stamp_after_k1_writer`. | any count except `near_stamp`; an empty cohort |
| C2 | **Expected slate:** the newest `update-games` calendar receipt in [Nov 29, Dec 1). It must be a complete success, and its game ids for the date must equal the games table's.<br>**Every game's state:** final, unplayed (PPD/SUSP/CNCL), not final, or unknown. No game is filtered out.<br>**Each final game's boxscore head:** must exist, and `head_valid` checks payload id = game, season 20262027, `gameDate`, `gameType` 2, FINAL/OFF, schedule OK, home and away team ids, the raw row's season and date, the source URL, and that it was fetched after the start. The four roster arrays must be present, and each team must have at least one skater with TOI.<br>**Then, as separate columns:** incomplete roster rows; duplicate appearance keys (official player twice in a game or in two games that day; WGO player twice that day); WGO identity or `games_played` problems; and last, `official_not_in_wgo` and `wgo_not_in_official`. | `date_ok` false: calendar missing or not complete; slate ≠ calendar; any not-final or unknown game; any head missing or invalid; arrays missing; a team without skaters; incomplete rows; any duplicate key; WGO identity or games-played problems; either set difference |
| C3 | The **newest** producer audit touching the date (readiness's own matching rule, so failed or partial runs count). Also reported: audits inside the window, audits **after** the window, receipt status and persistence, receipt kind, recorded vs current digest (rows and md5), and current appearances. `receipt_verdict` is one of `no_games`, `digest_match`, `pre_digest_exception`, `rewritten_after_window`, `no_receipt`, `newest_receipt_not_green`, `digest_mismatch_or_missing`, `unqualified_receipt`. | any verdict except `no_games` or `digest_match`, and `pre_digest_exception` for **Nov 21 only** |

**Nov 21 pre-digest exception.** Nov 21 qualifies only if every one of these holds:
- C3 gives `pre_digest_exception`:
  - the newest audit touching Nov 21 is a green in-pipeline receipt with start date Nov 21 (readiness's in-pipeline rule);
  - it ran before the digest contract;
  - no producer audit touched Nov 21 after it, inside or after the window;
  - for the child route, its `rows_affected` equals the current Nov 21 appearance count.
- C2 shows Nov 21 `date_ok`: the 14 final games have valid heads, and WGO appearances equal the official boxscore set exactly.
- **You accept the stated residual.** `wgo_skater_stats` has no row timestamps, and no digest was recorded for Nov 21. A value change made outside the producer after that receipt (same keys, same row count) cannot be detected.

If any of these fails, Nov 21 is **unqualified**. Because every candidate D includes Nov 21, no D qualifies in that case. The next step would then be a separate write lane: re-run the WGO producer for Nov 21 so it records a digest, then re-check. That is not proposed here.

**Defensible D:**
- C1(D) passes;
- every date in (Nov 19, D] has C2 `date_ok`;
- every date in (Nov 19, D] has an accepted C3 verdict.

D_m is the earliest defensible D. If a later D also qualifies, approval B will offer it.

**Offline self-check, Nov 30.** PG 15 and PG 17, on the readiness fixture with the pinned dates shifted to the fixture's Nov 14–17 and the exception date to Nov 15. Six scenarios, each in a rolled-back transaction:

| Scenario | Result |
|---|---|
| S1 clean, plus a standalone digest receipt | all dates `date_ok`; Nov 17 `digest_match`; the exception date `pre_digest_exception`; a postponed-only date shows `unplayed` 1 |
| S2 head deleted | `heads_missing` 1, `date_ok` false |
| S3 corrupted TOI | `roster_rows_incomplete` 1, `date_ok` false |
| S4 producer audit after the window | `rewritten_after_window` |
| S5 WGO value changed after its digest | `digest_mismatch_or_missing` |
| S6 game set to FUT | `not_final` 1, `date_ok` false |

**Known strictness.** A date whose games are all postponed gets `no_receipt` and fails. Production has none in range: Q7 showed every game on Nov 21–29 final.

## 3. Approval B is blocked by the five-marker requirement

Step 7 commits the four Rankings markers before step 10 starts the composite. Failure between those steps leaves a partial set of completed markers at the candidate date, even while consumers serve November 19. The daily pair writer calls the same two writers in order. The offline rehearsal observed the partial set and verified that R0 changes only the composite marker. This sequence is retained as rehearsal evidence. A live approval request requires a path that advances all five markers together and verifies rollback from a separate reader session. [Offline results](OFFLINE-RESULTS.md) · [Daily pair writer](../../../web/lib/rankings/dailyRankingPair.ts)

**Where:**
- Production reads: the 2 Vercel metadata calls (V1/V2) and the SQL in [catchup.sql](catchup.sql), every session read-only except R0.
- Writes: only through the two manual routes on an isolated local server:
  - `next dev -H 127.0.0.1 -p 3110` from a clean `git archive` of the serving SHA (V2; `1bdf1bc02` on Dec 1);
  - `node_modules` and `.env.local` symlinked. `.env.local` has no `RANKINGS_DAILY_PUBLICATION`, so the ledger claims are not `protected`;
  - loopback admin trust;
  - TJ's `:3000` and its `.next` are untouched, and the server is stopped by exact PID.

**The 12 steps, in order. Every step must pass before the next.**

| # | Call | Pass | Otherwise |
|---|---|---|---|
| 1 | V1 `get_alias fhfhockey.com`, V2 `get_deployment` | READY, production, git SHA contains `c2c46ceae` | stop |
| 2 | P1 | `open_writers` 0, `noncomplete` 0, `served_cutoff` = L, 0 markers/rows/composites at D_m | stop |
| 3 | P2 (save source counts, times, digests and eligible player ID fingerprint), P3 | The source cohort matches the qualified cutoff. No recent conflicting writer | stop |
| 4 | `GET http://127.0.0.1:3110/api/v1/db/update-entity-metric-rankings?season=20262027&as_of_date=D_m&dryRun=true` | 200; `publication.marked`; `notMarkedReasons` []; 4 windows at D_m; `expectedRows` = 17·N and `writtenEntities` = N in each; 0 blockers; 0 unavailable metrics; `rowsUpserted` 0 | stop (2 audit rows only) |
| 5 | `GET …/update-skater-composite-ratings?season=20262027&as_of_date=D_m&dryRun=true` | 200; `publication.ready`; `snapshotDate` D_m; `generatedRows` = N = `sourceCoverage.expectedPlayerCount`; coverage verified; 0 blockers | stop |
| 6 | P1 + P2 again | identical to step 2/3; the P2 pin unchanged | stop: inputs moved |
| 7 | `GET …/update-entity-metric-rankings?season=20262027&as_of_date=D_m&dryRun=false` | 200; `publication.complete`; `dbWrittenRows` = `rowsUpserted` = 68·N; ledger `manual_rankings` complete | stop. L still serves (no composite at D_m). An `ambiguous` ledger row blocks every writer until reconciled. |
| 8 | **G1** (3 statements) | Exactly season/0, last_5/5, last_10/10, last_20/20 at D_m. Four complete N/N markers of 17·N rows. Each window has the reviewed 17 metrics, `metrics_match_marker` true, `distinct_cohorts` 1, N players and the P2 ID fingerprint. Zero dropped players or existing candidate composites | Stop before composites. L serves |
| 9 | P2 again | unchanged since step 3 | stop before composites |
| 10 | `GET …/update-skater-composite-ratings?season=20262027&as_of_date=D_m&dryRun=false` | 200; `completion.status` complete; `dbWrittenRows` = `writtenEntities` = N; ledger `manual_composites` complete | see Rollback |
| 11 | R1 + [readback-first-run.sql](../rankings-daily-publisher-release-2026-11-21/readback-first-run.sql) §2–5 at D_m | 5 complete markers at N; every window `completed_at` ≤ composite `started_at`; composite md5 = the window md5; `latest_ranking_publication_cutoff` = D_m; both ledger rows complete | Rollback R0 (separate approval) |
| 12 | After cache expiry, five sequential GETs on `https://fhfhockey.com`, stop on non-200 or > 30 s. Four `/api/v1/contextual-rankings/matrix?entity=skaters&season=20262027&window={season,last5,last10,last20}&position=all&deployment=all&strength=5v5&min_gp=1&min_toi=300&sort_metric=points_per_60&sort_direction=desc&page=1&page_size=10&ranking_source=entity_metric_rankings`, then `/api/v1/contextual-rankings/comparison` with the same season-window filters and the first six IDs from the season page | Matrix rows present and `meta.snapshotDate` = D_m in every window. Season composites on returned rows have D_m. Comparison uses `source.snapshotDate` = D_m and returns all selected subjects with matching season composites | Stop and preserve the responses. R0 requires separate approval |

**How the composite marker advances only after all four windows pass.** There are four independent locks:
1. **Step 8.** The SQL gate must pass before step 10 is requested.
2. **The shipped writer guard.** Inside step 10, before any write, `publishSkaterCompositeRatingRows` re-reads all four Rankings markers. Each must be complete with floors 1/300 and count N, and each window's persisted `points_per_60` IDs must equal the composite cohort. Otherwise it throws with no write. This is covered by 59 tests on master plus the optional 41f624bac line.
3. **The marker sequence.** The writer marks the composite `writing`, writes all N rows in one statement, and marks it `complete` only when the database reports N rows. A short count leaves it at `writing`, and the reader ignores it.
4. **The reader and the cutoff function** serve D_m only when the composite marker is complete and every window completed before the composite started.

**Budget:**
- Production SQL: ≤ 18 statements.
- Vercel: 2 metadata calls.
- Local app requests: 4.
- Public GETs: 5.
- Writes: 68·N Rankings rows (N ≈ 800 → about 54k) and N composite rows. Nov 21 timings were 114 s and 26 s.
- `cron_job_audit`: 4 rows.

**Rollback.**
- **Between steps 7 and 10:** the four candidate Rankings markers can already be complete. The previous pair still serves. R0 cannot restore those four markers.
- **After step 10:** R0, one UPDATE of the D_m season composite marker to `writing`.
  - The reader and `latest_ranking_publication_cutoff` fall back to L in all four windows; R0 was tested offline.
  - The rows stay. A later scheduled claim for D_m is `protected`.
  - R0 needs its own yes.
- **Ledger `ambiguous`:** `reconcile_ranking_publication_dispatch` only after proving quiescence (separate approval).
- No deploy or rollback of the app is involved.

**Residual, stated, not waived.** The manual path does not re-prove what only readiness proves:
- NST terminal audits;
- boxscore heads per game ahead of the rolling stage;
- the single-revision stamp.

C1–C3 plus the dry runs certify cohort coverage, the official-appearance match and the producer digests instead.

## 4. Readiness timeout: offline reading (no production diagnostic proposed)

The manual path never calls readiness, so its cost does not change the catch-up decision. It matters only for later K1 activation, when the gap after a catch-up would be one or two days rather than ten.

Two expensive parts of `read_rankings_publication_readiness` grow with the gap (unmeasured hypotheses):
- **`contradictions`.** It filters `nhl_api_game_payloads_raw` by `(season_id, game_date, endpoint)` and evaluates `payload->>'gameType'` and `payload->>'gameState'` on **every stored boxscore snapshot** in the gap before joining to the heads. Live polling stores a new raw row per payload change, so this can detoast many large payloads.
- **`source_receipts`.** It runs three correlated `cron_job_audit` scans per played date over `[date+1, cutoff+2)`, by run time, with jsonb predicates.

The Nov 19 → Nov 29 call covered 8 played dates and about 90 games. The fixture covers 3.

A later cost diagnostic would be two read-only statements: a snapshot count for that range, and an `EXPLAIN` (no `ANALYZE`) of the `contradictions` query. It belongs with K1 activation, not here.

## 5. Follow-ups after Diagnostic A rev 2 (Dec 1): prepared, not run

**Results:** [RESULTS-A.md](RESULTS-A.md). No defensible cutoff: C1 shows missing 5v5 rolling and support rows at every D from Nov 21 on.

**Pin, awaiting approval.** [pin-missing-rows.sql](pin-missing-rows.sql) is one read-only SELECT, 20 s, no LIMIT.
- It lists each missing (player, game, date) in the Nov 29 cohort, with the rolling and support state and the missing side, then one totals row that recomputes C1 exactly.
- **Stop** unless the totals verdict is `pinned` (cohort 796; every C1 count 18; 0 duplicate keys) and the number of detail rows returned equals `detail_rows`.
- **Self-check, PG 15 and 17, fixture:**
  - one key missing gives `pinned` / `both`;
  - an extra missing key gives `drift`;
  - a row under another season shows `other_season`;
  - support-only missing gives `drift`;
  - no defects gives `drift`;
  - the totals equal Diagnostic A's C1 on the same data.

**Off-day rule:** [OFFDAY-RULE-PROPOSAL.md](OFFDAY-RULE-PROPOSAL.md). Proposal only; adopting it needs diagnostic rev 3 under a new approval.

**Nov 21 pre-digest exception:** unchanged. It still needs your acceptance of the no-row-timestamp residual.

**Pin approval (Dec 1, TJ).** Run `pin-missing-rows.sql` once, unchanged (sha256 `e74cce58…ccee56`): one read-only SELECT through the session pooler, 20 s statement timeout, 2 s lock timeout, no retry. Use the list **only if all of these hold:**
- the verdict is `pinned`;
- the cohort is 796;
- all four C1 counts are 18;
- there are exactly 18 unique detail keys;
- **every** detail row is `missing` on both sides (rolling and support), not `other_season` or a mismatch.

Otherwise, stop and report drift. Report the exact keys and the counts by game date. Do not assume Nov 21, and scope no repair if the dates differ.

**Off-day rule:** rev 3 draft `7632425995…80ae2`, tested offline (20/20). It is not approved; see OFFDAY-RULE-PROPOSAL.md.

**Pin result (Dec 1 07:12Z): accepted.** Ran once, hash verified, exit 0, 12 s, read-only. Verdict `pinned`; cohort 796; four C1 counts 18; 18 unique keys; all 18 `missing` on both sides. **All 18 are 2026-11-21** (11 of that date's 14 games). Keys and receipt: [RESULTS-PIN.md](RESULTS-PIN.md). No repair has been scoped.
