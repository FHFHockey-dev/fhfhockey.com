# Deploy-safe game-night imports: retiring the 19:30Z–07:00Z no-deploy window

Drafted 2026-12-17 (Thu). Offline and read-only: no production reads or writes, no deploys, no env reads. The live pg_cron state comes from Chef's read-only `cron.job` snapshot of Dec 17 (TJ approval #167), cited by path only: `~/fhfh-release-evidence-20261204/chef/cron-inventory-20261217/` (`RESULT.json`, `CRON-LIST-ET.md`). Everything else is from source at worktree base `1a803b77a`. File paths are repo-relative.

## 1. Bottom line

1. **A mid-evening promote corrupts no data today.** Every job and trigger that runs 19:30Z–07:00Z either commits each unit of work atomically or upserts idempotently. Its leases expire on their own, and the next cron run repairs a partial run.
2. **A night split across two builds is harmless.** Each game's ingest commits on its own: one normalization RPC and one stats RPC per game. So a version boundary inside a night is no different from one between two nights. Job #381 (09:35Z) then takes every game of the day through the current build before the 10:05Z FORGE pipeline reads them. It uses the date path, which never sends `skipIfComplete` (`web/pages/api/v1/db/update-player-underlying-stats.ts:241-244`). The normalization receipt must carry the running build's parser fingerprint (`web/lib/supabase/Upserts/nhlRawGamecenter.mjs:1189`). It is marked idempotent only when the stored fingerprint and version are unchanged; otherwise the rows are rewritten at `version + 1` (`:1205-1222`). I did not trace whether a parser change alone forces a new fingerprint. *My reading of the rule's origin:* it first appears as "Avoid … 19:30Z–07:00Z (game-end D3 ingests)" while the D3 per-game ingest gate (`supabase/migrations/20261205120000_underlying_stats_trigger_skip_if_current.sql`) was going out in R′ (`tasks/diaries/2026-12-04-claude-forge-rso.md:90`, main checkout). It was re-affirmed on Dec 11 and Dec 13 without a separate hazard being named.
3. **One evening path is hard-gated on the exact deploy SHA: a FORGE live per-game run.** It is dormant now. The Dec 17 snapshot has no `forge-live-*` jobs and dispatch #408 is inactive. While a run is armed, a promote voids that game's live publication with no retry.
4. **Three small evening risks remain, all bounded:**
   - a one-shot game-end trigger call that fails is not retried until 09:35Z (freshness only);
   - starter-board work handed across deployments stalls for up to 210 s;
   - a route-runner job queued that night can fail if the deploy changes its contract.
5. **This report clears 19:30Z–07:00Z only.** I did not inventory 07:00Z–19:30Z. In passing, the sweeps found tighter release coupling in the morning: the daily FORGE run, the Sustainability score cycle and the Rankings canary (10:05–13:50Z) refuse or withhold on a release change (§4). About 35 daily jobs run 07:00Z–10:00Z and were not assessed. Treat §4 as known hazards, not a cleared map.

**Recommended:** retire the night window after Sat Dec 19, with **no code needed for that**. At night today, only a queued route-runner job is at risk, and the other hard gates are dormant. Adopt the checklist (§6) for new crons, and ship the one-line cold-start fix (fix B) with a routine push. Build the pre-promote check (fix A) when FORGE live or #408 is re-armed, or when TJ wants morning promotes to be routine. Everything else is optional (§5).

## 2. How a promote behaves (the model used below)

- A promote is an atomic alias switch. A request already running on the old deployment finishes there. Every request after the switch lands on the new one. That includes all pg_net calls, because every caller hard-codes `https://fhfhockey.com` (for example `supabase/migrations/20261119230000_forge_live_pregame_run.sql:146`).
- **Vercel crons:** each firing hits whichever deployment is current. A deploy that edits `web/vercel.json` changes the schedule at promote.
- **Env vars and feature flags move with the deployment:** `CRON_SECRET`, `TWEET_PIPELINE_INTERPRETATION_ENABLED`, `PP_STORED_CALCULATION_WRITES_ENABLED` and others. A flag flip is part of the deploy's own risk, whatever the hour.
- **pg_net never retries.** A pg_net timeout only drops the response, and the function keeps running. Duplicates come only from the next scheduled firing.
- **No background work after the response.** No handler on these paths uses `waitUntil` (`web/lib/cron/withCronJobAudit.ts:476-533` writes its audit before it responds), and nothing uses Skew Protection, `x-deployment-id` or `VERCEL_URL` server-side.
- **Instant Rollback is a promote too.** Everything here applies to it.

