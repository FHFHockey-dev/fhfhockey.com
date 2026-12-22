-- 2026-12-17 read-only catalog reconciliation (Chef, TJ #167; receipt
-- ~/fhfh-release-evidence-20261204/chef/cron-inventory-20261217/). Production cron.job reports
-- 84 jobs: 67 active and 17 inactive (17, 234, 251, 275, 277, 278, 280, 281, 308, 319, 327, 330,
-- 370, 371, 372, 376, 408). Appended at the end of the JSON (new since the last snapshot): 398
-- opponent-skater-allowed-refresh, 400 x-timeline-poll, 401 x-timeline-watchdog, 402
-- x-timeline-poll-capture, 408 forge-pregame-hosted-dispatch (inactive), 466 forge-h10-shadow-nightly,
-- 558 forge-served-capture, 559 rankings-daily-publication. Jobs 79 and 393 are no longer in
-- cron.job (unscheduled 2026-10-22 and 2026-10-21); their entries stay below as history.
-- Changed: job 6's route now carries ?dryRun=false; job 278 was paused at this read (active=false
-- since 2026-12-11).
-- 2026-12-19 (K-116; receipt ~/fhfh-release-evidence-20261204/k1/run-resume-278-20261219/, written
-- 15:26Z): job 278 resumed, read back active=true with schedule '15 8 * * 0' and command md5
-- 2de371e1 unchanged. Derived from the 12-17 read plus this one change (no new full read): 68
-- active and 16 inactive. Also scheduled
-- outside pg_cron: 31 Vercel crons (web/vercel.json; 32 at this read) and 1 GitHub Actions schedule
-- (.github/workflows/x-twscrape-fallback.yml, 7,22,37,52 * * * *).

-- 2026-11-24 job 466 forge-h10-shadow-nightly (*/15 8-12 UTC, select forge_v2_private.forge_h10_tick_v1('nightly'))
-- is the FORGE Full-NHL H1-H10 nightly shadow tick, scheduled 2026-11-23 by explicit TJ approval. Each tick
-- signs one dispatch to POST /api/v1/db/forge-h10-shadow; run key nightly:<ET date>, frozen at the 04:00 ET
-- cutoff, so only the 09:00-12:45 UTC ticks belong to that night. The route connects with
-- SUPABASE_DB_POOLER_URL (Supavisor Shared transaction pooler; the direct db.<ref> host is IPv6-only and
-- unreachable from Vercel), else SUPABASE_DB_URL, else POSTGRES_URL. The 2026-11-24 night issued nothing
-- (503 database_url_missing, then ENOTFOUND on a db.<ref> URL); temporary same-day retry jobs ran once each and
-- were removed: 467 at 14:26 UTC (ENOTFOUND), 468 at 14:57 UTC and 469 at 15:18 UTC (both password
-- authentication failed: the saved value carried an older password from a second local pooler line).
-- The variable was re-saved at about 15:24 UTC from the URL proven with select 1, and the next build
-- picks it up.
-- Each failure was caught at the first query, so nothing was written. Evidence: tasks/artifacts/forge-full-nhl-h10-2026-11-23/
-- hosted-packet/PACKET.md and first-night-verify.sql (read-only, run_date=<ET date>).

-- 2026-08-04 local standings timeout-bound correction
-- The scheduled/default update-standings-details?date=all path now resumes from
-- the latest persisted standings date, stops at the regular-season end, and
-- caps each invocation at 14 inclusive dates; `full=true` remains the explicit
-- historical-refresh escape hatch. The schedule, method, owner, and database
-- state are unchanged.

-- 2026-08-02 natural job-392/current-auth receipt
-- The scheduled job-392 run at 2026-08-02T12:00:13.778493Z completed POST
-- HTTP 200/success in 11,603 ms with value-free fields success=true,
-- playersProcessed=0, gamesProcessed=52,151, metricsUpserted=0. This proves
-- current Vault-secret parity without a manual invocation. Separate NST
-- NST_KEY-missing/timeout runtime failures and the natural report's real
-- missing-audit/partial-failure warnings remain open under C0047/7.5.

-- 2026-08-03 read-only catalog reconciliation
-- Production cron.job currently reports 69 jobs: 59 active (54 HTTP and
-- 5 SQL) and 10 inactive (251, 277, 280, 281, 308, 330, 370, 371, 372, 376).
-- The JSON inventory below is the current-state source of truth; job 308 is
-- inactive and distinct horizon-5 job 393 remains active.

-- 2026-10-21 job 393 run-forge-projection-v2-weekly (10:12 UTC, run-projection-v2?horizonGames=5)
-- unscheduled (cron.unschedule(393), by explicit TJ approval via session local_08a0bf1c). No reader
-- consumed horizon-5 rows (the RSO bridge, Start Chart and run-projection-accuracy filter
-- horizon_games = 1); the run competed for the same-date lease with the scheduled pipeline's h1 run
-- and could be selected as the newest succeeded run by horizon-blind readers (fixed in release R15).
-- The pipeline's projection stage projects today and tomorrow at horizon 1. The reference SQL below
-- (10:12 UTC option-A block) restores it if ever needed. Evidence:
-- tasks/artifacts/forge-projection-audit-2026-10-21/REPORT.md section 3 finding 3 and Q2.

-- 2026-10-21 job 278 update-rolling-player-averages moved from daily 08:15 UTC to weekly Sunday
-- 08:15 UTC (cron.alter_job(278, '15 8 * * 0'), by explicit TJ approval in session local_08a0bf1c).
-- The scheduled pipeline recomputes run-1 daily; the bare route's 14-day window never finished
-- inside the function limit (no cron_job_audit row at 08:15Z on any day 10-15..10-21). The weekly
-- pass only revisits late-arriving source days. Rollback: cron.alter_job(278, '15 8 * * *').
-- 2026-10-21 job 329 update-nst-team-stats-all moved from 10:55 UTC to 09:15 UTC
-- (cron.alter_job(329, '15 9 * * *'), same approval) so FORGE team context reads same-day season
-- aggregates in the 10:05-10:55 UTC pipeline window. NST spacing: 08:45 (job 220) -> 09:15 -> 09:55
-- (job 328), each gap >= 10 minutes. Rollback: cron.alter_job(329, '55 10 * * *'). Evidence:
-- tasks/artifacts/forge-projection-audit-2026-10-21/q13-pg-cron-changes.md.

-- 2026-10-04 read-only Yahoo reconciliation: active job 106 and run 177006
-- target update-yahoo-players without a query at 08:40 UTC. Its route receipt
-- is partial; this inventory correction does not establish complete ownership
-- coverage or change the live schedule. Older SQL snippets remain historical.

-- 2026-10-22: job 79 update-nst-gamelog (07:25 UTC) was unscheduled by explicit
-- TJ approval. It was capped at 6 NST URLs per run (a day is 20), failed daily
-- and duplicated the 10:05Z pipeline's upstream_skater_sources step, which
-- fetches the previous day's NST gamelogs. Its 07:25 slot left
-- NST_ACTIVE_DIRECT_CRON_STARTS. Gap repair is a manual /db/runner job.

-- 2026-10-17 read-only reconciliation: job 234 daily-cron-report (21:15 UTC)
-- was intentionally disabled at TJ's request; cron.job reads back
-- active=false and its last run was 2026-10-15 21:15 UTC. The Vercel cron
-- `0 13 * * *` /api/v1/db/cron-report (web/vercel.json) is the sole daily
-- report, so job 234 is no longer an expected run. Live active SQL jobs 394,
-- 396 and 397 (player-forecasts, created by the player-forecast migrations)
-- were absent and are now listed from the same read-only cron.job snapshot.

