# K-71: the audit's later items

K1, Thu 2026-12-10, from about 01:30Z. Offline only: PG15.19 and PG17.11 over a Unix socket. No production reads.

## Before Fri 12:00Z (A-R3a)

### 1. Resume: SEND v2 adds `overwrite=yes` and a guard (`ar3a-pgnet/A-R3a-PGNET-SEND.sql` `2671da81`, replacing `9ec4ca19`)

**The evidence can't settle it.**
- A-R1 v1–v5 return verdicts, not the Nov 30 audit's `continuation.nextIndex`.
- The structure makes the risk real. The 10:05Z pipeline calls the route with exactly `runMode=incremental&startDate=D&endDate=D` (`run-rolling-forge-pipeline.ts` l.910–925). So Dec 1's Nov 30 call has v1's scope; `maxRequests` is not part of the scope.
- The route resumes the newest chain for that exact scope unless `overwrite=yes` *and* that chain finished (`update-nst-gamelog.ts` l.2815–2846).

**What v1 would do:**
- **If Dec 1 stopped part way:** v1 skips the URLs Dec 1 acknowledged.
- **If Dec 1 finished but failed readiness** (unresolved sources, for example): v1 fetches **nothing**, which follows from l.2838–2846. What audit the route then writes is not traced.

**What v2 changes:**
- `&overwrite=yes` changes only the scope's `overwrite` field; the route otherwise only logs it. So v2 always starts a fresh chain at 0.
- New guard `k1_ar3a_overwrite_chain`: it refuses if an `overwrite=yes` Nov 30 chain already exists, which v2 would resume.
- Readiness, the readback and `check_ar3a` still pick v2's audit: the scope prefix is unchanged, and `overwrite` is not a filter.

**`ar3a-test.sh` (`9c694296`)** passes 36 checks on PG15 (`571364a1`) and PG17 (`a1d6f455`). New: the guard refuses an `overwrite=yes` chain, and a part-way `overwrite=false` Nov 30 chain doesn't block. Two expectation updates:
- Since Dec 10, `already_ran` fires before `nst_recent`. That comes from the date.
- The mock now uses the real route's `cursor`.

**TJ approved `9ec4ca19`, so v2 needs his new yes.** v1 is kept as `A-R3a-PGNET-SEND.v1-9ec4ca19.sql`.

### 2. The other 17 tables
- One date fetches 5 strengths (5v5, all situations, even strength, PK, PP) × counts, counts_oi, rates and rates_oi: 20 `nst_gamelog_*` tables.
- K1 reads 3 of them: `5v5_counts`, `5v5_counts_oi`, `5v5_rates`.
- For the other 17, Nov 30's rows are upserted again from the same NST pages:
  - the same source, re-read on Friday;
  - whether NST has changed past dates since is not known;
  - **no rollback**: there are no pre-images, so the only undo is another fetch.
- The 10:05Z pipeline does this each day for the previous day, through the same route and the same 20 tables. Whether Dec 1's run for Nov 30 completed is not known; A-R1 says Nov 30 still needs a backfill.
- None of the 17 is in v6's guard counters or the input check, so they cannot move A-R4 or A-R5.
- **It doesn't change the basis of TJ's yes. Say so when asking for v2's yes.**

### 3. The stop rule (in `ar3a-pgnet/README.md` `de6333eb`)
- Readiness takes the **newest** Nov 30 audit (by `rankingsSourceDate` or the scope prefix, Dec 1 to cutoff + 2 days) **before** it filters it. A later Nov 30 call therefore replaces a good receipt.
- **After RECEIPT_OK, no Nov 30 NST call of any kind until A-R6 has read back:**
  - not the SEND (`already_ran` refuses it anyway);
  - not `/db` or the route runner;
  - no explicit `startDate=endDate=2026-11-30` or `dates=2026-11-30` call.
- The 10:05Z pipeline fetches only the previous day.
- **If one happens anyway:** don't run 13.1. Re-run the A-R3a readback and send it to K1.

## Before Saturday

