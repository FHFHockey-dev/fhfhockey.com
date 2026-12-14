# G-R2 (the A-R4 gate) as one connector statement (K-61)

**Chef's decision (K-61, Dec 9).** The psql kits in `../gr2kit/` need a terminal. These forms do not. Each run needs TJ's yes; it is covered by Saturday's one yes, `../ar4split/SATURDAY-A-R4-RUN-SHEET.md` row 13.1. Offline; nothing has run.

| File | sha256 | What |
|---|---|---|
| `G-R2-CONNECTOR-2026-12-11.sql` | `b4841fe1` | The gate at D\* = Dec 11, Saturday's D\* |
| `G-R2-CONNECTOR-2026-12-12.sql` | `fcd8c703` | The same at D\* = Dec 12 |
| `build_gr2c.py`, `check_gr2c.py`, `gr2c-test.sh` | see `SHA256SUMS` | The builder, the checker and the proof |

## How it is built

**Source:** `build_gr2c.py <D*>` regenerates the psql kit with `../gr2kit/build_gr2.py`. For Dec 11 and Dec 12 it checks the result equals the sealed kits `9b38a533` and `af46592f`.

**The form:**
- Each of the kit's seven statements, `select 'Gk', <rest>;`, becomes the column `(select <rest>) as gk`. `<rest>` is kept byte for byte, in the kit's order.
- They sit inside one `REPEATABLE READ READ ONLY` SELECT: lock 2 s, UTC, statement limit **115 s**.
- It returns `ro`, `iso`, `stmt_timeout`, `run_as` and `sees_all_rows` with the seven values.

**Two deliberate differences from the kit,** both judged by the checker:
- **One 115 s limit for the whole read.** The kit has 30 s per statement and 100 s for G3. `check_gr2c.py` refuses (exit 1) unless the echoed limit is exactly `115s`: this is the echo check.
- **It runs as the connector's role, postgres.** The kit sets service_role for G1–G6, and that role cannot read `supabase_migrations` (G0). Postgres bypasses RLS just as service_role does; production showed postgres with bypassrls in the K-58 read. The checker refuses unless `run_as` is postgres and `sees_all_rows` is true.

**Decide:** `check_gr2c.py <D*> ../followup-v6/forms/pins-gr2-after-v6.json <result.json> [fingerprint]`.
- It turns the row into the kit's `Gk|json` lines and runs `check_gr1.py`'s gate, unchanged and loaded by path.
- GO exits 0, HOLD exits 2, a malformed result exits 1 (also HOLD).
- The verdict carries the fingerprint F that PRE is given.

## Proof

`gr2c-pg15.txt` and `gr2c-pg17.txt` both PASS. They show:
1. **The sealed kit test still reproduces its receipts.** `../gr2kit/gr2kit-test.sh` matches `gr2kit-pg<v>.txt` line for line.
2. **Both forms regenerate byte for byte.**
3. **The form matches the kit, value for value.** The fixture is the sealed premig fixture with steps 2–4 and v6 applied. On it, the kit (psql, as service_role) and the form (sent whole as one message, as postgres) return equal values for G0–G6, so G3's fingerprint is identical. `check_gr1` gate on the kit output and `check_gr2c` on the form give the same verdict, holds and fingerprint: with no fingerprint, with the same one, and with another.
4. **Refusals.** The checker refuses the form sent without its 115 s line. As service_role, the read itself fails on `supabase_migrations`. A missing column is refused too.
5. **A timeout changes nothing** (see Expected production time).

**End to end:** `../ar4split/ar4split-pg15.txt` and `ar4split-pg17.txt` add a chained case. On the ready/clean re-baseline fixture, the form at D\* = Dec 10 says GO. Its fingerprint is the one PRE is then given, and PRE then REC record.

## Expected production time against 115 s

**Evidence:** v4's connector read took 46 s round trip in production on Dec 8 (Chef's transcript). It was the same shape: G0–G6 in one statement, readiness inline as G1, G2's breakdown, and step 4's input check as G3, at D\* = Dec 7.

**Saturday's G-R2 differs in three ways:**
- G3 is v6's input check, which costs about 8% more locally.
- The readiness window grows from Nov 19→Dec 7 (18 days) to Nov 19→Dec 11 (22 days).
- A-R3's audit rows are added.

**Estimate: about 50–60 s, roughly 43–52% of 115 s.**
- It is a read, so a timeout writes nothing and is a clean HOLD (57014).
- **The ratio to the probe, measured at production size (K-62):** `gr2c-scale.sh` loads A-R1 v5's production-sized database with steps 2–4 and v6 applied. It times G-R2c whole and the probe alone, each after a server restart, three runs (`gr2c-scale-pg15.txt`, `-pg17.txt`). G-R2c is 1.42–1.77 times the probe per run (PG15 1.42–1.64, PG17 1.45–1.77), with medians 1.52 and 1.53.
- **So Thursday's probe projects G-R2c** at 1.8 × `input_check_ms`, the highest run rounded up,. `check_probe.py` reports that projection and says STOP if it is over 57.5 s, that is if the probe is over about 31.9 s (amendment stop rule 7).
- **A timeout records nothing.** The read is one READ ONLY transaction, and holds are only written by a dispatch-row update. Proven in `gr2c-pg15/17.txt`: a timeout forced at 1 ms leaves the holds, dispatches, snapshot and re-baseline rows unchanged, and a write appended to the read is refused (25006). Saturday allows one retry on a timeout (run sheet row 13.1r).
