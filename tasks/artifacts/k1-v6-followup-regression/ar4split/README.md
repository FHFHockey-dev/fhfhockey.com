# A-R4 as two connector calls: PRE, then REC (K-59)

**Chef's decision (K-59, Dec 9).** This supersedes the single connector call in `../ar4connector/` (about 63–88 s of 115 s) and the 200 s terminal option. Each call is one `execute_sql` call with retries 0 and its own TJ yes. Offline; nothing has run.

## The forms

`build_ar4split.py --cutoff <D*> --approval-ref <ref> --fingerprint <G-R2's 64 hex> --out <dir>` writes `A-R4-PRE-<D*>.sql` and `A-R4-REC-<D*>.sql`. It starts from A-R4 v3 (`901c78c1`, checked).

**Both forms:**
- `begin; set local lock_timeout 2s; set local statement_timeout 115s;` then ONE `DO`, then `commit;`.
- The `DO` refuses unless it reads its own 115 s limit (the echo check) and runs as postgres.
- A refusal raises, so nothing changes.

**PRE (about 0.5 s guard + the input check):**
- Refuses unless Nov 19 is still served, no re-baseline row exists, and no hold is open for D\*.
- Reads the write guard first, then computes the input check once.
- Refuses unless the input check is clean with exactly G-R2's fingerprint.
- Stores the snapshot as **pending**: readiness `{"status":"pending","preAt":…,"preMs":…}` and `recorded_at = -infinity`.
- `preMs` is PRE's own measured time.

**REC (about 0.5 s guard + readiness):**
- Refuses unless the snapshot is exactly PRE's for this D\* and fingerprint, PRE is at most 2 h old, and the guard now equals PRE's.
- Then it runs v3's steps: insert the row, compute readiness once, and v3's five checks byte for byte, using PRE's input check.
- Sets the snapshot's readiness and `recorded_at` in the same transaction.

**Why the pending snapshot is never served:**
- `k1_rebaseline_snapshot` needs a re-baseline row recorded no later than the snapshot, and nothing is earlier than `-infinity`.
- With no row, E2 stops at `rebaseline_not_recorded` anyway.
- Neither compute body reads the clock, so correctness rests on the guard. The 2 h bound only limits staleness.

## The readback, after each call

`A-R4-SPLIT-READBACK.sql` (read only), judged by `check_ar4split_readback.py pre|rec <D*> <fp> <result.json>`:

| After | Verdict | Exit | Meaning |
|---|---|---|---|
| PRE | PRE_OK | 0 | Send REC next, within 2 h |
| PRE | NOT_RECORDED | 3 | PRE refused or never ran |
| REC | RECORDED | 0 | Recorded |
| REC | NOT_RECORDED | 3 | REC refused or never ran; PRE's state stands |
| Either | DIFFERS | 2 | Stop and send K1 the list |

**DIFFERS cases:**
- A pending snapshot whose guard moved: "rerun PRE".
- An older pending snapshot left behind by a PRE that later refused.

## Stop rules

- **Never re-send** after an error, timeout or no answer. Run the readback once.
- **REC refused with `inputs_moved` or `pre_stale`:** rerun PRE, then REC. Any other refusal: stop and send K1.
- **Flush lag:** a counter-table write that lands between the calls but isn't flushed when REC reads the guard passes REC.
  - The snapshot keeps PRE's guard, so once the write flushes the snapshot is invalid and E2 computes.
  - Proven: an immediate readback says RECORDED, and DIFFERS after the flush.
  - **So A-R5 starts only after a REC readback says RECORDED, taken at least 60 s after REC returned** (the worst flush lag recorded).
  - "Any write between the calls" means any flushed write. Serve-time invalidation covers the rest.
- **Send REC right after PRE's readback.**
  - Any write to a guarded input in the gap makes REC refuse; the matching audit rows include update-games, NST, WGO, rolling, lines and power play.
  - How often such writes land on a Saturday afternoon is **unknown offline**.
  - Ask for one TJ yes covering PRE, REC and PRE reruns, sent back to back outside 09:55–11:05Z and 13:40–13:52Z.

## Timing

**Production estimate:**
- **REC:** readiness about 17–26 s (17.3 s retained at a 14-day window).
- **PRE:** the input check, at most about 49–62 s (no direct production measure).
- Each call has a 115 s limit. PRE can reach half of it (57.5 s) at the worst-case factor.

**The measured number before Saturday:**
- Nothing before PRE computes v6's input check in production:
  - the function exists only from Thursday's 3.11;
  - MIG-VERIFY-V6 reads md5s only;
  - E2 calls it only after A-R4;
  - G-R2 runs in a psql session on Saturday;
  - the `ar5timing` probes time v5's inlined body, and their receipts are not evidence.
- **So:** `build_probe.py <D*> <dir>` writes `INPUT-CHECK-TIMING-<D*>.sql`.
  - One read-only connector call as postgres, limit 115 s.
  - It calls `k1_input_check_compute(D*)` once and returns `input_check_ms`, measured inside the statement, plus status and fingerprint for information.
  - Run it once after Thursday's MIG-VERIFY-V6 is VERIFIED, with its own TJ yes.
  - `check_probe.py`: FITS at 57.5 s or less (exit 0). **STOP** above 57.5 s, or on an error or timeout: come back to Chef before PRE.
  - The threshold is Chef's, with no extra headroom.
- **Is it representative?**
  - The compute evaluates every part of its result whatever the status, so there is no cheaper path while inputs are inconclusive (Thursday) than when clean (Saturday).
  - Saturday adds 1–2 days of rows and A-R3's audit rows. This is a structural argument, not a measurement.
- **No extra read:** PRE records `preMs` in the snapshot, shown by the PRE readback.

## Open: the runner for G-R2

PRE needs G-R2's verified fingerprint. The G-R2 kits (`../gr2kit/`) are psql sessions: they use `\set`/`\pset`, run as service_role, and hold G1–G6 in one REPEATABLE READ transaction. Chef has no psql login, so **the split alone does not make Saturday terminal-free.** A one-statement connector variant of G-R2 (as `ar1-connector-v3` did for A-R1) is a separate build. Chef decides.

## Proof

`ar4split-test.sh`: `ar4split-pg15.txt` and `ar4split-pg17.txt` both PASS, with 65 ok lines each and every line of the sealed re-baseline receipt in order. Besides the sealed cases, it covers:
- the echo-check and role refusals for both forms;
- a readback after every sealed refusal;
- E2's path between the calls, as service_role, including a hand-inserted row in a rolled-back transaction;
- writes between the calls: a counted wgo write, and an update-games audit row;
- REC refusals: a PRE older than 2 h, another D\* or fingerprint, no PRE, a second REC;
- PRE refused after REC;
- a REC lock timeout that leaves PRE intact;
- `psql -1`;
- flush lag;
- the probe and its checker.

The test uses `k59-cases.sh` and `k59-after.sh`.
