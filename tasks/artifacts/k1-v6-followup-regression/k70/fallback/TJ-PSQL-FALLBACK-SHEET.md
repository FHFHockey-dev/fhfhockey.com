# TJ sheet: APPLY-V6 by psql (the K-70 fallback)

Use this only when Chef says so: the transport probe failed or was altered, or the connector rejected the form.

**0. Check who the service logs in as (K-77).** The forms refuse any role but `postgres`.

```bash
psql "service=rankings_k1_export" -X -At -c 'select current_user'
```

- It prints `postgres`: go on.
- It prints anything else, or fails to connect: **STOP.** Tell Chef the one word it printed. Do not try another service or a password.

**1. Apply.** Chef gives the exact file and its sha256 (v6 `e2a30bb4`, or v6r `ab69492d` if TJ chose v6r). Check it, then send it once:

```bash
shasum -a 256 <path>/APPLY-V6.sql
```

```bash
psql "service=rankings_k1_export" -X -v ON_ERROR_STOP=1 -f <path>/APPLY-V6.sql
```

- Exit 0: tell Chef "APPLY by psql: exit 0". Chef then runs 3.12 (MIG-VERIFY-V6) as usual.
- Any error: **do not run it again.** Paste the one `ERROR:` line to Chef. A refusal changes nothing (one transaction).

**Never** run ROLLBACK from this sheet; it needs its own yes.

Proof: `psql-fallback-test.sh` (PG15 and PG17): psql apply gives the pinned state and VERIFIED, and a second run is refused. For v6r: `followup-v6r/v6r-forms-pg15.txt`, `-pg17.txt`.
