# v6r: the input-check rules, revised for Lines ticks (K-75)

A candidate to replace v6 (`20261212090000`, approved fallback e2a30bb4) at Thursday's 3.11. Same version and file
name. Built from v6 (4b53259a) by `build_v6r.py`, through asserted text replacements. PROPOSED: Chef takes it to TJ
only if this passes by Thu 12:00Z. b″ stays separate.

## What changes

**1. The guard (K-70).**
- The guard's audits hash leaves out `update-line-combinations` audits that write nothing. An audit is left out when:
  - it is not named-ish: no `nstProgress`, `rankingsSourceDate` or `context` key, and no date or 10-digit id in its url;
  - and its class is up_to_date, no_eligible_games, processed_zero or failed_before_write, or written_ids_listed with
    an empty list (`for these games []`).
- So zero-write ticks keep the snapshot.
- A tick that lists written games, names a game in its url, or fails with listed games still moves the guard.

**2. Unrelated failures.** New `public.k1_line_response_class(text, boolean)`: SQL, IMMUTABLE, search_path '',
service_role only. It is v6's CASE plus two provable classes:
- `failed_before_write`: exactly the route's outer catch, `{"message":…,"success":false}`. That catch follows reads
  only, before any write (`update-line-combinations/index.ts`, unchanged since b8fe1072ed).
- `failed_listed`: the scheduled 500 shape with processed 0 and skipped 0, and a failures list whose length equals
  `failed`. Each entry is `{gameId (10 digits), message}`. The listed games count as touches, so a failure naming a
  consumed game is still stale. A per-game write is two upserts and can be partial.
- Every other failure shape stays inconclusive, as in v6.

## Proof (PG15 and PG17, all exit 0)

| Receipt | What it covers |
|---|---|
| `v6r-k70r-pg*.txt` | the K-70 cases and the classifier. Zero-write ticks between PRE and REC, and after REC, keep the snapshot, with verdicts equal to live. A naming url, written lines or failed_listed: MISS. A real input change still stops: an NST audit for D*, or a bare UPDATE of a consumed table. Failure shapes go through the input check (5a–5e). |
| `v6r-v6-pg*.txt` | v6's full rehearsal, on a copy with v6r swapped in |
| `v6r-ar4v3-pg*.txt`, `v6r-ar4split-pg*.txt` | A-R4 v3 and the Saturday split flow |
| `v6r-forms-pg*.txt` | v6r's forms (`forms/`) with v6's own form test: regenerate, apply, VERIFIED, refusals, rollback, order with K-37. The same without Supabase's default privileges. The psql fallback, and b″ with v6r in both orders (ROLLBACK-V6 leaves b″; ROLLBACK-B2PP restores it). |
| `v6r-ar7-pg*.txt` | A-R7 for v6r (`ar7/`), with and without default privileges |
| `e2e/v6r-e2e-pg*.txt` | E2 end to end through PostgREST 12.0.2 on the production-sized database (below) |

**E2 end to end.** The test is `e2e/v6r-e2e.sh`, which runs the sealed `bprime/scale-rpc-test.sh` with its last step
replaced by `e2e/rpc_e2e_v6r.py`. The database has steps 2–4 and v5, then v6r and b″ by psql. service_role gets the
calibrated 8 s / 116 = 69 ms limit. The sequence:
1. record the re-baseline row and the snapshot;
2. four zero-write Lines ticks;
3. C1 and C2;
4. claim, over POST /rpc. It passes step 4's refuse-held trigger (`k1_rebaseline_refuse_held_claim`), which v6r does not change;
5. one more tick, then C3;
6. freeze and stage, then another tick and C4;
7. publish_ranking_pair, over POST /rpc.

The results:
- All reads return 200, equal to the snapshot. The slowest is 22.5 ms (PG15) and 21.1 ms (PG17), against the 34.5 ms bar.
- Publish returns 200 in 76.7 ms (PG15) and 73.1 ms (PG17), HTTP round trip: 5 markers, served D*. This run does not prove the statement itself outran the 69 ms limit; b″'s hoisting is proven in `k70/b2pp/b2pp-postgrest-pg*.txt` (K-74).
- Budget by caps: the four reads are 7.6 s (PG15) and 6.7 s (PG17) at 116×. Publish time in production is unmeasured; b″ caps it at 60 s. Reads plus that cap are about 67 s, which leaves about 163 s of E2's 230 s for freeze, stage and the build. This test does not time those.
- Then a tick that wrote lines for a consumed game invalidates the snapshot.

Two limitations:
- On the sized load, readiness at D* answers blocked/source_incomplete, so E2's route would stop at C2. The DB path still runs through, since publish does not read readiness.
- The run ends at publish. The dispatch is left `running`: E2's final readback record is not run, so v6r's own `k1_rebaseline_record_hold` (fired on a status update) is not exercised here. The v6 suite on v6r covers the hold trigger.

## Forms and what changes for TJ (if v6r replaces v6)

- `forms/APPLY-V6.sql` `ab69492d`, `ROLLBACK-V6.sql` `609a135e`, `MIG-VERIFY-V6.sql` `cd9f27ce`, `pins-v6.json` `d08501f8`.
  They keep v6's names and tags (`k1_apply_v6`). The labels still say "v6" and "rollback-v6.sql"; the bytes are
  v6r's (migration `ebba2815`, rollback-v6r `ce637ea6`). The state document pins `k1_line_response_class` too.
- `ar7/A-R7-RETIRE-REBASELINE.sql` and `MIG-VERIFY-AR7.sql`: A-R7 pins rollback-v6r and requires `k1_line_response_class` gone.
- The copied builders regenerate only inside `v6r-forms.sh` and `v6r-ar7.sh` (they read `rollback-v6.sql` by name). Check with `bash v6r-forms.sh <export> check` and `bash v6r-ar7.sh <export> check`.
- Not rebuilt here: the authority row and file sha (flip STEPS[5] pins v6's 4b53259a), and the Thursday sheet's form shas.
- **probe75 does not cover v6r.** It proved the connector carries APPLY-V6 at 75,103 B (v6: 71,436 B). v6r's APPLY is **76,980 B**, which is larger. Either run a new transport probe (its own yes) or send v6r's APPLY by the psql fallback (`k70/fallback`, proven here for v6r).
