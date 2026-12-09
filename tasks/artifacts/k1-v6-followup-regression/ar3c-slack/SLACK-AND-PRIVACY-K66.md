# A-R3c: slack inside span 1, and what Chef would see (K-66)

Offline. Times are UTC. ET is UTC-5, which is the Mac's zone today.

## The deadline

**Span 1 ends Sun Dec 13 08:15Z (3:15 a.m. ET),** at job 278's weekly rewrite. The usable end is **08:00Z (3:00 a.m. ET)**, because nothing K1 runs inside Sunday 08:00–09:30Z (the A-R3c runner's own guard).

By 08:00Z these must be done, in order:
1. **A-R3c**, the rolling-row rebuilds (the step this note is about).
2. **A-R4:** the G-R2c gate, the build, PRE, REC, and a RECORDED readback at least 60 s after REC.
3. **A-R5**, the E2 publish of D\*.
4. **A-R6**, the readback.
5. **A-R7**, the retire, as row 14 already says.

## The facts that set the slack

**1. D\* stays Dec 11 for every start from Sat 11:05Z to Sun 08:00Z.**
- D\* is the latest completed hockey day whose daily receipts are complete.
- Dec 11's receipts land in Saturday's 10:05–10:55Z run.
- Dec 12's land in Sunday's 10:05–10:55Z run, after the span ends.
- So no slip inside span 1 changes D\*. `G-R2-CONNECTOR-2026-12-11.sql`, the Saturday run sheet and the A-R3c forms (built with `dstar` at run time) need no regeneration.
- PRE and REC are built per run at row 13.2 anyway.

