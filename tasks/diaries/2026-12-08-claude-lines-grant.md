# Lines writer permission error — function-only grant (Claude, Dec 8)

## Scope
TJ via Chef (local_8cce1e02): find the live Lines (DFO/CCC) writer permission failure, reproduce it in disposable
PG15 as the real writer role, prepare the smallest function-only GRANT, prove it on PG15 + PG17, and write one
bounded production approval packet under `~/fhfh-release-evidence-20261204/lines-grant-20261208/`.
Separate from Player Alias. No production reads/writes, migrations, deploys or pushes.

## Where
- Live master 40e8ce1d9; octoberBranch 6144be4e3 (working tree has other lanes' dirty files, untouched).
- Packet dir: `~/fhfh-release-evidence-20261204/lines-grant-20261208/`.
- Scratch: `/private/tmp/claude-501/s/796186886872/scratchpad/` (short dirs for sockets).

## Findings (08:52–09:40 CST)
- Writer: `/api/v1/db/update-lines-ccc` (CCC) and `/api/v1/db/update-line-sources` (DFO etc.) run with
  `serviceRoleClient` (adminOnly), so the DB role is `service_role` via PostgREST. With
  `TWEET_PIPELINE_INTERPRETATION_ENABLED`+`TWEET_PIPELINE_PUBLISHING_ENABLED` true and `TWEET_CLAIMS_MODE` not
  `shadow`, `persistTweetProjectionReports` upserts `tweet_projection_reports` (onConflict report_key, ignoreDuplicates).
- Prime suspect (hypothesis until a prod catalog read): alias migration `20261204194623` (installed in prod
  2026-12-06 04:32:27Z by `supabase db push --linked`, CLI v2.90.0 login role → postgres) creates
  `public.alias_review_projection_original(jsonb)` and an EXPRESSION INDEX on `tweet_projection_reports` using it,
  with no grant. Prod default ACLs (since 20261101183548 = repo 20261020224500): postgres global function default is
  `postgres=X` only → service_role has no EXECUTE. Index-expression EXECUTE is checked at INSERT time
  (ExecInitFunc) → every new projection row as service_role should fail 42501.
- Grouped-review grant loop (20261204194448) ran before this function existed, so it never covered it. Codex's
  alias PG15 fixture lacked 20261020224500, so its expected catalog showed service_role 'allow'.
- Executed alias SQL = repo files + only `set local lock_timeout/statement_timeout` lines (diffed).
- Not on master: alias migrations (prod has them), goalie epoch migrations (octoberBranch only; prod absent per
  Nov 27 reads). 20261020224600 is pending in prod (register row 90).

## Confirmed (Q0 15:11Z, Q1 15:13Z, read-only, TJ-approved via Chef)
- Cause confirmed: function ACL `{postgres=X/postgres}`; service_role has no EXECUTE; the expression index on
  tweet_projection_reports is the only blocked function on 21 Lines/forecast tables. Audit: 1,058 line-sources and
  191 CCC failures with the permission error; 0 projection rows since the install. Pilot off (0 permits, epoch 0).
- Q1: prod grants service_role USAGE on fhfh_internal (repo revokes it), so forecast-capture triggers work in prod.
  The fixture's prod-deltas.sql adds it.

## Proof (offline, socket-only, PG15.19 + PG17.11; prod is 15.1)
- build.py: stubs + master migrations (register-pending skipped) + six alias files as executed (hash-checked).
- proof.py 37/37 on 4 builds (migrations-only, prod-shaped): repro 42501 as authenticator→service_role; dup = OK
  with 0 rows; grant adds exactly `service_role=X/postgres`; post-grant insert/dup/attribution/branch all pass;
  anon/authenticated/PUBLIC/default ACLs unchanged; rollback restores the exact snapshot.
- validate-post-fix.py 26/26 on PG15 + PG17: 05 preflight go/no-go, 20 readback, 30 output check, 40 still-missing
  (baseline + post-grant), relay calibration, attribution count.

## Packet (done, 15:5x Z)
- `APPROVAL.md` (sha 07a15ae0…), `SHA256SUMS` (sha a0d672f7…, 43 files), sql/05,10,20,30,40,90.
- Approval A: 05 + 40 baseline + 10-grant + 20 readback. Approval B: 30 (≤3 runs: +1/+3/+6 h) + 40 once.
- Earliest slot Wed Dec 9 12:00Z (6:00 a.m. CST); preflight blocks Wed 10:00–12:00Z (P6 ticks), not earlier days.

## Packet v2 (15:38Z, per Chef's queued messages)
- Ledgered both ways: migration 20261208153500_lines_writer_alias_original_grant.sql on octoberBranch (be5378696,
  registered pending; register test 21/21). 10-grant = apply form: exact migration bytes + ledger row, one txn.
  90-rollback revokes + deletes the ledger row. Proof 37/37 x4 and validation 29/29 x2 re-run on it.
- 40 gained briefing anchors (Dec 7 05:32:18Z/13:00:16Z, Dec 8 02:08:24Z/12:59:31Z) via cron_job_audit details.url.
- APPROVAL.md 041df298…, SHA256SUMS 3401e4ed… (44 files). Today possible before TJ leaves ~16:50Z.

## Applied (Chef, TJ's yes, 15:45:10Z): v1 grant only, no ledger row
- A1 preflight v2, A2 baseline v2 (303 missing, 293 exhausted, calibration 1004/1004), A3 v1 grant 40c7f0e3,
  A4 v1 readback. Receipt: results/live/GRANT-RECEIPT.md. Rollback = results/live/packet-v1/90-rollback.sql.
- Lesson: don't rewrite a packet after reporting its hashes; Chef vets and sends the reported bytes.
- Offline applied-v1 validation 30/30 on PG15 + PG17. B2 file f09dd1f8 (A2 file + grant_at line).
- APPROVAL.md now opens with STATUS: APPLIED; SHA256SUMS 74a2a70f (69 files).
- Register text corrected (01390e8f2, local); be5378696 stays local/unpushed; recording is a later decision.

## Replay packet (16:47Z, offline only, nothing run)
- ~/fhfh-release-evidence-20261204/lines-replay-20261208/ (SHA256SUMS 7800e1c9…, APPROVAL.md f29869b1…).
- B1 pass (24 rows), B2: 293 exhausted items (292 projection_storage, 1 interpretation). Items sha 3179a209….
- Mechanism: temporary Supabase Cron job + tick fn posts each item once to its route with reprocess=true&tweetId,
  Vault cron bearer, ET receipt date; one pilot per route, 3/min, 6 unsettled cap, self-stop rules, P6 10-15Z
  excluded, P3 guard, drifted items skipped. 20-status post-check; 90 stop; 91 cleanup; 92 data rollback.
- Rehearsal 41/41 on PG15 + PG17 (route simulated as the writer).
- Gotchas: first historical-date run through publishing routes; new Player Alias queue rows (digest email) possible;
  processLineSnapshotEvidence uses now-relative windows (P3 guard).

## Next (superseded below)
- Replay waits for TJ's decision; Chef relays.

## Scope option (Dec 9 03:45Z, offline only, nothing run)
- Chef ask: classify the 293 (a superseded / b history / c current page), readers with file:line, a subset install + sha.
- Added to ~/fhfh-release-evidence-20261204/lines-replay-20261208 (additive; 12 old SUMS lines unchanged):
  sql/05-classify.sql 6652f1ee… (read-only), sql/10-install.scope-c.sql ef78561d…, sql/10-install.scope-bc.sql
  e718ebd5…, harness/make_scope.py, harness/rehearse_scope.py. SHA256SUMS fa93c585… (20 files), APPROVAL.md c7b4bbeb….
- Rehearsal 30/30 on fresh PG15.19 + PG17.11 builds (rebuilt: the scratchpad had been cleared).
- Class date/game mirror projectionReportFromSource (ET date of tweet_posted_at; game kept only if snapshot_date matches).
- Gotchas: Chef's 112/164/17 are UTC receipt dates; ET (route) dates are 137/153/3. After 05:00Z Dec 9 c_upcoming is 0 by
  construction; scope c = transient team-page fallback items (projected.ts:154-170). Snapshot status 'superseded' means
  a stale team attribution of the same tweet, not a newer tweet. importlib by path writes harness/__pycache__ even with -I.
- Unverified: LINES_ENTRY_SERVING_ENABLED in production (lib/lines/types.ts:116). If "true", projected.ts:111-133 skips
  the fallback and scope c reaches no current page. Read sanity: zero_snapshot_rows ≈1, event_missing 0.

## Next
- Chef runs 05 with TJ's yes, then brings TJ the install decision (full / scope-c / scope-bc / none); windows before
  Wed 08:00Z or after 15:00Z.

## 05b after the production timeout (Dec 9 ~04:30Z, offline only)
- Chef ran 05 at 03:39Z with TJ's yes: 57014 statement timeout at 15 s, no rows. Cause: its relay step looked up
  line_source_ifttt_events by tweet_id alone (only (source_key, tweet_id) is indexed, baseline:36356) -> full scan.
- sql/05b-classify.sql 7b59d24b… : same classes; every large-table read via an index (= any(array(select)), LATERAL
  offset 0, select-list subqueries); relay lookups by (item source_key, tweet_id); dropped any-source/later-date flags.
- Scoped installs rebuilt on the 05b text: scope-c fac96db1…, scope-bc 967f0c7f… (old ef78561d/e718ebd5 withdrawn).
- Rehearsal 32/32 on PG15.19 + PG17.11 incl. 05-vs-05b parity. Volume check (300k LS events, 540k jobs, 120k projections,
  20k games): 05 2.25 s with 1 seq scan of line_source_ifttt_events; 05b 0.08-0.09 s, 0 seq scans, all index plan.
  00-preflight seq-scans tweet_projection_reports once (created_at 24 h check; B1 30 did the same in prod).
- SHA256SUMS 2ffc2d45… (24 files), APPROVAL.md 5cc0a292…. Parity also holds on the 293 volume items. Unmeasured: 00 and the
  install pre-checks scan line_game_state_observations by observed_at (index leads with game_id, 20261002134400:35).

## P3 trace + guard revision (Dec 9 ~04:25Z, offline only)
- Chef: 05b ran 04:01Z/04:07Z (bc 248, c 5); 00-preflight 04:09Z go=false (P3 on since ~Nov 8, 119-380 obs/day).
  TJ: "Hold until P3 is settled".
- P3-TRACE.md (packet): replayed claims bind to their own games (binding from the tweet's publication time,
  binding.ts:11-17); frozen/past entries admit none (reconcile.ts:142-163); served exposure only via PP carry-forward
  recomputed at read (service.ts:223; reconcile.ts:271-301) when entry serving + carry-forward flags are on.
  asOf variant unsafe: observeLineGame stamps today's NHL state with asOf (gameState.ts:39-40).
- Recommend (b) scope bc after the hold. Guard: refuse if >1000 P3 observations/24 h; tick stops if P3 inserts
  >15000 rows since install (pg_stat_user_tables.n_tup_ins over 6 P3 tables) or the counter goes backwards.
- New: 00 e3b2dc4d…, 10 44172446…, scope-c c470ff3b…, scope-bc 3a7a4f17…; 05b unchanged 7b59d24b….
  rehearse.py 44/44, rehearse_scope 32/32, perf pass (parity 293) on PG15.19 + PG17.11. SUMS 59fa861d… (25 files), APPROVAL fd69df3e…, P3-TRACE 0b114721….
- Gotcha: rehearse.py and rehearse_scope.py each need a fresh cluster (shared stand-in tables).

## Replay go (Dec 9 ~04:30Z, offline only)
- Chef vetted SUMS 59fa861d + trace; TJ yes: (b) scope bc at/after 15:00Z Dec 9, Chef runs
  (record: evidence chef/lines-replay-20261209/TJ-YES-REPLAY-B.md). Chef: no SQL changes from now on.
- Added (additive, sql/ and APPROVAL untouched): harness/rehearse_p3_reset.py (counter-backwards stop via
  pg_stat_reset and via unclean restart) 21/21 on PG15.19 + PG17.11; harness/perf_status.py: 20-status = 294 seq
  scans of tweet_projection_reports (no created_at index), 10.3 s PG15 / 8.7 s PG17 at 120k rows (246 MB) vs its 20 s
  timeout; prod size unread (Nov 25 season-window read: 6,597 rows). RUN-SHEET-20261209.md 7dea5c65…
  (advisor fixes: P6 guard refuses only 08:00-15:00Z, so only the clock holds 15:00Z; timeout wait-then-read; tick
  md5(prosrc) edaa4cf3… as an optional read needing its own yes; rehearsed ticks byte-identical to scope-bc).
- SUMS 9ed17e07… (32 files; the 25 lines of 59fa861d unchanged). Gotchas: pg_ctl start needs LC_ALL=C; preflight lines_writing needs a recent projection row.

- Chef vetted the run sheet; packet LOCKED at SUMS 9ed17e07 (change nothing in lines-replay-20261208). TJ also said
  yes to the post-install md5(prosrc) check. Chef runs the chain at 15:02Z and sends S0 + final 20-status for a
  second read. Next: read those two outputs against RUN-SHEET's S0 expectations and PASS rule.

## Replay ON HOLD -> BATCH-1 (Dec 9 ~12:30Z, offline only)
- TJ held the 293-item replay (15:02Z chain cancelled, nothing installed): confirm flag/safeguards on the serving
  deployment + DB headroom first (Chef's checks), then bring one small serial batch with explicit stops.
- Built lines-replay-20261208/batch-1/ (locked parent untouched: shasum -c 32/32, SUMS still 9ed17e07):
  pick_items.py (5 items: oldest b_history, 1 snapshot/1 team, projection_storage, one per team, both routes;
  2 ccc + 3 ls, Dec 6), make_batch.py (locked text renamed to lines_replay_batch1 + named edits, each asserted once;
  diff/*.vs-locked.diff), rehearse_batch.py.
- Tick: strictly serial (settled = job final + HTTP response in), no retries, scope b_history at install, deadline
  30 min, P3 cap 600 (300 scaled + 300 natural), stops on permission error / any failed-again / HTTP / no-claim /
  stall 5 min / conns > 80% max_connections / pg_net queue > 50 / client query > 30 s / lock waiters 2 ticks.
  Install refuses without pg_read_all_stats (counts read 0 without it) or beside a full-replay install.
- 72/72 on PG15.19 + PG17.11 (every stop alone, boundaries, refusals). Tick md5 ff45d663… (9,929 chars).
  RUN-SHEET-BATCH1.md b324418f…; batch-1 SHA256SUMS f763070c… (22 files). Numbers pending Chef's CHECK-1 read.
- Advisor checks: pick rule 6 (no team-page fallback when listed alone: each picked team's newest in-window row was
  b_history at 04:07Z, so a later projection exists; picks unchanged, expected S = 5); audit job_name confirmed
  exact (/api/v1/db/update-line-sources, /api/v1/db/update-lines-ccc via withCronJobAudit jobName, 40e8ce1d9).
- Next: report to Chef; then wait for Chef's vet / CHECK-1 (thresholds may need regenerating + re-rehearsal).
- Gotchas: teams.abbreviation is char(3); a plpgsql record var named r clashes with a subquery alias r; build a
  template cluster once and rehearse on copies (each rehearsal needs a fresh one).

## BATCH-1 v2: L-30 addendum, L-31, RULE-1209 (Dec 9, offline only)
- Thresholds re-derived from measured numbers (inputs/THRESHOLDS.json: CHECK-1 12:22Z, P3-RECEIPT, 05-RESULT,
  vercel.json): sessions > 36 (all backends), pg_net queue > 10, waiters > 0 hold then stop at 2 ticks; any query
  active > 30 s stops; P3 budget 250 rows since install, exact counts over the six P3 tables (n_tup_ins restarted);
  start gates P3 <= 43/h and <= 760/24 h; deadline 30 min; stall 5 min; cap 5.
- L-31: fresh load check at the start (preflight fresh_load: now vs 12:22Z baseline vs line); pause on Rankings
  'writing' marker (< 2 h), Rankings or migration writes, AccessExclusive locks, VACUUM/CLUSTER/CREATE INDEX/COPY
  (client backends); paused holds after the in-flight item settles; 30-resume.sql only on a new yes (new segment);
  per-item receipts frozen from keyed rows + HTTP; hard cap 5 then unschedule; no grant/flag reference (regex-checked).
  Deviation: without the grant check, a missing grant costs item 1 before the permission stop.
- RULE-1209: rehearse_batch.py (exact packet, the 5 real shapes, route simulated from 40e8ce1d9 writers with a
  per-table ledger) and perf_batch.py (REG-volume: locked 05 classify times out at 15 s at volume, batch statements
  < 1% of their timeouts); REG-permission, REG-append-race, REG-live-p3; entry point harness/run_regression.sh.
  Fixes found by rehearsal: pause alias pz clashed with a plpgsql var (renamed psig); player events counted only if
  created since dispatch; cron_job_audit checks on now() so the run_time index serves them; pg_net response-shape
  check added (preflight + install).
- Final: PG15.19 + PG17.11 rehearsal 131/131, volume 7/7. Tick md5 2f95a727... (26,866 chars). batch-1 SHA256SUMS
  d38b2786... (33 files); locked parent 9ed17e07 still 32/32. Advisor review added: A3 per-minute cron load + concrete
  pass criteria, A1 split by rows_affected > 0, refusal cases (6th item, unknown item, pause table, bearer fn), and
  A11 open decision: rule 10 counts any backend (CHECK-1's measure), so autovacuum > 30 s would false-stop. ASSUMPTIONS.md (A1-A10) + ASSUMPTIONS-READ.sql
  (read-only, needs TJ's yes: route latency, 7-day P3 by hour, pg_cron schedules, P3 exact sizes + receipt indexes,
  claim fn md5 1c1b181b...). Window 13:05-14:30Z.
- Next: report to Chef; Chef vets, then the read needs TJ's yes, then the batch needs its own yes.
- Gotcha: a pg_sleep in a thread needs its own connection cancelled before join; rehearse P3 'last hour' fixtures
  age out between scenarios (p3_age) or the next preflight sees the rehearsal's own writes.

## L-32 (Chef vet of v1 f763070c; Dec 9 ~14:05Z) - paused at usage limit
- Gaps 1 (pause) and 2 (receipts) are already in v2 d38b2786; told Chef. Still to add: RK'/P6-READY + outside-K1 start
  rule and 90-stop-before-release in the run sheet; maybe a DDL/GRANT query-text pause predicate.
- Gap 3 (drive the real 40e8ce1d9 handlers) BLOCKED: needs (a) a prod read of the 5 items' full rows + handler read set
  (retained receipts have ids only, no text), (b) a PostgREST download yes (none local; colima off). NHL API + oEmbed
  to be stubbed. Next: trace the handlers' read set into READ-ROUTE-INPUTS.sql; harness under web/; re-rehearse; re-seal.

## L-33/L-34 (Dec 9, resumed after the limit)
- A11 decided by Chef: rule 10 counts client backends only; longest non-client backend recorded as
  longest_nonclient_info (info only). Rehearsed: autovacuum worker active 45 s -> no stop, no hold, preflight go.
- Window Fri Dec 11 13:05-14:30Z (Thursday has K1 DB steps, WiGO trial, P6 activation). Start rule: RK' verified,
  outside K1 and P6 steps, 90-stop before any release or repair. A3 read gains cron.use_background_workers.
- Gap 3 prepared, not run: READ-ROUTE-INPUTS.sql (one bounded read of the handlers' read set, traced with line cites,
  validated on a build) and ROUTE-HARNESS-PLAN.md (real handlers via PostgREST from K1's 12.0.2 copy, /rest/v1 proxy,
  fake Date at the read's clock, fetch router denying the network). Waits on TJ's two yeses via Chef.
- run_regression.sh now also runs ASSUMPTIONS-READ on each build. PG15 + PG17: rehearsal 133/133, volume 7/7, read ok.
  Tick md5 cfed1922... (27,593 chars). batch-1 SUMS 6f09949c (37 files); parent 9ed17e07 32/32.
- Gotcha: zsh aborts a chain on an empty glob (rm results/*.json) - use find -delete.

## L-35 (Dec 9): route harness built under web/
- Chef: tweet-text fixtures stay in lines-replay-20261208/route-inputs/ (never the repo); K1's PostgREST copy is gone,
  so it is a download + build per k1/prestage/bprime/README.md, binary pinned to sha256 daaba6a6...1f23da. Nothing is
  downloaded until Chef relays TJ's yes.
- Built: web/__tests__/integration/lines-replay-route.realdb.test.ts (opt-in LINES_REPLAY_ROUTE=1), linesReplayRoute/
  harness.ts + harness.test.ts (11 unit tests, always on) + synthetic fixture, web/scripts/lines-replay-route-harness.sh
  (git archive 40e8ce1d9 web, fresh build per run, with/without grant).
- Proven: no inputs -> refuses naming exactly POSTGREST_BIN + LINES_REPLAY_ROUTE_INPUTS; --selftest on PG15.19 ->
  synthetic load ok, 40e8ce1d9 handler modules import with network denied, only POSTGREST_BIN missing. typecheck 0, eslint ok.
- Without-grant run applies nothing (90-rollback refuses on the pre-grant ACL) and checks {postgres=X/postgres}.
- ROUTE-FLAGS.json values are inferred; Chef confirms from the Vercel env read before the first real run.
- batch-1 SUMS 38bc2b81 (41 files); parent 9ed17e07 32/32.
- Advisor pass, then v2 (same day): the selftest drives the WHOLE path on synthetic rows for the 5 PICK items with a stub
  handler (load, handler import with the network denied, authenticator login + role membership, 10-grant ACL, preflight,
  install, ticks to done, 20-status, receipt == handler writes, simulation ledger found for all 5). That found a loader
  bug (keys absent from some rows loaded as null, not the default), now grouped per key set. Also:
  - item ids read from PICK.json at run time (no production id in the repo);
  - 17 closure switches from an esbuild metafile (117 files), including the forgeEnv STARTER_BOARD_* reads;
  - NODE_ENV=production (lineSourceProcessing.ts:582 skips the alias email under test), env -i;
  - PostgREST max rows 1000 / extra search path (Supabase defaults; confirm);
  - t.co denied; NHL pbp/htmlreport from route-inputs/nhl/ or 404;
  - load must not hit existing rows; clock skew recorded.
- ROUTE-FLAGS.json needs "confirmed": true (Chef) before a real run. Optional 4th input: the public NHL PP files for the
  touched games (else official PP evidence is null where production reads it, including the Dec 6 item games).
- batch-1 SUMS bde7735a (43 files); parent 9ed17e07 32/32.
- Second advisor pass (v3):
  - receipts compared to the handler's writes under the receipt's own keys (install's team/date/tweet/game, measured
    around the call), with whole-table writes reported beside them;
  - JS clock stepped 1 min per dispatched item;
  - audit run_time and player-event created_at are DB defaults, so skew cannot blind those checks;
  - selftest also runs without the grant (stub calls the function as service_role -> 42501 -> stopped on the
    permission rule after item 1);
  - NODE_ENV=production proven to reach the alias-email stub.
  - Corrected: PP evidence is read only for in-game PP claims (ppIntake.ts:25-31) and the started default game
    (service.ts:209), not shown to reach the Dec 6 item games; no NHL download asked.
- batch-1 SUMS 0f06cd97 (44 files); parent 9ed17e07 32/32. Unpushed 90392da81 still holds the 5 ids (no text); HEAD
  does not. History rewrite is Chef's call.
- Gotcha: Next's ProcessEnv type requires NODE_ENV; type env params as Record<string, string | undefined>.

## L-36 (Dec 9, after Chef's ASSUMPTIONS-READ at 17:56:22Z)
- **ASSUMPTIONS-READ:** 16/16 pass, recorded in ASSUMPTIONS.md and the run sheet.
  - A1 margins: 2.15x on the 120 s timeout; stall 176 s < 300 s; deadline 879 s < 1,800 s.
  - The 1,132 line-sources failures: 1,058 were the pre-grant 42501, 20 were content failures, and at most 54 are
    unattributed. No permission error since the grant.
  - A2 note: the 43/h label is stale; the busiest hour was 46. Chef decides.
- **PostgREST 12.0.2 and libpq 15.19:** downloaded and built in scratch per K1; all three hashes OK. The harness takes
  POSTGREST_LIBPQ. Smoke: teams 200, cap 1000/1100, anon 200, forged JWT 401. Delete the scratch build after the offline
  rehearsal.
- **READ-ROUTE-INPUTS reshaped:** four group templates in batch-1/route-read (A items, B directory, C history, D lines),
  generated by harness/make_route_reads.py.
  - Part 0 returns sizes only. Parts 1..N use the same text with only the PART line changed.
  - Each part carries body + md5(body) + stream_md5. The budget is 36,000 escaped body bytes; T0 is fixed at
    2026-12-09T20:00Z.
  - The L-34 file is moved to batch-1/superseded/.
  - harness/verify_route_parts.py checks saved parts. harness.ts loadRouteParts makes the same checks and passes the
    joined streams to Postgres as text (numbers stay exact).
  - Typed placeholders fill unread NOT NULL columns. The REST proxy logs requests, and scopeFlags fails out-of-scope
    reads.
- **Trace (Explore agent):** no reached read of expected_goals, tweet_source_coverage, users, the forecast tables, or the
  two RPCs. The forecast capture (roster_optimizer_team_games) needs call date == report date, which T0 rules out.
- **Synthetic round trip (scratch, c15 build):** 77 content parts + 4 sizing parts = 81. Verify OK; edit, missing and
  changed-data cases are refused. Exact windows: 0 missing at 13 post times. The loader takes all 31 sets.
  - Real handlers: 5/5 runs done, 74 REST requests, 0 scope flags.
  - Items stop at the NHL filter (synthetic team names), so projection storage, history reads, claims and 42501 were
    not reached; the receipts were 0 = 0. The result now keeps rest_log.
  - SQL-side reads were checked by hand (granted function, claim/append RPCs, alias triggers).
- **Route read timing:** not before T0 (20:00Z), part 0 included. Stop at the first stream_md5 mismatch.
- **Found and fixed:**
  - prior-beat needs team_id/team_name (check constraint);
  - JS length vs PG chars on emoji;
  - frozen Date plus Node's 5 s keep-alive caused intermittent "fetch failed" (proxy keep-alive now 15 min, upstream
    agent false);
  - a DB clock before T0 gives "lease lost", so the run now refuses before T0;
  - PostgREST output is drained to a log.
- **Sizes:** exact N only from the four part-0 reads (about 1 KB each, no content). The estimate is 60-210 content parts,
  with D (claims) and B (directory) dominant.
- batch-1 SUMS 0b48845d (56 files); parent 9ed17e07 32/32.
- **Next:** report to Chef (two TJ asks: sizing parts first, then content parts). Chef confirms ROUTE-FLAGS.json. Then
  the real offline run, then delete the PostgREST scratch.

## L-37 (Dec 9, from ~19:05Z)
- **Chef:** leave 90392da81 as is. Make ROUTE-FLAGS not need confirming: flip each switch, classify it, and rehearse
  both values where it matters. Check max-rows and the search path.
- **Read scope:** the templates are unchanged under any value production can have; sent to Chef as an interim. Shadow
  mode, INTERPRETATION and PUBLISHING are pinned by the Dec 6-8 42501 (tweetProjectionStorage.ts:256/:260/:263). Asked
  Chef for the keys' last-updated dates.
- **seed2 (scratch):**
  - real team ids/names/hashtags, unique surnames, lines-format tweets;
  - a Dec 6 schedule with the item games;
  - no fake Lines/projection payloads for the item teams;
  - an item-team report on Dec 7-8, so the items are b_history.
- **seed2 result:** the real handlers run the deep path. With the grant, all 5 recovered with real writes and receipts
  = keyed writes (199 REST requests, 0 scope flags). Without it, 42501 at projection_storage and the stop rule fires.
- **Harness changes:**
  - the result records the effective flags (the handlers' own readers) and per-read status/Content-Range;
  - the driver takes LINES_REPLAY_FLAGS;
  - the gate takes per-switch classes (pinned / inert / both_values_rehearsed; needs_tj needs tj_confirmed).
- **Max rows:** every 1,000-row read was a paged read (limit=1000). Unpaged reads peak at 32 rows.
- **Search path:** all 13 functions reachable from the REST calls set search_path=''. No public table has an
  extension-typed column. WiGO's c_exposed_local.sh shows exposed schemas only (406 PGRST106), not the extra search
  path.
- **Gotcha:** run dirs need short paths (socket < 103 chars); the flips run under scratchpad/f.
- **Flips (17 runs, scratchpad/f, all with and without the grant):**
  - base1 = base2;
  - receipts equal the handler's writes in all 17 runs.
  - **Pinned:** INTERPRETATION, PUBLISHING, CLAIMS_MODE (shadow fails at claim_shadow: no read_tweet_claim_scope in
    prod) and OBSERVATIONS (by post-grant P3 rows).
  - **Inert:** EVAL_*, ENTRY_SERVING, START_CHART, STARTER_BOARD_*, CANARY, search path, exposed schemas.
  - **Open:** CARRY_FORWARD, settled from the real read.
  - **Max rows:** a cap below 1,000 truncates paged reads (cap500 changes the outcome, and the test still passes).
    TJ checks max rows ≥ 1000 in the dashboard.
- ROUTE-FLAGS.json is classed, and the gate refuses on CARRY_FORWARD and postgrest.db_max_rows. The flip summary is in
  results/route-harness/flips-synthetic.json.
- The scratch tools are copied to batch-1/harness/scratch-tools, since scratch may be cleared by a reboot. The
  PostgREST build and the c15 cluster stay in scratch (TJ's scope); if they are lost, rebuild per K1.
- batch-1 SUMS a633ab43 (69 files); parent 9ed17e07 32/32.
- **L-38 (Chef):** the route read is too large. Prefilter it to what the 5 items touch and prove it equivalent
  (full-size synthetic directory, near-miss names), within 150 KB / 5 parts. L-38 #4 (deep synthetic) is done.
- **L-39:** pin the three flags from the 42501 (done). Add a stop rule: item 1's writes must match the expected shape
  (a projection report written); any other shape stops after item 1.
- **TRAVEL:** the Mac is OFF Wed 21:00Z to Thu 08:30Z. Thursday's plan, reported to Chef:
  - 08:30-16:00Z: prefilter, equivalence proof and the L-39 rule;
  - ~16:00Z: the read form goes to Chef for TJ's yes;
  - after the read: the real run.
  The batch window is likely Tue Dec 15 13:05Z (Chef decides).
- **Next (Thu 08:30Z):** design the prefilter read (A–D scoped to item teams/games plus name tokens); a full vs
  prefiltered equivalence harness on a full-size seed2 directory; the L-39 tick stop rule with the pg15/17 rehearsals
  redone.
- **L-40 (Chef; reached me Thu 00:32Z, after the Wed checkpoint at 1b4ea4bdf):** the batch is Tue Dec 15 13:05-14:30Z.
  - Thu (offline only): L-38 prefilter plus equivalence proof. The read form sha and the receipt go to Chef by Thu 21:00Z.
  - Fri: Chef runs the read 14:00-16:00Z; the real offline run is done by 19:00Z.
  - Mon: rerun ASSUMPTIONS-READ, plus an evidence-backed staleness answer (Fri to Tue), and a delta re-read form if
    needed.
  - The L-39 stop rule and the new 00/10 shas go to Chef when final; Chef asks TJ for the batch on Monday.
- **Thursday's first fixes:**
  - T0 is baked into the form's sha. make_route_reads.py still says Dec 9 20:00Z, and harness.test.ts:219 pins it. Set
    it to Fri 14:00Z (the read must not run before T0).
  - Time the whole Friday sequence on synthetic parts, to give Chef the latest read time that still fits 19:00Z.
- **Staleness method (answer due Mon):**
  - Clock drift: Tuesday's now moves every window even if no row changes. List the time-filtered reads from rest_log,
    then flip seed2's anchor so the item-to-T0 gap matches Tuesday's 7-9 days.
  - Data drift: rows changing Fri to Tue, including the items' own job rows; check whether ASSUMPTIONS-READ covers them.
  - Delta design: rerun Friday's exact part 0s, which carry no content, so an equal stream md5 proves no change; add a
    small after-T0 read for the append-only sets.
  - The item-1 stop rule catches flag or global drift, not drift specific to the teams of items 2-5.
- **PostgREST scratch:** keep it until Monday's rerun is done, then delete (told Chef).
- **L-41 (Chef, Thu 00:36Z):** option (a) for the claims.
  - Claims are narrowed to what reconcile reads for the games it reconciles at T0, plus the carry-forward origins.
  - The payload is trimmed to the fields reconcile reads, and the equivalence proof covers both.
  - The read is part 0 plus parts 1..N under one TJ yes; it stops before part 1 if N > 5. Check the four
    similarity-matching files first.
  - If (a) doesn't fit, bring (b) with two things:
    1. how LINES_PP_CARRY_FORWARD gets settled, or a batch stop rule on item 1's PP decisions, with the harness's
       refusal kept until then;
    2. exactly which of the 5 items' outcomes (b) leaves unproven.
  - (c) is out. Start Thu 08:30Z; the form sha is still due Thu 21:00Z.
- **L-42 (Chef, Thu ~00:40Z):** the re-plan is accepted.
  - T0 is Fri 14:00Z. Send Friday's timing with the latest start that still finishes by 19:00Z.
  - The staleness verdict comes with Friday's report.
  - PostgREST scratch: delete it after Friday's run, unless Friday's report shows a Monday rerun is needed; then delete
    it when that rerun ends, and nothing beyond Monday.
  - Offline work may continue while the Mac stays on; checkpoint each step.
- **L-38 step 1 (similarity files, 40e8ce1d9):**
  - `tweetNameInference.ts` is the only one with approximate matching:
    - exact keys: normalized fullName, lastName, aliases and role aliases, over spans of 1-6 words;
    - fuzzy: a capitalized word of 5+ letters with no exact hit matches surnames at boundedDistance 1 (line 250);
    - initialisms of 3-5 capitals match through canonicalAcronymMatches(fullName).
  - `tweetClaimLineage.ts` uses exact ids only ("No fuzzy text merges").
  - `processor.ts:67` uses approved aliases only ("never a fuzzy guess").
  - `lineSourceRosterContext.ts` only filters on those reasons.
  - So the directory filter must keep, league-wide: players whose name or alias tokens are all in the text tokens;
    surnames within one edit of any 5+ letter word; full names whose acronym fits any 3-5 letter initialism; and every
    roster and membership row of each kept player.
- **L-38 findings (Thu ~01:10Z, sent to Chef):**
  - Entries and PP decisions embed whole claims: units[].claims and evidenceClaims (reconcile.ts:134/152/197/299).
    Trimming a claim payload therefore changes those writes. Use a lossless transport instead: send repeated values once
    and recheck md5(payload::text) per row.
  - Synthetic run (scratch l38/k):
    - 40 claims at about 2.3 KB each, unbound and ineligible;
    - repeated keys: time, text, binding, reviewReasons, provenance, captureId;
    - entries are about 0.4 KB with no candidates.
  - Reconcile runs only for games within 48h of now (processor.ts:56), and only when the item's claims are new.
  - Carry-forward (reconcile.ts:271-299) takes the latest earlier game with an active in-game PP unit, then reads
    everything after it (later claims, absences, practice notes, memberships).
  - Fit is only knowable from production's part 0. Proposed two tiers: tier 1 without the carry-forward set, tier 2 with
    it; Chef decides on TJ's yes.

## Blockers / approvals
- None for me. BATCH-1 waits on Chef's vet, then TJ's yes for ASSUMPTIONS-READ, then TJ's yes for the batch; Chef runs
  it; 30-resume, 91 and 92 each need their own yes.
- Pending Chef: repo follow-up owner (migration recording the grant; alias files ship Friday).

## Gotchas
- macOS socket path ≤104 bytes: keep scratch dir names short.
- An OK/200 is not proof: ON CONFLICT DO NOTHING on an existing key never evaluates the index function.
- Natural retries skip stale (earlier-ET-day line-source) and exhausted (8 attempts) items.
- Master's attribution retry swallows a failed payload write but still counts the attempt.

## 2026-12-10T01:15Z, L-38 checkpoint: three tiers, harness loader, write digest

- Read form (scratch, durable copy at ~/fhfh-release-evidence-20261204/l38-wip/make_route_read.py): one stream "R" in three
  tiers. Tier 1 = (b): item claims plus their same-tweet closure. Tier 2 = (a): plus the reconciled games' claims, and the
  entries and PP embedded in them. Tier 3 = (a) plus carry-forward. Fuzzy and initials now use only capitalised words.
- Harness: loads R parts (one tier, checked against that tier's part 00 head). The `_dict` transport is decoded in
  Postgres by `pg_temp.route_undict`, and each encoded row's md5 is checked. Refuses `dollar_d_rows > 0`, a part of another
  tier, or a part past N. scopeFlags understands named/carry players, and the season-scoped processor rosters read
  (identity.ts:24 keeps only that season).
- Write digest: each written row's content md5, without the volatile columns, taken before and after the run. This is the
  basis of the equivalence diff. `LINES_REPLAY_WRITE_ROWS=1` keeps row content in the result.
- Seed2 round trip, tier 3 vs the L-36 full read: identical by_state and scope flags (both grant ways). The only differences
  are REST-call counts on directory tables; the digest was not in the L-36 baseline run.
- The roster audit (shared notes lines-L38-roster-audit.md) needs these additions: witness rows per team (latest
  official_seen_at row, plus one unshared player), full closure for item-team players, a namesake closure for
  alias-matched players, role aliases plus the "jeek" alias, the normalizeTextKey tokenizer, and trainer swap ids. Next:
  fold these in, then build seed3 with near-misses.
- Checks: harness.test.ts 23/23; npm run typecheck exit 0.

## 2026-12-10T01:39Z, L-38 checkpoint: audit folded in, seed3 equivalence (first pass)

- Read form (~/fhfh-release-evidence-20261204/l38-wip/make_route_read.py) now adds the audit's rules:
  - namesake closure, and witnesses per team at each item time (newest official refresh, lowest roster player, lowest
    single-team player);
  - item-team and witness players get memberships, identities and both alias kinds;
  - the normalizeTextKey tokenizer, and the "jeek" GDT alias;
  - a per-unit carry anchor that applies every eligibility test a payload shows;
  - only the columns handlers select for players, identities, identity aliases and prior beat rows.
- Harness:
  - loader refuses a row whose length doesn't match its set's columns (plus an md5 when encoded);
  - scope flags any player-keyed read outside the loaded directory;
  - columnFlags flags a read of a column a set did not load; a "*" read must hit only "*" sets, and eq/in filters decide
    reachability;
  - carryProof recomputes each anchored (game, unit) carry origin from the loaded claims with reconcile's own exported
    predicates, and calls it proven only when it equals the anchor.
- Seed3 (l38-wip/seed3.py): 4200 players with distinct realistic surnames, 13 near misses, a two-team player, a
  trainer swap, and 90 stored claims for the games reconciled at T0 2026-12-09T20:00Z. The claims cover pregame entries,
  PP unit 2 game-specific, unit 1 carried from an earlier origin than unit 2, an ineligible later decoy, and an absence.
- First matrix, against the full L-36 read at the same T0:
  - the full read run twice is identical (writes, bodies, by_state) apart from control wall-clock stamps;
  - tier 3 equals full with carry on and off, both grant ways, apart from the control's absolute P3 counters (same
    deltas);
  - tier 2 equals full with carry off;
  - knock-outs differ as they should: tier 2 with carry on writes 14 fewer PP decisions, and tier 1's entries and PP
    differ.
  - The R runs' only failure was false positives in the new column tripwire, now fixed. The rerun is in progress.
- Seed3 sizes: tier 1 221 KB (9 parts), tier 2 293 KB (12), tier 3 337 KB (13). The 150 KB target is not met on
  synthetic data; the real N is unknown until Friday's part 0.

## 2026-12-10T01:46Z, L-38 sealed: the form at Friday's T0, and the equivalence receipt

- Final form: `batch-1/route-read/READ-ROUTE-INPUTS.R.part-00.sql`, sha256 b5ef39ef…c407, T0 2026-12-11T14:00:00Z.
  The proven form (T0 2026-12-09T20:00Z) is 323b7362…9543; the only difference is the 12 T0 literals (checked by
  replace-and-compare). Its part 0 ran in 0.5 s on seed3.
- Receipt: `batch-1/results/route-harness/equivalence-L38-seed3.json` (all as expected). Harness d323b0ba6.
  - Equal to the full read: the full read twice; tier 3 with carry-forward on and off; tier 2 with carry-forward off.
    Both grant ways.
  - Knock-outs that differ with the grant: tier 2 with carry-forward on (14 PP decisions), tier 1 (entries and PP), no
    fuzzy or initials (snapshot plus the unresolved queue), no witnesses (response bodies). No namesakes made no
    difference on seed3.
  - carryProof: tier 3 has 0 of 18 unproven; tier 2 has 14 (exactly the differing decisions); tier 1 has 18.
- Batch-1 resealed: SHA256SUMS dafe6b42, 79 files, all OK. The L-36 templates moved to `superseded/route-read-L36/`
  (with their old plan text). New files: `harness/make_route_read.py`, `harness/verify_route_read.py`, and in
  scratch-tools seed3, run_rparts, compare_eq, claim-template and equivalence-pairs. The parent is still 9ed17e07 32/32.
- Sizes: on seed3 no tier fits 5 parts (9 / 12 / 13), so `verify_route_read.py plan` says STOP at the cap of 5.
  The real N comes only from Friday's part 0.
- Next: send Chef the shas and the receipt, with the cap question. Then L-39 (item-1 stop rule, pg15/pg17 rehearsals).

## 2026-12-10T01:57Z, L-38 sent to Chef; L-39 rule in, regression running

- Before sending, two gaps from the review were closed, with no change to the form:
  - seed3b: stored entries and PP decisions that embed whole claims (62 evidence claims, 12 selections). Tier 3 still
    equals full, carry-forward on and off, both grants; payloads were decoded and md5-checked (47 claims, 9 entries,
    18 PP).
  - Volume: 27k claims, 250k events and similar. Part 0 and a part each run in 2 s, but tiers 2/3 need 66/69 parts at
    that density.
  - Receipt resealed as e3aa285a (seed3b, volume, and what is not compared). Batch-1 SUMS 1bea4dd9.
- L-38 delivery sent to Chef (1,798 chars). The question is the part cap and the tier fallback; my pick is cap 14,
  tier 3 only, else stop. `verify_route_read.py plan` still falls back on its own: change it once Chef answers.
- L-39:
  - Rule 8a in make_batch.py: when the first item sent settles, it must be complete with a new projection report row,
    or the batch stops after item 1. Only 10-install.sql changed; 00-preflight is byte-identical.
  - Rehearsal: a `noreport` route outcome and 2 checks (item 1 stops; item 2 does not).
  - Run sheet: row 8a, PASS (first item recovered), the residual paragraph (dpl_ETcAev9, dpl_DtVq, later builds listed
    Monday), and the window heading moved to Tue Dec 15. ROUTE-FLAGS.json gains `residual_L39`.
  - run_regression.sh is running on scratch l39 (pg15 + pg17), with the old results backed up in scratch l39/.
- Stopped my seed cluster c15 and the kept l38/k/rhw15.
- Next: regression results, then the tick md5 in the run sheet (3 places), reseal, and send Chef the 00/10 shas.

## 2026-12-10T02:35Z, L-39 rule green; L-43/L-44 received

- Regression (run_regression.sh, scratch l39): PG15 and PG17 rehearsal 135/135 (both rule 8a checks), volume 7/7,
  ASSUMPTIONS-READ ok. The first attempt failed only on test bookkeeping (sent_count is cumulative), which is now fixed.
- New shas: 10-install fbe1fce6…99c8 (tick md5 94a06f45…, 28,264 chars). 00-preflight is unchanged at 98a3dcce…c2a4.
  Batch-1 SUMS 279cc5d3 (82/82); the parent is 9ed17e07 32/32.
- Not sent yet: L-43/L-44 may change 10-install again (a guard or stop rule), so the shas go with the L-43 answer.
- L-43/L-44 (Chef):
  - Does a replay on batch day reconcile current games with Dec 6 claims?
  - T0 must equal the batch start: read, offline run, Chef vet, TJ go, then the batch.
  - Tier 3 only, with a cap of 14 once part 0 has been sent alone. L-43's two-tier rule is superseded by L-44.
- Code at 40e8ce1d9:
  - Both routes call processLineSnapshotEvidence without asOf, so now is the wall clock and the batch reconciles games
    within 48 h of the batch.
  - Binding is anchored to the tweet (binding.ts:19-37).
  - Entries and game-specific PP use only claims bound to that game (reconcile.ts:144-146, 264-265).
  - Dec 6 claims can reach a current game only through PP carry-forward (as the origin, with fewer than 3 team games
    between) or as absence evidence (reconcile.ts:272-297).
  - seed3 (T0 3 days after the items): the replay's 39 claims were unbound, and none was embedded in the 9 entries and
    18 PP decisions written.
- Next: seed4, time-shifted so the gap is Tuesday's (items 9 days before T0, since the DB clock must be >= T0). It holds
  worst-case would-be item claims, bound to the item-day game, run with and without them, plus an on-time run.

## 2026-12-10T02:20Z, L-43 answered on the harness, item-reach gate; L-44 re-plan

- seed4 (scratch l43, kept in batch-1/harness/scratch-tools/l43): seed3 shifted 6 days, so T0 2026-12-09T13:05Z stands
  for Tue 13:05Z with the items 9 days earlier. Stand-in item claims C are bound to the item-day game and eligible. The
  full read ran 3 ways (Tue with C, Tue without C, on time with C), and the harness ran carry-forward on and off.
  - Tue, carry on: C carried into both current games (S4, 1-2 games between). An injury ended a carried unit (S5). After
    3+ games, only a stale end reason (S3). Pregame lines (S1) and a superseded unit (S2) changed nothing; entries never.
  - Tue, carry off: no difference at all.
  - On time: C went into the item-day game's entries and PP, and was carried into the next game.
  - The five items' own handler-made claims on synthetic rows: 39, 0 bound, reach nothing.
  - The harness's "exit 1" on seed4 is bookkeeping only: the simulation ledger is keyed by the real tweet ids. The
    results are saved first.
- itemReach gate (harness 70e779b25): each game the item teams reconcile is recomputed with and without the items'
  claims (deployed reconcileEntry and reconcilePP), and the run fails on any difference. Unit tests 27/27, typecheck 0.
  - End to end on seed4 with C as the items' (LINES_REPLAY_REACH_EXTRA): it flags exactly the 6 PP decisions
    (S3/S4/S5 x2) with carry on, and nothing with carry off or without C.
- L-44: T0 must be on the batch's UTC day strictly after 12:00:00Z. At exactly 12:00 the D+2 game sits at 48 h and is
  excluded. The R form bounds claims, entries, PP, states and projections at T0.
  - Form regenerated at T0 Tue 2026-12-15T12:01Z: 51e21a99…6706. Only the 12 T0 literals differ from the proven form.
  - verify_route_read.py plan: tier 3 only, cap 14 (L-44).
  - Run sheet and plan updated (timeline 12:01 T0, install by 14:00).
- Receipt: results/route-harness/l43-replay-reach-seed4.json 84630ffa. Batch-1 SUMS 95f309ea (92/92); the parent is
  9ed17e07.
- Next: send Chef L-43/L-44 with the L-39 shas. PostgREST scratch: per L-42, delete after the real offline run (now on
  batch day).

## 2026-12-10T02:28Z, L-43 closed, CODEX-HANDOFF written; pausing until Mon Dec 14 (Chef THROTTLE)

- Review fixes:
  - The in-game binder (ppIntake/ppCorroboration:39-51) skips games whose puck drop is after the tweet, so it cannot
    bind a Dec 6 claim to a current game.
  - The REST logs show no read outside LOAD_ORDER.
  - Rule 8a's false stop (item 1's report already present) shows up as a stop in the batch-day offline run, which uses
    the same tick.
- Green batch-day invocation on the real batch-1 dir (new tick), seed3 tier-3 parts: exit 0 for both grants, carry on
  and off; item_reach [] over 9 games; scope 0; carry unproven 0. Without the grant, rule 4 stops after item 1.
- On time vs replay at the Tuesday clock (seed4 + c-ontime): identical decisions (24 = 24, the same 6 reach hits).
- L-43 receipt a8154f2d. CODEX-HANDOFF.md 65023d84 (60 lines), sealed in batch-1 SUMS cc41055c (97/97) as
  ../CODEX-HANDOFF.md. The parent is 9ed17e07 32/32, untouched (reseal.py appends the handoff).
- Chef THROTTLE (03:15Z): only L-43 and the handoff, then pause until Mon Dec 14 unless pinged.
- Open asks, with Chef: the batch day; keeping PostgREST past Monday or rebuilding it; Mac and TJ 12:00-13:40Z; an
  untimed rehearsal read.
- The c15 scratch cluster is stopped next; the scratch l38/l43 dirs stay until Monday.
