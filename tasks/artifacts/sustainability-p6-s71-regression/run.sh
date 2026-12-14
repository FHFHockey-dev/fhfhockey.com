#!/bin/bash
# P6 S-71 regression (offline; disposable local PostgreSQL 15 or 17; no network). Usage: run.sh <15|17> [candidate-sha]
# Exports the candidate's web tree and natural-cycle migrations from this repository, installs 20261128000000 +
# 20261201010000 (as in production) and, per scenario, the S-71 migration in this folder, then runs vitest.
#   control-original    : old capture body; the 971/158 test must FAIL at the positive run (the Dec 9 HOLD)
#   s71                 : S-71 body; 971 skaters (158 prior-season baselines) finalize all four pages through the
#                         rebuild-score route; one missing / prior-season Window Z row stops page 0 with 0 scores
#   base-cycle-s71      : the existing naturalScoreCycle.test.ts on the S-71 body
#   base-visibility-s71 : the existing naturalScoreVisibility.test.ts on the S-71 body
#   producer-new-s71    : naturalScoreCycle.test.ts + producer-controls-s71.patch + the readback fixture check
# Exit status is 0 only when every scenario has its expected result.
set -uo pipefail
V=${1:?15 or 17}; CANDIDATE=${2:-40e8ce1d9564f44a1d01ee18a6e09270eb4dd5d0}
H=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$H/../../.." && pwd); pgbin=/opt/homebrew/opt/postgresql@$V/bin
OUT=$(mktemp -d "${TMPDIR:-/tmp}/s71-regression.XXXXXX"); failures=0
scenario() {
  local name=$1 with_s71=$2 patchfile=$3 expect=$4; shift 4
  local X; X=$(mktemp -d /tmp/s71-x.XXXXXX)
  env -u GIT_DIR git -C "$REPO" archive "$CANDIDATE" web/lib web/utils web/types web/pages/api/v1/sustainability web/__tests__/vitest.setup.js \
    web/package.json web/vitest.config.mts web/tsconfig.json supabase/migrations/20260716112908_production_schema_baseline.sql \
    supabase/migrations/20260725223034_add_sustainability_version_provenance.sql \
    supabase/migrations/20261128000000_sustainability_natural_score_cycle.sql \
    supabase/migrations/20261201010000_sustainability_date_wide_score_comparison.sql | tar -x -C "$X"
  ln -s "$REPO/web/node_modules" "$X/web/node_modules"
  cp "$H/naturalScoreCycle.s71.test.ts" "$H/vendor/verify-export.cjs" "$H/vendor/score-cycle.sql" "$H/vendor/fixture-check.cjs" "$X/web/lib/sustainability/"
  local mode=""
  if [ -n "$patchfile" ]; then (cd "$X" && patch -s -p1 < "$patchfile"); mode=corrected-producer; fi
  local installer="$X/supabase/migrations/20261128000000_sustainability_natural_score_cycle.sql"
  cat "$X/supabase/migrations/20261201010000_sustainability_date_wide_score_comparison.sql" >> "$installer"
  [ "$with_s71" = yes ] && cat "$H/20261212120000_sustainability_capture_prior_season_baselines.sql" >> "$installer"
  sed "s#^pgbin=.*#pgbin=$pgbin#" "$H/vendor/verify-disposable-readers.sh" > "$X/vdr.sh"
  (env -u GIT_DIR LC_ALL=C S71_PSQL="$pgbin/psql" SCORE_PROOF_MODE="$mode" bash "$X/vdr.sh" "$X" "$@") > "$OUT/$name.txt" 2>&1
  local rc=$?; rm -rf "$X"
  local got=pass; [ $rc -ne 0 ] && got=fail
  [ "$got" = "$expect" ] && verdict=OK || { verdict=UNEXPECTED; failures=$((failures+1)); }
  echo "$verdict $name: $got (expected $expect) $(grep -E 'Tests  ' "$OUT/$name.txt" | tr -s ' ')"
}
S=lib/sustainability/naturalScoreCycle.s71.test.ts; C=lib/sustainability/naturalScoreCycle.test.ts; R=lib/sustainability/naturalScoreVisibility.test.ts
scenario control-original    no  ""                                 fail $S
scenario s71                 yes ""                                 pass $S
scenario base-cycle-s71      yes ""                                 pass $C
scenario base-visibility-s71 yes ""                                 pass $R
scenario producer-new-s71    yes "$H/producer-controls-s71.patch"   pass $C
grep -q "naturalScoreCycle.s71.test.ts:[0-9]*:" "$OUT/control-original.txt" && grep -q "input coverage is incomplete" "$OUT/control-original.txt" \
  || { echo "UNEXPECTED control-original did not fail on coverage"; failures=$((failures+1)); }
grep -q "S-71 REHEARSAL" "$OUT/s71.txt" || { echo "UNEXPECTED s71 printed no rehearsal receipt"; failures=$((failures+1)); }
echo "logs: $OUT  postgres: $("$pgbin/psql" --version)  candidate: $CANDIDATE  failures: $failures"
exit $((failures > 0))
