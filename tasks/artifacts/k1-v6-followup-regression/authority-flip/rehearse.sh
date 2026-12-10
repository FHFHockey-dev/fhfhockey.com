#!/usr/bin/env bash
# K1 offline rehearsal of Thursday's authority flips. Never touches the canonical tree's files.
#   bash rehearse.sh <out-dir> [overlay]
# Exports the committed HEAD of /Users/tim/Code/fhfhockey.com (the files supportedBaselineMigration.test.ts reads)
# into <out-dir>/tree, links web/node_modules to the canonical one, and runs the full test before any flip and after
# each of steps 2, 3 and 4, then step 5 (the follow-up: file and row added, then flipped; K-41). With "overlay", the canonical tree's uncommitted versions of the authority file, the
# summary, the test and any untracked supabase/migrations/*.sql are copied on top first (another lane's work in
# progress, to show the counts come from the file whatever it holds).
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE
here=$(cd "$(dirname "$0")" && pwd)
repo=/Users/tim/Code/fhfhockey.com
out=$1; mode=${2:-head}
[ ! -e "$out" ] || { echo "$out exists"; exit 1; }
mkdir -p "$out/tree"
head=$(git -C "$repo" rev-parse HEAD)
git -C "$repo" archive "$head" supabase tasks/TASKS/super-goal tasks/TASKS/repository-audit-remediation \
  web/lib/supabase web/supabase/migrations web/__tests__/vitest.setup.js web/vitest.config.mts web/package.json \
  web/tsconfig.json | tar -x -C "$out/tree"
if [ "$mode" = overlay ]; then
  for f in tasks/TASKS/repository-audit-remediation/migration-authority.json \
           tasks/TASKS/super-goal/super-goal-final-summary.md web/lib/supabase/supportedBaselineMigration.test.ts; do
    cp "$repo/$f" "$out/tree/$f"
  done
  git -C "$repo" ls-files --others --exclude-standard -- 'supabase/migrations/*.sql' | while read -r f; do
    cp "$repo/$f" "$out/tree/$f"; echo "overlay untracked: $f"
  done
fi
ln -s "$repo/web/node_modules" "$out/tree/web/node_modules"
echo "export: HEAD $head, mode $mode"
run_test() {
  (cd "$out/tree/web" && ./node_modules/.bin/vitest run lib/supabase/supportedBaselineMigration.test.ts) \
    > "$out/test-$1.log" 2>&1 && echo "test $1: PASS" || { echo "test $1: FAIL (see $out/test-$1.log)"; return 1; }
}
run_test baseline
for s in 2 3 4; do
  python3 -I "$here/flip_authority.py" --repo "$out/tree" --step "$s" --applied-at "2026-12-10T13:1${s}:00Z" \
    --verify-at "2026-12-10T13:1${s}:30Z" --receipt "rehearsal/step$s" | sed -n '1,3p'
  run_test "after-step$s"
done
fu="$here/../followup-v5"
echo "--- step 5 (the follow-up): refusals first, then add and flip"
python3 -I "$here/flip_authority.py" --repo "$out/tree" --step 4 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" \
  --source "$fu/20261212090000_rankings_k1_input_check_rules.sql" --applied-at 2026-12-10T14:30:00Z \
  --verify-at 2026-12-10T14:31:00Z --receipt x && exit 1 || true
python3 -I "$here/flip_authority.py" --repo "$out/tree" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" \
  --source "$out/tree/supabase/migrations/20261207090000_rankings_k1_one_time_rebaseline.sql" \
  --applied-at 2026-12-10T14:30:00Z --verify-at 2026-12-10T14:31:00Z --receipt x && exit 1 || true
python3 -I "$here/flip_authority.py" --repo "$out/tree" --step 5 --applied-at 2026-12-10T14:30:00Z \
  --verify-at 2026-12-10T14:31:00Z --receipt x && exit 1 || true
[ ! -e "$out/tree/supabase/migrations/20261212090000_rankings_k1_input_check_rules.sql" ] || { echo "a refusal wrote the file"; exit 1; }
python3 -I "$here/flip_authority.py" --repo "$out/tree" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" \
  --source "$fu/20261212090000_rankings_k1_input_check_rules.sql" --applied-at 2026-12-10T14:30:00Z \
  --verify-at 2026-12-10T14:31:00Z --receipt rehearsal/step5 | sed -n '1,4p'
cmp "$fu/20261212090000_rankings_k1_input_check_rules.sql" "$out/tree/supabase/migrations/20261212090000_rankings_k1_input_check_rules.sql" \
  && echo "the migration file in the tree is byte-equal to the applied text"
run_test "after-step5"
python3 -I "$here/flip_authority.py" --repo "$out/tree" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" \
  --source "$fu/20261212090000_rankings_k1_input_check_rules.sql" --applied-at 2026-12-10T14:30:00Z \
  --verify-at 2026-12-10T14:31:00Z --receipt x && exit 1 || true
echo "--- second flip of step 3 (must refuse)"
python3 -I "$here/flip_authority.py" --repo "$out/tree" --step 3 --applied-at 2026-12-10T13:13:00Z \
  --verify-at 2026-12-10T13:13:30Z --receipt x && exit 1 || true
echo "--- changed files against the export"
mkdir "$out/base" && git -C "$repo" archive "$head" tasks/TASKS/super-goal tasks/TASKS/repository-audit-remediation \
  web/lib/supabase | tar -x -C "$out/base"
if [ "$mode" = overlay ]; then
  for f in tasks/TASKS/repository-audit-remediation/migration-authority.json \
           tasks/TASKS/super-goal/super-goal-final-summary.md web/lib/supabase/supportedBaselineMigration.test.ts; do
    cp "$repo/$f" "$out/base/$f"
  done
fi
(cd "$out" && git diff --no-index --numstat base/tasks tree/tasks; git diff --no-index --numstat base/web/lib tree/web/lib) || true
python3 -I - "$out/base" "$out/tree" <<'EOF'
import json, sys
p = "tasks/TASKS/repository-audit-remediation/migration-authority.json"
a = json.load(open(f"{sys.argv[1]}/{p}"))["migrations"]; b = json.load(open(f"{sys.argv[2]}/{p}"))["migrations"]
print("rows", len(a), "->", len(b), "changed:", [(x["order"], k) for x, y in zip(a, b) for k in x if x[k] != y[k]])
EOF
echo "REHEARSAL DONE"
