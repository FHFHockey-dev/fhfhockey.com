#!/usr/bin/env bash
# K-70 item 3 fallback: APPLY-V6 (e2a30bb4) sent by psql at TJ's terminal, not the connector. Runs the sealed v6 forms
# test (followup-v6/forms/forms-v6-test.sh) unchanged, plus one case appended to its Python block: on a fresh copy of
# s4 (steps 2-4), APPLY-V6 is run by `psql -X -v ON_ERROR_STOP=1 -f` (the file as sealed, except the same v_now pin
# the forms test itself uses), then the state must equal the after pins and MIG-VERIFY-V6 must say VERIFIED; a second
# psql run must be refused with nothing changed. It also runs K-70's b'' (k70/b2pp) with v6 in both orders: MIG-VERIFY-V6
# stays VERIFIED, ROLLBACK-V6 leaves b'' in place, ROLLBACK-B2PP restores it. Offline.  PGBIN=... bash psql-fallback-test.sh <RK-prime export>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); src="$here/../../followup-v6/forms/forms-v6-test.sh"
v="$here/../../followup-v6/forms/.k70-psql-variant.sh"
trap 'rm -f "$v"' EXIT
python3 -I - "$src" "$v" <<'PY'
import sys
s = open(sys.argv[1]).read()
anchor = 'print(f"note: wrong order, then K-37\'s step 4 rollback: {r4}; ledger {state(c)[0]} (v6 goes first, as planned)")\n'
assert s.count(anchor) == 1
case = r'''import os
c = fresh("k70_psql")
p = f"{sock}/apply-v6-psql.sql"; open(p, "w").write(form("APPLY-V6.sql", "2026-12-10 14:30Z"))
cmd = [f"{os.environ['PGBIN']}/psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", sock, "-U", "postgres", "-d", "k70_psql", "-f", p]
r = subprocess.run(cmd, capture_output=True, text=True)
ok(r.returncode == 0 and state(c) == (four, A), f"K-70 fallback: APPLY-V6 by psql -f exits {r.returncode}; ledger gains 20261212090000; state = the after pins")
ok(verify(c) == ("VERIFIED", 0), "K-70 fallback: MIG-VERIFY-V6 after the psql apply: VERIFIED (exit 0)")
r2 = subprocess.run(cmd, capture_output=True, text=True)
ok(r2.returncode != 0 and state(c) == (four, A), f"K-70 fallback: a second psql run is refused (exit {r2.returncode}: {r2.stderr.strip().splitlines()[0][:90] if r2.stderr.strip() else ''}); state unchanged")
b2 = f"{here}/../../k70/b2pp"
def psqlf(db, path):
    return subprocess.run([f"{os.environ['PGBIN']}/psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", sock, "-U", "postgres", "-d", db, "-f", path],
                          capture_output=True, text=True).returncode
def pubcfg(c):
    cur = c.cursor(); cur.execute("select proconfig::text from pg_proc where oid = 'public.publish_ranking_pair(uuid,integer,date)'::regprocedure"); return cur.fetchone()[0]
c = fresh("k70_b2pp_first")
ok(psqlf("k70_b2pp_first", f"{b2}/APPLY-B2PP.sql") == 0 and run(c, "APPLY-V6.sql") == "ok" and state(c) == (four, A) and verify(c) == ("VERIFIED", 0)
   and pubcfg(c).endswith("statement_timeout=60s}"), "K-70 b'' then APPLY-V6: v6 applies, state = the after pins, MIG-VERIFY-V6 VERIFIED, b'' kept")
c = fresh("k70_b2pp_after")
ok(run(c, "APPLY-V6.sql") == "ok" and psqlf("k70_b2pp_after", f"{b2}/APPLY-B2PP.sql") == 0 and state(c) == (four, A) and verify(c) == ("VERIFIED", 0)
   and pubcfg(c).endswith("statement_timeout=60s}"), "K-70 APPLY-V6 then b'': b'' applies, state = the after pins, MIG-VERIFY-V6 still VERIFIED")
ok(run(c, "ROLLBACK-V6.sql") == "ok" and pubcfg(c).endswith("statement_timeout=60s}") and psqlf("k70_b2pp_after", f"{b2}/ROLLBACK-B2PP.sql") == 0
   and pubcfg(c) == '{"search_path=\\"\\""}', "K-70 ROLLBACK-V6 leaves b'' in place; ROLLBACK-B2PP then restores {search_path=\"\"}")
'''
open(sys.argv[2], "w").write(s.replace(anchor, anchor + case))
PY
bash "$v" "$@"
