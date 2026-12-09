# A-R3a and A-R3c without TJ at a machine: the pg_net + Vault route (K-62). Evaluation only; nothing built or run

**Question (Chef, K-62):** can Chef run A-R3c (SPAN1 row 12) and A-R3a (row 10) through the connector, with TJ's yes, using a pg_net request signed from Vault, so that TJ need not be at a terminal on Saturday?

## Short answer

| | Feasible with no new secret or role? | What changes | Main risk | Recommendation |
|---|---|---|---|---|
| **A-R3a** (one NST backfill call) | **Yes** | One connector write form (one `net.http_get`) and a read-only readback of the route's own audit row | Low. It is the same route, query and auth path that cron uses, and the same NST admission | **Build it** (about 2–3 h offline, plus rehearsal) |
| **A-R3c** (106 rows, dry and real, one call at a time) | **Yes, technically** | One connector write form **per route call**, plus a readback per call: about 212 sends and 212 reads, sequenced by Chef | High operational load. A batch would run in parallel (pg_net sends a whole queue concurrently). It also needs a privacy change: Chef would see row lists that today stay in TJ's folder | **Feasible, but only as about 424 sequential connector calls (about 2–4 h of Chef time), with a TJ privacy decision.** Otherwise keep TJ's terminal |

## What already exists in production (from the repository, not read live)

- **Vault holds `cron_secret`.** Production cron functions already send it as `Authorization: Bearer …` through pg_net to `https://fhfhockey.com/api/v1/db/*`. Examples:
  - `20261119230000_forge_live_pregame_run.sql:146`, an `http_get` with `timeout_milliseconds 240000`;
  - `20260716112910_harden_line_combination_trigger_auth.sql`.
- **Both routes accept that bearer.** `utils/adminOnlyMiddleware.ts`: `invokedByCron(authHeader)` uses the service-role client.
  - `update-nst-gamelog.ts:3298` is `adminOnly(withNstJobLifecycle(…))`.
  - `update-rolling-player-averages.ts:1229` is `withCronJobAudit(adminOnly(…))`.
  - The NST job lifecycle has no cron-versus-admin branch (`lib/nst/jobLifecycle.server.ts`), so a pg_net call runs the same code as TJ's `/db` call. Only the audit's `invokedBy`-type fields, if any, differ.
- **So no new secret, Vault entry, role or grant is needed.**
  - The secret is read inside the SQL (`vault.decrypted_secrets where name = 'cron_secret'`) and never returned. Only `request_id` comes back.
  - Chef runs as postgres through the connector, as with WiGO W-29. That pattern sends WiGO's own HMAC secret; here it would be the cron bearer that the crons already use.

**Two production facts can't be confirmed offline.** One bounded read-only connector read would settle both:
1. **Vault's `cron_secret` equals Vercel's current `CRON_SECRET`.** Recent `cron_job_audit` rows from a pg_net-driven job (for example `forge-live-*`) ending `success` would show it, read without reading the secret.
2. **pg_net is running and keeps responses.** A few recent `net._http_response` rows with their status code would show it.

## A-R3a through pg_net

**The form (one `execute_sql`, write: it inserts the pg_net queue row):**
- A guard block raises, sending nothing, unless all of these hold:
  - the role is postgres;
  - the time is outside the NST cron windows (08:30, 08:45, 09:15, 09:55Z, 10:05–10:55Z, 12:05 and 12:20Z) by at least 15 minutes;
  - no `update-nst-gamelog` audit row is running, or ended, in the last 15 minutes;
  - exactly one `cron_secret` exists in Vault;
  - no earlier A-R3a send exists (an `update-nst-gamelog` audit for scope 2026-11-30 since D-day).
- Then it runs `net.http_get('https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30', headers := Bearer <vault cron_secret>, timeout_milliseconds := 300000)`. The route's own deadline is 240 s.
- It returns `request_id` and `sent_at` only.

