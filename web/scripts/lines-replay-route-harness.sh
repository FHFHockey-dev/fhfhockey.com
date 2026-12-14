#!/usr/bin/env bash
# Lines BATCH-1 route harness driver (offline; Unix-socket Postgres only; the network is denied inside the test).
# Runs __tests__/integration/lines-replay-route.realdb.test.ts against the real handlers of a given commit (default the
# deployed 40e8ce1d9, exported with git archive into scratch) on fresh prod-shaped clusters, once with the Lines grant
# and once without. Production inputs stay outside the repo and are passed by path.
#
#   bash web/scripts/lines-replay-route-harness.sh <scratch dir (short path)> <exported origin/master supabase/migrations dir> \
#        <lines-grant-20261208 dir> <lines-replay-20261208/batch-1 dir> [--selftest]
#   env: POSTGREST_BIN (pinned PostgREST v12.0.2), POSTGREST_LIBPQ (dir with an x86_64 libpq.5.dylib, K1's recipe),
#        LINES_REPLAY_ROUTE_INPUTS (lines-replay-20261208/route-inputs/),
#        ROUTE_COMMIT (default 40e8ce1d9; "worktree" runs this checkout's web/ as is), PG_MAJOR (default 15)
#        LINES_REPLAY_FLAGS (default <batch-1>/inputs/ROUTE-FLAGS.json; a flag-variant file for flip runs)
#        LINES_REPLAY_WRITE_ROWS=1 keeps the written rows' content in the result, beside their md5s (equivalence diffs)
#        LINES_REPLAY_REACH_EXTRA (scratch proofs only) a JSON file of claim ids the L-43 reach check treats as the items' own
# --selftest drives the whole path on synthetic rows (load, handler-module import with the network denied, grant, install,
# ticks to the end, status, receipt-vs-writes comparison) with a stub in place of the real handler, with and without the
# grant, and passes only if POSTGREST_BIN is the one input still missing.
# Writes <scratch>/route-result-<commit>-<grant>.json per run. Exit 0 only if every run passed.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); web=$(dirname "$here"); repo=$(dirname "$web")
scratch=$1; migs=$2; grant=$(cd "$3" && pwd); batch1=$(cd "$4" && pwd); mode=${5:-}
commit=${ROUTE_COMMIT:-40e8ce1d9}; v=${PG_MAJOR:-15}; pgb=/opt/homebrew/opt/postgresql@$v/bin
port=$((55500 + v))
mkdir -p "$scratch"

# 1. the handler tree: an export of web/ at the commit (or this checkout), with this harness copied in
if [ "$commit" = "worktree" ]; then
  tree=$web
else
  tree=$scratch/route-$commit/web
  rm -rf "$scratch/route-$commit" && mkdir -p "$scratch/route-$commit"
  git -C "$repo" archive "$commit" web | tar -x -C "$scratch/route-$commit" || { echo "git archive $commit failed"; exit 2; }
  ln -s "$web/node_modules" "$tree/node_modules"
  mkdir -p "$tree/__tests__/integration"
  cp -R "$web/__tests__/integration/linesReplayRoute" "$tree/__tests__/integration/"
  cp "$web/__tests__/integration/lines-replay-route.realdb.test.ts" "$tree/__tests__/integration/"
fi

# 2. one prod-shaped template cluster (the grant packet's build), copied fresh for each run
template=$scratch/rht$v
bash "$grant/harness/stop.sh" "$v" "$template"
python3 -I "$grant/harness/build.py" "$v" "$template" "$migs" "$grant/inputs/migration-authority.octoberBranch-6144be4e3.json" \
  "$grant/harness/prod-deltas.sql" > "$scratch/rht$v-build.log" 2>&1 || { echo "cluster build failed: $scratch/rht$v-build.log"; exit 2; }
LC_ALL=C TZ=UTC "$pgb/pg_ctl" -D "$template/d" -m fast stop > /dev/null

inputs=${LINES_REPLAY_ROUTE_INPUTS:-}
selftest=0
if [ "$mode" = "--selftest" ]; then selftest=1; inputs=$web/__tests__/integration/linesReplayRoute/fixtures/synthetic-route-inputs; fi
grants="with without"
status=0
for g in $grants; do
  w=$scratch/rhw$v
  bash "$grant/harness/stop.sh" "$v" "$w"
  mkdir -p "$w/s" && cp -R "$template/d" "$w/d"
  LC_ALL=C TZ=UTC "$pgb/pg_ctl" -D "$w/d" -l "$w/server.log" -w start \
    -o "-p $port -k $w/s -c listen_addresses='' -c timezone=UTC -c log_min_messages=warning" > /dev/null
  tag=$g; [ $selftest -eq 1 ] && tag=selftest-$g
  result=$scratch/route-result-$commit-$tag.json
  # env -i: no shell variable reaches the handlers; they see only what is set here and in the test.
  (cd "$tree" && env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" LANG=C LINES_REPLAY_ROUTE=1 LINES_REPLAY_ROUTE_SELFTEST=$selftest LINES_REPLAY_GRANT=$g \
      POSTGREST_BIN="${POSTGREST_BIN:-}" POSTGREST_LIBPQ="${POSTGREST_LIBPQ:-}" LINES_REPLAY_ROUTE_INPUTS="$inputs" \
      LINES_REPLAY_DB_SOCKET="$w/s" LINES_REPLAY_DB_PORT=$port LINES_REPLAY_BATCH1_DIR="$batch1" \
      LINES_REPLAY_GRANT_DIR="$grant/results/live/packet-v1" LINES_REPLAY_FLAGS="${LINES_REPLAY_FLAGS:-$batch1/inputs/ROUTE-FLAGS.json}" \
      LINES_REPLAY_RESULT="$result" LINES_REPLAY_HANDLER_ROOT="$tree" LINES_REPLAY_WRITE_ROWS="${LINES_REPLAY_WRITE_ROWS:-}" LINES_REPLAY_REACH_EXTRA="${LINES_REPLAY_REACH_EXTRA:-}" \
      npx vitest run __tests__/integration/lines-replay-route.realdb.test.ts) > "$scratch/route-$commit-$tag.log" 2>&1
  rc=$?
  echo "$commit $tag exit $rc (result $result, log $scratch/route-$commit-$tag.log)"
  [ $rc -eq 0 ] || status=1
  bash "$grant/harness/stop.sh" "$v" "$w"
done
bash "$grant/harness/stop.sh" "$v" "$template"
exit $status