**2. The D\*+2 receipt rule does not bind A-R3c. Tested, not just read.**
- The rule says repair receipts count only when `run_time < D* + 2` (Sun Dec 13 00:00Z for D\* = Dec 11). That binds A-R3a and A-R3b.
- A-R3c's rows are all dated Nov 19 or earlier, outside readiness's slate (Nov 19, D\*]. The follow-up's rebuild rule has no upper time bound.
- **Proof:** `ar3c-slack/ar3c-slack.sh`; receipts `ar3c-slack-pg15.txt` and `-pg17.txt`, exit 0. It runs the sealed A-R3c rehearsal with:
  - v6 installed instead of v5 (the A-R3c forms are still built and compared from v5, as sealed);
  - the real rebuild audits moved to Sat Dec 12 20:00Z, then to Sun Dec 13 07:30Z (both after D\*+2 = Dec 10 for the harness's D\* = Dec 8). The input check stays `clean`, with `rebuiltRows 2`, at both.
  - **Control:** with the audits moved before the stored floor, `rebuiltRows` drops to 0, so the rule is live.

**3. A-R3c must come before A-R4, never between A-R4 and A-R5.**
- A-R3c restamps the consumed rows. The fingerprint A-R4 records is built from the stored stamps.
- So after REC, A-R5's "input check matches the recorded fingerprint" fails. That makes a hold, and a hold is terminal for its date (K-13): Dec 11 would be lost, and span 1 with it.
- After A-R5 it would be pointless.
- Between A-R3c and A-R4, PRE's inputs_moved check covers any drift: up to 3 PRE/REC pairs, per the Saturday sheet.

**4. Windows.**
- Saturday: no sends in 09:55–11:05Z or 13:40–13:52Z.
- Saturday night and Sunday before 08:00Z: none.

## Latest start for A-R3c

**Rule:** latest start = Sun 08:00Z − A-R3c's own time − the machine time of A-R4 to A-R7 − TJ's reply time for the A-R4, A-R5 and A-R7 yeses.

**Machine time of A-R4 to A-R7: about 40 minutes (ESTIMATE).** It is not measured end to end. Its parts:
- G-R2c: 57.5 s at most, twice if retried.
- The build: about 2 minutes.
- PRE and REC: up to 115 s each.
- The readback wait: 60 s or more.
- A-R5: up to 300 s, the route limit.
- A-R6: a few reads.
- A-R7: one call plus a verify read.
- Margin for one RERUN_PRE pair.

**A-R3c's own time (ESTIMATE).**
- **At TJ's terminal:** about 1 hour. That is the list read, the dry pass (9–18 minutes at an assumed 5–10 s per call; unmeasured), the first-row gate, the real pass (another 9–18 minutes) and the check.
- **As about 424 connector calls:** 2–4 hours of Chef's time.

| If A-R3c runs… | Latest start, zero TJ reply time | With 1 h of margin (recommended latest) | Cost |
|---|---|---|---|
| Saturday, as planned (after 11:05Z, not 13:40–13:52Z) | n/a | n/a | none |
| **Saturday evening** (say 22:00Z, 5 p.m. ET) | n/a | n/a | **none:** D\* stays Dec 11; no form is regenerated; the D\*+2 rule doesn't apply (fact 2) |
| **Sunday early, before A-R4**, at TJ's terminal | **Sun 06:20Z** (1:20 a.m. ET) | **Sun 05:20Z** (12:20 a.m. ET) | none to D\* or the forms; TJ must be up for A-R3c, A-R4, A-R5 and A-R7 in the night |
| Sunday early, before A-R4, through the connector | **Sun 03:20Z** (10:20 p.m. ET Sat) at 4 h; 05:20Z at 2 h | **Sun 02:20Z** (9:20 p.m. ET Sat) | as above, plus 2–4 h of Chef calls |
| **After A-R4** (before A-R5) | **never** | never | the recorded fingerprint no longer matches, so a terminal hold for Dec 11; span 1 lost (fact 3) |
| Past Sun 08:00Z | — | — | span 1 lost. Span 2 runs Sun Dec 13 08:15Z to Sun Dec 20 08:15Z: D\* moves to Dec 12 or later (`G-R2-CONNECTOR-2026-12-12.sql` is pre-built), job 278's rewrite forces a re-qualify, A-R3a onwards restarts (PLAN), and the game budget runs out about Dec 19–21 |

**Not verified offline.** Whether any overnight job between Sat 14:00Z and Sun 08:00Z writes an NST, WGO or line audit that G3 would count as unnamed, or rewrites rows dated before Nov 21. Running A-R3c right before A-R4 keeps that window short, whichever night it is.

## What Chef would see under the 424-call option (for TJ's privacy decision)

Today (A-R2 answer 3), the files stay in TJ's `$K1_AR3C_DIR` and Chef sees only checker summaries: counts, dates, md5s and verdicts. Through the connector, Chef would see:

| Data | Where | Can it be avoided? |
|---|---|---|
| **Before-images: the full rows.** For each of about 106 player-games: every column of `rolling_player_game_metrics` (the rolling 5v5 metrics for that game) and of `rolling_player_metric_support_payloads` (the support payload JSON), as `to_jsonb` | A-R3c-LIST's `beforeImages` | **Yes, with a hybrid.** The restore needs these images from before any write, so with the connector Chef must hold them. Alternatively, TJ runs only the LIST read at his terminal (one psql command, into his folder) and gives Chef the URL list: Chef then never sees a row image. A digest-only LIST would work only if the restore were changed to rebuild from TJ's file |
| The row list: player id, game id, game date, and the stored stamps of each row | LIST's `list`, and the URLs themselves | **No.** Every send carries `playerId` and the date |
| Route answers: HTTP status and the route's `runSummary` (stoppedReason, freshnessBlockers, rowsUpserted), plus `message` on failure | pg_net's response, through a readback | **Partly.** A readback can return only these keys, as the runner does today; it need not return the whole body |
| The CHECK result: per row, player id, game date, rebuild start, audit count, restamps, a values-changed flag, stamps, and md5s of both rows; and the input check's summary and fingerprint | A-R3c-CHECK | **No.** These are counts, stamps and md5s, with no values |
| The rolling route's audit rows (`cron_job_audit`) | Chef can already read these | already visible |

**What would newly reach Chef:**
- **With the hybrid:** the player and date list, `runSummary` fields, and CHECK's stamps and md5s. No row values.
- **With the full connector option:** additionally, the full before-image rows: derived per-player hockey metrics and support payloads.
