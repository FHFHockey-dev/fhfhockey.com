# A-R3a through pg_net (K-66)

Chef's decision (K-66): build A-R3a as a connector form that sends the Nov 30 NST backfill from the database with
pg_net, signed with Vault's existing `cron_secret`; plus one read-only read that settles the two production facts.
Offline. PROPOSED: each production call needs its own TJ yes.

## Files

- `build_ar3a.py`: builds the three forms.
- `A-R3a-PGNET-SEND.sql`: the send, one connector call.
- `A-R3a-PGNET-READBACK-<id>.sql` and `-SINCE.sql`: built at the time, from the send's answer or the time Chef noted.
- `PGNET-FACTS-READ.sql`: the facts read.
- `check_ar3a.py`: decides the send and its readbacks.
- `check_pgnet_facts.py`: decides the facts read.
- `ar3a-test.sh`, with `standin.sql`, `worker.py`, `mock_nst.py` and `runform.py`: the rehearsal. Receipts are `ar3a-pg15.txt` and `ar3a-pg17.txt`, exit 0, 34 checks each.

## The send

**Frame.** The connector returns only the last statement's rows. So the send has no BEGIN and no COMMIT, which is A-R1 v2's frame. The text is one implicit transaction:
- SET LOCAL holds inside it;
- any error rolls the whole text back;
- the server commits at the end of the text;
- pg_net sends only after the commit.

The rehearsal runs the text exactly as the connector does: one call, last statement's rows. It shows that the row comes back and that the queue row is committed, seen from another session.

**This frame has not yet run in production.** A-R1 v2 used it, but v3 (with BEGIN) was the one adopted (K-27).
- **Observed on Dec 4 (AR1-RUNTIME.md):** the connector runs each text as one transaction block, and SET LOCAL works there.
- **First proof:** run the facts read first. It uses the same frame, and its `ro: on` echo shows the frame worked.
- **The commit:** the send is the first write in this frame. Its readback shows whether it committed: a queued row, a response or an audit.
- **If the connector ever rolled the text back,** nothing would be sent. The readback would say PENDING, then NO_TRACE at 15 minutes. That is safe.

**Guards.** One DO block runs the guards; any refusal raises, and nothing is queued. It refuses unless:
- the role is postgres;
- the time is outside 08:15–11:10Z, 11:50–12:35Z and 13:40–13:52Z;
- there is no Nov 30 NST audit since Dec 10 (picked the way readiness picks it), so A-R3a has not already run;
- no update-nst-gamelog audit landed in the last 15 minutes;
- `net.http_get` exists;
- no request for this URL is still queued;
- exactly one Vault `cron_secret` exists, printable ASCII, 16–512 characters.

**The request.** One `net.http_get` of PRE-STAGE.md's exact URL, with the Bearer from Vault and a 300 s timeout. It returns only `request_id`, `sent_at` and the URL. The secret never leaves the statement.

**Retries: 0.** After an error, a timeout or no answer, Chef runs the `--since` readback with the time noted before the call, and never re-sends.

## The readback

The readback is read only. It reads:
- pg_net's response for the request: status, timed out, error, length and the resume query, never headers;
- whether the URL is still queued;
- the audit row readiness would pick for Nov 30, with every field readiness's NST receipt rule reads.

Readiness's pick is the newest `update-nst-gamelog` row since Dec 1 whose `rankingsSourceDate` is 2026-11-30, or whose scope starts with the v2 single-date header. That row is then judged, so a newer failing row on either arm is what counts.

`check_ar3a.py` counts the row only if it ran at or after the send. It gives one of these verdicts:
- **RECEIPT_OK:** A-R3a is done.
- **CONTINUATION:** a 207, or an unfinished run. The resume query needs its own TJ yes.
- **PENDING:** nothing final yet, under 15 minutes since the send. Read again 5 minutes later.
- **NO_TRACE:** 15 minutes or more since the send, nothing queued, and still nothing. The checker measures this from the readback's own `read_at` against `sent_at` (or the noted time), not from a read count Chef types. Stop: nothing is in flight by then (pg_net gives up at 300 s, the route at 240 s), so a re-send is safe, but it needs a new TJ yes.
- **FAILED:** a final answer with no qualifying audit, or a row that misses a rule.

## The facts read, and what each result proves

The read runs as a role with no Vault access, unchanged, so it cannot touch the secret. It returns:
- names and flags;
- route paths taken from pg_net cron commands and functions;
- counts and HTTP codes;
- a response body's top-level `status` word.

It returns no cron command text and no headers.

