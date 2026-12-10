# TJ sheet: A-R3a at /db, Friday Dec 11 (K-77)

One job in the Route Runner. It fetches Nov 30's 20 NST pages. Expect about one minute. If the route stops early, the
runner continues it by itself.

## Before you start (Chef confirms each)

- Your yes for A-R3a (SPAN1 row 10).
- The 10:05–10:55Z daily run is clean. The time is **outside 08:15–11:10Z, 11:50–12:35Z and 13:40–13:52Z** (the SEND's own windows).
- No other NST job is running or queued, and the Route Runner shows 0 active.
- Chef has noted the time (UTC) just before you queue. The readback needs it.

## Steps

1. Open `https://fhfhockey.com/db/runner` and sign in as admin.
2. Paste this path into the route box, exactly:

   `/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30&overwrite=yes`

3. Check the preview shows route "NST skater gamelogs" and no error. Press **Queue** once.
4. Wait. The first step starts within about a minute. You can close the page; the server keeps going.
5. When the job shows **completed** or **failed**, copy its status line and tell Chef.

## If it does not finish in one step

Do nothing. A 207 from the route makes the runner replay the route's own resume query (same scope, with a cursor)
until all 20 pages are acknowledged. NST down (503) makes it wait 30 minutes and replay.

## Stop rules

- **Never queue it twice.** If you are unsure whether it queued, look at the job list; do not press Queue again.
- The preview shows an error, or the job is **failed** or **blocked**: stop and tell Chef. Do not use "Re-queue with bypass".
- Still not completed 15 minutes after queueing: tell Chef, and leave the job alone.

## What you paste back

Only this: `A-R3a /db: <completed | failed | blocked | still running>, queued at <HH:MM>Z`, plus the step count if the job shows one.
No screenshots of other jobs are needed.

## Then (Chef)

The readback is unchanged: `python3 -I build_ar3a.py readback --since <the noted time> <dir>`, run the form, then
`check_ar3a.py`. RECEIPT_OK means A-R3a is done. Anything else: stop, and send K1 the result.