## 3. Inventory and failure modes, 19:30Z–07:00Z

Classes:
- **SAFE:** idempotent or stateless.
- **SIS (safe if schema-compatible):** safe unless the same release also changes the DB contract the job reads or writes.
- **UNSAFE:** multi-step state, version-coupled payloads, non-idempotent writes or partial batches.

### 3a. Supabase pg_cron → Vercel (live per the Dec 17 snapshot)

| Job | Schedule (UTC) | Handler | Shape and state | Mid-run promote | Class |
|---|---|---|---|---|---|
| #2 update-stats-cron?count=4 | */20 | `web/pages/api/v1/db/cron/update-stats-cron.ts` → `update-stats/[gameId].ts` | Single call. The "cursor" is `statsUpdateStatus.updated`, read through `get_unupdated_games_for_season`. Up to 4 games in parallel. One RPC per game (`persist_complete_game_stats_v1`): advisory lock, upsert, prune, then status, in one transaction (`supabase/migrations/20261113190000_fix_team_goalie_game_stats_placeholders_nullable.sql:243,275-446`) | A game's write is all or nothing. The next run picks up anything not done. If the new build changes the RPC's input shape, the status never advances, so line combinations and the trigger stall for every game that night until fixed. | SIS |
| #1 update-line-combinations?count=10 | */25 | `web/pages/api/v1/db/update-line-combinations/index.ts:162`, `[id].ts:37` | Single call. Picks games with 2 `teamGameStats` and fewer than 2 `lineCombinations` (`index.ts:244-300`). Home and away are separate INSERT … ON CONFLICT RPCs (`20260716112909_add_line_combinations_source_provenance.sql:47-80`) | A partial game is redone next run. If only one side committed before a kill, that row takes the update path and its trigger does not fire again (this happens on any failure, not only at a promote). | SAFE |
| Trigger `after_player_underlying_stats_insert` (home row) | per game, at game end | `web/pages/api/v1/db/update-player-underlying-stats.ts` | One pg_net POST per game, with a 270 s pg_net timeout. Uses the singleton lease: 300 s TTL; callers wait 90 s, then ingest anyway (`web/lib/underlying-stats/underlyingStatsIngestGate.ts:23-24`). Normalization deletes and re-inserts inside one function; summaries and status are upserts. | The call is sent after commit and always lands on the current deployment. **It is never retried.** A 5xx from a bad new build (missing env, wrong `CRON_SECRET`, crash) leaves that game stale until #381 at 09:35Z. #381 takes the date path, which never sends `skipIfComplete` (`:241-244`), so it re-ingests every game of the day. A function killed at 240 s keeps the lease for up to 300 s; later callers wait 90 s, then run without it. | SAFE (data); freshness risk |
| Trigger: PP combinations (both rows) | per game | `web/pages/api/v1/db/update-power-play-combinations/[gameId].ts:502` | A no-op unless `PP_STORED_CALCULATION_WRITES_ENABLED=true` (`:37`). Atomic replace RPC. | None | SAFE |
| Trigger: `after_line_combo_insert` | per game | `web/pages/api/v1/webhooks/on-new-line-combo.ts` | `LINE_COMBO_WEBHOOK_PARKED = true` (`:9`) | None | SAFE |
| #104 update-PbP?gameId=recent | 20:51 | `web/pages/api/v1/db/update-PbP.ts:122` | Yesterday only. Skips games already stored; upserts | Rerun converges | SAFE |
| #3 teams, #5 seasons, #6 players?dryRun=false, #7 games | 00:00, 01:00, 02:00, 03:00 | `update-teams.ts:199-226`, `update-seasons.ts`, `update-players.ts:64`, `update-games.ts:215,285` | Single calls; upserts. Teams prunes surplus rows outside a transaction; players runs roster RPCs in batches of 50 | A partial run is fixed by the next day's run | SAFE (#7: SIS) |
| #399 route-runner-tick | every min | `web/pages/api/v1/db/route-runner-tick.ts`, `web/lib/routeRunner/tick.ts` | Multi-step queue (`route_runner_jobs`): `next_query`, 260 s lease, `kills` up to 3, 72 h expiry. Each step runs in the deployment that claimed it; the cron makes no call when no job is runnable. | The step in flight finishes on the old build and saves `next_query`. The next tick runs the new build against it. If the release changes that route's contract, or drops it from the allowlist, the job fails terminally (`tick.ts:228-235,259-270`). Matters only when an admin has queued a job that night. | UNSAFE if the contract changes |
| #397 player-forecasts drain?dryRun=true | */5 | `web/pages/api/v1/player-forecasts/jobs/drain.ts` | Claim with a 240 s lease. The run idempotency key includes the commit SHA (`web/lib/player-forecasts/orchestration.ts:80-90`) | A retry that straddles a promote writes a second run row. It is a dry run, so there are no outputs. | SAFE |
| #396 player-forecasts settle | :20 | `web/pages/api/v1/player-forecasts/jobs/settle.ts` | Upserts with ignoreDuplicates (`web/lib/player-forecasts/settlement.ts:487,529`) | None | SAFE |
| #271 nstwgo matview, #401 watchdog, #402 poll-capture | 04:00, */5, */5 | SQL only | — | Not affected by deploys | n/a |
| #400 x-timeline-poll | */2 | Supabase Edge Function `/functions/v1/x-timeline-poll` | Writes intake queue tables | Not a Vercel deploy | n/a |

