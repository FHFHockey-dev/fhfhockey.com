# K-72 (hoisting in production) and K-73 (gap rule; Lines failure risk)

K1, Thu 2026-12-10, from about 01:20Z. Offline, from receipts already held. No new read.

## K-72: is there production evidence that PostgREST hoists a function's statement_timeout?

**No receipt shows it, either way.**
- No production function had a `statement_timeout` setting before b′:
  - the production baseline (`20260716112908`) has none;
  - since then, only b′ (`20261212130000`, applied Dec 9 18:37Z) and v6 (not applied) add one.
- b′'s function has not run since it was applied (Chef, K-72).
- Every K1 production call so far went through the connector as `postgres`, which never meets the authenticator's 8 s. That covers A-R1 v1–v5, the reads and step 2's forms.
- Nothing calls the Rankings daily publication route: it is in neither pg_cron (`cron-schedule.md`) nor `vercel.json` crons. So no PostgREST call has exercised a function longer than 8 s.

**A proof that costs no write and no new function:** possible only if Thursday's timing probe says so. *Corrected (K-71 report): the readiness call I first proposed, Nov 19 → Dec 9, is a 20-day span with no re-baseline row, so `k1_readiness_compute` returns `invalid_scope` in milliseconds and proves nothing.*
- **Primary.** After 3.12 VERIFIED, and only if Thursday's timing probe (`f52f1794`) reports `input_check_ms` well over 8 s (say ≥ 12 s): TJ sends one service-role POST to `/rest/v1/rpc/read_k1_rebaseline_input_check` with `{"p_cutoff":"2026-12-11"}`.
  - It is STABLE (read only) and set to 60 s by v6. With no snapshot before REC, it computes live.
  - HTTP 200 after more than 8 s means hoisting works in production. 57014 at about 8 s means it doesn't.
  - The service key stays at TJ's terminal; no agent reads it.
- **If the probe is under 8 s, no free proof exists before Saturday.** A readiness call within the 14-day rule (for example Nov 19 → Dec 3) computes in full, but its production time is unknown, so a fast answer would prove nothing.
- It needs its own TJ yes. It uses the same PostgREST path E2 does (supabase-js → `/rest/v1/rpc`).

**If hoisting fails at A-R5, what each 57014 leaves (code: `dailyPublicationDispatch.ts`):**

| Where the 8 s bites | Outcome |
|---|---|
| Pre-claim input check, on a snapshot miss | `input_check_unavailable`, blocked, **no dispatch, no hold** |
| Readiness, after the claim | `readiness_read_failed`, finished **failed**. Clean, no hold (the hold trigger needs `blocked`) |
| `beforePublish` input check | `input_check_unavailable`, running → blocked. v6 **exempts it, so no hold** (K70-4a) |
| **`publish_ranking_pair`**, or any staging write | E2 has set `publishing = true`, so the dispatch ends **ambiguous**. Not a hold. The publish transaction rolls back, so no markers change. The staged physical rows stay. |

What the ambiguous case means:
- `ranking_dispatch_single_writer` blocks every dispatch until `reconcile_ranking_publication_dispatch` (operator, receipt and quiescence attestations) settles it as `failed`. That is K-71 item 4's guarded form.
- A manual_pair date can then be claimed again: only issued dates are sealed.
- A retry would meet the same 8 s, though. With hoisting broken, b″ cannot help.
- The publish's own time is 63–82 ms locally. At the readiness-calibrated ×116 that is 7.3–9.5 s, at ×34 it is 2.1–2.8 s. So without hoisting, A-R5 most likely still fits under 8 s on a snapshot hit, but that is not assured.

## K-73: Saturday gap rule, and the Lines failure risk

**The run sheet is amended.** `ar4split/SATURDAY-A-R4-RUN-SHEET.md` (now `43e07465`; ar4split SUMS `f4ad974d`, 0 bad) adds a "Lines quiet gap" block and stop rule 8:
- A-R5's yes is in hand before PRE.
- PRE at about :03 or :28, after that tick's audit has landed; never in :50–:59.
- Skip any gap whose opening tick wrote lines.
- PRE → REC → 60 s readback → A-R5 all in one gap. *Corrected:* the sequence must end by **:19 or :39**: it takes about 8 minutes, and that also clears update-stats at :20 and :40. So PRE goes at :03–:11 or :28–:31. A RECORDED from an earlier gap does not carry over.
- The route runner stays empty.

**1. Counts.** The only receipt with Lines audits by outcome is A-R1 v5 (Dec 8, `chef/k1-ar1-20261207/A-R1-V5-CHECK.txt`). It classes Lines audits by response; a failed response is what makes the input check inconclusive.
- `chef/lines-batch1-20261209/ASSUMPTIONS-READ-RESULT.json` (`d5ca7514`) has no update-line-combinations rows. It covers `/api/v1/db/update-line-sources` and `/update-lines-ccc`, which neither the guard regex nor the input check matches.
- **Since Oct 19 18:00Z (first audit), to Dec 8 14:25Z (last seen), 49.85 days:** 3,636 Lines audits, 1 failed (before the floor).
- **Since the window floor (Nov 23 10:12Z), 15.2 days:** 1,108 audits, **0 failed**.
- The other unnamed provider audits are 16 NST audits, the last on Nov 20. All are before the floor.
- I don't know which date "the grant" means. Name it and I'll recount, although no receipt covers anything after Dec 8 14:25Z.
- Nothing I hold counts failures by `status` for the other regex jobs (NST, WGO, rolling, power-play, games, pipeline). A failure there does not by itself make the input check inconclusive. It only matters when the audit names no input, which is covered by the 16 above.

**2. Rate and chance.** 1 in 49.85 days is 0.020 a day.
- From Dec 8 14:25Z to Sat Dec 12 12:00Z (3.9 days): P(at least one) is **about 7.5%**.
- From now to Saturday (2.4 days): **about 4.7%**.
- With one event, the 95% interval is wide: 0.2%–35% over 3.9 days.
- **Detection is free.** Thursday's approved timing probe returns the input-check status (any failure up to Thursday shows as inconclusive), and G-R2c re-reads it on Saturday before A-R4.

**3. Cheap guard.**
- **Keeping BATCH-1 off is enough for BATCH-1.** Its routes (`update-line-sources`, `update-lines-ccc`) neither match the guard regex nor count as Lines provider audits, so they add no killing failure. Off also avoids their `lineCombinations` inserts, which fire the per-game underlying-stats trigger.
- **The only source of the risk is `update-line-combinations`** (the */25 job and the 08:00 `-all`). The one cheap preventive is pausing the */25 job from Thursday until A-R5. That is a production scheduler change: TJ's call, costing about 2.5 days of line-combination freshness. I don't recommend it. Detection covers it, and a failure loses only D*, not data.
