#!/usr/bin/env bash
# K1 offline rehearsal (K-74): Thursday's flips of steps 2, 3, 4 and 5 (v6), then step 6 (b'') with --add-from, on an
# export of the given revision. Never touches the canonical tree's files.   bash rehearse-b2pp.sh <out-dir>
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
b="$here/../k70/b2pp"; mig=supabase/migrations/20261212140000_rankings_publish_pair_statement_timeout.sql
F=(python3 -I "$here/flip_authority.py" --repo "$out/tree")
T=(--applied-at 2026-12-10T14:30:00Z --verify-at 2026-12-10T14:31:00Z --receipt /chef/receipt.json)
run_test baseline
[ ! -e "$out/tree/$mig" ] && echo "b'' file absent at HEAD, as expected"
for s in 2 3 4 5; do "${F[@]}" --step $s "${T[@]}" | sed -n '1,2p'; done
run_test after-steps-2-5
echo "--- step 6 refusals first"
"${F[@]}" --step 6 "${T[@]}" && exit 1 || true
"${F[@]}" --step 6 --add-from "$b/DRAFT-AUTHORITY-ROW-B2PP.json" --source "$here/../k70/b2pp/APPLY-B2PP.sql" "${T[@]}" && exit 1 || true
"${F[@]}" --step 4 --add-from "$b/DRAFT-AUTHORITY-ROW-B2PP.json" --source "$b/20261212140000_rankings_publish_pair_statement_timeout.sql" "${T[@]}" && exit 1 || true
[ ! -e "$out/tree/$mig" ] || { echo "a refusal wrote the file"; exit 1; }
echo "--- step 6"
"${F[@]}" --step 6 --add-from "$b/DRAFT-AUTHORITY-ROW-B2PP.json" --source "$b/20261212140000_rankings_publish_pair_statement_timeout.sql" "${T[@]}" | sed -n '1,4p'
cmp "$b/20261212140000_rankings_publish_pair_statement_timeout.sql" "$out/tree/$mig" && echo "the b'' file in the tree is byte-equal"
run_test after-step-6
"${F[@]}" --step 6 --add-from "$b/DRAFT-AUTHORITY-ROW-B2PP.json" --source "$b/20261212140000_rankings_publish_pair_statement_timeout.sql" "${T[@]}" && exit 1 || true
"${F[@]}" --step 6 "${T[@]}" && exit 1 || true
echo "second flips refused"
(cd "$out/tree" && git -C "$repo" diff --no-index --stat -- /dev/null /dev/null >/dev/null 2>&1 || true)
python3 -I - "$repo" "$out/tree" "$head" <<'PY'
import json, subprocess, sys
repo, tree, head = sys.argv[1:4]
a = json.loads(subprocess.run(["git", "-C", repo, "show", f"{head}:tasks/TASKS/repository-audit-remediation/migration-authority.json"], capture_output=True, check=True).stdout)["migrations"]
b = json.load(open(f"{tree}/tasks/TASKS/repository-audit-remediation/migration-authority.json"))["migrations"]
pa = {r["path"]: r for r in a}
changed = [r["path"].split("/")[-1][:14] for r in b if pa.get(r["path"], {}).get("deploymentState") != r["deploymentState"]
           or {k: v for k, v in pa.get(r["path"], {}).items() if k != "order"} != {k: v for k, v in r.items() if k != "order"}]
print(f"rows {len(a)} -> {len(b)}; rows whose content changed (order ignored): {changed}")
PY
echo "rehearsal passed"