Not registered or paused in prod (snapshot), so not assessed: the player-alias crons, player-forecasts-season-*, #408 forge-pregame-hosted-dispatch, and forge-live per-game jobs.

### 3b. Vercel crons (`web/vercel.json`)

| Route | Schedule (UTC) | Shape and state | Mid-run promote | Class |
|---|---|---|---|---|
| `/api/internal/starter-board` | every min | The dispatcher claims queue jobs with a 210 s lease fenced by owner and version (`supabase/migrations/20260916014510_starter_board_news_queue.sql:83-99`). It POSTs `{job, owner}` to `STARTER_BOARD_WORKER_ORIGIN` + `/api/v1/db/drain-starter-board` (`web/lib/projections/starterBoardQueue.ts:112-126`). It also retries pending line-source events: 6 POSTs, current day, limit 5 (`web/lib/sources/lineSourceIftttReceiver.ts:156-174`). | **The only cross-deployment hand-off.** The old dispatcher's POST lands on the new worker. If the release changes that payload contract or turns the worker's flags off, the job is not finished. Its lease lapses within 210 s and the job is reclaimed. A game whose puck drop passes in that gap is cancelled (`.sql:87-89`), and its last published revision stays. A slate can also carry mixed SHAs, which can lose that slate's validation-registry evidence (`20260916052239_starter_board_validation_registry.sql:68`). Serving is unaffected. | UNSAFE (bounded, self-heals in ≤210 s) |
| `/api/internal/yahoo-live-draft` | every min | 65 s loop, 30 s fenced lease | Suspended until 2027-08-01 (`web/lib/integrations/yahoo/pollPolicy.ts:6-10`) | SIS (idle) |
| `/api/internal/patreon-reconcile` | :11 | Per-account run row; marked stale after 10 min | A killed run blocks that account for 10 min, then recovers | SIS |
| `/api/internal/fantrax-sync` | :17 | 200 s budget; run row per league per hour | Rerun next hour | SIS |
| `/api/internal/espn-sync` | :37 | 240 s lease; cursor saved atomically with `schemaVersion: 1` (`web/lib/integrations/espn/server.ts:796-810`) | Depends on the saved-state shape staying compatible | SIS |
| `/api/v1/game-predictions/ingest-espn-odds` (−1..1) | 21:10 | Append-only snapshots, then provenance upsert | A kill between the two writes leaves yesterday's provenance missing | SIS |
| `/api/v1/db/update-drafted-prospects` | :17 every 2 h | 5 min lease plus a payload cursor, guarded by `latestYear` | `on conflict do nothing`; harmless rerun | SIS |
| `/api/v1/db/replay-player-aliases` | */10 | 5 min lease plus an `afterId` cursor. Chained POSTs to the site origin (`replay-player-aliases.ts:88-126`) | The chained calls cross deployments, so the `reprocess=true` query contract must hold across one release | SIS |
| `/api/v1/db/auto-news-feed-items` | */30 | 3 min inference lease. Player links are deleted then re-inserted, not atomically (`auto-news-feed-items.ts:531-548`) | **Cold-start switch read:** the `alias.grouped` snapshot defaults to OFF (`web/lib/sources/aliasReview/flags.ts:11`), and this path reads it without awaiting a refresh (`web/lib/sources/tweetPlayerEvents.ts:215`). The first run on any fresh instance therefore builds candidates with grouped review off; the next warm run rewrites them back. A promote guarantees one such cold run, but this already happens on every cold start. | SIS + pre-existing bug |

