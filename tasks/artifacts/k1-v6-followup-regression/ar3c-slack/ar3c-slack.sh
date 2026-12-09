#!/usr/bin/env bash
# K-66 slack proof: do A-R3c's rebuilds still count when they land at or after D*+2? Offline. Generates a variant of
# the sealed ar3c/ar3c-test.sh with exactly three changes, then runs it:
#   0. its own folder is the sealed ar3c/ (forms, runner, mock), as the original's;
#   1. the database gets the v6 follow-up (followup-v6, what APPLY-V6 installs Thursday) instead of v5; the A-R3c forms
#      are still built and compared from v5, as sealed (their rebuild rule text is v5's, unchanged in v6);
#   2. after the real pass, the rebuild audits are moved to Sat Dec 12 20:00Z and then Sun Dec 13 07:30Z (both at or
#      after D*+2 = Dec 10 for the harness's D* = Dec 8), and the input check is read at each point; then a control
#      moves them before the stored stamps' floor, where the rule must stop counting them.
#   PGBIN=/opt/homebrew/opt/postgresql@17/bin bash ar3c-slack.sh <RK-prime export>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); src="$here/../ar3c/ar3c-test.sh"
v=$(mktemp "${TMPDIR:-/tmp}/k1-ar3c-slack.XXXXXX"); trap 'rm -f "$v"' EXIT
python3 -I - "$src" "$v" "$here/../followup-v6/20261212090000_rankings_k1_input_check_rules.sql" <<'PY'
import sys
src, out, v6 = sys.argv[1:4]
import os; os_src = os.path.realpath(src)
s = open(src).read()
o1 = '"${P[@]}" -d t0 -v ON_ERROR_STOP=1 -f "$mig" >/dev/null'
assert s.count(o1) == 1
s = s.replace(o1, f'"${{P[@]}}" -d t0 -v ON_ERROR_STOP=1 -f "{v6}" >/dev/null')
o2 = 'echo "ok  after the real pass the input check says: $(g3 t0)"\n'
assert s.count(o2) == 1
add = r'''shift_rb() { q t0 "update public.cron_job_audit set run_time = timestamptz '$1' + (run_time - (select min(run_time) from public.cron_job_audit where job_name = '/api/v1/db/update-rolling-player-averages' and details->>'url' !~ 'dryRunUpsert')) where job_name = '/api/v1/db/update-rolling-player-averages' and details->>'url' !~ 'dryRunUpsert'" >/dev/null; }
now_g3=$(g3 t0); echo "slack: real-time rebuilds (before D*+2 = 2026-12-10): $now_g3"
[[ "$now_g3" == "clean [] rebuilt 2" ]] || { echo "slack: baseline not clean"; exit 1; }
shift_rb "2026-12-12 20:00Z"; a=$(g3 t0); echo "slack: rebuilds moved to Sat Dec 12 20:00Z (D*+2 + 2.8 d): $a"
[[ "$a" == "clean [] rebuilt 2" ]] || { echo "slack: FAIL at Sat"; exit 1; }
shift_rb "2026-12-13 07:30Z"; b=$(g3 t0); echo "slack: rebuilds moved to Sun Dec 13 07:30Z: $b"
[[ "$b" == "clean [] rebuilt 2" ]] || { echo "slack: FAIL at Sun"; exit 1; }
shift_rb "2026-11-01 00:00Z"; c=$(g3 t0); echo "slack: control, rebuilds moved before the stored floor: $c"
[[ "$c" != "clean [] rebuilt 2" ]] || { echo "slack: control did not move"; exit 1; }
shift_rb "$(q t0 "select now()")"; [[ "$(g3 t0)" == "clean [] rebuilt 2" ]] || { echo "slack: restore failed"; exit 1; }
echo "ok  SLACK: A-R3c's rebuilds count the same at or after D*+2 (no upper bound); the control shows the rule is live"
'''
s = s.replace(o2, o2 + add)
o3 = 'here=$(cd "$(dirname "$0")" && pwd)\n'
assert s.count(o3) == 1
s = s.replace(o3, 'here=' + __import__("os").path.dirname(os_src) + '\n')
open(out, "w").write(s)
PY
cp "$v" "$here/.variant.sh"; { diff "$src" "$here/.variant.sh" || true; } | grep -c '^[<>]' | sed 's/^/variant: changed lines /'
bash "$here/.variant.sh" "$1"
rm -f "$here/.variant.sh"