**Fact 1, pg_net is delivering:** pg_net is installed, there is at least one response from the last 6 hours, and the queue holds under 100.
- **Proves:** pg_net's worker delivered in that window.
- **Does not prove:** delivery at A-R3a's send time, or which URL any response was for (`net._http_response` has no URL).

**Fact 2, Vault's `cron_secret` equals the serving deployment's `CRON_SECRET`.** Three kinds of evidence, strongest first:

- **T: URL-tied responses.** These are forge-live or forge-served-capture requests recorded with their pg_net request ids and joined to responses pg_net still keeps (about 6 h). Both routes check the bearer with `invokedByCron` first and have no other way in.
  - 200 or 409, or a 503 with body status `release_unpinned`, `begin_unconfirmed` or `finish_unconfirmed`: these come only after that check passes. **Proves** equality at that moment.
  - 401 with body status `unauthorized`: **proves** a mismatch.
  - 400, 405, other 503s, platform 5xx and timeouts prove nothing.
- **S: forge-served-capture success audits.** This route is cron-only. A success proves the caller held the deployment's `CRON_SECRET`. That the caller was pg_net using Vault's copy is inferred: the audit keeps no user agent. Strong evidence, not proof.
- **A: success audits of adminOnly routes** that Vault-signed pg_net jobs call. adminOnly also admits an admin's session token, so this is evidence, not proof.

**Verdicts:**
- **EQUAL:** fact 1 and T.
- **LIKELY_EQUAL:** fact 1 and S or A only. Chef and TJ decide whether that is enough.
- **MISMATCH:** a URL-tied 401 newer than any URL-tied pass.
- **INCONCLUSIVE:** otherwise.

**Does a pass on another route prove the NST route accepts the same secret?**
- **For T, yes.** `update-nst-gamelog` is `adminOnly(...)` with no `requireUser`. adminOnly computes `invokedByCron(authHeader)` first, and a match admits the call with no user check. That is the same function, comparing with the same `process.env.CRON_SECRET` of the same production deployment, that forge-live and forge-served-capture use.
- **For S, as far as S goes,** since S's own caller is not proven.
- **What would break it:** a change to Vercel's `CRON_SECRET` or Vault's `cron_secret`, or production moving to a deployment with a different value, between that answer and the send. A-R3a's own response settles its own call: a 401 means a mismatch.

## What the rehearsal proves, and what it cannot

**Proven on PG15 and PG17:**
- Every guard refuses with nothing queued. The window case uses a copy of the form with its first window moved onto the current minute, and that is the only change.
- The send's one row, and its committed queue row.
- PENDING before delivery and RECEIPT_OK after.
- Readiness's pick: a newer row matching only `rankingsSourceDate` is judged, and a row from before the send does not count.
- 207 gives CONTINUATION, with the resume query.
- An unresolved source gives FAILED.
- A wrong Vault secret gets a 401, writes no audit, and gives FAILED.
- A pg_net timeout gives PENDING at 6 minutes and NO_TRACE at 16 minutes; the route's later audit then gives RECEIPT_OK.
- The `--since` path works without a request id: RECEIPT_OK; with nothing sent, PENDING at 6 minutes and NO_TRACE at 16.
- The facts read gives all four verdicts, including when the forge tables are absent.
- The stand-in secret, a random canary, appears in no form answer, checker output or server log (`log_statement = all`).
- The stand-in worker refuses any origin but https://fhfhockey.com and rewrites it to 127.0.0.1. Nothing reached the internet.

**Not proven:**
- **pg_net's real behaviour.** The stand-in follows pg_net's table and function shapes, but not its worker internals or the TTL of its responses.
- **The route's real audit.** The mock writes the audit fields readiness reads, so this rehearses the form and checker, not the route. The NST route itself is unchanged: its handler does not branch on cron versus admin auth, because adminOnly hands it a service-role client either way.
- **The facts read's extension probe.** The stand-in cannot install pg_net, so in the facts read the one literal `'pg_net'` reads plpgsql. That is the only change to that form.

## The in-flight gap

Once pg_net's worker has taken the request off the queue, nothing in the database can see it by URL until it gets a response or an audit lands. That lasts up to the route's 240 s deadline, and pg_net gives up at 300 s. A second send in that gap passes every guard; the test shows this.

What prevents a second send:
1. **The rule:** retries 0, never re-send; after any doubt, only readbacks. A re-send needs a new TJ yes after FAILED or NO_TRACE, which comes 15 minutes or more after the send, by when nothing is in flight.
2. **The route's NST admission** (`withNstJobLifecycle`, one NST job at a time) refuses a concurrent run with a 503 and no audit, so readiness's pick is unaffected.
   - This holds only while `NST_JOB_LIFECYCLE_ENABLED` is true in production, which is not verified offline.
   - If it is off, two concurrent runs could together exceed NST's 40-per-minute limit (maxRequests 30 each). So rule 1 is the real guard.