### 3c. GitHub Actions

- `.github/workflows/x-twscrape-fallback.yml`: :07/:22/:37/:52. It posts to a Supabase Edge Function and runs only when `X_TWSCRAPE_SHADOW_ENABLED` is set. Deploy-independent.
- `.github/workflows/rankings-e2e.yml`: `workflow_dispatch` only. Not scheduled.

### 3d. Event-driven pregame lines (no cron of its own)

The FxTwitter poller (Edge Function) writes intake events. The starter-board cron retries pending events into `update-line-sources` / `update-lines-ccc` every minute (§3b). The pregame `lineCombinations` writer (`web/lib/sources/lineSourceLineCombinations.ts:193-215`) runs only when `TWEET_PIPELINE_INTERPRETATION_ENABLED` is not true. When it does run, the game's trigger fires pregame, and at game end #1 skips the game, leaving #381 as the game-end ingest. That is existing behaviour, not a promote effect, except that a release which flips the flag changes it. Promote effect: one retry cycle, self-healing.

### 3e. Version-gated, and evening-capable

| Feature | Gate | Evening? | Promote effect | Live state |
|---|---|---|---|---|
| FORGE live per-game run (`forge-live-capture` / `-publish`) | `live_runs.expected_code_version` must equal the runtime SHA at capture and publish begin (`supabase/migrations/20261119230000_forge_live_pregame_run.sql:166`; publish replaced in `20261120000100_forge_live_signed_verdict.sql:90`). A finish under a different SHA raises `live_run_missing` (`20261119230000…:189`). | Yes. Capture fires before T−66 min and publish before T−2 min. | A promote between arm and publish voids that game's live publication. Each stage job fires once and unschedules itself, so there is no retry (`:136-152`). The run closes `unresolved` at puck drop, and until then no new run can be armed. | **Dormant.** No `forge-live-*` jobs in the Dec 17 snapshot. |
| FORGE hosted pregame dispatch (#408) | `hosted_slates.expected_code_version` → `pin_mismatch` (`20261117215012_forge_pregame_hosted_dispatch.sql:322,333`) | Yes. Every minute, from T−76 min. | A mismatch marks the game ambiguous and stops **the whole slate** until an operator reconciles (`:101-157`). | **Paused** (#408 inactive in the snapshot). |
| BLSH request-context capture | Signed approval bound to `VERCEL_DEPLOYMENT_ID` + SHA (`web/lib/blsh/nativeCaptureV6/requestContextHandler.ts:81-82,199-201`) | Schedule not in repo | `approval_invalid` before the claim; needs a re-signed approval. Even a same-commit rebuild fails. | Unknown. Enabled by an env key. |

## 4. The morning is where release coupling actually lives

TJ should see these before choosing, because dropping the night rule alone does not make every hour safe.

| Window (UTC) | Job | Coupling | Effect of a promote inside it |
|---|---|---|---|
| 08:00–12:45 | #466 forge-h10-shadow-nightly (active in the snapshot) | Records `codeVersion`; refuses only when the SHA is missing | None |
| 10:05–10:55 | Daily FORGE pipeline (9 Vercel invocations) | `forge_runs.git_sha`. Serving health withholds a run whose invocations ran different producer closures (`web/lib/cron/forgeServingHealth.ts:113-126`) | **That day's run is not served** (yesterday's stays) |
| 10:42–11:33 | Sustainability priors / window-z / score / trend-bands | On a qualification day, score pages throw when the release changes between pages (`web/lib/sustainability/naturalScoreCycle.ts:107-108`) | The P6-style dated cycle fails. On ordinary days the drift history resets but nothing is refused. |
| 12:05–12:52 | BLSH capture and watchdogs; #558 forge-served-capture 12:45 (active) | Record only | None |
| 13:46–13:50 | #559 rankings-daily-publication | When `RANKINGS_DAILY_PUBLICATION` is not `daily`, the runtime SHA must equal `RANKINGS_DAILY_PUBLICATION_RELEASE` (`web/lib/rankings/dailyPublicationDispatch.ts:27-31`) | `unapproved_release`, unless the env pin moves with the deploy. In `daily` mode, none. |

