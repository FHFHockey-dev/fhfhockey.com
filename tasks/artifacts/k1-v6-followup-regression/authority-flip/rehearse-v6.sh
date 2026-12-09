#!/usr/bin/env bash
# K1 offline rehearsal (K-56): today's pending-only add of the v6 follow-up row, then Thursday's flips of steps 2, 3, 4
# and step 5 (no --add-from: the row is already there). Never touches the canonical tree's files.
#   bash rehearse-v6.sh <out-dir>
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE
here=$(cd "$(dirname "$0")" && pwd)
repo=/Users/tim/Code/fhfhockey.com
out=$1
[ ! -e "$out" ] || { echo "$out exists"; exit 1; }
mkdir -p "$out/tree"
head=$(git -C "$repo" rev-parse "${REV:-HEAD}")
git -C "$repo" archive "$head" supabase tasks/TASKS/super-goal tasks/TASKS/repository-audit-remediation \
  web/lib/supabase web/supabase/migrations web/__tests__/vitest.setup.js web/vitest.config.mts web/package.json \
  web/tsconfig.json | tar -x -C "$out/tree"
ln -s "$repo/web/node_modules" "$out/tree/web/node_modules"
echo "export: HEAD $head"
run_test() {
  (cd "$out/tree/web" && ./node_modules/.bin/vitest run lib/supabase/supportedBaselineMigration.test.ts) \
    > "$out/test-$1.log" 2>&1 && echo "test $1: PASS" || { echo "test $1: FAIL (see $out/test-$1.log)"; return 1; }
}
fu="$here/../followup-v6"; mig=supabase/migrations/20261212090000_rankings_k1_input_check_rules.sql
F=(python3 -I "$here/flip_authority.py" --repo "$out/tree")
run_test baseline
if [ -e "$out/tree/$mig" ]; then
  cmp "$fu/20261212090000_rankings_k1_input_check_rules.sql" "$out/tree/$mig" && echo "the v6 row and file are already committed at HEAD (c61bb102), byte-equal; today's add is done"
  "${F[@]}" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" --source "$fu/20261212090000_rankings_k1_input_check_rules.sql" \
    --pending-only && exit 1 || true
else
  echo "--- today: pending-only add (refusals first)"
  "${F[@]}" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" --source "$fu/20261212090000_rankings_k1_input_check_rules.sql" \
    --pending-only --applied-at 2026-12-10T14:30:00Z && exit 1 || true
  "${F[@]}" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" --source "$here/../followup-v5/20261212090000_rankings_k1_input_check_rules.sql" \
    --pending-only && exit 1 || true
  [ ! -e "$out/tree/$mig" ] || { echo "a refusal wrote the file"; exit 1; }
  "${F[@]}" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" --source "$fu/20261212090000_rankings_k1_input_check_rules.sql" \
    --pending-only | sed -n '1,4p'
  cmp "$fu/20261212090000_rankings_k1_input_check_rules.sql" "$out/tree/$mig" && echo "the v6 file in the tree is byte-equal"
  run_test "after-add"
  "${F[@]}" --step 5 --add-from "$fu/DRAFT-AUTHORITY-ROW.json" --source "$fu/20261212090000_rankings_k1_input_check_rules.sql" \
    --pending-only && exit 1 || true
fi
echo "--- Thursday: steps 2, 3, 4, then step 5 without --add-from"
for s in 2 3 4; do
  "${F[@]}" --step "$s" --applied-at "2026-12-10T13:1${s}:00Z" --verify-at "2026-12-10T13:1${s}:30Z" \
    --receipt "rehearsal/step$s" | sed -n '1,2p'
  run_test "after-step$s"
done
"${F[@]}" --step 5 --applied-at 2026-12-10T14:30:00Z --verify-at 2026-12-10T14:31:00Z --receipt rehearsal/step5 | sed -n '1,3p'
run_test "after-step5"
"${F[@]}" --step 5 --applied-at 2026-12-10T14:30:00Z --verify-at 2026-12-10T14:31:00Z --receipt x && exit 1 || true
echo "--- after A-R7 (K-57): revert steps 5 and 4 to pending (refusals first)"
"${F[@]}" --step 3 --revert --applied-at 2026-12-13T07:30:00Z --verify-at 2026-12-13T07:31:00Z --receipt x && exit 1 || true
for s in 5 4; do
  "${F[@]}" --step "$s" --revert --applied-at 2026-12-13T07:30:00Z --verify-at 2026-12-13T07:31:00Z \
    --receipt "rehearsal/ar7" | sed -n '1,2p'
  run_test "after-revert$s"
done
"${F[@]}" --step 4 --revert --applied-at 2026-12-13T07:30:00Z --verify-at 2026-12-13T07:31:00Z --receipt x && exit 1 || true
echo "REHEARSAL DONE"