# ALL CRON JOBS:
```json
[
  {
    "jobid": 1,
    "jobname": "update-line-combinations-job",
    "schedule": "*/25 * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-line-combinations?count=10"
  },
  {
    "jobid": 2,
    "jobname": "update-stats-job",
    "schedule": "*/20 * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/cron/update-stats-cron?count=4"
  },
  {
    "jobid": 3,
    "jobname": "update-teams-job",
    "schedule": "0 0 * * *",
    "run_time_utc": "00:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-teams"
  },
  {
    "jobid": 5,
    "jobname": "update-seasons-job",
    "schedule": "0 1 * * *",
    "run_time_utc": "01:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-seasons"
  },
  {
    "jobid": 6,
    "jobname": "update-players-job",
    "schedule": "0 2 * * *",
    "run_time_utc": "02:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-players?dryRun=false"
  },
  {
    "jobid": 7,
    "jobname": "update-games-job",
    "schedule": "0 3 * * *",
    "run_time_utc": "03:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-games"
  },
  {
    "jobid": 271,
    "jobname": "daily-refresh-nstwgo-matview",
    "schedule": "00 04 * * *",
    "run_time_utc": "04:00 UTC",
    "active": true,
    "method": "SQL"
  },
  {
    "jobid": 233,
    "jobname": "update-yahoo-matchup-dates",
    "schedule": "20 7 * * *",
    "run_time_utc": "07:20 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-yahoo-weeks?game_key=nhl"
  },
  {
    "jobid": 79,
    "jobname": "update-nst-gamelog",
    "schedule": "25 7 * * *",
    "run_time_utc": "07:25 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/db/update-nst-gamelog",
    "verification": "Unscheduled 2026-10-22 (cron.unschedule(79)) by explicit TJ approval after the 10-07..10-18 NST backfill was confirmed. The 10:05Z run-rolling-forge-pipeline upstream_skater_sources step fetches the previous day's NST gamelogs. Rollback: reschedule the same Vault-bearer GET at 25 7 * * *."
  },
  {
    "jobid": 9,
    "jobname": "update-all-wgo-skaters",
    "schedule": "30 7 * * *",
    "run_time_utc": "07:30 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-wgo-skaters?action=all"
  },
  {
    "jobid": 8,
    "jobname": "update-all-wgo-goalies",
    "schedule": "35 7 * * *",
    "run_time_utc": "07:35 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-wgo-goalies?action=all"
  },
  {
    "jobid": 14,
    "jobname": "update-all-wgo-skater-totals",
    "schedule": "40 7 * * *",
    "run_time_utc": "07:40 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-wgo-totals?season=current"
  },
  {
    "jobid": 16,
    "jobname": "update-shift-charts",
    "schedule": "55 9 * * *",
    "run_time_utc": "09:55 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-shifts?action=all"
  },
  {
    "jobid": 248,
    "jobname": "daily-refresh-player-unified-matview",
    "schedule": "50 7 * * *",
    "run_time_utc": "07:50 UTC",
    "active": true,
    "method": "SQL"
  },
  {
    "jobid": 23,
    "jobname": "update-power-play-timeframes",
    "schedule": "55 7 * * *",
    "run_time_utc": "07:55 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/powerPlayTimeFrame?gameId=all"
  },
  {
    "jobid": 24,
    "jobname": "update-line-combinations-all",
    "schedule": "00 8 * * *",
    "run_time_utc": "08:00 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-line-combinations"
  },
  {
    "jobid": 388,
    "jobname": "update-power-play-combinations",
    "schedule": "05 8 * * *",
    "run_time_utc": "08:05 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-power-play-combinations?startDate="
  },
  {
    "jobid": 247,
    "jobname": "update-team-yearly-summary",
    "schedule": "05 8 * * *",
    "run_time_utc": "08:05 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-team-yearly-summary"
  },
  {
    "jobid": 17,
    "jobname": "update-nst-tables-all",
    "schedule": "10 8 * * *",
    "run_time_utc": "08:10 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/Teams/nst-team-stats?date=all"
  },
  {
    "jobid": 278,
    "jobname": "update-rolling-player-averages",
    "schedule": "15 8 * * 0",
    "run_time_utc": "08:15 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-rolling-player-averages"
  },
  {
    "jobid": 43,
    "jobname": "update-standings-details",
    "schedule": "15 8 * * *",
    "run_time_utc": "08:15 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-standings-details?date=all"
  },
  {
    "jobid": 76,
    "jobname": "update-all-wgo-goalie-totals",
    "schedule": "20 8 * * *",
    "run_time_utc": "08:20 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-wgo-goalie-totals"
  },
  {
    "jobid": 390,
    "jobname": "update-game-goal-projections",
    "schedule": "25 8 * * *",
    "run_time_utc": "08:25 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-game-goal-projections?date=all"
  },
  {
    "jobid": 99,
    "jobname": "update-nst-goalies",
    "schedule": "30 8 * * *",
    "run_time_utc": "08:30 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-nst-goalies"
  },
  {
    "jobid": 106,
    "jobname": "update-yahoo-players",
    "schedule": "40 8 * * *",
    "run_time_utc": "08:40 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-yahoo-players"
  },
  {
    "jobid": 220,
    "jobname": "update-nst-current-season",
    "schedule": "45 8 * * *",
    "run_time_utc": "08:45 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-nst-current-season"
  },
  {
    "jobid": 231,
    "jobname": "update-wigo-table-stats",
    "schedule": "50 8 * * *",
    "run_time_utc": "08:50 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/calculate-wigo-stats"
  },
  {
    "jobid": 403,
    "jobname": "update-team-unit-toi-nightly",
    "schedule": "55 8 * * *",
    "run_time_utc": "08:55 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-team-unit-toi?season=20262027&mode=nightly&dryRun=false",
    "auth": "Supabase Vault cron_secret",
    "verification": "Scheduled 2026-11-08 by explicit TJ approval after master 620276ede (#379) was READY and smoke-tested. Adds up to 40 completed games missing from the season's latest team_unit_toi snapshot to that same snapshot; ~70 min after update-shift-charts (07:45). Update the season each new season (409 when the season has no snapshot)."
  },
  {
    "jobid": 251,
    "jobname": "sync-yahoo-players-to-sheet",
    "schedule": "55 8 * * *",
    "run_time_utc": "08:55 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/internal/sync-yahoo-players-to-sheet?gameId=465"
  },
  {
    "jobid": 272,
    "jobname": "daily-refresh-goalie-unified-matview",
    "schedule": "05 9 * * *",
    "run_time_utc": "09:05 UTC",
    "active": true,
    "method": "SQL"
  },
  {
    "jobid": 279,
    "jobname": "update-team-ctpi-daily",
    "schedule": "10 10 * * *",
    "run_time_utc": "10:10 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-team-ctpi-daily"
  },
  {
    "jobid": 365,
    "jobname": "update-team-sos",
    "schedule": "12 9 * * *",
    "run_time_utc": "09:12 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-team-sos"
  },
  {
    "jobid": 283,
    "jobname": "update-team-power-ratings",
    "schedule": "15 10 * * *",
    "run_time_utc": "10:15 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-team-power-ratings",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 389,
    "jobname": "update-nhl-edge-stats",
    "schedule": "25 9 * * *",
    "run_time_utc": "09:25 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-nhl-edge-stats?action=all&limit=1000&concurrency=8"
  },
  {
    "jobid": 364,
    "jobname": "update-goalie-projections-v2",
    "schedule": "30 9 * * *",
    "run_time_utc": "09:30 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/update-goalie-projections-v2"
  },
  {
    "jobid": 381,
    "jobname": "update-player-underlying-stats-yesterday",
    "schedule": "35 9 * * *",
    "run_time_utc": "09:35 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-player-underlying-stats?startDate="
  },
  {
    "jobid": 44,
    "jobname": "update-wgo-teams",
    "schedule": "35 9 * * *",
    "run_time_utc": "09:35 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/run-fetch-wgo-data"
  },
  {
    "jobid": 363,
    "jobname": "ingest-projection-inputs",
    "schedule": "45 9 * * *",
    "run_time_utc": "09:45 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/ingest-projection-inputs"
  },
  {
    "jobid": 305,
    "jobname": "build-forge-derived-v2",
    "schedule": "25 10 * * *",
    "run_time_utc": "10:25 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/build-projection-derived-v2"
  },
  {
    "jobid": 275,
    "jobname": "update-nst-team-daily",
    "schedule": "55 9 * * *",
    "run_time_utc": "09:55 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/db/update-nst-team-daily"
  },
  {
    "jobid": 391,
    "jobname": "update-lineup-deployment-tallies",
    "schedule": "55 9 * * *",
    "run_time_utc": "09:55 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-lineup-deployment-tallies?action=current"
  },
  {
    "jobid": 201,
    "jobname": "daily-refresh-matview",
    "schedule": "0 10 * * *",
    "run_time_utc": "10:00 UTC",
    "active": true,
    "method": "SQL"
  },
  {
    "jobid": 308,
    "jobname": "run-forge-projection-v2",
    "schedule": "05 10 * * *",
    "run_time_utc": "10:05 UTC",
    "active": false,
    "method": "POST",
    "route": "/api/v1/db/run-projection-v2",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 393,
    "jobname": "run-forge-projection-v2-weekly",
    "schedule": "12 10 * * *",
    "run_time_utc": "10:12 UTC",
    "active": false,
    "method": "POST",
    "route": "/api/v1/db/run-projection-v2?horizonGames=5",
    "auth": "Supabase Vault cron_secret",
    "verification": "Old token rejected 401; new token authorized 200; zero-game horizon-5 no-op returned HTTP 200 in 430 ms on production deployment dpl_D8gth3djEPB1JLZ6B2fAL44oETVE"
  },
  {
    "jobid": 394,
    "jobname": "player-forecasts-daily-seed",
    "schedule": "0 10 * * *",
    "run_time_utc": "10:00 UTC",
    "active": true,
    "method": "SQL",
    "command": "select fhfh_internal.invoke_player_forecast_endpoint('/api/v1/player-forecasts/jobs/daily')",
    "verification": "Live cron.job read-only snapshot 2026-10-17 (tasks/artifacts/ops-health-2026-10-17/live-cron-job-2026-10-17.json); SQL wrapper submits the endpoint, so route execution is evidenced only by that endpoint's own audit"
  },
  {
    "jobid": 396,
    "jobname": "player-forecasts-settlement",
    "schedule": "20 * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "SQL",
    "command": "select fhfh_internal.invoke_player_forecast_endpoint('/api/v1/player-forecasts/jobs/settle')",
    "verification": "Live cron.job read-only snapshot 2026-10-17 (tasks/artifacts/ops-health-2026-10-17/live-cron-job-2026-10-17.json); SQL wrapper submits the endpoint, so route execution is evidenced only by that endpoint's own audit"
  },
  {
    "jobid": 397,
    "jobname": "player-forecasts-queue-drain",
    "schedule": "*/5 * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "SQL",
    "command": "select fhfh_internal.invoke_player_forecast_endpoint('/api/v1/player-forecasts/jobs/drain?dryRun=true')",
    "verification": "Live cron.job read-only snapshot 2026-10-17 (tasks/artifacts/ops-health-2026-10-17/live-cron-job-2026-10-17.json); SQL wrapper submits the endpoint, so route execution is evidenced only by that endpoint's own audit"
  },
  {
    "jobid": 318,
    "jobname": "update-season-stats-current-season",
    "schedule": "20 10 * * *",
    "run_time_utc": "10:20 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-season-stats"
  },
  {
    "jobid": 319,
    "jobname": "update-rolling-games-recent",
    "schedule": "25 10 * * *",
    "run_time_utc": "10:25 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/db/update-rolling-games?date=recent",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 321,
    "jobname": "update-sko-stats-full-season",
    "schedule": "30 10 * * *",
    "run_time_utc": "10:30 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-sko-stats"
  },
  {
    "jobid": 323,
    "jobname": "update-wgo-averages",
    "schedule": "35 10 * * *",
    "run_time_utc": "10:35 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-wgo-averages"
  },
  {
    "jobid": 374,
    "jobname": "daily-refresh-player-totals-unified-matview",
    "schedule": "38 10 * * *",
    "run_time_utc": "10:38 UTC",
    "active": true,
    "method": "SQL"
  },
  {
    "jobid": 326,
    "jobname": "rebuild-sustainability-baselines",
    "schedule": "40 10 * * *",
    "run_time_utc": "10:40 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/sustainability/rebuild-baselines",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 376,
    "jobname": "rebuild-sustainability-priors",
    "schedule": "42 10 * * *",
    "run_time_utc": "10:42 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/sustainability/rebuild-priors?season=current",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 370,
    "jobname": "rebuild-sustainability-window-z",
    "schedule": "43 10 * * *",
    "run_time_utc": "10:43 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/sustainability/rebuild-window-z?season=current&runAll=true",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 371,
    "jobname": "rebuild-sustainability-score",
    "schedule": "44 10 * * *",
    "run_time_utc": "10:44 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/sustainability/rebuild-score?season=current&runAll=true",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 327,
    "jobname": "update-predictions-sko",
    "schedule": "45 10 * * *",
    "run_time_utc": "10:45 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/ml/update-predictions-sko"
  },
  {
    "jobid": 372,
    "jobname": "rebuild-sustainability-trend-bands",
    "schedule": "46 10 * * *",
    "run_time_utc": "10:46 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/sustainability/rebuild-trend-bands?runAll=true",
    "auth": "Supabase Vault cron_secret"
  },
  {
    "jobid": 328,
    "jobname": "update-nst-team-daily-incremental",
    "schedule": "55 9 * * *",
    "run_time_utc": "09:55 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-nst-team-daily"
  },
  {
    "jobid": 329,
    "jobname": "update-nst-team-stats-all",
    "schedule": "15 9 * * *",
    "run_time_utc": "09:15 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/Teams/nst-team-stats"
  },
  {
    "jobid": 361,
    "jobname": "run-projection-accuracy",
    "schedule": "30 11 * * *",
    "run_time_utc": "11:30 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/run-projection-accuracy?projectionOffsetDays=0"
  },
  {
    "jobid": 392,
    "jobname": "update-player-trend-metrics",
    "schedule": "0 12 * * *",
    "run_time_utc": "12:00 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/update-player-trend-metrics"
  },
  {
    "jobid": 383,
    "jobname": "game-predictions-forecast-h7",
    "schedule": "35 11 * * *",
    "run_time_utc": "11:35 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/game-predictions/forecast?fromOffsetDays=7&toOffsetDays=7&limit=16&maxRuntimeMs=240000"
  },
  {
    "jobid": 384,
    "jobname": "game-predictions-forecast-h3",
    "schedule": "36 11 * * *",
    "run_time_utc": "11:36 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/game-predictions/forecast?fromOffsetDays=3&toOffsetDays=3&limit=16&maxRuntimeMs=240000"
  },
  {
    "jobid": 385,
    "jobname": "game-predictions-forecast-h1",
    "schedule": "37 11 * * *",
    "run_time_utc": "11:37 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/game-predictions/forecast?fromOffsetDays=1&toOffsetDays=1&limit=16&maxRuntimeMs=240000"
  },
  {
    "jobid": 386,
    "jobname": "game-predictions-forecast-h0",
    "schedule": "38 11 * * *",
    "run_time_utc": "11:38 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/game-predictions/forecast?fromOffsetDays=0&toOffsetDays=0&limit=16&maxRuntimeMs=240000"
  },
  {
    "jobid": 387,
    "jobname": "game-predictions-score-recent",
    "schedule": "40 11 * * *",
    "run_time_utc": "11:40 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/game-predictions/score?startDate="
  },
  {
    "jobid": 104,
    "jobname": "update-pbp",
    "schedule": "51 20 * * *",
    "run_time_utc": "20:51 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/update-PbP?gameId=recent"
  },
  {
    "jobid": 234,
    "jobname": "daily-cron-report",
    "schedule": "15 21 * * *",
    "run_time_utc": "21:15 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/db/cron-report"
  },
  {
    "jobid": 281,
    "jobname": "daily-refresh-team-power-ratings-daily",
    "schedule": "20 8 * * *",
    "run_time_utc": "08:20 UTC",
    "active": false,
    "method": "SQL"
  },
  {
    "jobid": 280,
    "jobname": "update-start-chart-projections",
    "schedule": "40 9 * * *",
    "run_time_utc": "09:40 UTC",
    "active": false,
    "method": "POST",
    "route": "/api/v1/db/update-start-chart-projections"
  },
  {
    "jobid": 277,
    "jobname": "refresh-team-power-ratings-daily",
    "schedule": "15 10 * * *",
    "run_time_utc": "10:15 UTC",
    "active": false,
    "method": "SQL"
  },
  {
    "jobid": 330,
    "jobname": "update-power-rankings",
    "schedule": "00 11 * * *",
    "run_time_utc": "11:00 UTC",
    "active": false,
    "method": "GET",
    "route": "/api/v1/db/update-power-rankings"
  },
  {
    "jobid": 399,
    "jobname": "route-runner-tick",
    "schedule": "* * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "GET",
    "route": "/api/v1/db/route-runner-tick",
    "auth": "Supabase Vault cron_secret",
    "verification": "Scheduled 2026-10-22 by explicit TJ approval after release R21 (master 99c9e56b7, deployment dpl_7ZG28acCKCeHXn7tgL6x5eDEeQEi) was READY and smoke-tested. Calls the route only when a route_runner_jobs row is runnable and no lease is live; idle minutes make no HTTP call."
  },
  {
    "jobid": 404,
    "jobname": "blsh-native-capture",
    "schedule": "5 12 * * *",
    "run_time_utc": "12:05 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/blsh-native-capture",
    "auth": "Supabase Vault cron_secret",
    "verification": "BLSH v6 native capture (direct NST, 2 URLs 22 s apart, one claim per source date). Scheduled 2026-11-16 by TJ approval; jobs 404-407 read back active on 2026-11-18. The raw switch blsh_capture_control.enabled is off, so each firing returns a 200 disabled skip. Registered in NST_ACTIVE_DIRECT_CRON_STARTS and DIRECT_REMOTE_NST_JOBS on 2026-11-19 (review L7)."
  },
  {
    "jobid": 405,
    "jobname": "blsh-native-capture-backup",
    "schedule": "20 12 * * *",
    "run_time_utc": "12:20 UTC",
    "active": true,
    "method": "POST",
    "route": "/api/v1/db/blsh-native-capture",
    "auth": "Supabase Vault cron_secret",
    "verification": "Same route and audit job name as job 404. Reaches NST only when the 12:05 run never claimed the source date; it is not a separate NST start."
  },
  {
    "jobid": 406,
    "jobname": "blsh-native-capture-watchdog",
    "schedule": "50 12 * * *",
    "run_time_utc": "12:50 UTC",
    "active": true,
    "method": "SQL"
  },
  {
    "jobid": 407,
    "jobname": "blsh-native-capture-watchdog-assert",
    "schedule": "52 12 * * *",
    "run_time_utc": "12:52 UTC",
    "active": true,
    "method": "SQL"
  },
  {
    "jobid": 398,
    "jobname": "opponent-skater-allowed-refresh",
    "schedule": "42 9 * * *",
    "run_time_utc": "09:42 UTC",
    "active": true,
    "method": "SQL",
    "command": "refresh materialized view concurrently public.opponent_skater_allowed_by_position"
  },
  {
    "jobid": 400,
    "jobname": "x-timeline-poll",
    "schedule": "*/2 * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "POST",
    "route": "/functions/v1/x-timeline-poll"
  },
  {
    "jobid": 401,
    "jobname": "x-timeline-watchdog",
    "schedule": "*/5 * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "SQL",
    "command": "select public.x_timeline_watchdog()"
  },
  {
    "jobid": 402,
    "jobname": "x-timeline-poll-capture",
    "schedule": "*/5 * * * *",
    "run_time_utc": null,
    "active": true,
    "method": "SQL",
    "command": "select public.x_timeline_capture_poll_runs()"
  },
  {
    "jobid": 408,
    "jobname": "forge-pregame-hosted-dispatch",
    "schedule": "* * * * *",
    "run_time_utc": null,
    "active": false,
    "method": "SQL",
    "command": "select forge_pregame_capture.hosted_tick_v1()"
  },
  {
    "jobid": 466,
    "jobname": "forge-h10-shadow-nightly",
    "schedule": "*/15 8-12 * * *",
    "run_time_utc": null,
    "active": true,
    "method": "SQL",
    "command": "select forge_v2_private.forge_h10_tick_v1('nightly')"
  },
  {
    "jobid": 558,
    "jobname": "forge-served-capture",
    "schedule": "45 12 * * *",
    "run_time_utc": "12:45 UTC",
    "active": true,
    "method": "SQL",
    "command": "select forge_served_capture.fire_v1()"
  },
  {
    "jobid": 559,
    "jobname": "rankings-daily-publication",
    "schedule": "46 13 * * *",
    "run_time_utc": "13:46 UTC",
    "active": true,
    "method": "GET",
    "route": "/api/internal/rankings-daily-publication"
  }
]
```

