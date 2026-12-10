#!/usr/bin/env bash
# K-70 item 3 fallback: APPLY-V6 (e2a30bb4) sent by psql at TJ's terminal, not the connector. Runs the sealed v6 forms
# test (followup-v6/forms/forms-v6-test.sh) unchanged, plus one case appended to its Python block: on a fresh copy of
# s4 (steps 2-4), APPLY-V6 is run by `psql -X -v ON_ERROR_STOP=1 -f` (the file as sealed, except the same v_now pin
# the forms test itself uses), then the state must equal the after pins and MIG-VERIFY-V6 must say VERIFIED; a second
# psql run must be refused with nothing changed. Offline.  PGBIN=... bash psql-fallback-test.sh <RK-prime export>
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
'''
open(sys.argv[2], "w").write(s.replace(anchor, anchor + case))
PY
bash "$v" "$@"
