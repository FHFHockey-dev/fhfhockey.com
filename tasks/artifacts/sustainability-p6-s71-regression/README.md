# P6 S-71 regression: the Dec 9 natural-cycle HOLD

## What it guards
On Dec 9, `capture_sustainability_score_cycle` (20261128000000) froze the cycle as incomplete. 158 of the 971 dated baselines carried last season's `season_id`; the capture required `season_id = p_season` for every roster skater.

S-71 (`20261212120000_sustainability_capture_prior_season_baselines.sql` here, prosrc 1b7850bd → b481c7f5) drops that term. Each roster skater still needs all 16 current-season Window Z entries. `rollback-capture_sustainability_score_cycle.sql` is the previous function text, verbatim.

## Run (offline, no network)
```bash
bash tasks/artifacts/sustainability-p6-s71-regression/run.sh 17
bash tasks/artifacts/sustainability-p6-s71-regression/run.sh 15 <candidate-sha>
```
- It needs local PostgreSQL 15 or 17 (Homebrew) and `web/node_modules`.
- The candidate defaults to 40e8ce1d. Pass the activation commit to test the exact candidate.
- Exit status 0 means every scenario had its expected result.

## Scenarios
- **control-original:** the old body. The S-71 test must fail at its positive run, which is the Dec 9 HOLD.
- **s71:** `naturalScoreCycle.s71.test.ts`. Every page goes through `rebuildScoreHandler`: a cron GET on the qualification date, the real route gate, then `runNaturalScoreCyclePage`.
  - 971 skaters, 158 with prior-season baselines: offsets 0/250/500/750 return 200 and the 750 page finalizes (3,884 rows).
  - The unmodified D-day readback verifier accepts the cycle and rejects corrupt exports.
  - One missing Window Z row, or one on last season: page 0 returns 500 "input coverage is incomplete" with `score_writes_started: false`, 0 scores, later pages blocked, finalize blocked.
- **base-cycle-s71 / base-visibility-s71:** the existing `naturalScoreCycle.test.ts` and `naturalScoreVisibility.test.ts` on the S-71 body.
- **producer-new-s71:** `naturalScoreCycle.test.ts` with `producer-controls-s71.patch` and `vendor/fixture-check.cjs`.
  - The old producer patch's "mixed-season skater invalidates" control is retired, because it encoded the rule TJ changed.
  - A prior-season Window Z row still blocks.

## Vendor copies
`vendor/` holds verbatim copies of the untracked proof harness from `tasks/artifacts/sustainability-future-natural-cycle/reader-exposure/`:
- `verify-disposable-readers.sh`;
- the readback files `readback/verify-export.cjs`, `score-cycle.sql` and `fixture-check.cjs`.

The lane evidence (guarded production apply and rollback, prechecks, receipts) is in the Sustainability lane folder `p6r/s71/`.

## Verified (Dec 9)
All five scenarios as expected on PG 15.19 and 17.11, against 40e8ce1d and against RK′ 384858513735.