**The readback (read only), at least 5 minutes later:**
- The newest `update-nst-gamelog` audit row after `sent_at`: status, the scope and the `nstProgress` end state.
- The `net._http_response` row for `request_id`: status code, and the body's `runSummary` or `resume` with the auth header never echoed.

**The checker passes only if** the audit ends `attempts_finished_coverage_unverified` with `unresolvedCount = 0`, and the scope has no `datasetGroup` or `datasetType`. These are PRE-STAGE.md's receipt rules, unchanged.

**Stop rules (unchanged):**
- **A 207 is a continuation:** `resume.request.query` needs its own yes.
- **A timeout:** read the audit; never re-send blindly.

**NST limits:** the same single call as `/db`, 20 URLs (at most 30 with retries), the same admission. Unchanged.

**Rehearsal (offline):**
- A `net` stand-in schema, as WiGO's (`net.http_get` enqueues; a stand-in worker delivers to a mock route and writes `net._http_response`), plus a stand-in `vault.decrypted_secrets` with a dummy secret.
- The mock answers 200, 207 or a timeout, and writes the audit row in the route's shape.
- Cases:
  - the guard refusals: a window, an NST audit running, no secret or two, a second send;
  - the result never carries the secret (grep it);
  - the readback and checker on PASS, 207 and timeout.
- What it cannot prove: production pg_net's timing, and the Vault/Vercel secret equality. That is what the bounded read above covers.

## A-R3c through pg_net

**Why one call per statement:**
- pg_net sends only after the statement's transaction commits, so a statement can't wait for a response.
- A statement that queued several requests would have them sent **concurrently** by the pg_net worker. That breaks "one at a time".
- The memory of the 11-07 Lines P3 overload argues against any parallel rolling rebuilds.

**So each of the about 212 route calls (106 dry, then 106 real) is:**
1. **SEND form `i`:** guard plus one `net.http_get` of row `i`'s exact URL (`ar3c_run.py`'s `urls()`, with `dryRunUpsert=true` on the dry pass).
   - The guard refuses unless row `i-1`'s audit row exists and passed.
   - It looks that row up by URL in `cron_job_audit`, which the route writes itself through `withCronJobAudit`.
2. **READBACK `i`:** the audit row for that URL and the response row, judged by `ar3c_run.py`'s `judge()` logic, moved into a checker.

**What it would cost:**
- About 424 connector calls, sequential, with Chef's turn latency (about 20–40 s each) on top of the 5–10 s route call: **about 2–4 hours of Chef time** on Saturday.
- The gate read after the first real row, the post-check and the restore-on-failure all become connector forms. The restore is a write form under the K-37 pattern; TJ already approved its use, by his A-R2 login.

**What it changes beyond mechanics: privacy.**
- Today, A-R2 answer 3 keeps row images (the list of players and dates, and the route bodies) in TJ's private `$K1_AR3C_DIR`, and Chef sees only checker summaries.
- Through the connector, Chef sees every row and response. **That needs TJ's own decision.**

**Rehearsal:** the same stand-ins as A-R3a, with `mock_route.py` (it already exists in `ar3c/`) behind the worker. Run the whole list both passes, proving:
- the sequence guard (a send whose predecessor is missing or failed is refused);
- the stop on the first failure;
- the gate read after row 1;
- the restore path;
- the post-check equal to `ar3c-pg15/17.txt`'s outcomes.

**A lighter alternative, not recommended for this week:** a temporary database-side sequencer. That means a queue table plus a pg_cron job that sends the next row only after the previous audit row lands. It cuts Chef's calls to a start and a readback, but it is a migration plus a scheduler change, each its own approval, and new code to vet before Saturday.

## Bottom line for TJ

- **A-R3a:** can leave TJ's hands at low risk, with no new secret.
- **A-R3c:** can only leave TJ's hands at about 424 sequential Chef calls and a privacy decision. Without both, **row 12 still needs TJ at his terminal on Saturday** (about 20–40 min of route calls, plus his checks).
