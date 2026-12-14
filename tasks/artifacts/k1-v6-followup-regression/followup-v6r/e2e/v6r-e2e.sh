#!/usr/bin/env bash
# K-75 item 3: E2's publish under v6r end to end through PostgREST 12.0.2 at production scale. Offline, local only.
#   PGBIN=... bash v6r-e2e.sh <RK-prime export>
# Runs the sealed bprime/scale-rpc-test.sh (its database, roles and PostgREST setup) as a temporary sibling copy whose
# last step calls rpc_e2e_v6r.py instead of rpc_cases.py. Nothing sealed is edited.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); prestage=$(cd "$here/../.." && pwd); bp="$prestage/bprime"
sp=/private/tmp/claude-501/s/767438914676/scratchpad/pgrst
export PGRST=${PGRST:-$sp/postgrest} PGRST_LIBPQ=${PGRST_LIBPQ:-$sp/lib}
v="$bp/.k75-e2e-variant.sh"; trap 'rm -f "$v"' EXIT
python3 -I - "$bp/scale-rpc-test.sh" "$v" "$here" "$prestage" <<'PY'
import sys
s = open(sys.argv[1]).read(); here, pre = sys.argv[3], sys.argv[4]
o = 'python3 -I "$here/rpc_cases.py" "${DSTAR:-2026-12-08}"'
assert s.count(o) == 1
s = s.replace(o, f'K1_V6R="{pre}/followup-v6r" K1_B2PP="{pre}/k70/b2pp" '
                 f'K1_HELPERS="{pre}/../rebaseline/harness-dec04/supabase/tests/rankings_atomic_pair_helpers.sql" '
                 f'python3 -I "{here}/rpc_e2e_v6r.py" "${{DSTAR:-2026-12-08}}"')
open(sys.argv[2], "w").write(s)
PY
echo "ok  scale-rpc-test.sh $(shasum -a 256 "$bp/scale-rpc-test.sh" | cut -c1-8) copied; its last step runs rpc_e2e_v6r.py"
bash "$v" "$1"