### 4. A reconciled lost-ack: `check_ar6.py` fixed, plus a guarded A-R5-RECONCILE form
- **`check_ar6.py`** (`e488da60`): rule 1 also accepts `complete` / `operator_reconciliation` when the reconciliation evidence has `k1Form = A-R5-RECONCILE`, the date D*, served D*, and issued true. Rules 2–5 still have to hold on the markers.
- **The A-R6 form** now also returns `evidence->'reconciliation'` (Dec 11 `90382aee`, Dec 12 `c1ee00ee`; still read only).
- **`ar6readback/A-R5-RECONCILE-2026-12-11.sql`** (hashes in `ar6readback/SHA256SUMS`) is one transaction for the connector or psql. Its guards:
  - the role is postgres;
  - the pair advisory lock is free, and the form holds it until commit;
  - exactly one open dispatch exists, and it is D*'s manual_pair claim;
  - the claim has been idle for at least 5 min (E2's cap is 240 s);
  - no other client session is running a pair RPC or a write on the pair tables (readers don't count).
- **It resolves from facts only:**
  - **complete:** 5 markers complete, D* issued, and served = D*;
  - **failed:** 0 markers complete, D* not issued, and served = the claim's prior cutoff;
  - anything else: `k1_reconcile_unclear`, so call K1.
- It calls the real `reconcile_ranking_publication_dispatch` and returns a receipt. It needs its own TJ yes, and is only for a lost acknowledgement.
- **`reconcile-test.sh`** runs on the sealed atomic-pair harness at production scale; 14 checks pass on PG15 and PG17 (receipts in `ar6readback/`):
  - Dec 5 published, then recorded ambiguous: A-R6 says FAIL;
  - the sealed form refuses while the claim is fresh, while another session holds the lock, while another writes a pair table, and while another names a pair RPC; a concurrent reader does not block;
  - with the wait pinned to 0 s, it settles `complete`, and A-R6 then says PASS;
  - check_ar6 refuses a hand or wrong reconciliation;
  - a second run is refused;
  - Dec 6, staged but never published, settles `failed`: no markers, served still Dec 5, and the single-writer lock is free.
- `ar6-test.sh` still passes on both majors (`2a484369`, `5163aa71`).

### 5. The A-R6 smoke waits ≥ 65 s after the publish commits
- Two in-memory 30 s caches stack: `SNAPSHOT_DATE_CACHE_TTL_MS` (`entityMetricRankingReader.ts:47`) and `PLAYER_MATRIX_RESPONSE_CACHE_TTL_MS` (`playerMatrix.ts:220`).
- The matrix API sets no CDN `Cache-Control`, so nothing else adds to it.
- Rule: the first smoke GET goes **at least 65 s after A-R5 returned complete** (or after a reconcile's commit). If it still shows Nov 19, wait 65 s once more before calling it a failure, within the five-GET budget.

### 6. G1's statement_timeout is superseded
- The 30 s that the auditor saw (`gr2kit/G-R2-2026-12-11.sql` l.13, G1 at l.15) belongs to the psql kit.
- Saturday's row 13.1 sends `gr2connector/G-R2-CONNECTOR-2026-12-11.sql`, which sets **115 s** for the whole read and echoes it. `SATURDAY-A-R4-RUN-SHEET` "replaces SPAN1 row 13".
- Even as a fallback, the kit's 30 s covers G1's measured 17.3 s (S2) and its ×116 projection of about 20 s.

### 7. `k1/prestage/SHA256SUMS` regenerated
- It now lists **every** file under `prestage/` (it listed only the top level and a few folders), with 0 bad.
- The per-folder sums stay as they are. Chef can vet by one hash, or by any folder's own hash.
- `k1/SHA256SUMS` (the whole lane, 911 lines) is stale too. I left it alone, because it seals older evidence. Tell me if you want it regenerated or retired.

## Decision for later (no build)

### 8. playerMatrix's fallback reads composites without a marker check
- **The code:** the default `ranking_source` is the durable surface. The fallback (`ranking_source=fallback`, cross-season windows, or a durable surface with no rows) takes `snapshotDate` from the rolling surface (`playerMatrix.ts` ~l.1100–1141). `fetchCompositeRatingsByPlayerId` (l.768–842) then reads `skater_composite_ratings` at that date with no `ranking_publications` check.
- **Exposure today:** composite rows at dates after Nov 19 come only from claim staging, a rollback, or legacy writes. The daily publication isn't scheduled, and step 2 isn't applied yet. So most likely nothing is exposed now: the fallback finds no rows at the rolling date and shows no composite. **Not verified.**
  - One read-only count would settle it: `select snapshot_date, count(*) from public.skater_composite_ratings where season_id = 20262027 and snapshot_date > '2026-11-19' group by 1`, plus whether each date has a complete composite marker. It needs its own yes.
- **When it would bite:**
  - during A-R5's staging (minutes);
  - after a failed or ambiguous A-R5, until A-R5-RECONCILE runs and a later publish happens. D*'s staged composites would show on fallback, PP1 and `mcm_score` sorts at the rolling date;
  - after an A-R7 rollback.
- **Recommendation: accept for Sunday, and ship the gate in the next web release.** The gate is about 5 lines in `fetchCompositeRatingsByPlayerId`: read composites only at a date that has a complete `skater_composite_ratings` marker, otherwise at the newest marked date ≤ the rolling date, using the existing `rankingPublications` helper.

## Corrections to earlier messages (K-70, K-72, K-73)

- **K-70 fallback.**
  - My psql proof ran as a local superuser. It shows psql's statement splitting, not the production role.
  - The A-R2 service (`K34-AT-MAC-AR2-SETUP.md`: `[rankings_k1_export]`, session pooler, port 5432, user `postgres.<ref>`) logs in as `postgres`, the same role the connector runs as. APPLY-V6's role and state guards therefore see what they see through the connector, and the session pooler carries transactions and DDL.
  - **Not verified:** the service may have been removed in K34's cleanup step. Before relying on it, TJ runs `psql service=rankings_k1_export -c 'select current_user'`, which is read only; it should print `postgres`.
- **K-72 proof:** corrected in `K72-K73-ANSWER.md`. The readiness call would have returned `invalid_scope` in milliseconds. The input-check RPC is now primary, gated on Thursday's probe.
- **K-73 gap end:** corrected to **:19 or :39**, so PRE goes at :03–:11 or :28–:31 (`SATURDAY-A-R4-RUN-SHEET`).
- **A-R5-RECONCILE's `writer_active` guard** now counts only client sessions running a pair RPC or a write on the pair tables. A reader on those tables doesn't block; the test proves it.
  - The form attests `writerQuiescent` and `databaseQuiescent` on TJ's behalf, from its checks: the claim idle 5 min or more, no writer, the pair lock held. The migration says elapsed time alone is not evidence, so **TJ's yes for the form covers that attestation.**
- **SEND v2 and production readiness:** no readiness function production runs filters on `overwrite`. That covers step 4's `20261122145409` (l.151–152) and v6 (l.366–367); they exclude only `datasetGroup` and `allowHistoricalDatedRequests:true`. So v2's audit can qualify.
- **Changed hashes:** the A-R6 forms (Dec 11 `90382aee`, Dec 12 `c1ee00ee`). No run sheet names the old A-R6 hashes.
