#!/usr/bin/env bash
# K-75: build and prove v6r's connector forms with v6's own form builder and tests, on a disposable copy of the k1 tree.
#   PGBIN=... bash v6r-forms.sh <RK-prime export> [build|check]
# The copy swaps in v6r's migration and rollback (build_v6r.py) and adds ONE line to build_forms_v6.py: the state
# document also pins public.k1_line_response_class(text,boolean), v6r's one new function. Then:
#   build: forms-v6-test.sh build (measures pins on s4 and s4 + v6r, writes the forms) and copies the forms here (forms/);
#   check: forms-v6-test.sh check with forms/ as built (regenerate byte for byte; apply, verify, refusals, rollback,
#          order), the same without Supabase's default privileges, and k70/fallback/psql-fallback-test.sh (APPLY by
#          psql -f; b'' with v6r in both orders).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); k1=$(cd "$here/../.." && pwd)
export_dir=$(cd "$1" && pwd); mode=${2:-check}
w=$(mktemp -d "${TMPDIR:-/tmp}/k1-v6rf.XXXXXX"); trap 'rm -rf "$w"' EXIT
mkdir -p "$w/fhfh"; cp -R "$k1" "$w/fhfh/k1"; c="$w/fhfh/k1/prestage"
python3 -I "$here/build_v6r.py" "$w" >/dev/null
cmp -s "$w/20261212090000_rankings_k1_input_check_rules.sql" "$here/20261212090000_rankings_k1_input_check_rules.sql"
cp "$w/20261212090000_rankings_k1_input_check_rules.sql" "$c/followup-v6/20261212090000_rankings_k1_input_check_rules.sql"
cp "$w/rollback-v6r.sql" "$c/followup-v6/rollback-v6.sql"
python3 -I - "$c/followup-v6/forms/build_forms_v6.py" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1]); s = p.read_text()
o = '       "public.k1_rebaseline_snapshot(integer,date,date)"]'
assert s.count(o) == 1
p.write_text(s.replace(o, '       "public.k1_rebaseline_snapshot(integer,date,date)",\n       "public.k1_line_response_class(text,boolean)"]  # v6r (K-75)'))
PY
echo "ok  copy: v6r migration $(shasum -a 256 "$here/20261212090000_rankings_k1_input_check_rules.sql" | cut -c1-8) and rollback-v6r; the form builder pins k1_line_response_class too"
F="$c/followup-v6/forms"
if [ "$mode" = build ]; then
  bash "$F/forms-v6-test.sh" "$export_dir" build
  mkdir -p "$here/forms"
  for f in pins-v6.json pins-gr2-after-v6.json APPLY-V6.sql ROLLBACK-V6.sql MIG-VERIFY-V6.sql build_forms_v6.py check_v6_verify.py; do cp "$F/$f" "$here/forms/$f"; done
  echo "ok  v6r forms copied to followup-v6r/forms/"
else
  for f in pins-v6.json pins-gr2-after-v6.json APPLY-V6.sql ROLLBACK-V6.sql MIG-VERIFY-V6.sql; do cp "$here/forms/$f" "$F/$f"; done
  cmp -s "$here/forms/build_forms_v6.py" "$F/build_forms_v6.py"
  bash "$F/forms-v6-test.sh" "$export_dir"
  K1_NO_DEFAULT_PRIVS=1 bash "$F/forms-v6-test.sh" "$export_dir"
  bash "$c/k70/fallback/psql-fallback-test.sh" "$export_dir"
fi
