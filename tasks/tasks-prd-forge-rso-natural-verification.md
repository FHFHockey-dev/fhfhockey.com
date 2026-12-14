# Tasks for FORGE and RSO natural verification

## Relevant Files

- [Accepted PRD](TASKS/prd-forge-rso-natural-verification.md) — decision criteria, release pins, budgets and owners.
- [Offline qualification](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/fallback-20261203/QUALIFICATION.md) — retained schedule, synthetic traces and negative controls.
- [Operator contract](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/fallback-20261203/bundle/OPERATOR.md) — sealed entry points, runtime records, five-file evidence binding and receipt handoff.
- [Writer source contract](/Users/tim/Documents/Codex/2026-12-01/forge-reliability-writer/SOURCE-KEYS.md) — source keys, temporal coverage and private recomputation.
- [Dated reader comparator](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/fallback-20261203/bundle/operator-20261203-5631aa41/compare.cjs) — per-key reader checks and witness requirements.

- [Portable client evidence](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/portable-client-fixture/reopen.log) · [UID checks](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/portable-client-fixture/native-custody.log) · [Rejected mount](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/portable-client-fixture/custody.log) — isolated fixture results and mount limitation.

- Dot scratch executable `/workspace/scratch/28bd2529354b/forge-reviewed-amd64-znqm1afv/psql` — Chef-verified target client. [Debian package digest source](https://packages.debian.org/trixie/amd64/postgresql-client-17/download)

- [Chef review](diaries/2026-12-02-codex-four-lane-release.md) — bounded off-Mac transport inventory.

### Notes

- **Retired December 3 edition.** Planning input SHA-256 is `04c92389571d7f41f50623dcd39eb202a8c8c5627756b4c0f6a0928de7d5715b`. At 2026-12-02T01:04:16Z Chef canceled the internal Home reservation for 5631aa41b7c4edc5d94e25a5c071294cbba18030. The retired A window was 12:45–13:00 UTC with last start 12:59:05 UTC. The retired B window was 13:00–13:15 UTC with last start 13:14:00 UTC. Each lacked approval, an active approved claim and evidence of live execution. Physical store contents remain unknown and preserved. Reconcile any evidence of an outstanding physical claim before operational change. Any switch, new date, observation or acceptance needs its own decision. This list grants no access, dispatch, infrastructure change or release authority. [Chef decision](diaries/2026-12-02-codex-four-lane-release.md)
- **Offline checks and edition approval.** Check an existing binding or receipt offline as soon as it is supplied. Use 10.1 for private and sanitized stores, 10.2 for an isolated fixture binding, or 11.1 for the existing December 2 evidence. Reusable custody and toolchain checks in 1.1 can proceed immediately from that evidence. Date selection remains on hold for a separate decision. Edition-bound work in 1.0–6.3 requires a separately approved fresh edition manifest identifying the serving SHA, producer closure and archive/inventory, the forecast and source dates and slates, each phase’s UTC opening, last start and close, and the A-to-B handoff deadline. Live A and B each remain on hold until that phase’s prerequisites pass and it receives its own dated authorization. The sealed December 3 packet and released reader stay intact.
- With an approved manifest, start at 1.1 with named off-Mac custody. The named owners may qualify custody, release and slate, reproducible history and both public reader modes in parallel. The timed handoff must pass before seeking A. Chef integrates the evidence, owns the release and reports to Scout. All observation and private comparison runtime belongs on approved off-Mac infrastructure. Keep raw evidence private.

- **Dec. 2 cloud fixture pass.** Chef used the existing Dot cloud Linux computer. Two synthetic files referencing the accepted A/B pins survived writer exit and a fresh process after reattachment to the same instance. Both paths passed exclusive creation, hard-link publication, file and directory fsync, and SHA-256 readback. The directories share one UID and filesystem. The FORGE Sous could see only the Mac in its environment list and could not act as an independent cloud verifier. No whole-environment teardown or replacement-host recovery was tested. The sealed collector requires `psql`, which was unavailable in the tested runtime. The cloud computer can support further offline filesystem work. Natural observation remains held. [Time, paths, digests and Sous receipt](diaries/2026-12-02-codex-four-lane-release.md#forge-cloud-candidate-check)
- **Retired December 3 schedule and offline evidence.** The retained archive hash matches the PRD. Its [schedule proof](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/fallback-20261203/schedule-proof.json) covers the 12 December 3 forecast games (2026020448–2026020459) and three December 2 source games (2026020445–2026020447). The 24 synthetic traces and control receipts passed offline. Dated deployment and writer evidence were outstanding at cancellation. The reviewed source contract identifies historical inputs but supplies no owner-pinned recovery coordinate or approved acquisition. Daily-only needs a trusted complementary Detailed response, Detailed-only needs a trusted complementary Daily response, and a combined response must independently satisfy both lineage checks. No reviewed record established the complementary December 3 capture path. The archived 12:40 UTC loader ledger and offline replay establish loader behavior only. Public Daily remains open.

## Tasks

- [x] 0.0 Prepare unbound successor-edition inputs. [Template](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/successor-input-template.json) (SHA-256 `ab89c9e04e92c90aa46708d466acd2d669bd97c57ecbd03c2ffd7a2653feb17f`).
  - [x] 0.1 Extract 13 literal column projections from the pinned writer blob and define per-issue freeze, version, cutoff, restore and digest fields. Rebind on release drift.
  - [x] 0.2 Map the five independent records, public-mode branches and simulated late-A time budget. Reuse verified UUID, issue, source-set, Daily-only and late-start controls. Actual custody and timed operator rehearsal remain open.

- [ ] 1.0 Establish whether one edition can produce all four findings before requesting A.
  - [ ] 1.1 First obtain the non-secret binding for an existing pair of receipt stores. Include the absolute paths, retention through worker or instance replacement, the replacement operator’s private-read scope, and an independently routed verifier with sanitized-only access and a separately held digest. Accept storage after a replacement worker recovers the synthetic private bytes and the verifier authenticates the sanitized receipt while access to the private store is denied. Hold if either path lacks recovery or access evidence. Then verify the sealed toolchain including `psql`, a platform operator’s availability for both windows in the approved edition manifest, and secure custody of an existing SELECT-only service for `fyhftlxokyjtpndbkfse` with actual server, role and grant references. The current interactive session establishes availability only at the recorded UTC times. Production reachability and observations each require their applicable authority. If the bindings cannot be substantiated, use this host only for offline fixtures and qualify an existing alternative under the same checks.
  - [ ] 1.2 For the approved fresh edition manifest, the release owner pins the serving SHA, writer installation at scheduled execution, producer closure and archive/inventory to PRD gate 1. Verify the NHL forecast and source slates against the manifest for their respective dates, exact game IDs and counts, home and away teams, and UTC starts. Record the schedule, deployment and writer evidence references and coordinate the serving-deployment hold through Chef. Hold on missing or mismatched evidence.
  - [ ] 1.3 Forecast and data stewards pin an authorized immutable history manifest or separately approved bounded acquisition path. Identify custodian, snapshot/recovery coordinate, observation time, per-issue as-of semantics, required tables/keys, ledger, model and date ranges up to 1,095 days. Specify counts/digests, restore target, retention expiry and delivery deadline. For acquisition, verify operator, read authority, time/size budget and recoverability through delivery. Hold A if any required historic version lacks a reproducible path.
  - [ ] 1.4 Reader owner maps the single RSO GET allowed under a dated A approval to its possible Daily-only, Detailed-only or combined public result. For each supported outcome identify evidence for the complementary public mode on the same edition, SHA, run and revisions. Verify existing retained response provenance or a separately authorized capture path with owner, URL, scope, budget, timing and hash handoff. Hold A if both modes cannot feasibly be witnessed. A loader ledger or offline replay establishes loader behavior only. An extra GET needs its own approval.
- [ ] 2.0 Rehearse the A-to-B handoff before seeking observation approval.
  - [ ] 2.1 After custody is established, actual off-Mac operators, stewards, approver and independent digest custodian use synthetic inputs on the intended storage and channels. Simulate A completing at the A close specified in the approved edition manifest. Recover private A bytes, verify the external receipt hash and assemble scheduler, coordinator, writer, source and issues files with actual field mappings and independent binding pin.
  - [ ] 2.2 Time receipt verification, evidence joins, independent B sign-off and preflight. Require readiness by the manifest’s handoff deadline, at or before B’s last start, with at least 60 seconds remaining before B closes. Demonstrate that a wrong UUID or digest prevents client opening. Record identities, times, durations and hashes. Hold the edition if anyone or any receipt is missing, or a deadline is missing or missed.
- [ ] 3.0 Obtain separate A authority and seal the reader and issuance capture.
  - [ ] 3.1 After tasks 1 and 2 pass, obtain one dated A approval with an A-specific runtime record and independently trusted hash. Bind it to the approved edition manifest, release, closure, project, service, paths and grant/operator/storage/deployment references. Verify the trusted archive hash and inventory and check for a prior A claim. Reserve one attempt between A’s approved UTC opening and last start, with the full sealed capture budget remaining before A closes. Stop by A’s close. Hold on a prior A claim, missing or conflicting bounds, or a missed deadline.
  - [ ] 3.2 Operator uses sealed A once: Start Chart GET, single-day RSO GET, then one repeatable-read read-only issuance SELECT. Limit each GET to 20 seconds/four MiB, no redirect or retry, and DB client to 12 seconds. Verify actual slate, unique successful H1 run and complete issuance. Keep raw bytes, clocks and hashes private, publish sanitized terminal receipt and retain its digest independently. Hold B on failed, partial or ambiguous A.
- [ ] 4.0 Authenticate scheduled origin and capture B within its own authority.
  - [ ] 4.1 B operator recovers A and checks its independent pin. Scheduler steward binds scheduled rolling route, request and time to successful coordinator request, dated scope, operation and child invocation. Writer steward matches operation, invocation, release, time and success to writer UUID. Match that independently obtained UUID to A.
  - [ ] 4.2 Source and issue stewards reconcile the exact IDs and counts of both slates in the approved edition manifest. Attest a disposition for every source game and participants for each game final at cutoff. For every forecast game, attest its issue game ID, revision ID, snapshot game set and individual cutoff on the same full run UUID and release. Pin the five records and field pointers independently, with actual availability times. Stop before client opening on missing records, timing or mismatch.
  - [ ] 4.3 After successful A and 4.1–4.2, obtain a separate dated B approval with a B-specific runtime record bound to the same approved edition manifest and an independently trusted hash. Claim once between B’s approved UTC opening and last start, with at least 60 seconds remaining before B closes. Stop by B’s close. Hold on a prior B claim, missing or conflicting bounds, or a missed deadline. Run one read-only repeatable-read transaction, date digest plus 50 datasets in order, 30,000 rows/dataset plus overflow sentinel, under 32 MiB, one-second lock waits, 12 seconds/statement, 60 seconds/client. Withhold on timeout, overflow or missing/reordered output. Preserve private bytes and deliver sanitized terminal receipt and independent digest.
- [ ] 5.0 Reconcile writer and reader findings privately; owners may work concurrently once their inputs are sealed.
  - [ ] 5.1 Forecast owner reconciles official appearance keys, WGO receipts/values, NST eligibility, lineup, play/shift and rolling/support rows through H1 player/team/goalie outputs, revision snapshots, reads, cutoffs and output hashes. Account for every expected key and withholding reason.
  - [ ] 5.2 Restore 1.3 history privately under its own scope, separate from B’s 51 results. Check digest, model, coverage, versions and cutoff visibility. Recompute on an isolated copy and compare materialized keys and values. Hold writer acceptance on expiry, unrecoverable history, unresolved warning or discrepancy.
  - [ ] 5.3 Reader owner compares exact public bytes for Start Chart, Daily and Detailed to issuance across all issued candidates and uniquely mapped planning players on scheduled teams. Match values, exclusions, cutoffs, revisions and allowed uses. Require Start Chart issue linkage, public Daily run watermark and public Detailed captured-input watermark. Record loader ledger and replay separately.
  - [ ] 5.4 For a missing public mode, validate any independently retained same-edition response, including URL, time, digest and lineage. Preserve positive findings and hold missing ones. For Daily-only, document the captured admission/serving reason; if policy prevents Detailed, send the product decision to Chef for relay to TJ through Scout. No forced mode, cross-edition substitution or unauthorized extra request.
- [ ] 6.0 Close the evidence record and hand the deployment back.
  - [ ] 6.1 Sanitized-only verifier checks both receipts against separately trusted hashes and matching stages, date, release and run. Private owners sign findings. Chef records denominators, evidence references and four verdicts. Require four positives and zero unexplained gaps for acceptance. Capture status alone leaves acceptance open.
  - [ ] 6.2 On interruption or expiry, stop, preserve claims and partial/terminal evidence, and record the last completed gate. A claim without terminal evidence is unknown and spent. Before any competing deployment change, observation owner explicitly hands back the dated SHA or cancels remaining stages with UTC time, owner, claim states and evidence. Chef records Sustainability’s acknowledgement and reports it to Scout. Expiry alone leaves handback outstanding.
  - [ ] 6.3 On drift or lapse, retain this edition’s verdicts, invalidate the affected dated attempt and require a separately approved fresh edition manifest before any further observation. Pin the schedule, release, closure, revised bounds and archive. Reuse only still-applicable offline proof, repeat custody and feasibility checks and secure fresh A and B approvals.

  - [x] 6.4 Chef explicitly canceled the December 3 internal reservation. See the dated decision above.

2026-12-02T01:28:36Z — [Transferred synthetic receipt](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/verifier-yf36d3_1/synthetic-receipt.json), 428 bytes, SHA-256 `5eeae7725960e4648b045bdcc60138a2b69d40ae3cd510d38dad5e113bd6734b`. Strict base64 and seven allowed fields passed. Changing the final newline to one space yielded `40ce434bdfe1612ea8e5286dcaf1893852b233338b1fd9693c3f7741825eeda4` and failed digest equality. Only sanitized bytes arrived. Replacement recovery, distinct-identity ACLs and direct cloud store access remain unverified. Chef reports cloud libpq 17.12 parsed a fixture DSN in an empty environment; the sealed collector requires executable psql. Neither psql nor an offline installer was available, and the sandbox refused a synthetic local Unix socket before any query.

- [x] 7.0 Qualify the existing isolated Linux fixture client and two-principal storage control.
  - [x] 7.1 Package and reopen the relocated ARM64 client.
  - [x] 7.2 Exercise owner recovery and a distinct verifier on the native fixture volume.

Colima Linux ARM64 fixture only. Cached image af083ef64d04 supplied psql 15.8, libpq, glibc 2.39 with matching Nix loader, readline and transitive libraries. Archived client reopened at a different path with isolated PATH against disposable PostgreSQL; exact -XqAtw -v ON_ERROR_STOP=1 file and stdin forms passed, stdout was 42 and 51 respectively, SQL failure propagated and the shortened wall deadline killed the test client. Native anonymous volume recovered private bytes after writer exit (UID 105); UID 65534 read sanitized bytes and got EACCES opening private bytes. Both readers exited and volume was removed. Colima host bind mount FAILED the same denial test. Worker replacement on Dot, distinct storage principals, retention and its executable mount/ABI remain open. No real claims.

- [x] 8.0 Screen the prepared client against Dot. Chef verified Linux x86_64, glibc 2.41, with no ARM emulator/binfmt, OCI runtime or cached matching client. The ARM64 artifact is ineligible.
- [x] 9.0 Time the local Linux two-principal synthetic handoff. From simulated late A, publishing A and copying five prepared records took 0.0858 s, UID 65534 verification took 0.1117 s, and fresh UID 105 recovery plus sealed join checks took 0.1475 s. Total to mechanical readiness was 0.3569 s within 840 s. The verifier received EACCES on private bytes. Bad pin and wrong UUID refusals took 0.1267 s together. Native volume removed after replay. [Measured receipt](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/portable-client-fixture/timed-handoff/receipt.json)
- [x] 10.0 Acquire and launch the reviewed Dot amd64 client. Chef receipt, 2026-12-02T01:52:48.033308Z. The 2,066,524-byte Debian amd64 package matched SHA-256 53466b127f3f6e95c7a30352db7fcdd7b83d2143a03efbdcd005032b5047aa83 before scratch extraction. Executable SHA-256 4bfe28d58501807a3363442a4986890c9b450620cfb99307f1afb1a230996232. Empty-environment version reported PostgreSQL 17.12 (Debian 17.12-0+deb13u1), and help parsed the pinned flags. AF_UNIX creation/bind returned errno 1 before any query or TCP attempt. No system install, credentials or retry. Separately, Chef replayed the ARM64 archive on clean Debian without preinstalled Nix or psql: UID 65534 obtained file output 42 and stdin output 51, with SQL error propagation and private database-file denial.
- [ ] 10.1 Independently qualify persistent private and sanitized stores across actual worker replacement with distinct principals. Tasks 2.1–2.2 still require measured real steward availability and separately timed owner approval on the intended host. Production SELECT and per-phase window authority remain separately gated; December 3 remains canceled.

- [ ] 10.2 Obtain an approved disposable fixture transport supported on Dot. Verify SQL file/stdin, errors, timeouts and applicable TLS/CA validation on the target. Task 10.1 separately gates replacement custody and operator evidence; production grants and future edition approvals remain outstanding.
- [x] 10.3 Chef checked the available off-Mac fixture configurations on December 2. The one listed Dot computer contained the reviewed client and storage fixture. Its FORGE paths, fixture-specific environment keys and advertised tools supplied no named transport to an isolated PostgreSQL fixture. The retained Linux container recipe requires a Unix socket. No connection was attempted. Task 10.2 now needs the nonsecret locator, isolation evidence and allowed operation for an existing supported fixture. [Inventory scope](diaries/2026-12-02-codex-four-lane-release.md#forge-fixture-transport-inventory)

Task 10.2 remains open. The target inventory found no approved fixture binding. Local container replacement passed on a native volume only. [Transport and custody readback](/Users/tim/Documents/Codex/2026-12-01/forge-rso-offline-decision/portable-client-fixture/task-10.2-transport-readback.json)

- [x] 11.0 Adjudicate retained December 2 cron briefing. [Per-game and derived verdicts](diaries/2026-12-02-codex-forge-rso-natural-verification.md#december-2-cron-briefing-adjudication).
- [ ] 11.1 Inspect the per-game commits, FORGE issue reads and standalone job 305 invocation independently as each original arrives. [December 2 recovery paths](#december-2-recovery-paths)

- [x] 11.1a Chef reproduced the synthetic issue-time, full run ID and derived-output checks. All ten assertions passed. Historical attribution still needs the original commits, issue snapshot and job 305 manifest. [Verified output](/Users/tim/fhfh-release-evidence-20261202/forge-historical/result.txt)

### December 2 recovery paths

Serving revision `5631aa41b7c4edc5d94e25a5c071294cbba18030`. All three games and job 305 remain open.

- **Game recovery.** Use the four original route audits to attribute the reported game IDs and request clocks. For each of `2026020439`, `2026020442` and `2026020444`, match the historical normalization version and PBP/shift IDs, versions and hashes to committed player and team summary keys and digests through 13:00:48.572 UTC. These writes occur separately. The normalization row is overwritten and `completed_at` records transaction start. An exact commit time requires the transaction’s commit record. [Write order](https://github.com/FHFHockey-dev/fhfhockey.com/blob/5631aa41b7c4edc5d94e25a5c071294cbba18030/web/pages/api/v1/db/update-player-underlying-stats.ts#L237-L284) · [Normalization fields](https://github.com/FHFHockey-dev/fhfhockey.com/blob/5631aa41b7c4edc5d94e25a5c071294cbba18030/supabase/migrations/20261109034000_gamecenter_normalized_v2_shift_dedupe.sql#L983-L1011)
- **FORGE input consumption.** The writer saved a `forge-run-inputs-v1` transcript only when both effective flags, `STARTER_BOARD_CAPTURE_ENABLED` and `STARTER_BOARD_COMPUTE_ENABLED`, were true, the calculation finished without timing out and the snapshot insert succeeded. Each unset flag inherited `START_CHART_GAME_REVISIONS`. Find `93502f51…` by its full UUID in the retained `player_forecast_source_observations`. Match the read result and receive time to the snapshot cutoff and, for a published issue, its `input_snapshot_id`. An omitted upstream version needs an independent as-of match. The 10:15 UTC creation clock and uncaptured outputs cannot reconstruct those reads. [Flag resolution](https://github.com/FHFHockey-dev/fhfhockey.com/blob/5631aa41b7c4edc5d94e25a5c071294cbba18030/web/lib/projections/starterBoardFlags.ts#L4-L10) · [Capture switch](https://github.com/FHFHockey-dev/fhfhockey.com/blob/5631aa41b7c4edc5d94e25a5c071294cbba18030/web/lib/projections/run-forge-projections.ts#L491-L505) · [Snapshot write](https://github.com/FHFHockey-dev/fhfhockey.com/blob/5631aa41b7c4edc5d94e25a5c071294cbba18030/web/lib/projections/run-forge-projections.ts#L580-L625)
- **Standalone job 305.** Start with the matching `cron_job_audit` row. Its `details.response` preview is capped at 4,000 characters. If `details.responseTruncated` is true, use the retained full HTTP response from that invocation. An independently frozen empty eligible queue establishes an empty scope. For a processed game, an invocation-linked idempotent RPC receipt with matching fingerprints and verified outputs establishes unchanged output. A missing eligible key in a complete committed manifest establishes missing output. The zero count alone leaves all three possibilities open. [Audit preview](https://github.com/FHFHockey-dev/fhfhockey.com/blob/5631aa41b7c4edc5d94e25a5c071294cbba18030/web/lib/cron/withCronJobAudit.ts#L433-L470) · [Per-game receipt](https://github.com/FHFHockey-dev/fhfhockey.com/blob/5631aa41b7c4edc5d94e25a5c071294cbba18030/web/lib/projections/derived/projectionDerivedPersistence.ts#L278-L302)

### December 4 Claude Chef takeover (offline; lane `forge-rso`)

- [x] 12.0 **Dec 4 failed ingest and derived v2, offline.** The Dec 4 briefing's "8 failures" are the report's alert cap (`MAX_UNSCHEDULED_ALERTS`). [Report](/Users/tim/fhfh-release-evidence-20261204/forge-rso/REPORT.md)
  - **2026020456** at 10:06:45Z is the 500 summary-busy row. Raw capture and normalization committed. The team phase never ran.
  - **2026020451 and 2026020448** are 502 raw-capture BUSY rows. Neither summary phase ran.
  - **BUSY** is a capture statement losing `pg_try_advisory_xact_lock`.
  - **Summaries are not FORGE inputs.**
  - **2026020446** has no retained record. No Dec 3 briefing exists.
  - **Derived v2 zero rows** fits three paths: empty queue, idempotent or skipped. One audit row decides it.
- [x] 12.1 `C-read-proposal.sql` was run once, read-only, via the Supabase connector after the project returned to ACTIVE_HEALTHY. TJ approved it on Dec 4, and the lane ran it under a one-time connector exception. Results: job 381 fully ingested the Dec 3 slate; the ~10:06Z trigger fan-out was redundant, with 11 BUSY and no FORGE-input impact; derived v2 was on path P1 (an empty queue, a false positive). [Receipt](/Users/tim/fhfh-release-evidence-20261204/forge-rso/C-run/RUN.md)
- [x] 12.2 **Offline TLS verify-full** passed: Mac libpq 17.11, 7/7; relocated Linux ARM64 15.8, 6/6. The receipt verifier and the two-principal check passed. None of this is a second machine.
  - Per TJ on Dec 4, **10.2 stays open** until a new edition is approved.
- [x] 12.3 **D4, the derived-v2 empty-queue skip.** Committed to `octoberBranch` as `af96c06c2` (2 files, vitest 14/14), TJ-approved Dec 4. The briefing reports `derived_queue_empty` as an intentional skip instead of UNKNOWN. It ships with the next release, after Sustainability S2.

### FORGE · D3: per-game underlying-stats trigger skips games that are already current (Chef F-2)

- [x] **Production half (database).** Migration `20261205120000_underlying_stats_trigger_skip_if_current.sql` (`1743dbc6…6ac7`) was applied 2026-12-04 ~21:29:30Z.
  - Applied by Chef, TJ-approved ("Checks, then apply if both pass"), as one `execute_sql` transaction. Receipts are in `forge-rso/D3-run/`.
  - Pre-checks (21:29:13Z): `service_role` has `rolbypassrls = t`. The trigger function hash (rtrim) was `04fe6a2d…5381`, equal to the repository definition.
  - Post-check (21:29:53Z):
    - RLS is forced on both new tables;
    - the lease row is empty;
    - the 3 functions are `service_role`-only;
    - the trigger URL carries `&skipIfComplete=true`;
    - the trigger is still attached and enabled;
    - the function hash (rtrim) is `d808578f…34e0`.
  - **Until the route half ships, nothing changes.** The live route ignores the new query key, so the 10:06Z fan-out still ingests every game, and the BUSY/502 risk from Dec 4 remains.
- [ ] **Route half (web) — next release, after Sustainability S2 reaches master; Chef orders releases.**
  - Patches:
    - `forge-rso/D3-patch/d3-core.patch`, `4902b721425ad0dc4becbfe77bb1e1288b73012b38ad77edf6a80d0617c1bca7`: the route, `playerStatsSummaryRefresh.ts`, `teamStatsSummaryRefresh.ts`, the new `underlyingStatsIngestGate.ts` and its test, and the migration file.
    - `forge-rso/D3-patch/d3-briefing-test.patch`, `da99e286e865091e2a00bed42ef708af3e24f6b05620f38ec98844dfc1ca75e8`: the `cron-report.test.ts` case only.
  - Pre-merge (offline):
    - Dry-run both patches on the then-current HEAD. Both applied clean on `9cb2b4f4` (checked Dec 4, 16:49 EST), and none of the target files changed since base `af96c06c`.
    - `cron-report.test.ts` has another lane's uncommitted edits. The briefing patch applies to them with a 1-line offset.
    - Focused Vitest:
      - `update-player-underlying-stats.test.ts` (29);
      - `underlyingStatsIngestGate.test.ts` (11);
      - `cron-report.test.ts` (131).
    - The total is 171/171. Chef reran it independently, also 171/171.
    - `npm run typecheck`, reading the exit code: expect 0.
  - **Known red, not caused by D3.** `supportedBaselineMigration.test.ts` already fails at HEAD: 185 migrations against a 156-row registry. With D3 it is 186. The registry row to add when the registry is brought current is in DESIGN §9.
  - **Pre-release (read-only, optional).** The function hash (rtrim) is still `d808578f…34e0`, and both tables exist. A different hash means someone changed the trigger after D3: stop and diff.
  - **Post-release acceptance.** Do this the first morning after the deploy, from existing records only. Do not invoke the route.
    - Job 381 (09:35Z) writes `underlying_stats_summary_status` rows for that slate's games.
    - In the 10:06Z trigger fan-out, those games' `cron_job_audit` rows show `skipped` with `reason: "underlying_stats_current"`, not 500 summary-busy or 502.
    - The Daily Cron Report counts them under `auditSkipped`, with no `FAIL`.
    - Afterwards the lease row's owner is null.
  - Bounded read for the acceptance. Use 3 statements, read-only. Replace `D` with the slate's UTC run date:

    ```sql
    select status, details->>'statusCode' as code, count(*) from public.cron_job_audit
     where job_name = '/api/v1/db/update-player-underlying-stats'
       and run_time >= timestamptz 'D 10:00Z' and run_time < timestamptz 'D 10:30Z'
     group by 1, 2 order by 1, 2;
    select count(*), min(summaries_completed_at), max(summaries_completed_at)
      from public.underlying_stats_summary_status where summaries_completed_at >= timestamptz 'D 09:00Z';
    select lease_owner, lease_expires_at from public.underlying_stats_ingest_lease;
    ```

  - **A game that finishes late or is corrected later** still ingests. It goes through under the single-holder lease: TTL 300 s, 90 s wait, then fail-open. It is not skipped.
- [ ] **Rollback, if ever needed.** Use `forge-rso/D3-patch/ROLLBACK-20261205120000.sql`.
  - Guard: the function hash (rtrim) must be `d808578f…34e0` before running it.
  - Acceptance:
    - the hash (rtrim) is `04fe6a2d…5381`;
    - both tables and all 3 functions are gone;
    - the trigger is still attached.
  - The route half fails open without the database objects, so the two halves can be rolled back in either order.
- [ ] **Migration history (optional tidy-up).** The migration is not in `supabase_migrations.schema_migrations`. A later `supabase db push` will re-apply it, and that is a verified no-op: on PG15 and PG17 the hash stays the same and marker rows are kept (`D3-patch/rehearsal/hash-check.json`). A history-only repair is optional: `supabase migration repair --status applied 20261205120000`, with approval.
