# K-77: can the Nov 30 NST backfill finish in one Vercel invocation?

**Answer: it cannot be proven as a guarantee. It is what every retained run did, with about 3× time to spare.**
So by Chef's rule the Friday path is TJ's `/db` runner (`TJ-DB-SHEET-A-R3a-FRIDAY.md`). The runner follows the route's
207 by itself, so it cannot run out of time. The pg_net SENDs (`2671da81` with overwrite, `7eb9504f` without) stay built and tested as the off-Mac path.
Offline: code at 384858513 (the route, the runner registry and its parser are byte-identical at HEAD) and existing receipts only.

## 1. Time limits

| Limit | Value | Source |
|---|---|---|
| Vercel function | 240 s | `web/vercel.json` `functions["pages/api/**/*.ts"].maxDuration`; no override for this route, no `config` export in it |
| Route run budget | 220 s (`maxRuntimeMs` default and cap) | `update-nst-gamelog.ts` l.3249 |
| NST work deadline | start + 215 s (5 s kept for the audit) | l.3260–3262 |
| pg_net | 300 s | `build_ar3a.py` l.156 |

pg_net outlives the function. It gets the route's own 200 or 207, or Vercel's 504 at 240 s.

## 2. Pacing by code

- One date is 20 URLs. `resolveNstGamelogRequestPlan` allows a burst at 39 requests or fewer, so the interval is 0 ms and the first pass may take all 20 (l.2889–2897; `nstBurstPlans.ts` l.169–182; `NST_MAX_BURST_REQUESTS = 39`).
- The loop adds no spacing ("rely on global NST limiter", l.1909). Each page is one fetch with a 30 s timeout (l.1387), a parse and one upsert.
- `maxRequests=30` caps all attempts, retries included.
- **Worst case by code:** 30 attempts × 30 s is 900 s, far over 215 s. The code does not bound NST's response time, so code alone proves nothing about one invocation.
- At the deadline the route stops cleanly (`NstExecutionLimitError` → stoppedEarly), writes its audit with the continuation, and answers 207.

## 3. Real runs

Receipts: `chef/k1-ar1-20261207/A-R1-V5-RESULT.json` (g2.receipts, g2.slateByDate, g3.v5.nstUnnamed) and Codex's
retained Nov 21 audit (`tasks/artifacts/rankings-k1-manual-catchup-2026-11-30/retained-nov21-nst.json`).

- **15 daily single-date runs, source dates Nov 21 to Dec 7** (the pipeline's 10:05Z cron calls this same route in-process, same single-date scope). Each has exactly one NST receipt, written between 10:05:38Z and 10:06:11Z. That is 38–71 s after the cron minute, and it includes the pipeline's steps before NST. Slates ran from 1 to 15 games.
- **Nov 21 in full** (14 games): 20 planned, 20 attempts, 20 `rows_persisted`, 8,356 rows, interval 0, `stoppedEarly` false, `nextIndex` 20 of 20. The audit landed 117 s before its own deadline.
- **Oct 21:** 20 queued, 20 processed, not stopped, at 10:05:59Z.
- **So one date took one invocation and no continuation in all 16 retained completed runs.** Nov 30 has 6 games, fewer than 9 of those 15 dates.
- **Not held:** Dec 1's own Nov 30 run. A-R1 v5 has no NST receipt for Nov 30 and I have no audit of that run, so its duration and its chain state are unknown.
- The Oct 20 runs that stopped at 6 of 20 or 40 URLs were the paced six-per-run policy (not a single-date explicit burst).

## 4. A 207, and the continuation under v2

- **Receipt.** `check_ar3a.py` gives CONTINUATION (exit 4) on a 207 or an unfinished chain, and prints the resume query. It is not RECEIPT_OK; A-R3a is not done.
- **Progress is kept.** The audit acknowledges `nextIndex`; pages already written stay written.
- **The cursor is safe under v2's scope.** The route's `resume.request.query` is the request itself plus `cursor` (l.3050), so it carries `overwrite=yes` and has the same scope (`overwrite:true`, same queue). With a cursor the route resumes that chain at `nextIndex` (l.2838). It refuses a cursor beyond `nextIndex`, a blocked chain or a missing one (l.2829).
- **Re-sending v2 unchanged also resumes** an unfinished chain (`nextIndex < totalUrls`). Only a finished chain starts afresh, and SEND v2 refuses both (`k1_ar3a_overwrite_chain`).
- **Through pg_net a continuation is a second send**, with its own form and its own yes. That is the cost TJ's concern points at.
- **Through `/db` it is automatic.** The runner's `nst_resume` contract replays `resume.request.query` with a fresh `deadlineAt` each step (`lib/routeRunner/registry.ts` l.69–79). `deadlineAt` is not part of the scope.

## Which version (K-80, TJ item 25)

Chef runs the page-zero read first (`no-overwrite/A-R3a-PAGE-ZERO-READ.sql`, `0e75d4e1`).
- **PAGE_ZERO:** the plain request (no overwrite). Nothing exists to resume, so it starts at URL 0.
- **Otherwise:** `overwrite=yes`. Its scope is `overwrite:true`, so Dec 1's chain (`overwrite:false`) is not resumed and a fresh chain starts at URL 0.

Both sets are current: this folder holds the `overwrite=yes` set (SEND `2671da81`), and `no-overwrite/` holds the plain
set (SEND `7eb9504f`) with the page-zero read and its checker. The timing findings above apply to both; `overwrite`
changes the scope, not the work (the route refetches every page either way, l.1911).
