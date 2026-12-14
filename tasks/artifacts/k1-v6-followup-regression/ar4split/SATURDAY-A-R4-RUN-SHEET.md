# Saturday Dec 12: A-R4 through the connector (K-61)

**Replaces:** SPAN1 row 13. Every step goes through the connector, so Chef sends them; no terminal is needed for A-R4. The paths below are relative to `k1/prestage/`.

**One TJ yes covers rows 13.1–13.6,** with an explicit cap (Chef, K-61 and K-62):
- G-R2 once, plus one retry on a timeout only;
- then PRE and REC, sent back to back;
- **at most 3 PRE+REC pairs in all**, a new pair only after a gap-write refusal.

Anything else stops everything.

**When:** after A-R3c (row 12) has finished, and outside 09:55–11:05Z and 13:40–13:52Z.

**Thursday's probe must have said FITS first** (amendment stop rule 6). Without that, nothing below runs.

**Lines quiet gap (K-70, Chef K-73).** The Lines job `update-line-combinations-job` runs every 25 minutes (:00, :25, :50). Each audit moves v6's guard: REC refuses, or A-R5 misses the snapshot and recomputes everything live.
- **A-R5's yes (row 14) is in hand before 13.3.** Nothing inside the gap waits on a person.
- **Start 13.3 (PRE) at about :03 or :28,** and only after that tick's Lines audit has landed (its `run_time` at or after the tick). Never start in :50–:59.
- **Skip any gap whose opening tick wrote lines** (its response lists games: "Successfully updated the line combinations for these games […]"). Wait for the next gap. A writing tick can make the inputs stale, and its per-game trigger calls may land minutes later.
- **13.3 → 13.4 → 13.6 → A-R5 all happen inside the same gap, ending by :19 or :39.** The sequence takes about 8 minutes: PRE, REC, the 60 s wait and readback, then A-R5's at most 230 s. Ending at :19 or :39 also clears `update-stats-job` at :20 and :40, without relying on a code read of its writes.
  - A-R5 starts straight after 13.6's RECORDED. If it can't finish by :19 or :39, don't start it: run a fresh pair (13.3) in the next gap.
  - A RECORDED readback from an earlier gap does not carry over.
- **Keep the `/db` route runner empty** during the gap.

## Rows

| # | Send / do | Judge | Pass | Then |
|---|---|---|---|---|
| 13.1 | `gr2connector/G-R2-CONNECTOR-2026-12-11.sql`, once, read only. Save the row verbatim | `python3 -I gr2connector/check_gr2c.py 2026-12-11 followup-v6/forms/pins-gr2-after-v6.json <result.json>` | GO, exit 0. Write down its `fingerprint` as F | A timeout (57014) or no answer: 13.1r. HOLD (exit 2 or 1) or any other error: **stop** |
| 13.1r | **Only if 13.1 timed out** (57014), or the gateway gave no answer: send 13.1 again, once. This retry is inside the capped yes (Chef, K-62). G-R2c is a read-only transaction, so a timeout recorded nothing (proven: `gr2connector/gr2c-pg15/17.txt`) | as 13.1 | GO, exit 0: F | A second timeout, a HOLD or any error: **stop** |
| 13.2 | K1 or Chef, offline: `python3 -I ar4split/build_ar4split.py --cutoff 2026-12-11 --approval-ref <TJ's yes ref> --fingerprint F --out <dir>`. Record both shas | — | Two files written | — |
| 13.3 | `A-R4-PRE-2026-12-11.sql`, once. Right after it, whatever it returned: `ar4split/A-R4-SPLIT-READBACK.sql` once | `check_ar4split_readback.py pre 2026-12-11 F <readback.json>` | PRE_OK, exit 0 (note `pre_ms`) | Anything else: **stop** |
| 13.4 | Immediately: `A-R4-REC-2026-12-11.sql`, once. Then the readback once | `check_ar4split_readback.py rec 2026-12-11 F <readback.json>` | RECORDED, exit 0: go to 13.6 | RERUN_PRE (exit 4): go to 13.5. Anything else: **stop** |
| 13.5 | Only if REC refused with `k1_ar4rec_inputs_moved` **and** its readback said RERUN_PRE (a write landed between the calls): run 13.3 then 13.4 again | as above | as above | Counts toward the cap. After the 3rd pair, any refusal: **stop** |
| 13.6 | At least **60 s after REC returned**: the readback once more | `check_ar4split_readback.py rec 2026-12-11 F <readback.json>` | RECORDED, exit 0. **A-R5 may start** (its own yes, row 14) | DIFFERS (an input moved after REC, now flushed): **stop** before A-R5 and send K1 the result |

## Stop rules

1. **Never re-send a form** after an error, a timeout or no answer. Run its readback once instead.
   - After PRE: PRE_OK means it landed, so go on to REC.
   - After REC: RECORDED means it landed, so go on to 13.6.
   - Anything else: stop.
2. **A PRE refusal of any kind stops everything.**
   - `k1_ar4pre_fingerprint` means the consumed rows moved after G-R2. It needs a new G-R2 and a new yes.
   - `k1_ar4pre_inputs` means the inputs are not clean.
   - `k1_ar4pre_served`, `_row_exists` and `_hold_open` speak for themselves.
3. **A REC refusal other than `k1_ar4rec_inputs_moved`** (`no_pre`, `pre_stale`, v3's checks, `lock timeout`, …) stops everything.
4. **The cap:** at most 3 PRE+REC pairs, counting the first. Never more under this yes.
5. **The windows:** never send anything inside 09:55–11:05Z or 13:40–13:52Z. If a window would fall between PRE and REC, wait and start a fresh pair after it.
6. **A-R5 waits** for a RECORDED readback taken at least 60 s after REC returned (the worst stats-flush lag recorded). The readback right after REC can say RECORDED before a write made between the calls is counted.
7. **G-R2c's time:**
   - It is projected from Thursday's probe (amendment stop rule 7); Saturday doesn't start if that projection is over 57.5 s.
   - A timeout is a clean read with nothing recorded, so there is exactly one retry (13.1r).
   - A HOLD is never retried.
8. **The Lines gap (above).**
   - Never start PRE outside :03–:11 or :28–:31 (the sequence must end by :19 or :39), nor in a gap whose opening tick wrote lines.
   - Never start A-R5 in a later gap than its RECORDED readback.
   - A pair lost to a tick costs one of the 3 under the cap.
