#!/usr/bin/env bash
# Offline rehearsal of follow-up v6 at production scale under a scaled API limit (K-51/K-52, RULE-1209).
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash v6-test.sh <RK-prime export holding supabase/migrations>
# Loads A-R1 v5's production-sized database (sealed load e7cbe764 on the sealed premig harness a03e81bf), applies
# steps 2-4 by psql, records step 4's readiness for several scopes, then applies v6 and runs v6_cases.py, which proves:
#   * the 8 s case: production runs these calls 34-116x slower than this machine (AR1-RUNTIME.md: readiness 17.3 s in
#     production vs 0.14 s here). The local limit is 8 s / 116 = 69 ms. As service_role under it, step 4's readiness
#     and v5's input check (the compute functions) time out (57014);
#   * with A-R4 v3's snapshot, E2's four calls, in E2's order with E2's own dispatch writes between them, each finish
#     in at most half that limit, and return exactly what the compute functions return;
#   * every write to an input, audited or not (bare UPDATE, DELETE, INSERT, TRUNCATE; games, payload heads and raw rows
#     in scope; a watched job's audit; the pipeline state; the re-baseline row) invalidates the snapshot, and the call
#     computes (and times out); writes outside the inputs (other dates, other jobs, E2's dispatch rows) do not;
#   * every other scope (the daily dispatch, G-R2) returns step 4's readiness exactly;
#   * the hold trigger: input_check_unavailable records no hold; stale_inputs still does;
#   * rollback-v6.sql restores step 4's three functions (md5) and drops v6's objects; v6 re-applies.
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd)
prestage=$(cd "$here/.." && pwd)
kit="$prestage/../ebuild/g-r1-premig"
harness="$kit/gr1-premig-test.sh"
scale="$prestage/ar1v4/ar1v5-scale.sh"
[ "$(shasum -a 256 "$harness" | cut -d' ' -f1)" = a03e81bf9ec8ee4d0422ab2f038bb632374eb655a02353e48c44137a644d65b5 ] || { echo "harness not a03e81bf"; exit 1; }
[ "$(shasum -a 256 "$scale" | cut -d' ' -f1)" = e7cbe7647ba4fbda27311732267ab300fd13e0139a030b0e6f61304287642127 ] || { echo "ar1v5-scale.sh not e7cbe764"; exit 1; }
out=$(mktemp -d /tmp/k1-v6-out.XXXXXX)
python3 -I "$here/build_v6.py" "$1" "$out"
for f in 20261212090000_rankings_k1_input_check_rules.sql rollback-v6.sql A-R4-record-rebaseline.v3.sql; do
  cmp -s "$out/$f" "$here/$f" || { echo "FAILED: $f does not regenerate"; exit 1; }
done
echo "ok  v6, its rollback and A-R4 v3 regenerate byte for byte from step 4 (b203457d), v5 (5ce6ae74) and A-R4 v2 (740f096d)"
base_setup=$(mktemp /tmp/k1-v6-setup.XXXXXX)
awk '/^set -euo pipefail$/{f=1;next} f{print} /^echo "ok  base is R/{exit}' "$harness" | sed '1,4d' > "$base_setup"
load=$(mktemp /tmp/k1-v6-load.XXXXXX)
awk '/^start=\$\(date \+%s\)$/{f=1} f{print} /^echo "ok  production-sized load/{exit}' "$scale" > "$load"
kit=$(cd "$kit" && pwd); post_kit=$(cd "$prestage/../ebuild/g-r1" && pwd); reb=$(cd "$prestage/../rebaseline" && pwd)
export_dir=$(cd "$1" && pwd)
cd "$export_dir"
source "$base_setup"; rm -f "$base_setup"
trap '"$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch" "$out"' EXIT
source "$load"; rm -f "$load"
for f in 20261201150000_rankings_atomic_pair_publication 20261207100000_rolling_stamp_integrity \
         20261207090000_rankings_k1_one_time_rebaseline; do
  "${psql[@]}" -d base -v ON_ERROR_STOP=1 -f "supabase/migrations/$f.sql" >/dev/null
done
"${psql[@]}" -d base -c "analyze" >/dev/null
echo "ok  production-sized database with steps 2-4 applied by psql"
python3 -I "$here/v6_cases.py" "$scratch" "$here" "${DSTAR:-2026-12-08}"
echo "v6 rehearsal passed on $("${psql[@]}" -d postgres -At -c 'select version()' | cut -d' ' -f1-2)."
