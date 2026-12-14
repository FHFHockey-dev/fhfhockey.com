#!/usr/bin/env bash
# K-75: run K1's sealed v6 suites against v6r, on a disposable copy of the k1 evidence tree. Offline.
#   PGBIN=... bash v6r-regress.sh <k70r|v6|ar4v3|ar4split> <RK-prime export>
# The copy swaps in exactly: followup-v6's migration and rollback-v6.sql (v6r's, from build_v6r.py), and for k70r the
# K-70 block (k70r-block.sh, the v6r expectations). v6-test.sh's regenerate check then covers A-R4 v3 only (v6r is
# not build_v6.py's output). Nothing else in the copy changes; the originals are never touched.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); k1=$(cd "$here/../.." && pwd)
suite=$1; export_dir=$(cd "$2" && pwd)
w=$(mktemp -d "${TMPDIR:-/tmp}/k1-v6r.XXXXXX"); trap 'rm -rf "$w"' EXIT
mkdir -p "$w/fhfh"; cp -R "$k1" "$w/fhfh/k1"
c="$w/fhfh/k1/prestage"
python3 -I "$here/build_v6r.py" "$w" >/dev/null
cp "$w/20261212090000_rankings_k1_input_check_rules.sql" "$c/followup-v6/20261212090000_rankings_k1_input_check_rules.sql"
cp "$w/rollback-v6r.sql" "$c/followup-v6/rollback-v6.sql"
cmp -s "$w/20261212090000_rankings_k1_input_check_rules.sql" "$here/20261212090000_rankings_k1_input_check_rules.sql"
echo "ok  copy: followup-v6's migration is v6r $(shasum -a 256 "$here/20261212090000_rankings_k1_input_check_rules.sql" | cut -c1-8), its rollback is rollback-v6r"
python3 -I - "$c/followup-v6/v6-test.sh" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1]); s = p.read_text()
o = "for f in 20261212090000_rankings_k1_input_check_rules.sql rollback-v6.sql A-R4-record-rebaseline.v3.sql; do"
assert s.count(o) == 1
p.write_text(s.replace(o, "for f in A-R4-record-rebaseline.v3.sql; do"))
PY
case "$suite" in
  k70r) cp "$here/k70r-block.sh" "$c/k70/k70-block.sh"; bash "$c/k70/k70-test.sh" "$export_dir" ;;
  v6) bash "$c/followup-v6/v6-test.sh" "$export_dir" ;;
  ar4v3) bash "$c/followup-v6/ar4v3-test.sh" "$export_dir" ;;
  ar4split) bash "$c/ar4split/ar4split-test.sh" "$export_dir" ;;
  *) echo "unknown suite $suite"; exit 1 ;;
esac
