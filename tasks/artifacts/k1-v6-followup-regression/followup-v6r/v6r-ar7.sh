#!/usr/bin/env bash
# K-75: A-R7 (retire the re-baseline) for v6r, built and proven by A-R7's own builder and test on a disposable copy.
#   PGBIN=... bash v6r-ar7.sh <RK-prime export> [build|check]
# The copy swaps in v6r's migration, rollback-v6r and forms/ (v6r-forms.sh), and changes build_ar7.py in two places
# only: the pinned rollback sha (rollback-v6r's) and k1_line_response_class added to the functions that must be gone.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); k1=$(cd "$here/../.." && pwd)
export_dir=$(cd "$1" && pwd); mode=${2:-check}
w=$(mktemp -d "${TMPDIR:-/tmp}/k1-v6r7.XXXXXX"); trap 'rm -rf "$w"' EXIT
mkdir -p "$w/fhfh"; cp -R "$k1" "$w/fhfh/k1"; c="$w/fhfh/k1/prestage"
cp "$here/20261212090000_rankings_k1_input_check_rules.sql" "$c/followup-v6/"
cp "$here/rollback-v6r.sql" "$c/followup-v6/rollback-v6.sql"
for f in pins-v6.json pins-gr2-after-v6.json APPLY-V6.sql ROLLBACK-V6.sql MIG-VERIFY-V6.sql build_forms_v6.py; do cp "$here/forms/$f" "$c/followup-v6/forms/$f"; done
python3 -I - "$c/ar7form/build_ar7.py" "$(shasum -a 256 "$here/rollback-v6r.sql" | cut -d' ' -f1)" <<'PY'
import sys
from pathlib import Path
p, sha = Path(sys.argv[1]), sys.argv[2]; s = p.read_text()
for o, n in (('"701d5ec18c1105d381df17f4803adc483eddbdcfb20d36e9f26f8c3552abed95"', f'"{sha}"'),
             ('"public.k1_rebaseline_guard(integer,date,date)", "public.k1_rebaseline_snapshot(integer,date,date)"]',
              '"public.k1_rebaseline_guard(integer,date,date)", "public.k1_rebaseline_snapshot(integer,date,date)",\n           "public.k1_line_response_class(text,boolean)"]  # v6r (K-75)')):
    assert s.count(o) == 1, o[:50]; s = s.replace(o, n)
p.write_text(s)
PY
echo "ok  copy: v6r migration, rollback-v6r and forms; build_ar7 pins rollback-v6r and requires k1_line_response_class gone"
A="$c/ar7form"
if [ "$mode" = build ]; then
  bash "$A/ar7-test.sh" "$export_dir" build
  mkdir -p "$here/ar7"; for f in A-R7-RETIRE-REBASELINE.sql MIG-VERIFY-AR7.sql build_ar7.py; do cp "$A/$f" "$here/ar7/$f"; done
  echo "ok  v6r A-R7 forms copied to followup-v6r/ar7/"
else
  for f in A-R7-RETIRE-REBASELINE.sql MIG-VERIFY-AR7.sql; do cp "$here/ar7/$f" "$A/$f"; done
  cmp -s "$here/ar7/build_ar7.py" "$A/build_ar7.py"
  bash "$A/ar7-test.sh" "$export_dir"
  K1_NO_DEFAULT_PRIVS=1 bash "$A/ar7-test.sh" "$export_dir"
fi
