# Saturday Dec 12: A-R3c at your terminal (TJ)

**When:** after Chef says A-R3b is done and Saturday's 10:05–10:55Z run is clean.
- Start any time from **11:05Z**, not 13:40–13:52Z.
- **Latest start: Sun 05:20Z.** Never after A-R4 has started.
- Plan about 1 hour. A-R4 follows right after, through Chef.

**Who sees what:** everything stays in your private K1 folder. Paste Chef only the lines marked *send Chef*. Never paste the secret or a file's contents.

**If you see a stop sign:** stop and send Chef the last screen. Don't retry, and don't re-run anything.

## 0. Set up (once)
```
cd /Users/tim/fhfh-release-evidence-20261204/k1/prestage/ar3c
shasum -a 256 A-R3c-LIST.sql ar3c_run.py A-R3c-CHECK.sql check_ar3c.py | cut -c1-8
export K1_AR3C_DIR=<your private K1 folder>      # the A-R2 one
export DSTAR=2026-12-11
```
**Expect:** `45c1bb63`, `a4ff9a1d`, `b28886ba`, `9d8242c1`. *Send Chef* the four lines.
**Stop sign:** any sha differs.

## 1. The list (read only)
```
psql "service=rankings_k1_export" -X -v dstar=$DSTAR -f A-R3c-LIST.sql -o "$K1_AR3C_DIR/ar3c-list.json"
python3 -I check_ar3c.py list "$K1_AR3C_DIR/ar3c-list.json"
```
**Expect:** exit 0, all rows dated Nov 19 or earlier (about 106 or fewer), then counts by date, an md5 and `readAt`. *Send Chef* the summary, and note `readAt` for steps 4 and 5.
**Stop sign:** a non-zero exit.

## 2. The dry pass (writes nothing)
```
python3 -I ar3c_run.py --list "$K1_AR3C_DIR/ar3c-list.json" --pass dry --print-urls > "$K1_AR3C_DIR/ar3c-urls-dry.txt"
wc -l < "$K1_AR3C_DIR/ar3c-urls-dry.txt"
read -rs CRON_SECRET && export CRON_SECRET          # type the secret; nothing echoes
python3 -I ar3c_run.py --list "$K1_AR3C_DIR/ar3c-list.json" --pass dry --receipts "$K1_AR3C_DIR/ar3c-dry.jsonl"
```
**Expect:** the URL count equals the list's row count. The pass prints one line per call: 200, `complete`, blockers 0. It ends with exit 0. *Send Chef* the count, the exit code and the last line.
**Stop signs:**
- exit 2: a 422 freshness block, a timeout, or anything else;
- exit 1: refused, for example inside a blocked window.

## 3. The real pass: the first row, the gate, then the rest
```
python3 -I ar3c_run.py --list "$K1_AR3C_DIR/ar3c-list.json" --pass real --only-first --receipts "$K1_AR3C_DIR/ar3c-real-first.jsonl"
psql "service=rankings_k1_export" -X -v dstar=$DSTAR -v since="<readAt from step 1>" -f A-R3c-CHECK.sql -o "$K1_AR3C_DIR/ar3c-check-first.json"
python3 -I check_ar3c.py first "$K1_AR3C_DIR/ar3c-check-first.json" "$K1_AR3C_DIR/ar3c-list.json"
```
**Expect:** `FIRST_REBUILT`, exit 0. *Send Chef* that line.
**Stop sign:** `DIFFERS` (exit 2). A-R3c stops there: one row has been rewritten, and G-R2 will hold.

Only after FIRST_REBUILT:
```
python3 -I ar3c_run.py --list "$K1_AR3C_DIR/ar3c-list.json" --pass real --skip-first --first-receipts "$K1_AR3C_DIR/ar3c-real-first.jsonl" --receipts "$K1_AR3C_DIR/ar3c-real.jsonl"
unset CRON_SECRET
```
**Expect:** exit 0, with every call 200, `complete`, blockers 0 and rows ≥ 1. *Send Chef* the exit code and the last line.
**Stop sign:** exit 2. The call may have written, so never retry it. Do step 4 anyway, then wait for Chef.

## 4. The post-check (read only; also run it after any stop in step 3)
```
psql "service=rankings_k1_export" -X -v dstar=$DSTAR -v since="<readAt from step 1>" -f A-R3c-CHECK.sql -o "$K1_AR3C_DIR/ar3c-check.json"
python3 -I check_ar3c.py check "$K1_AR3C_DIR/ar3c-check.json" "$K1_AR3C_DIR/ar3c-list.json"
```
**Expect:** `REBUILT`, exit 0: every row rebuilt, the restamps and values-changed counts, and the input check's status. *Send Chef* the summary. Chef then runs A-R4, with its own yes.
**Stop sign:** anything other than REBUILT. Wait for Chef.

## 5. Restore: only if Chef asks, and only with a separate yes from you
```
K1_AR3C_LIST="$K1_AR3C_DIR/ar3c-list.json" K1_AR3C_CHECK="$K1_AR3C_DIR/ar3c-check.json" \
  psql "service=rankings_k1_export" -X -f A-R3c-RESTORE.sql
```
**Expect:** `restoredPairs` and `checkedPairs`. A refusal changes nothing.
