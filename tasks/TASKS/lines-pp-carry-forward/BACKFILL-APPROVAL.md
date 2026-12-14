# PPCF season backfill: dry run and approval packet

> **DRAFT (2026-12-06).** The dry-run results in this folder (`2026-11-25-ppcf-season-dryrun.json`, `2026-11-25-ppcf-archive-pp-census.json`) are stale: `7b9493a91` added a time-bound no-cue path after they were made. No backfill is decided. The two proposed diffs are records only (their change is already in octoberBranch). The scripts (`web/scripts/ppcf-*.ts`) are drafts; do not run them without a new approved plan.


Prepared 2026-11-25, 4:10 PM EST, by a Claude side session. It is read-only: nothing has been written, committed, pushed or deployed.
The code is the PPCF commit `c33bcedf9` on `octoberBranch`.
- Script: `web/scripts/ppcf-season-dryrun.ts`.
- Raw output: `2026-11-25-ppcf-season-dryrun.json` (same folder).
- Archive census: `web/scripts/ppcf-archive-pp-census.ts`, output `2026-11-25-ppcf-archive-pp-census.json`. Updated 4:25 PM EST: it reuses the frozen Luna archive and adds only reports retained since its cutoff.

## Bottom line

**Under the live rules, a season backfill writes nothing.**
- From the first regular-season game (2026020001, 2026-09-29 21:00 UTC) through 2026-11-25, no retained report qualifies for in-game PP binding.
- So there are 0 bound-claim revisions and 0 next-game PP decisions to write.

Two reports would bind, and only after their sources are re-interpreted:
- **Curtis**, Colorado PP1, game 0356 → 0397. 0397 is tonight, not yet played. The parent session is handling this pair separately.
- **@EddieInTheYard**, Tampa PP1, game 0349 → 0374. 0374 was already played on Nov 22, so writing its decision would be a historical write.

Both stored interpretations (`2026-11-19.1`) have zero units, so neither post ever became a claim. Re-interpretation needs Codex `c0508a4d`, which is not in HEAD.

**Recommendation:** approve no production backfill now.
- Re-run this dry run after re-interpretation lands (see "When to re-run").
- Use the batch plan below only if that re-run shows would-write cases beyond Curtis and Eddie.

## Archive census: every retained numbered-PP report

This census covers the frozen Luna archive plus everything retained since. The archive holds 27,268 rows from six source tables, with retention clock ≤ 2026-11-21 20:04 UTC. The census adds the 2,802 rows those six tables retained after the cutoff, through Nov 25.
- Rows are grouped by original post (12,695 distinct posts).
- A report's time is its original post's own ID clock, never an embedded quote's. 19 numbered-PP reports quote another post; each keeps the outer post's clock.