## K-71 (Thu Dec 10): SEND v2 (`2671da81`) replaces `9ec4ca19`; the 17 other tables; the stop rule

**Item 1: resume.**
- The route's explicit scope is `{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":<flag>,"allowHistoricalDatedRequests":false,"queue":<sha of the URL list>}`. `maxRequests`, `cursor` and `deadlineAt` are not part of it.
- The route reads the newest audit for that exact scope and resumes at its `nextIndex` unless `overwrite=yes` and that chain finished (`update-nst-gamelog.ts` l.2815–2846).
- The 10:05Z pipeline calls NST with exactly `runMode=incremental&startDate=D&endDate=D` (`run-rolling-forge-pipeline.ts` l.910–925). So the Dec 1 pipeline call for Nov 30 has v1's scope.
- No receipt I hold shows its `nextIndex`: A-R1 v1–v5 return verdicts, not the audit's continuation. So this is **unknown**. Two failure modes:
  - **Part-way:** v1 would skip the URLs the Dec 1 chain acknowledged.
  - **Finished** (nextIndex = total, failing on unresolved sources): v1 would fetch **nothing** and could still write a receipt that looks complete.
- **v2:**
  - adds `&overwrite=yes`. That changes only the scope's `overwrite` field (in this route it is otherwise only logged; both values refetch and upsert), so v2 starts a fresh chain at 0;
  - adds the guard `k1_ar3a_overwrite_chain`: it refuses if any `overwrite=yes` Nov 30 chain already exists, which v2 would resume.
- Readiness and the readback still pick v2's audit: the scope prefix is unchanged, and `overwrite` is not filtered.
- **v2 needs TJ's new yes;** TJ approved `9ec4ca19`. v1 is kept as `A-R3a-PGNET-SEND.v1-9ec4ca19.sql`.
- `ar3a-test.sh` now has 36 checks on PG15 and PG17. They include the new guard, and a part-way `overwrite=false` chain that does not block. Two other test changes:
  - Since Dec 10 `already_ran` fires before `nst_recent`. That comes from the date, not from v2.
  - The mock's continuation query now uses the real route's `cursor`.

**Item 2: the 17 other tables.**
- One date's run fetches 5 strengths (5v5, all situations, even strength, PK, PP) × counts, counts_oi, rates and rates_oi: 20 `nst_gamelog_*` tables.
- K1 reads 3 of them: `nst_gamelog_5v5_counts`, `_counts_oi` and `_rates`.
- For the other 17, A-R3a upserts Nov 30's rows from the same NST pages:
  - the same source, re-read on Friday;
  - NST revises past dates only rarely;
  - **no rollback**: there are no pre-images, so the only undo is another fetch.
- This is what the 10:05Z pipeline already did for Nov 30 on Dec 1, through the same route with the same 20 tables. A-R3a repeats it; nothing new in kind.
- The 17 are outside v6's guard counters and the input check, so they cannot move A-R4 or A-R5.
- **I don't think this changes the basis of TJ's yes. Chef should still say so,** because v2's URL needs a new yes anyway.

**Item 3: the stop rule (Friday, after A-R3a).**
- Readiness picks the **newest** Nov 30 audit (`rankingsSourceDate = 2026-11-30` or the v2 single-date scope prefix, from Dec 1 to cutoff + 2 days) **before** it filters (`order by run_time desc limit 1`). Any later Nov 30 call therefore replaces a good receipt.
- **After RECEIPT_OK, no Nov 30 NST call of any kind until A-R6 has read back:**
  - not the SEND (`already_ran` refuses it anyway);
  - not `/db` or the route runner;
  - no explicit `startDate=endDate=2026-11-30` or `dates=2026-11-30` call.
- The 10:05Z pipeline fetches only the previous day, so it cannot hit Nov 30.
- **If one happens anyway:** do not run 13.1 (G-R2c). Re-run the A-R3a readback and send K1 the result. A non-qualifying newer row means HOLD.

## K-75: SEND v3 and the page-zero read — now in `no-overwrite/` (current again by TJ item 25; see K-80 below)

K-75 withdrew K-71's `overwrite=yes`: it changes the route's progress scope, so it is not the approved request. SEND
v3 sends v1's exact URL again (`...&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30`, no overwrite) and adds
one guard that runs before the Dec 10 duplicate guard and has **no time floor**.