> **Observed production snapshot (reconciled 2026-07-11):** The active
> dependency chain is WGO teams job 44 at `09:35` → incremental NST team job
> 275 at `09:55` → CTPI job 279 at `10:10` → team power job 283 at `10:15`
> UTC. The separate full NST job 329 remains at `10:55`. Player trends are
> owned by audited POST job 392 at `12:00`. The deployed writer probes passed;
> offseason trend serving remains truthfully blocked on the latest played date.

> **Current command readback (2026-08-01):** Job 392 remains active on
> `0 12 * * *` and uses `POST /api/v1/db/update-player-trend-metrics` with
> `{}` and a 300-second timeout. Its bearer is resolved from Vault
> `cron_secret`; the command preserves the JSON content type and no manual
> cron invocation was used for the publication checkpoint.

## Deploy-safe crons and the daily push blackout

**Daily production push blackout: 10:00–13:50 UTC.** That is 5:00–8:50 a.m. EST, or 6:00–9:50 a.m. EDT from Mar 8, 2027. The jobs are fixed in UTC, so the local times move with daylight saving.
- It replaces the 19:30–07:00 UTC game-night window from Sat Dec 19, 2026 (TJ #168).
- Inside it, a promote can leave a run withheld or refused, because these jobs check the deployed version mid-run:
  - the daily FORGE pipeline (10:05–10:55): a run whose invocations ran different producer closures is not served;
  - the Sustainability score cycle on a qualification date: pages throw when the release changes between them;
  - the Rankings daily publication (13:46) when `RANKINGS_DAILY_PUBLICATION` is not `daily`: an SHA pin.
- **19:30–07:00 UTC was assessed and is deploy-safe:** no game-night job corrupts data when a promote lands mid-run.
- **07:00–10:00 UTC is unassessed.** About 35 daily jobs run then; no one has checked them for promote safety.
- **Still a hard gate at any hour:** a FORGE live per-game run (`forge-live-*` jobs) or hosted dispatch job 408 that is armed. Dormant as of the 2026-12-17 read.

Evidence: `tasks/artifacts/deploy-safe-imports/REPORT.md`.

### Checklist for a new or changed cron

A promote is an atomic switch. A request already running finishes on the old build. The next cron firing, pg_net call or chained request lands on the new one.

1. **One invocation, one committed unit.** Write through a single RPC or transaction, or an idempotent upsert keyed on natural identity. Never delete-then-insert across two calls.
2. **State lives in the database.** Cursors, leases and claims are rows. Nothing that matters exists only in memory or in a request body.
3. **Leases are fenced and self-expiring.** Use an owner token and a TTL just above the function's max duration, so a killed invocation frees its lease without help.
4. **Cross-deployment payloads are N−1 compatible.** If one step hands the next a payload over HTTP, or saves a `next_query`, the new build accepts the previous shape for one release, or pauses rather than fails.
5. **No exact-SHA hard gates on recurring work.** Record the code version as provenance. If a run truly must be single-version, check the version at each step and skip-and-retry on the next tick on a mismatch. Never void.
6. **One-shot triggers get a catch-up sweep.** pg_net never retries, so anything fired once needs a scheduled repair path. Example: job 381 repairs game-end underlying-stats calls at 09:35 UTC.
7. **Migrations expand, then contract.** The schema works with the old and the new code at once. Apply it before the code that needs it, and drop old columns a release later.
8. **Flags and env move with the deploy.** A flag flip is that deploy's risk. Await runtime switches before reading them, and never act on a cold default.
9. **Call the production domain, not `VERCEL_URL`,** and assume any chained call may land on the next build.
10. **State the job's promote class in its doc comment:** safe, safe-if-schema-compatible, or version-gated. A version-gated job needs a line in the blackout notes above.

## Inbound scheduled-route authentication boundary

The machine-checked inventory in `web/lib/cron/cronAuditCoverage.ts` and
`web/__tests__/pages/api/v1/db/cron-audit-wrappers.test.ts` now follows the
2026-08-01 Production readback. The six scheduler deactivations already
recorded by the closed scheduler migration are reflected in the source JSON:

- 54 active HTTP jobs resolve to 48 unique Pages API routes with no missing
  route owner (job 393 is the retained horizon-5 owner for the shared
  projection route formerly used by job 308).
- All 48 active routes use the fail-closed `adminOnly` admin-or-exact-cron
  boundary; the exact-cron-only sheet-sync route is inactive, so zero active
  scheduled routes are unprotected.
- Static non-cron consumers are classified as 5 browser-admin-only routes,
  12 internal-server-only routes, 4 routes with both browser-admin and internal
  callers, and 27 cron-only routes. The manifest names every direct non-cron source
  file so later protection cannot silently break an admin surface or chained
  server call.
- There is no public unauthenticated exception.

The prior 2026-07-30 59-job/52-route contract remains a historical local
publication snapshot; it is not the current Production schedule.

The local rollout is complete after verifying all named browser callers supply
an authenticated admin bearer and all named server callers forward the exact
cron bearer without logging it. Grouped publication must run value-free
missing/invalid 401 and current-auth safe-validation canaries, inspect bounded
runtime errors, and observe the next scheduled audit. If a caller contract fails,
roll back only the final six-route wrapper batch to the preceding deployment; do
not roll back the rotated secret, Vault-backed cron commands, or unrelated
protected routes.



----------------------------------------------------------------------------------
-- Timeline (earliest -> latest)
--
-- - */25 * * * *: update-line-combinations-job
-- - */20 * * * *: update-stats-job
-- - 00:00 UTC / 19:00 EST: update-teams-job
-- - 01:00 UTC / 20:00 EST: update-seasons-job
-- - 02:00 UTC / 21:00 EST: update-players-job
-- - 03:00 UTC / 22:00 EST: update-games-job
-- - 04:00 UTC / 23:00 EST: daily-refresh-nstwgo-matview
-- - 07:20 UTC / 02:20 EST: update-yahoo-matchup-dates
-- - 07:25 UTC / 02:25 EST: update-nst-gamelog
-- - 07:30 UTC / 02:30 EST: update-all-wgo-skaters
-- - 07:35 UTC / 02:35 EST: update-all-wgo-goalies
-- - 07:40 UTC / 02:40 EST: update-all-wgo-skater-totals
-- - 09:55 UTC / 04:55 EST: update-shift-charts (moved 2026-11-12 after explicit approval)
-- - 07:50 UTC / 02:50 EST: daily-refresh-player-unified-matview
-- - 07:55 UTC / 02:55 EST: update-power-play-timeframes
-- - 08:00 UTC / 03:00 EST: update-line-combinations-all
-- - 08:05 UTC / 03:05 EST: update-power-play-combinations
-- - 08:05 UTC / 03:05 EST: update-team-yearly-summary
-- - 08:10 UTC / 03:10 EST: update-nst-tables-all (inactive duplicate)
-- - 08:15 UTC / 03:15 EST: update-rolling-player-averages (Sundays only since 2026-10-21)
-- - 08:15 UTC / 03:15 EST: update-standings-details
-- - 08:20 UTC / 03:20 EST: update-all-wgo-goalie-totals
-- - 08:25 UTC / 03:25 EST: update-game-goal-projections
-- - 08:30 UTC / 03:30 EST: update-nst-goalies
-- - 08:40 UTC / 03:40 EST: update-yahoo-players
-- - 08:45 UTC / 03:45 EST: update-nst-current-season
-- - 08:50 UTC / 03:50 EST: update-wigo-table-stats
-- - 08:55 UTC / 03:55 EST: sync-yahoo-players-to-sheet
-- - 09:05 UTC / 04:05 EST: daily-refresh-goalie-unified-matview
-- - 09:12 UTC / 04:12 EST: update-team-sos
-- - 09:15 UTC / 04:15 EST: update-nst-team-stats-all (moved from 10:55 on 2026-10-21)
-- - 09:25 UTC / 04:25 EST: update-nhl-edge-stats
-- - 09:30 UTC / 04:30 EST: update-goalie-projections-v2
-- - 09:35 UTC / 04:35 EST: update-player-underlying-stats-yesterday
-- - 09:35 UTC / 04:35 EST: update-wgo-teams
-- - 09:45 UTC / 04:45 EST: ingest-projection-inputs
-- - 10:25 UTC / 05:25 EST: build-forge-derived-v2 (moved 2026-11-12 to 10:05, then 2026-11-13 to 10:25 after explicit TJ approval: 10:05 collided with the Vercel rolling-forge pipeline, which also runs the derived build as stage 7)
-- - 09:55 UTC / 04:55 EST: update-nst-team-daily-incremental
-- - 10:00 UTC / 05:00 EST: daily-refresh-matview
-- - 10:05 UTC / 05:05 EST: run-forge-projection-v2
-- - 10:10 UTC / 05:10 EST: update-team-ctpi-daily (after WGO/NST team sources)
-- - 10:12 UTC / 05:12 EST: run-forge-projection-v2-weekly (horizonGames=5, Vault-backed)
-- - 10:15 UTC / 05:15 EST: update-team-power-ratings (after WGO/NST team sources)
-- - 10:20 UTC / 05:20 EST: update-season-stats-current-season
-- - 10:25 UTC / 05:25 EST: update-rolling-games-recent (inactive legacy route)
-- - 10:30 UTC / 05:30 EST: update-sko-stats-full-season
-- - 10:35 UTC / 05:35 EST: update-wgo-averages
-- - 10:38 UTC / 05:38 EST: daily-refresh-player-totals-unified-matview (CONCURRENTLY; moved from 10:41 on 2026-10-17, ops plan P-B)
-- - 10:40 UTC / 05:40 EST: rebuild-sustainability-baselines
-- - 10:42 UTC / 05:42 EST: rebuild-sustainability-priors
-- - 10:43 UTC / 05:43 EST: rebuild-sustainability-window-z
-- - 10:44 UTC / 05:44 EST: rebuild-sustainability-score
-- - 10:45 UTC / 05:45 EST: update-predictions-sko
-- - 10:46 UTC / 05:46 EST: rebuild-sustainability-trend-bands
-- - 11:30 UTC / 06:30 EST: run-projection-accuracy
-- - 11:34 UTC / 06:34 EST: game-predictions-ingest-espn-odds-h0-h7
-- - 11:35 UTC / 06:35 EST: game-predictions-forecast-h7
-- - 11:36 UTC / 06:36 EST: game-predictions-forecast-h3
-- - 11:37 UTC / 06:37 EST: game-predictions-forecast-h1
-- - 11:38 UTC / 06:38 EST: game-predictions-forecast-h0
-- - 11:40 UTC / 06:40 EST: game-predictions-score-recent
-- - 12:00 UTC / 07:00 EST: update-player-trend-metrics (proposed; deploy/runtime probe required)
-- - 12:05 UTC / 07:05 EST: blsh-native-capture (job 404; direct NST, 2 URLs; one-shot per source date; switch off)
-- - 12:20 UTC / 07:20 EST: blsh-native-capture-backup (job 405; same route; 200 skip once 12:05 claimed)
-- - 12:50 UTC / 07:50 EST: blsh-native-capture-watchdog (job 406; SQL; claimed > 10 min -> abandoned_uncertain)
-- - 12:52 UTC / 07:52 EST: blsh-native-capture-watchdog-assert (job 407; SQL; fails the run on a missing or failed date)
-- - 17:34 UTC / 12:34 EST: game-predictions-ingest-espn-odds-h0-h1
-- - 20:51 UTC / 15:51 EST: update-pbp
-- - 21:10 UTC / 16:10 EST: game-predictions-ingest-espn-odds-utc-spillover
-- - 21:15 UTC / 16:15 EST: daily-cron-report (job 234, inactive; last run 2026-10-15)
--
-- Schedule floor
-- - The daily report covers the trailing 24 hours, so evening jobs are reported the next morning.
-- - Current intended final data job: 21:10 UTC / 16:10 EST game-predictions-ingest-espn-odds-utc-spillover.
-- - Current intended report job: 13:00 UTC Vercel cron /api/v1/db/cron-report (web/vercel.json); pg_cron job 234 is inactive.
-- - Direct NST cron starts require at least 10 minutes of separation. The active
--   schedule currently provides a minimum of 15 minutes (08:30 -> 08:45 UTC).
-- - The last NST band start is 09:55 UTC. The next direct NST start is 12:05 UTC
--   (BLSH job 404, 2 URLs); the gap back to 09:55 is 130 minutes and the gap on to
--   08:30 is 1,225 minutes. Its 12:20 backup reaches NST only if 12:05 never claimed
--   the date. No scheduled NST caller (pg_cron or web/vercel.json) starts between
--   11:05 and 12:07 UTC, so the 2 URLs sit alone in every rolling window.
--
-- Gap notes
-- - update-stats-job and update-line-combinations-job are interval jobs and are not part of the daily floor cluster.
-- - update-power-rankings and update-start-chart-projections are intentionally inactive until replacement routes are available.
----------------------------------------------------------------------------------

  ----------------------------------------------------------------------------------
-- NHL Game Prediction Model Pipeline
----------------------------------------------------------------------------------
--
-- Goal: keep each Supabase HTTP GET beneath the Vercel 4m30s ceiling by
-- sequencing small prediction windows instead of running a full slate/backtest
-- in one request. Each prediction request defaults to a 240s internal deadline
-- and should normally finish much faster because it is capped by `limit`.
--
-- Live daily forecast snapshots:
--   11:34 UTC: /api/v1/game-predictions/ingest-espn-odds?fromOffsetDays=0&toOffsetDays=7&maxDates=8
--   17:34 UTC: /api/v1/game-predictions/ingest-espn-odds?fromOffsetDays=0&toOffsetDays=1&maxDates=2
--   21:10 UTC: /api/v1/game-predictions/ingest-espn-odds?fromOffsetDays=-1&toOffsetDays=1&maxDates=3
--   11:35 UTC: /api/v1/game-predictions/forecast?fromOffsetDays=7&toOffsetDays=7&limit=16&maxRuntimeMs=240000
--   11:36 UTC: /api/v1/game-predictions/forecast?fromOffsetDays=3&toOffsetDays=3&limit=16&maxRuntimeMs=240000
--   11:37 UTC: /api/v1/game-predictions/forecast?fromOffsetDays=1&toOffsetDays=1&limit=16&maxRuntimeMs=240000
--   11:38 UTC: /api/v1/game-predictions/forecast?fromOffsetDays=0&toOffsetDays=0&limit=16&maxRuntimeMs=240000
--
-- The odds captures are intentionally repeated because ESPN market availability
-- can change between morning and pregame. Post-start captures still write only
-- rejected source provenance, not model-eligible market snapshots.
--
-- pg_cron owns all four passes. web/vercel.json has no forecast entry: its 11:45 UTC
-- one repeated h0 and was removed. The route caps every pass at 220 s, under the
-- 240 s function limit, whatever maxRuntimeMs asks for.
--
-- These four prediction snapshots are intentionally separate. The repeated prediction
-- rows for a given game become the candlestick source: open, low, high, and
-- final pregame probability. The `sourceAsOfDate` defaults to the request day,
-- so future-game features are cut off at what was knowable when the cron ran.
--
-- Post-result scoring:
--   11:40 UTC: /api/v1/game-predictions/score?startDate={yesterday}&endDate={today}
--
-- Activation SQL now lives in the chronological floor-cluster itinerary below
-- at 11:34, 11:35, 11:36, 11:37, 11:38, 11:40, 17:34, and
-- 21:10 UTC so odds capture, forecast snapshots, and score pass sit beside
-- the rest of the daily schedule.
--
-- Research blind replay / accountability backfill:
--   /api/v1/game-predictions/backtest?seasonId=20252026&trainStartDate=2025-10-07&blindDate=2025-12-31&replayEndDate=2026-04-15&horizonDays=7,3,1,0&maxSimulationDays=3&persist=false
--
-- For the full blind replay, increase `maxSimulationDays` gradually or omit it
-- when running outside the Vercel timeout budget. The route trains on
-- 2025-10-07 through 2025-12-31, then simulates each date forward: it predicts
-- future games from the configured horizons, records the outcome once the
-- simulated date passes the game date, retrains, and continues.
--
-- Use `persist=true` only after a dry run returns expected counts and accuracy
-- behavior. Persisted backtests write aggregate candlestick rows to
-- game_prediction_accountability_games and daily accuracy rows to
-- game_prediction_accountability_daily.
----------------------------------------------------------------------------------

----------------------------------------------------------------------------------
-- Player Underlying Stats Freshness
----------------------------------------------------------------------------------
--
-- Recommended primary path: invoke the dedicated one-game ingest route as soon as
-- your Supabase game-end trigger determines a game is final. This keeps the work
-- bounded to one game, refreshes raw gamecenter inputs plus per-game player
-- underlying summary snapshots, and is the safest way to stay under the 4m30s
-- timeout budget.
--
-- Route:
--   https://fhfhockey.com/api/v1/db/update-player-underlying-stats?gameId={gameId}
--
-- Preferred trigger implementation: keep the existing line-combo webhook intact
-- and add a second trigger on public."lineCombinations" that only fires on the
-- home-team row. Because lineCombinations stores exactly two rows per game
-- (home + away), this guard guarantees one underlying-stats refresh per game.
--
-- CREATE OR REPLACE FUNCTION public.on_new_player_underlying_stats()
-- RETURNS trigger
-- LANGUAGE plpgsql
-- AS $$
-- DECLARE
--   url TEXT := 'https://fhfhockey.com/api/v1/db/update-player-underlying-stats';
--   headers JSONB := '{"Content-Type": "application/json", "Authorization": "Bearer <CRON_SECRET>"}'::jsonb;
--   home_team_id INTEGER;
-- BEGIN
--   SELECT "homeTeamId"
--   INTO home_team_id
--   FROM public."games"
--   WHERE id = NEW."gameId";
--
--   IF home_team_id IS NULL THEN
--     RETURN NEW;
--   END IF;
--
--   IF NEW."teamId" <> home_team_id THEN
--     RETURN NEW;
--   END IF;
--
--   PERFORM net.http_post(
--     url := url || '?gameId=' || NEW."gameId"::TEXT || '&warmLandingCache=true',
--     headers := headers,
--     timeout_milliseconds := 270000
--   );
--
--   RETURN NEW;
-- END;
-- $$;
--
-- DROP TRIGGER IF EXISTS after_player_underlying_stats_insert ON public."lineCombinations";
--
-- CREATE TRIGGER after_player_underlying_stats_insert
-- AFTER INSERT ON public."lineCombinations"
-- FOR EACH ROW
-- EXECUTE FUNCTION public.on_new_player_underlying_stats();
--
-- Recommended safety net: one daily catch-up for yesterday's games only. This is
-- intentionally date-bounded, not full-season, so it stays within the same 4m30s
-- timeout budget and can repair any missed game-end triggers.
--
-- SELECT cron.schedule(
--   'update-player-underlying-stats-yesterday',
--   '35 9 * * *', -- 09:35 UTC / 05:35 ET
--   $$
--     SELECT net.http_get(
--       url :=
--         'https://fhfhockey.com/api/v1/db/update-player-underlying-stats?startDate=' ||
--         to_char((CURRENT_DATE - INTERVAL '1 day')::date, 'YYYY-MM-DD') ||
--         '&endDate=' ||
--         to_char((CURRENT_DATE - INTERVAL '1 day')::date, 'YYYY-MM-DD') ||
--         '&warmLandingCache=true',
--       headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--       timeout_milliseconds := 270000
--     );
--   $$
-- );
--
-- Lineup deployment percentage grid tallies:
--   Refreshes player_lineup_deployment_tallies for the current season after
--   nightly line-combination and power-play-combination repair windows.
--
-- SELECT cron.schedule(
--   'update-lineup-deployment-tallies',
--   '55 9 * * *', -- 09:55 UTC / 05:55 ET
--   $$
--     SELECT net.http_get(
--       url := 'https://fhfhockey.com/api/v1/db/update-lineup-deployment-tallies?action=current',
--       headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--       timeout_milliseconds := 270000
--     );
--   $$
-- );
--
-- New generic incremental catch-up path: when you do not want to hardcode a date
-- window, use the explicit incremental query. It checks Supabase for the latest
-- covered player-summary day, reprocesses that day as a safety overwrite, and
-- then catches up through the latest finished regular-season games in the
-- current season.
--
-- Primary incremental URL:
--   https://fhfhockey.com/api/v1/db/update-player-underlying-stats?incremental=true&warmLandingCache=true
--
-- Summary-only incremental URL:
--   https://fhfhockey.com/api/v1/db/update-player-underlying-summaries?incremental=true&warmLandingCache=true
--
-- Recommended cron shape:
-- - keep the one-game finished-game trigger as the primary freshness path
-- - keep one daily bounded or incremental safety net
-- - use the summary-only incremental URL only as a lower-frequency repair job,
--   not as the primary postgame freshness trigger

<!-- cd web
set -a && source .env.local && set +a
curl -i -sS -m 180 \
  -H "Authorization: Bearer ${CRON_SECRET}" \
  "http://localhost:3000/api/v1/db/update-player-underlying-summaries?incremental=true&warmLandingCache=true" -->


----------------------------------------------------------------------------------
-- 03:00 EST Floor Cluster And Remaining Legacy Holds
----------------------------------------------------------------------------------

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:00 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:00 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-yahoo-matchup-dates',
--     '00 8 * * *', -- 08:00 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-yahoo-weeks?game_key=nhl',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 240000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:10 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:10 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||   16 URLs   |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- WORKING 1/6/26
-- SELECT cron.schedule(
--     'update-nst-gamelog',
--     '10 8 * * *', -- 08:10 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nst-gamelog',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:01 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:01 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-all-wgo-skaters',
--     '01 8 * * *', -- 08:01 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-wgo-skaters?action=all',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:02 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:02 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-all-wgo-goalies',
--     '02 8 * * *', -- 08:02 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-wgo-goalies?action=all',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:04 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:04 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-all-wgo-skater-totals',
--     '04 8 * * *', -- 08:04 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-wgo-totals?season=current',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:15 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:15 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- HISTORICAL STATUS: an earlier probe returned 404. Later production evidence
-- returned HTTP 200; the active inventory above is authoritative. Job 16 now
-- reaches a compatibility adapter, while final ordering, single audit ownership,
-- and cross-provider scheduler ownership remain open under B-DRM NEW 38/49–51.
-- SELECT cron.schedule(
--     'update-shift-charts',
--     '55 9 * * *', -- 09:55 UTC, after projection-input ingestion
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-shifts?action=all',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  07:45 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  02:45 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-rolling-player-averages',
--     '15 8 * * *', -- 08:15 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-rolling-player-averages',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:06 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:06 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'daily-refresh-player-unified-matview',
--     '06 8 * * *', -- 08:06 UTC
--     'REFRESH MATERIALIZED VIEW player_stats_unified;'
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:07 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:07 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-power-play-timeframes',
--     '07 8 * * *', -- 08:07 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/powerPlayTimeFrame?gameId=all',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:08 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:08 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-line-combinations-all',
--     '08 8 * * *', -- 08:08 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-line-combinations',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

-- SELECT cron.schedule(
--     'update-power-play-combinations',
--     '05 8 * * *', -- 08:05 UTC
--     $$
--         SELECT net.http_get(
--             url :=
--               'https://fhfhockey.com/api/v1/db/update-power-play-combinations?startDate=' ||
--               to_char((CURRENT_DATE - INTERVAL '2 days')::date, 'YYYY-MM-DD') ||
--               '&endDate=' ||
--               to_char(CURRENT_DATE::date, 'YYYY-MM-DD'),
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:09 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:09 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||    1 URL    |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-team-yearly-summary',
--     '09 8 * * *', -- 08:09 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-team-yearly-summary',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:30 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:30 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||    4 URLs   |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-nst-tables-all',
--     '30 8 * * *', -- 08:30 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/Teams/nst-team-stats?date=all',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:12 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:12 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-standings-details',
--     '12 8 * * *', -- 08:12 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-standings-details?date=all',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 100000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:14 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:14 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-all-wgo-goalie-totals',
--     '14 8 * * *', -- 08:14 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-wgo-goalie-totals',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:15 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:15 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-game-goal-projections',
--     '15 8 * * *', -- 08:15 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-game-goal-projections?date=all',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:45 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:45 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||   10 URLs   |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-nst-goalies',
--     '45 8 * * *', -- 08:45 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nst-goalies',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:17 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:17 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-yahoo-players',
--     '17 8 * * *', -- 08:17 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-yahoo-players?gameId=465',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:15 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:15 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||    4 URLs   |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-nst-current-season',
--     '15 9 * * *', -- 09:15 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nst-current-season',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:50 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:50 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-wigo-table-stats',
--     '50 8 * * *', -- 08:50 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/calculate-wigo-stats',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:55 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:55 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'sync-yahoo-players-to-sheet',
--     '55 8 * * *', -- 08:55 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/internal/sync-yahoo-players-to-sheet?gameId=465',
--             headers := '{"Authorization":"Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  08:15 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  03:15 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-rolling-player-averages',
--     '15 8 * * *', -- 08:15 UTC
--     $$
--         SELECT net.http_post(
--             url := 'https://fhfhockey.com/api/v1/db/update-rolling-player-averages',
--             body := '{}'::jsonb,
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:05 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:05 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'daily-refresh-goalie-unified-matview',
--     '05 9 * * *', -- 09:05 UTC
--     'REFRESH MATERIALIZED VIEW goalie_stats_unified;'
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:10 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:10 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-team-ctpi-daily',
--     '10 10 * * *', -- 10:10 UTC; WGO 09:35 and NST 09:55 must finish first
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-team-ctpi-daily',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 100000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:11 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:11 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-team-sos',
--     '11 9 * * *', -- 09:11 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-team-sos',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 240000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:15 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:15 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-team-power-ratings',
--     '15 10 * * *', -- 10:15 UTC; WGO 09:35 and NST 09:55 must finish first
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-team-power-ratings',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:13 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:13 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- DISABLED IN PASS 3:
-- Keep this historical schedule snippet only until the legacy route stub
-- and audit artifacts are fully retired.

-- SELECT cron.schedule(
--     'update-team-power-ratings-new',
--     '13 9 * * *', -- 09:13 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-team-power-ratings-new',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:25 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:25 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-nhl-edge-stats',
--     '25 9 * * *', -- 09:25 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nhl-edge-stats?action=all&limit=1000&concurrency=8',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:30 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:30 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-goalie-projections-v2',
--     '30 9 * * *', -- 09:30 UTC
--     $$
--         SELECT net.http_post(
--             url := 'https://fhfhockey.com/api/v1/db/update-goalie-projections-v2',
--             body := '{}'::jsonb,
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 100000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:14 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:14 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-wgo-teams',
--     '14 9 * * *', -- 09:14 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/run-fetch-wgo-data',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 100000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:40 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:40 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- RETIRED IN PASS 3:
-- `update-start-chart-projections` was removed after `/api/v1/start-chart`
-- and the other surviving skater readers were moved to canonical
-- `forge_player_projections`. There is no replacement cron job because the
-- legacy `player_projections` materializer no longer has live readers.

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:45 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:45 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'ingest-projection-inputs',
--     '45 9 * * *', -- 09:45 UTC
--     $$
--         SELECT net.http_post(
--             url := 'https://fhfhockey.com/api/v1/db/ingest-projection-inputs',
--             body := '{}'::jsonb,
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:50 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:50 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- 10:25 UTC (after 09:45 ingestion and 09:55 relationship materialization; off the rolling-forge pipeline's minutes)
-- SELECT cron.schedule(
--     'build-forge-derived-v2',
--     '25 10 * * *', -- 10:25 UTC
--     $$
--         SELECT net.http_post(
--             url := 'https://fhfhockey.com/api/v1/db/build-projection-derived-v2',
--             body := '{}'::jsonb,
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:51 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:51 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Daily xG feature refresh. This uses bounded incremental backfill selection:
-- it only selects past games that have normalized NHL API PBP rows and do not
-- already have persisted xG shot-feature rows for the configured version.
-- SELECT cron.schedule(
--     'update-nhl-xg-shot-features',
--     '51 9 * * *', -- 09:51 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nhl-xg-shot-features?backfill=true&featureVersion=1&parserVersion=1&strengthVersion=1&limit=25&gameBatchSize=1&upsertBatchSize=500',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:52 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:52 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Daily xG prediction refresh. This depends on `NHL_XG_MODEL_ARTIFACT_PATH`
-- being configured in the deployed environment; do not pass local artifact
-- paths through production cron URLs.
-- SELECT cron.schedule(
--     'update-nhl-xg-shot-predictions',
--     '52 9 * * *', -- 09:52 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nhl-xg-shot-predictions?backfill=true&featureVersion=1&predictionType=shot_goal&limit=3000&upsertBatchSize=500',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  09:55 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  04:55 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||    8 URLs   |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-nst-team-daily',
--     '55 9 * * *', -- 09:55 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nst-team-daily',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 100000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:00 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:00 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'daily-refresh-matview',
--     '0 10 * * *', -- 10:00 UTC
--     'REFRESH MATERIALIZED VIEW yahoo_nhl_player_map_mat;'
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:05 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:05 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- 10:05 UTC (after derived tables are built)
-- SELECT cron.schedule(
--     'run-forge-projection-v2',
--     '05 10 * * *', -- 10:05 UTC
--     $$
--         SELECT net.http_post(
--             url := 'https://fhfhockey.com/api/v1/db/run-projection-v2',
--             body := '{}'::jsonb,
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

-- 10:12 UTC option-A weekly owner (approved 2026-07-11; was job 393, UNSCHEDULED 2026-10-21 — see the dated note at the top):
-- - runs after the daily writer's 4m30s ceiling plus buffer
-- - owns only genuine horizon-5 output
-- - uses a separate run id on the same as-of date
-- - must use a Vault-backed Authorization header
-- - job 308 is inactive; distinct horizon-5 job 393 remains active and uses the canonical Vault lookup after the
--   value-free 2026-07-14 rotation/conversion gate
-- - the commented SQL below is reference-only; production job 393 already exists
--
-- SELECT cron.schedule(
--   'run-forge-projection-v2-weekly',
--   '12 10 * * *',
--   $$
--     SELECT net.http_post(
--       url := 'https://fhfhockey.com/api/v1/db/run-projection-v2?horizonGames=5',
--       body := '{}'::jsonb,
--       headers := jsonb_build_object(
--         'Authorization', 'Bearer ' || (
--           SELECT decrypted_secret FROM vault.decrypted_secrets
--           WHERE name = 'cron_secret'
--         ),
--         'Content-Type', 'application/json'
--       ),
--       timeout_milliseconds := 300000
--     );
--   $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:15 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:15 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--   'refresh-team-power-ratings-daily',
--   '15 10 * * *', -- 10:15 UTC
--   $$
--     WITH s AS (
--       SELECT *
--       FROM public.seasons
--       ORDER BY id DESC
--       LIMIT 1
--     )
--     SELECT public.refresh_team_power_ratings(
--       (SELECT startDate FROM s),
--       LEAST(
--         (now() AT TIME ZONE 'America/New_York')::date,
--         (SELECT regularSeasonEndDate FROM s)
--       )
--     );
--   $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:20 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:20 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-season-stats-current-season',
--     '20 10 * * *', -- 10:20 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-season-stats',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:25 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:25 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- DISABLED IN PASS 3:
-- Keep this historical schedule snippet only until the legacy route stub
-- and audit artifacts are fully retired.

-- SELECT cron.schedule(
--     'update-rolling-games-recent',
--     '25 10 * * *', -- 10:25 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-rolling-games?date=recent',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:30 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:30 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-sko-stats-full-season',
--     '30 10 * * *', -- 10:30 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-sko-stats',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:35 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:35 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-wgo-averages',
--     '35 10 * * *', -- 10:35 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-wgo-averages',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:40 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:40 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'daily-refresh-player-totals-unified-matview',
--     '40 10 * * *', -- 10:40 UTC
--     'REFRESH MATERIALIZED VIEW player_totals_unified;'
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:42 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:42 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-baselines',
--     '42 10 * * *', -- 10:42 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/sustainability/rebuild-baselines',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:43 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:43 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-priors',
--     '43 10 * * *', -- 10:43 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-priors?season=current',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:44 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:44 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-window-z-batch-000',
--     '44 10 * * *', -- 10:44 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-window-z?season=current&offset=0&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:45 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:45 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-window-z-batch-250',
--     '45 10 * * *', -- 10:45 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-window-z?season=current&offset=250&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:46 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:46 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-window-z-batch-500',
--     '46 10 * * *', -- 10:46 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-window-z?season=current&offset=500&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:47 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:47 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-window-z-batch-750',
--     '47 10 * * *', -- 10:47 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-window-z?season=current&offset=750&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:48 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:48 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-score-batch-000',
--     '48 10 * * *', -- 10:48 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-score?season=current&offset=0&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:49 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:49 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-score-batch-250',
--     '49 10 * * *', -- 10:49 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-score?season=current&offset=250&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:50 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:50 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-score-batch-500',
--     '50 10 * * *', -- 10:50 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-score?season=current&offset=500&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:51 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:51 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-score-batch-750',
--     '51 10 * * *', -- 10:51 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-score?season=current&offset=750&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:52 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:52 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-trend-bands-batch-000',
--     '52 10 * * *', -- 10:52 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-trend-bands?offset=0&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:53 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:53 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-trend-bands-batch-250',
--     '53 10 * * *', -- 10:53 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-trend-bands?offset=250&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:54 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:54 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-trend-bands-batch-500',
--     '54 10 * * *', -- 10:54 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-trend-bands?offset=500&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:55 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:55 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'rebuild-sustainability-trend-bands-batch-750',
--     '55 10 * * *', -- 10:55 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/sustainability/rebuild-trend-bands?offset=750&limit=250',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  10:56 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  05:56 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-predictions-sko',
--     '56 10 * * *', -- 10:56 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/ml/update-predictions-sko',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:00 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:00 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- DISABLED IN PASS 3:
-- Keep this historical schedule snippet only until the legacy route stub
-- and audit artifacts are fully retired.

-- SELECT cron.schedule(
--     'update-power-rankings',
--     '00 11 * * *', -- 11:00 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-power-rankings',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:05 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:05 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-nst-team-daily-incremental',
--     '05 11 * * *', -- 11:05 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-nst-team-daily',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:20 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:20 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'update-nst-team-stats-all',
--     '20 11 * * *', -- 11:20 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/Teams/nst-team-stats',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:30 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:30 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- SELECT cron.schedule(
--     'run-projection-accuracy',
--     '30 11 * * *', -- 11:30 UTC
--     $$
--         SELECT net.http_post(
--             url := 'https://fhfhockey.com/api/v1/db/run-projection-accuracy?projectionOffsetDays=0',
--             body := '{}'::jsonb,
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:34 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:34 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Pregame market snapshot capture for current-through-seven-day prediction windows.
-- SELECT cron.schedule(
--     'game-predictions-ingest-espn-odds-h0-h7',
--     '34 11 * * *', -- 11:34 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/game-predictions/ingest-espn-odds?fromOffsetDays=0&toOffsetDays=7&maxDates=8',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:35 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:35 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Forecast candlestick pass 1/4: seven-day horizon snapshot.
-- SELECT cron.schedule(
--     'game-predictions-forecast-h7',
--     '35 11 * * *', -- 11:35 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/game-predictions/forecast?fromOffsetDays=7&toOffsetDays=7&limit=16&maxRuntimeMs=240000',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:36 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:36 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Forecast candlestick pass 2/4: three-day horizon snapshot.
-- SELECT cron.schedule(
--     'game-predictions-forecast-h3',
--     '36 11 * * *', -- 11:36 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/game-predictions/forecast?fromOffsetDays=3&toOffsetDays=3&limit=16&maxRuntimeMs=240000',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:37 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:37 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Forecast candlestick pass 3/4: one-day horizon snapshot.
-- SELECT cron.schedule(
--     'game-predictions-forecast-h1',
--     '37 11 * * *', -- 11:37 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/game-predictions/forecast?fromOffsetDays=1&toOffsetDays=1&limit=16&maxRuntimeMs=240000',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:38 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:38 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Forecast candlestick pass 4/4: same-day final pregame snapshot.
-- SELECT cron.schedule(
--     'game-predictions-forecast-h0',
--     '38 11 * * *', -- 11:38 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/game-predictions/forecast?fromOffsetDays=0&toOffsetDays=0&limit=16&maxRuntimeMs=240000',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  11:40 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  06:40 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Post-result scoring pass for the most recent finished window.
-- SELECT cron.schedule(
--     'game-predictions-score-recent',
--     '40 11 * * *', -- 11:40 UTC
--     $$
--         SELECT net.http_get(
--             url :=
--                 'https://fhfhockey.com/api/v1/game-predictions/score?startDate=' ||
--                 to_char((CURRENT_DATE - INTERVAL '1 day')::date, 'YYYY-MM-DD') ||
--                 '&endDate=' ||
--                 to_char(CURRENT_DATE::date, 'YYYY-MM-DD'),
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  17:34 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  12:34 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Afternoon same-day market snapshot capture for nearer pregame odds.
-- SELECT cron.schedule(
--     'game-predictions-ingest-espn-odds-h0-h1',
--     '34 17 * * *', -- 17:34 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/game-predictions/ingest-espn-odds?fromOffsetDays=0&toOffsetDays=1&maxDates=2',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  20:51 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  15:51 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- ACTIVE FINAL DATA JOB
-- SELECT cron.schedule(
--     'update-pbp',
--     '51 20 * * *', -- 20:51 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/update-PbP?gameId=recent',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 100000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  21:10 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  16:10 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Late pregame market snapshot capture with UTC/ET date-spillover coverage.
-- SELECT cron.schedule(
--     'game-predictions-ingest-espn-odds-utc-spillover',
--     '10 21 * * *', -- 21:10 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/game-predictions/ingest-espn-odds?fromOffsetDays=-1&toOffsetDays=1&maxDates=3',
--             headers := '{"Authorization": "Bearer <CRON_SECRET>", "Content-Type": "application/json"}'::jsonb,
--             timeout_milliseconds := 270000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  21:15 UTC  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||  16:15 EST  |||||||||||||||||||||||||||||||||
-- |||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||

-- Historical: job 234 is inactive; the Vercel 13:00 UTC cron is the daily report.
-- SELECT cron.schedule(
--     'daily-cron-report',
--     '15 21 * * *', -- 21:15 UTC
--     $$
--         SELECT net.http_get(
--             url := 'https://fhfhockey.com/api/v1/db/cron-report',
--             headers := '{"Authorization":"Bearer <CRON_SECRET>"}'::jsonb,
--             timeout_milliseconds := 300000
--         );
--     $$
-- );

----------------------------------------------------------------------------------
-- NEED TO ADD
--
-- A-FORGE-DASH production activation patch (applied 2026-07-11; retained as history):
--
-- 1. Deploy the local CTPI/team-power pagination/lookback changes and the
--    audited update-player-trend-metrics POST route.
-- 2. Run one bounded manual probe of each deployed writer and inspect
--    cron_job_audit plus source-date/non-flat output before enabling schedules.
-- 3. Apply the dependency-order changes only after the probes pass:
--
-- SELECT cron.alter_job(
--   job_id := (SELECT jobid FROM cron.job WHERE jobname = 'update-team-ctpi-daily'),
--   schedule := '10 10 * * *'
-- );
--
-- SELECT cron.alter_job(
--   job_id := (SELECT jobid FROM cron.job WHERE jobname = 'update-team-power-ratings'),
--   schedule := '15 10 * * *'
-- );
--
-- SELECT cron.schedule(
--   'update-player-trend-metrics',
--   '0 12 * * *',
--   $$
--     SELECT net.http_post(
--       url := 'https://fhfhockey.com/api/v1/db/update-player-trend-metrics',
--       headers := jsonb_build_object(
--         'Authorization', 'Bearer ' || (
--           SELECT decrypted_secret
--           FROM vault.decrypted_secrets
--           WHERE name = 'cron_secret'
--         ),
--         'Content-Type', 'application/json'
--       ),
--       body := '{}'::jsonb,
--       timeout_milliseconds := 300000
--     );
--   $$
-- );
--
-- Post-activation evidence recorded 2026-07-11:
-- - WGO 09:35 and NST 09:55 finish before CTPI 10:10 and power 10:15.
-- - current `/api/team-ratings` has 32 rows and more than one `trend10` value.
-- - bounded player-trend audit succeeded in 17.33s; offseason window had zero eligible writes.
-- - player-trends/skater-power resolve to latest eligible 2026-05-09 and truthfully block a 64-day fallback.
--
-- Other static dashboard-critical URLs that are not currently scheduled above:
--
-- Core FORGE preflight inputs:
-- - https://fhfhockey.com/api/v1/db/update-seasons
-- - https://fhfhockey.com/api/v1/db/update-teams
-- - https://fhfhockey.com/api/v1/db/update-games
-- - https://fhfhockey.com/api/v1/db/update-players
--
-- Dashboard trend refresh compatibility reader/manual rebuild route:
-- - https://fhfhockey.com/api/v1/trends/player-trends
--
-- Notes:
-- - Sustainability rebuild follow-ups and player_totals_unified refresh are now
--   scheduled above using static cron-safe defaults.

----------------------------------------------------------------------------------
-- Vercel cron safety net (web/vercel.json)
--
-- These jobs cover dashboard-critical FORGE freshness outside Supabase pg_cron.
-- Keep long sustainability rebuilds chunked by offset so each invocation stays
-- under the Vercel function maxDuration.
--
-- 10:05 UTC: run rolling FORGE pipeline, downstream projections included.
-- 10:42 UTC: rebuild sustainability priors with limit=2000.
-- 10:43/10:48/10:53 UTC: rebuild sustainability window-z offsets 0/250/500.
-- 11:00/11:06/11:12 UTC: rebuild sustainability scores offsets 0/250/500.
-- 11:18/11:23/11:28/11:33 UTC: rebuild sustainability trend bands offsets 0/250/500/750.
-- 11:34/17:34/21:10 UTC: capture ESPN market odds snapshots for upcoming NHL predictions.
-- 11:45 UTC: refresh roster-adjusted game predictions.
-- 13:00 UTC: run cron-report.

----------------------------------------------------------------------------------
-- 2026-08-01 post-publication job-392 auth observation
--
-- pg_cron run 148893 submitted job 392 successfully at 12:00 UTC, but the
-- application audit recorded HTTP 401; a later 22:51 UTC invocation also
-- recorded HTTP 401. The command's route/POST/Vault/timeout shape remains
-- correct, but this is not current-secret authorization proof. Keep NEW 9.0
-- open, do not expose or copy credential values, and require an authorized
-- current-auth canary or value-free secret-parity reconciliation before
-- treating job 392 as operationally healthy.

-- 2026-08-01 local auth-contract checkpoint
-- The focused cron authorization suite now passes 7/7 after aligning two
-- stale assertions with the shared fail-closed Unauthorized. response.
-- This local evidence does not resolve the Production job-392 HTTP-401
-- current-secret parity gate; keep NEW 9.0 open and credential values unread.

----------------------------------------------------------------------------------
-- APPLIED 2026-10-22 as job 399 (route-runner-tick), by explicit TJ approval, after release R21
-- (master 99c9e56b7) was READY and smoke-tested. Migration 98 (route_runner tables) applied first.
--
-- Worker for the /db/runner long-run route runner (web/pages/api/v1/db/route-runner-tick.ts).
-- Every minute it calls the worker only when a route_runner_jobs row is runnable and no job holds
-- an unexpired lease, so idle and busy minutes make zero Vercel calls. Each call runs one step of
-- one job (concurrency 1) inside the 240 s maxDuration; the inner routes write their own audits and
-- the tick writes one small cron_job_audit row (job_name route-runner-tick).
-- Prerequisites (met): migration 98 (supabase/migrations/20261022133743_route_runner_tables.sql)
-- and release R21 with the route live. Listed in the JSON inventory above as job 399.
--
-- SELECT cron.schedule(
--   'route-runner-tick',
--   '* * * * *',
--   $$
--     SELECT net.http_get(
--       url := 'https://fhfhockey.com/api/v1/db/route-runner-tick',
--       headers := jsonb_build_object(
--         'Authorization', 'Bearer ' || (
--           SELECT decrypted_secret FROM vault.decrypted_secrets
--           WHERE name = 'cron_secret'
--         )
--       ),
--       timeout_milliseconds := 300000
--     )
--     WHERE EXISTS (
--       SELECT 1 FROM public.route_runner_jobs
--       WHERE status IN ('queued', 'running', 'waiting')
--         AND coalesce(not_before, now()) <= now()
--         AND coalesce(lease_until, now() - interval '1 second') < now()
--         AND expires_at > now()
--     )
--     AND NOT EXISTS (
--       SELECT 1 FROM public.route_runner_jobs WHERE lease_until > now()
--     );
--   $$
-- );
--
-- Rollback: SELECT cron.unschedule('route-runner-tick');
-- Queued jobs stop advancing and keep their next_query; they resume if the job is rescheduled
-- before their expires_at (72 h after creation).
