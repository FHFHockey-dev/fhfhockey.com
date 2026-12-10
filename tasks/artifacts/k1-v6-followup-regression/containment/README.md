# Composite leak containment (K-75)

## The leak

`playerMatrix.ts` `fetchCompositeRatingsByPlayerId` (l.768–842) reads `skater_composite_ratings` at the sort
surface's snapshot date (l.1135–1141). It filters by season, date, window, strength and pool only. It does not check
`ranking_publications`. It reads through the service-role client (`lib/supabase/server.ts` l.23 and l.50).

A-R5's E2 stages D*'s 5v5 season composite rows into that table before `publish_ranking_pair`. That is the only shape
staging writes: `skaterCompositeWriter.ts`, "Only paired 5v5 season composites stage". So while D* is staged and not
yet published, a fallback read at D* returns them. If the publish fails, it keeps returning them. `cleanup-test.sh`
shows it: Dec 6 staged and unpublished, served Dec 5, the fallback's own query returns 796 rows.

## Exposure window under the gap rule

These cases assume the sort surface's date is D* while it lasts.
- **A-R5 succeeds.** From the composite stage write (after C3) to the publish commit, inside the one E2 request. E2's
  function cap is 240 s; the rehearsed sequence is about 67 s at the cap-based bound. The gap rule puts PRE→REC→readback→A-R5
  in one Lines gap that ends by :19 or :39, so the window is inside that gap and under 4 minutes. After the commit
  the rows are published, so it is no longer a leak.
- **A-R5 fails after staging, or loses its answer.** The rows stay readable until A-R5-COMPOSITE-CLEANUP runs. If the
  claim is left running or ambiguous, A-R5-RECONCILE goes first (it waits 5 minutes of quiet). Each needs its own TJ
  yes, so the window is "until TJ answers", not a fixed time.
- **A-R5 published, then rolled back.** The rows stay readable at D* with no end date, for the reason under "Not covered" below.

## DB-side containment without a web release

**None for the in-flight window.**
- RLS cannot hide the rows: the reader is service_role, which bypasses RLS.
- A view or a rename breaks the reader, which names the table.
- Staging must write the real table: the composite writer verifies its persisted count there.

The only DB-side step is removal after a failure: the form below.

## A-R5-COMPOSITE-CLEANUP-<D*>.sql (its own TJ yes)

Built by `build_cleanup.py <D*> <dir>`. Dec 11 is `aa11f5f0`, Dec 12 is `29da17fd`. It is one transaction, and every
guard raises with nothing changed. The guards:
- role postgres;
- it takes the pair advisory lock;
- no running or ambiguous dispatch;
- D* is not issued;
- no complete 5v5 marker at D*;
- the served cutoff is before D*;
- D*'s newest dispatch is failed or blocked;
- at least one staged-shape row exists.

It deletes only the staged shape (2026-27, D*, 5v5, season 0, all_skaters). It returns the count, an md5 of the rows,
the served cutoff, the rows left (0), and how many other-shape rows it left untouched.

**Rehearsal** (`cleanup-pg15.txt`, `cleanup-pg17.txt`, exit 0). It runs on the sealed atomic-pair rehearsal
(harness-dec04, production scale, the real 20261201150000) and covers:
- the leak shown;
- refusals while the claim runs and while another session holds the pair lock;
- after a failed publish: cleaned to 0, with a strength-'all' row of another shape left untouched, Dec 5 and the ranking rows unchanged, and the served cutoff still Dec 5;
- a second run refused;
- the served date refused;
- a lost answer: refused while ambiguous, then cleaned after A-R5-RECONCILE settles it failed.

## Not covered: published, then rolled back (Chef's decision)

After `rollback_ranking_pair` the date stays issued, because its dispatch keeps the publish token. Step 2's row seal
then makes D*'s rows immutable. The form refuses (`k1_cleanup_issued`), and the test shows the 796 rows stay readable
by the fallback at D*. Removing them needs the seal bypassed, for example by running as replica or disabling the
trigger for one transaction. That disarms a release control, so K1 has not built it. The options for Chef:
- (a) accept the exposure after a rollback until the web reader is gated by a release;
- (b) authorise a seal-bypass cleanup form, with its own yes, built and tested like this one;
- (c) close the case in the web release (the reader checks the composite marker).

## The composite count (K-78; TJ: "Yes, run the count Thursday")

`COMPOSITE-COUNT-READ.sql`: one read-only statement, 30 s, in the proven connector frame (`result`, `result_md5`,
`result_bytes`). Counts only, no values. For each snapshot_date after 2026-11-19 it returns the rows in
`skater_composite_ratings`, how many are in the staged shape, and whether a complete composite marker exists. It also
returns the max snapshot_date, the total and the served cutoff.

`check_composite_count.py <saved.json>`:
- NO_UNPUBLISHED_ROWS, exit 0: every date holding staged-shape rows has a complete marker;
- UNPUBLISHED_ROWS, exit 2: it lists the dates the fallback reader could return unpublished;
- MALFORMED, exit 1: the md5 or byte count does not match, not read only, or a field is missing.

Rehearsed at the end of `cleanup-test.sh` on both majors: a published date, an other-shape row, a cleaned date and two
rolled-back dates give UNPUBLISHED_ROWS for exactly the rolled-back dates; one changed digit is MALFORMED; with those
rows removed it is NO_UNPUBLISHED_ROWS.

**Slot (Thursday Dec 10):** 11:15–11:45Z, after the 10:05–10:55Z pipeline and before 3.1 at 13:10Z. Backup: 17:30–18:30Z,
after 3.14. Never 13:40–13:52Z. One call, retries 0; on an error or no answer, do not re-send.