**The route's exact scope.** `update-nst-gamelog.ts` (l.2819) keys a chain by
`{version:2, runMode, dates, overwrite, allowHistoricalDatedRequests, queue}`, where `queue` is the sha256 of the
`[key, url]` list. It finds a prior chain with `read_nst_gamelog_explicit_audit(scope)` (20261120140104, no age limit)
and resumes it. `build_ar3a.py` rebuilds that scope (`EXACT_SCOPE`, queue `32911a34...`), and asserts the same code
reproduces Nov 21's retained queue `22938f1b` (Codex's packet
`tasks/artifacts/rankings-k1-manual-catchup-2026-11-30/retained-nov21-nst.json`; reused as provenance only).

**Page zero.** The SEND starts at URL 0 only if no `update-nst-gamelog` audit exists, at any time, for:
- the exact scope (the route's own lookup); or
- any other Nov 30 incremental overwrite=false scope (a prefix match; this is stricter than the route).
If either exists, the SEND raises `k1_ar3a_not_page_zero` and queues nothing.

**Files.**
- `A-R3a-PGNET-SEND.sql` v3 `7eb9504f`. It differs from v1 `9ec4ca19` only by the page-zero guard.
- `A-R3a-PAGE-ZERO-READ.sql` `0e75d4e1`: read only, one SELECT, 30 s. It returns counts, times, states and continuations.
- `check_page_zero.py` `8b99693b`:
  - PAGE_ZERO, exit 0;
  - NOT_PAGE_ZERO, exit 2 (the newest chain is printed; don't send; Chef decides);
  - MALFORMED, exit 1.
- `check_ar3a.py` and `mock_nst.py` are back on v1's URL. The mock emits the exact scope.
- `standin.sql` adds the route's lookup function and index verbatim from 20261120140104.
- Superseded and kept: `A-R3a-PGNET-SEND.v1-9ec4ca19.sql` (v1) and `A-R3a-PGNET-SEND.v2-2671da81.sql` (K-71's overwrite=yes; do not send).

**Rehearsal** (`ar3a-pg15.txt`, `ar3a-pg17.txt`, exit 0, 40 checks each). These cases were added:
- an empty history gives PAGE_ZERO;
- an exact-scope chain at nextIndex 7 (Dec 1): the SEND refuses and the read says NOT_PAGE_ZERO, with its continuation;
- a finished chain of another Nov 30 queue at Nov 30 23:00Z (before any floor): refused;
- an overwrite=true Nov 30 chain and a Dec 1 chain do not block: PAGE_ZERO, and the SEND queues v1's URL.

**Approvals.** The page-zero read and SEND v3 each need TJ's new yes. Order: page-zero read → check_page_zero → SEND
v3 (only on PAGE_ZERO).

## K-77 and K-80: Friday goes by /db, page-zero read first (TJ item 25)

TJ item 25: "Yes, check first". PAGE-ZERO-READ runs first; PAGE_ZERO → the no-overwrite request, otherwise the
`overwrite=yes` request. Both sets are current:

| Set | Folder | SEND (pg_net) | URL | Receipts |
|---|---|---|---|---|
| overwrite=yes (v2) | this folder | `A-R3a-PGNET-SEND.sql` `2671da81` | `…&maxRequests=30&overwrite=yes` | `ar3a-pg15/17.txt`, 36 checks |
| no overwrite (v3) + page-zero read | `no-overwrite/` | `A-R3a-PGNET-SEND.sql` `7eb9504f` | `…&maxRequests=30` | `no-overwrite/ar3a-pg15/17.txt`, 40 checks |

- **Page-zero read:** `no-overwrite/A-R3a-PAGE-ZERO-READ.sql` `0e75d4e1`, checker `no-overwrite/check_page_zero.py` `8b99693b`. Each folder is self-contained: its builder, checkers, mock and test regenerate and run in place.
- **Why either is right.** `overwrite=yes` puts `overwrite:true` in the route's scope, so it is a different chain from Dec 1's pipeline request. With no prior audit (PAGE_ZERO) the plain request starts at URL 0 anyway. With one, the plain request would resume or skip, so `overwrite=yes` is used.
- **`K77-TIMING-ANSWER.md`:** one invocation cannot be proven as a guarantee (all 16 retained single-date runs did it in about a third of the budget). So Friday uses the Route Runner, which follows a 207 by itself.
- **`TJ-DB-SHEET-A-R3a-FRIDAY.md`:** Chef runs the page-zero read, names URL A or B, TJ queues that one.
- **Readback:** unchanged. `check_ar3a.py --since` judges by the scope prefix, so it accepts either scope: `since-either-scope-test.py`, receipt `since-either-scope.txt` (6 cases).
- The pg_net SENDs stay built as the off-Mac path. Either needs its own yes, and a 207 through pg_net needs a second send.