## 5. Proposed fixes (smallest first)

| Fix | What | Prevents | Effort | Needs |
|---|---|---|---|---|
| **A. Pre-promote check (when FORGE live / #408 return, or for routine morning promotes)** | One read-only SQL form plus a short checker that returns GO / WAIT with a reason. GO needs all of: no open FORGE live run (`forge_pregame_capture.live_runs` where `terminal_at is null`); no `cron.job` named `forge-live-%`; #408 inactive; no enabled `hosted_slates`; no `route_runner_jobs` in pending or running; not inside 10:00–11:00Z (FORGE daily) or 10:40–11:35Z on a Sustainability qualification date; not 13:40–13:51Z when `RANKINGS_DAILY_PUBLICATION` is not `daily`. SQL cannot see Vercel env, so `RANKINGS_DAILY_PUBLICATION` and `SUSTAINABILITY_QUALIFICATION_DATE` are inputs the operator copies from the dashboard. Without them, the checker blocks those two windows unconditionally. Lives in `tasks/TASKS/cron-operations/` and is rehearsed on PG fixtures. At night today it guards only a queued route-runner job; its value is the morning and any re-armed FORGE live or #408. | Every hard gate in §3e and §4 | 2–3 h | Each run is one production read: TJ's yes per run, or a standing yes for this one read-only form |
| **B. Await the alias switch on the news path (recommended)** | `auto-news-feed-items` awaits `refreshAliasSwitches()` before building candidates, the same pattern `replay-player-aliases.ts:133` already uses. One line plus a unit test. Premise checked: `web/instrumentation.ts` only registers the loader. The snapshot stays OFF until a refresh resolves (`web/lib/sources/aliasReview/flags.ts:11,16-19,37-42`). This route imports no module that awaits it (the `lib/newsFeed.ts:1150` refresh is in the reader path, not here). | Cold-start runs (every promote, and any fresh instance) building news candidates with grouped review OFF and rewriting cards | 30–45 min | Normal gated change; ships with any routine push |
| C. Evening catch-up for lost trigger calls | One pg_cron job, e.g. every 30 min 23:00Z–07:00Z: games that are final today and have no `underlying_stats_summary_status` row get one date-scoped call. Or simply move #381 earlier/add a 03:30Z run. | A lost game-end call leaving a game stale until 09:35Z (freshness only) | 2–3 h plus a prod cron change | TJ yes for the cron |
| D. Route runner: tolerate a contract change | On a `next_query` the new build rejects, pause the job (`status='paused'`, reason) instead of failing it, so an admin can resume. | A queued admin job failing at a promote | 1–2 h | Normal gated change |
| E. Starter-board: keep claim and work on one build | The worker accepts the previous payload version, plus a contract test. **Not** a switch to `VERCEL_URL`, which runs into Deployment Protection. | A ≤210 s stall and lost validation evidence on one slate | 1–2 h | Normal gated change |
| F. FORGE live: skip-and-retry instead of void | On `release_mismatch`, leave the stage job scheduled for one more attempt, so a promote back to the pinned SHA recovers it. Only worth doing when the live pilot resumes. | A voided per-game live publication | 4–6 h plus SQL rehearsal | Migration and TJ yes; defer until FORGE live returns |
| Nit | `underlyingStatsIngestGate.ts:99` comment says the TTL is 120 s; it is 300 s (`:23`) | Confusion | 2 min | Rides B |

**Not recommended:** a global "build-id stamp, skip on version change" for every cron. Nothing in the evening carries state across invocations that a version stamp would protect better than the existing atomic writes and DB leases. A stamp would add skips without fixing anything.

## 6. Deploy-safe checklist for future crons

1. **One invocation, one committed unit.** Write through a single RPC or transaction, or with an idempotent upsert keyed on natural identity. Never delete-then-insert across two calls.
2. **State lives in the database.** Cursors, leases and claims are rows. Nothing that matters exists only in memory or in a request body.
3. **Leases are fenced and self-expiring.** Use an owner token, and a TTL just above the function's max duration. A killed invocation frees its lease without help.
4. **Cross-deployment payloads are N−1 compatible.** If step 1 hands step 2 a payload over HTTP, or saves a `next_query`, the new build must accept the previous shape for one release, or pause rather than fail.
5. **No exact-SHA hard gates on recurring work.** Record the code version as provenance. If a run truly must be single-version, check the version at the start of each step and **skip and retry next tick** on a mismatch; never void.
6. **One-shot triggers get a catch-up sweep.** pg_net never retries, so anything fired once needs a scheduled repair path (like #381).
7. **Migrations expand, then contract.** The schema must work with the old and the new code at the same time. Apply it before the code that needs it, and drop old columns only a release later.
8. **Flags and env move with the deploy.** Treat a flag flip as part of that deploy's risk. Await runtime switches before reading them; never use a cold default.
9. **Call the production domain, not `VERCEL_URL`,** and assume any chained call may land on the next build.
10. **State the job's promote class in its doc comment** (SAFE / SIS / gated), and add a row to the pre-promote check if it is gated.

## 7. Unknowns (production-only, not read)

- Production values of `TWEET_PIPELINE_INTERPRETATION_ENABLED`, `PP_STORED_CALCULATION_WRITES_ENABLED`, `STARTER_BOARD_WORKER_ORIGIN`, `RANKINGS_DAILY_PUBLICATION` and `RANKINGS_DAILY_PUBLICATION_RELEASE`, `SUSTAINABILITY_QUALIFICATION_DATE` and the BLSH approval key.
- Whether the skipIfComplete trigger (`20261205120000`) is live in production. The cron snapshot does not cover triggers.
- pg_net timeouts for jobs #1–#7. They are not in the repo.
- Any database webhooks created in the Supabase dashboard.
- Whether admins queue route-runner jobs on game nights.
- 07:00Z–19:30Z was not inventoried (§1 item 5).
- Which max duration Vercel applies to `update-drafted-prospects`: the file exports 120 and vercel.json says 240.

## 8. Method

- Three read-only research sweeps covered the Vercel crons, the pg_cron jobs and DB triggers, and version-coupled code. I spot-checked their load-bearing citations against source: `underlyingStatsIngestGate.ts:23-24,99`, `routeRunner/tick.ts:228-270`, `player-forecasts/orchestration.ts:80-90`, the starter-board claim SQL `:83-99`, `starterBoardQueue.ts:105-130`, `aliasReview/flags.ts:1-45`, `update-player-underlying-stats.ts:241-244`, `lineSourceIftttReceiver.ts:100-180`, and `lineSourceLineCombinations.ts:193-215`.
- No tests, builds, servers or DB commands were run.