| Bucket | All | With a penalty cue phrase | Notes |
|---|---:|---:|---|
| Numbered-PP reports in season (from 2026-09-29 21:00Z) | 348 | 6 | 328 from the archive, 20 retained since the cutoff (0 of those 20 have a cue). |
| **Late arrivals** (published before the cutoff, first retained after it) | **0** | 0 | |
| **Original post unverified** (an IFTTT relay whose original ID is unproven) | 251 | 3 | Withheld `original_time_unverified`. A relay's own clock is never the original time. Bruins (Oct 6, via rustymac26) and Avalanche (Oct 10 and Oct 17, via baileyycurtis). |
| **Missing team coverage** (no retained snapshot names a team) | 31 | 0 | |
| **Missing game coverage** (no game for that team on the original's Eastern date) | 26 | 0 | |
| Covered: original post, team and game known | 40 | 3 | |
| … original inside the team's game window (start to +4 h) | 20 | 3 | NJD Nov 9 (`no_specific_clue` / unresolved), TBL Nov 20 (binds if re-interpreted), COL Nov 20 (binds if re-interpreted). |
| … outside the game window | 20 | 0 | |

- The NJD Nov 13 post (`2121034003314810881`) carries the PP list, but its penalty sentence sits in the embedded quote (`2121033710149521799`). Under the outer post's own text it has no cue. Live intake's quoted text joins the two, and it is refused `no_specific_clue` either way.
- The game window is a schedule screen only. Binding uses the live evidence rules.

## Counts (live rules, retained data)

### Retained sources (`line_source_snapshots`)

Scope: accepted rows with a team, from 2026-09-29 21:00 UTC through the 2026-11-25 Eastern game night. Rows were taken in order of original publication.

| Bucket | Count | Reason |
|---|---:|---|
| Source rows scanned | 7,451 | |
| Stored interpretation has an explicitly numbered (PP1/PP2) five-skater PP unit | 79 | |
| … withheld: `no_penalty_cue_phrase` | 79 | `hasPenaltyCuePhrase(text)` is false, so intake never targets the claim. 1 of the 79 also has an untrusted publication-time basis. |
| … eligible (numbered five + cue) | **0** | |
| PP text or PP units, but no numbered five in the stored interpretation | 105 | Withheld: `interpretation_no_numbered_five`. Re-interpretation is needed. |
| … of which the text has a cue phrase | 3 | These are listed in the hypothetical section below. |
| Cross-check: `tweet_projection_reports` in the same window, all interpretation versions | 6,597 | |
| … numbered five | 78 | All 78 are withheld `no_penalty_cue_phrase`. |
| … no numbered five, but a PP list and a cue phrase | 3 | The same 3 posts as the source table above. |
| Not replayable by live intake | 59 | PP-classified rows that are `rejected_ambiguous` or have no team (`projectionReportFromSource` returns null). `lines_ccc` has 1 PP-text row, with no cue. |

### Stored claims (`line_claim_revisions`, `kind = pp`)

Claims exist only from 2026-11-07 onward. Earlier sources are covered by the source table above.

| Bucket | Count | Reason |
|---|---:|---|
| Stored PP claims | 55 | |
| Withheld: fails `qualifiesForPPCorroboration` | 55 | Gate tallies below (one claim can fail several). |
| … `phase_unknown` | 46 | |
| … `identity_unresolved` | 38 | |
| … `no_explicit_unit_number` | 20 | |
| … `phase_pregame` | 8 | |
| … `no_pp_unit` / `players_4` / `players_3` | 3 / 2 / 1 | |
| Only in-game PP claim | 1 | Utah, CatherineBogart, 2026-11-22 03:36:45Z: `identity_unresolved` (Trocheck/Yamamoto `conflicting_membership`). The text "Utah power play late in the third" has no cue phrase either. |
| Eligible | **0** | |

### Write totals

| Bucket | Count |
|---|---:|
| Already present: bound PP claims (`nhl_penalty:` evidence) | 0 |
| Already present: carried PP decisions (`selection.designation = carried`) | 0 |
| Would-write: bound claim revisions | **0** |
| Would-write: next-game PP decisions | **0** |
| With Curtis via the parent's separate replay (needs re-interpretation first) | 1 bound revision (COL PP1, game 0356) + 1 next-game decision (game 0397) |
| If Eddie's source is re-interpreted | 1 bound revision (TBL PP1, game 0349) + 1 historical next-game decision (game 0374, already played) |
| Withheld for the corroboration reasons (`five_not_on_ice`, `clue_match_count:N`, `faceoff_after_publication`, `period_anchor_missing`, `opportunity_end_unknown`, `no_specific_clue`) | 0 |

No retained claim reached `corroborateInGamePP` under the live rules, so none of these corroboration refusals was triggered.

## Would-write list (live rules)

None.

## Hypothetical, not would-write: the 4 covered cue-phrase sources if re-interpreted

**Assumption:** a re-interpretation resolves each `PPn:` name list on the team's own play-by-play roster (a unique surname, or initial plus surname).

Each source was then run through the live `bindInGamePPClaims`, using paced and cached official reports. For a bound result, `reconcilePP` was then run for the team's next game:
- 1 hour before puck drop;
- with next-game identities in the `fetchLineGames` form (`…+00:00`) and the stored claim identity in the NHL form (`…Z`);
- so the `sameScheduleIdentity` fix is exercised.

| Team | Original (UTC) | Game | Unit | Players | Result |
|---|---|---|---|---|---|
| COL | 2026-11-20 02:36:58 | 2026020356 | PP1 | T.J. Hughes, Kadri, Lehkonen, Necas, Toews | **bound**. See the evidence and next-game details below this table. |
| NJD | 2026-11-13 00:13:38 | 2026020303 | PP1 | L. Hughes, Bratt, Brown, Hischier, J. Hughes | withheld `no_specific_clue` |
| NJD | 2026-11-13 00:13:38 | 2026020303 | PP2 | Hamilton, Rodrigues, Evangelista, Meier, Gritsyuk | withheld `no_specific_clue` |
| NJD | 2026-11-09 00:40:26 | 2026020279 | PP1 | "L. Hughes Bratt", Brown, Hischier, J. Hughes | names unresolved (malformed list) |
| NJD | 2026-11-09 00:40:26 | 2026020279 | PP2 | Hamilton, Evangelista, Gritsyuk, Meier, Rodrigues | withheld `no_specific_clue` |
| TBL | 2026-11-20 00:51:18 | 2026020349 | PP1 | Carlson, Point, O'Reilly, Kucherov, Guentzel | **bound**. See the details below this table. |

**COL PP1 (Curtis), bound:**
- Evidence: `nhl_penalty:320`, `nhl_pp_faceoff:315`, `faceoff_before_publication:unverified`.
- Next game: 2026020397 (2026-11-26 02:30Z, not yet played). The `games` table confirms 0397 is COL's next game after 0356.
- Decision: `carried`, "Carried forward from accepted in-game PP evidence".
- **Caveat:** this decision was computed from the bound claim alone. It used no other stored COL claims (absences, Rawal's practice units), no roster memberships and no previous decision. The production result may also carry the practice note or end the carry.

**TBL PP1 (@EddieInTheYard), bound:**
- Evidence: `nhl_penalty:157` (Hyman, hooking), `nhl_pp_faceoff:153`, `faceoff_before_publication:unverified`.
- Next game: 2026020374 (BUF–TBL, 2026-11-22 22:00Z, already played). Decision: `carried`. The same single-claim caveat as Curtis applies.
- A backfill would write a decision for a finished game, so it needs TJ's separate yes for historical next-game writes.
- Original post: https://x.com/EddieInTheYard/status/2123579904235016409. Its clock comes from the post's own ID; this is not a relay.

The posts' original URLs:
- COL: https://x.com/baileyycurtis/status/2123606497813053505
- NJD (Nov 13): https://x.com/InStilettos_NHL/status/2121033710149521799
- NJD (Nov 9): https://x.com/InStilettos_NHL/status/2119590903828430888

**Finding for the PPCF lane (not changed here).** Both NJD posts phrase the penalty as "X was called for slashing/holding against Y".
- `readPenaltyClue` sees two named players and no drawn-by cue, so it reads no clue.
- A rule that treats "against <player>" as drawn-by would be a rule change, so it needs its own approval.

## When to re-run

Re-run the dry run (same command, same cache) after either of these:
- Codex `c0508a4d` lands and a re-interpretation of the 105 `interpretation_no_numbered_five` sources is approved;
- a clue-rule change is approved.

The source scan is 8 pages. NHL reads are needed only for new candidates.

## Batch plan (only if a re-run shows would-write cases)

The plan is sized from the Nov 7 overload, when the processor reprocessed every team on every call:
- about 180 `append_line_decisions` per minute;
- about 1,365 `line_game_state_observations` reads per minute;
- `max_connections` of 60 was saturated twice, while `pg_stat_activity` looked normal.

### Shape
- A one-off script, run from TJ's machine: `ppcf-backfill.ts`, written after approval. It defaults to dry-run; `--apply` must be passed explicitly.
- No cron, route or Vercel invocation.
- The script uses only the normal write paths:
  - `appendLineEvidence(supabase, [boundClaim], [])` for each bound claim revision. It passes no game states, so no `line_game_state_observations` rows are written.
  - `persistLineReconciliation` for the next game, only when that game has not started. It has a game, team, `now` (run time), `carryForward: true`, and a 21-day `claimsSince`.

### Sizing
- **Canary:** up to 3 bound claims (Curtis's, if the parent has not already written it, plus the 2 earliest others). Stop after the canary, read back, and get TJ's go before any batch.
- **Batches:** 5 claims each, run sequentially (concurrency 1).
- **Pacing:** at least 2 s between claims and 60 s between batches.
- **Time window:** daytime Eastern only, with no NHL games in progress. Never on game night.
- **Per-claim database cost:**
  - `appendLineEvidence`: 1 capture upsert, 1 claim upsert, and 1 relation read.
  - `persistLineReconciliation`: 1 team claim read (21 days), 1 latest-decision read (3 small queries), 1 roster read, and 1 `append_line_decisions` call.
  - Expected rate: about 10 requests per claim at 1 claim per 2 s or slower, so at most about 300 per minute in short bursts. Averaged over a 5-claim batch plus its 60 s pause, that is about 50–70 per minute.
  - The Nov 7 rate was about 1,545 per minute, sustained.
- **NHL reads:** from the dry-run disk cache. If a game is missing from it, fetch at most 1 request per 2 s.

### Footprint if re-interpreted sources feed the run
No production claim exists today to upgrade. So a run fed from re-interpreted sources would also append:
- the unbound claim;
- its sibling claims (lines, pairs, PP2);
- the capture;
- possibly state rows.

Ordinary intake binds only games within ±2 days. Older games would need the backfill script to supply the evidence reader and the observed games itself. Re-size the limits above from the re-run's actual counts before approving.

### Idempotency
- A claim's ID is `evidenceKey([unbound id, corroboration])`, and both inserts use `ignoreDuplicates`, so a re-run inserts nothing new.
- `reconcilePP` returns the previous decision unchanged when its fingerprint matches, so a re-run writes no new revision.

### Past next games
- Default: no decision is written for a next game that has already started.
- Writing one would add a carried PP row to a finished game's history. It is a separate yes/no for TJ.
- Frozen entries are never rewritten: `append_line_decisions` raises "Frozen entry requires explicit correction".

### Monitoring
- Before the run, and after each batch, check `query_logs` edge counts per minute for `line_*` paths and for `rpc/append_line_decisions`. Also read `pg_stat_activity`.
- Baseline: the 10 minutes before the canary.

### Stop conditions
Stop the run at once if any of these happens:
- any thrown error, or a `Line evidence changed concurrently` deferral;
- `line_*` edge count per minute above 3× baseline, or above 300;
- more than 30 database connections;
- any Supabase 5xx or timeout;
- a readback that differs from the dry run (claim IDs, next-game designation);
- a game reaches live state during the run.

### Rollback
Line evidence tables are append-only: `reject_line_evidence_mutation` triggers block update and delete. So rollback means superseding rows, not deleting them.

What each batch adds:

| Table | Rows added |
|---|---|
| `line_source_captures` | 0–1 per claim (deduplicated by capture) |
| `line_claim_revisions` | 1 bound revision per claim |
| `line_claim_relations` | 0 (a binding upgrade is not a `mayReplace` relation) |
| `line_pp_decisions` | 0–2 per next game (PP1/PP2 revision +1) |
| `line_entry_revisions` | 0–1 per next game (an expected entry only; frozen entries refuse) |

The script logs every inserted ID to a run file.

Ways to undo the effect:
- **Display only, all teams:** set `LINES_PP_CARRY_FORWARD_ENABLED=false`.
  - From reading the code (untested): `readGameLines` recomputes `reconcilePP` at read time with `carryForward` from the flag (`web/lib/lines/service.ts:223`), so a stored carried decision is not served.
  - This is an env change and needs TJ's approval. A Vercel redeploy of unchanged code is cancelled by the Ignored Build Step, so the change needs the clean-export CLI deploy.
- **Per claim:** append a reviewed retraction claim that targets the bound claim (`relationAuthority: "reviewed"`). Then call `persistLineReconciliation` again, which writes the next PP decision revision without the carry.
  - No tool injects such a retraction today. Build one only if a rollback is ever needed.
- **Physical deletion:** this means turning the trigger off. It is a DBA action, needs its own approval, and is not part of this plan.

### Final catch-up
- After the last batch, re-run this dry run with `--through` set to the run date.
- Any new would-write cases (reports that arrived during the run) go into one final batch under the same limits.
- Stop when the re-run reports 0 would-write cases.

## Queries and fetches used

### Script runs
Both runs were read-only. A proxy blocks insert, upsert, update, delete and rpc. Each query returned at most 1,000 rows, and queries ran one at a time with a 750 ms pause between them.

**Run 1** (21:08 UTC): 11 queries, 0 NHL fetches.
- `games` `id = 2026020001`: 1 row.
- `line_source_snapshots`: 8 pages, 7,451 rows.
  - Columns: `capture_key, snapshot_date, observed_at, tweet_posted_at, game_id, team_id, team_abbreviation, source_url, tweet_id, tweet_url, quoted_*, primary_text_source, classification, nhl_filter_status`, the text columns, `metadata->interpretation`, `metadata->>publicationTimeBasis`.
  - Filters: `tweet_posted_at >= 2026-09-29T21:00:00+00:00 and < 2026-11-27T09:00:00Z`, `nhl_filter_status = accepted`, `team_id not null`.
  - Order: `tweet_posted_at, capture_key`.
- `line_claim_revisions`: `claim_id, payload` where `payload->>kind = pp`; 55 rows.
- `line_pp_decisions`: `payload->selection->>designation = carried`; 0 rows.
  - Positive control (SQL): 686 PP decisions in total, 0 with any selection, 0 carried.

**Run 2** (21:10 UTC): the same 11 queries plus 4 more, and 6 NHL fetches.
- The 4 extra queries:
  - 3 `games` team windows (the team's games from the day before to 21 days after): NJD 11 and 10 rows, COL 10 rows.
  - 1 read of team claims (COL, 21 days) inside `bindInGamePPClaims`.
- The 6 NHL fetches were network requests at least 2 s apart. All returned 200 and are cached under the scratchpad at `nhl-cache/`:
  - `api-web.nhle.com/v1/gamecenter/{2026020279,2026020303,2026020356}/play-by-play`
  - `www.nhl.com/scores/htmlreports/20262027/PL0202{79,303,356}.HTM`
- No NST requests.

**Run 3** (21:14 UTC): the run-2 queries plus 7 `tweet_projection_reports` pages (6,597 rows; `report_key, team_id, published_at, payload->>text, payload->>originalUrl, payload->interpretation->units`; same window; order `published_at, report_key`). That is 21 logged queries plus the binder's claim read.
- NHL: 0 network fetches; all 6 reads came from the disk cache.

**Census run** (21:18 UTC): 8 queries, all one page each.
- One query per table for rows retained after 2026-11-21 20:04Z, through the 2026-11-27 09:00Z bound (2,802 rows), using the archive's retention clocks:
  - `lines_ccc_ifttt_events.received_at`: 116 rows
  - `line_source_ifttt_events.received_at`: 789
  - `x_timeline_shadow_posts.first_seen_at`: 979
  - `social_share_x_posts.received_at`: 6
  - `lines_ccc.observed_at`: 120
  - `line_source_snapshots.observed_at`, excluding `source = tweet_projection`: 792
- `games` ids 2026020001–2026021312: 2 pages (1,000 + 312 rows).
- The archive itself was read from local files, with no production reads. All 27,268 rows were read once to filter for numbered PP.

**Run 4** (the dry run with `--census`): the run-3 queries plus 1 games window for Tampa. 2 new NHL fetches (0349 play-by-play and HTML report); the other 6 came from the cache. Total NHL network fetches across all runs: **8**.

### Orientation queries
There were 20 read-only `execute_sql` SELECTs through the Supabase MCP, run before the script. They checked:
- table sizes and the date range of claims;
- the PP claim kind/phase/binding breakdown;
- daily claim and PP-source counts;
- Curtis's source and interpretation;
- the `games` columns;
- the `line_pp_decisions` positive control.

Each was an aggregate or returned only a few rows. Several aggregates scanned a whole table (at most about 7.5k rows), not in pages.

### Command
From `web/`:

```bash
NODE_PATH=. npx ts-node --transpile-only --compiler-options '{"module":"commonjs","moduleResolution":"node"}' scripts/ppcf-season-dryrun.ts --cache <dir> --out <file.json> --through 2026-11-25
```
