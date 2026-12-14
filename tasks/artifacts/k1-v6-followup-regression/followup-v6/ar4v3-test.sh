#!/usr/bin/env bash
# A-R4 v3 on the sealed re-baseline rehearsal (rebaseline/rebaseline.sh, its ready/clean fixture), with v6 (K-52).
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash ar4v3-test.sh <RK-prime export holding supabase/>
# Runs a temporary copy of rebaseline.sh that applies v6 after its input-check cases (those test step 4's rules) and
# runs A-R4 v3 in place of v1: every refusal (not ready, unverified fingerprint, stale) still rolls back with no row
# and no snapshot; the committed run writes one row and one snapshot; the snapshot is valid and both public functions
# return exactly the compute functions' results; then rollback-v6 and the sealed A-R7 rollback restore the shipped
# readiness. Requires every line of the sealed receipt rebaseline-pgNN.txt to appear in the same order.
set -euo pipefail
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd)
reb=$(cd "$here/../../rebaseline" && pwd)
v=$("${PGBIN:-$(pg_config --bindir)}/postgres" --version | sed -E 's/.* ([0-9]+)\..*/\1/')
tmp=$(mktemp -d /tmp/k1-ar4v3.XXXXXX); trap 'rm -rf "$tmp"' EXIT
cp -R "$reb/." "$tmp/"
python3 -I - "$tmp/rebaseline.sh" "$here" <<'PY'
import sys
from pathlib import Path
p, v6 = Path(sys.argv[1]), sys.argv[2]
s = p.read_text()
def rep(o, n, count=1):
    global s
    assert s.count(o) == count, (o, s.count(o)); s = s.replace(o, n)
rep('''echo "== A-R4: refuses when not ready''', f'''"${{psql[@]}}" -f "{v6}/20261212090000_rankings_k1_input_check_rules.sql" >/dev/null
echo "ok  follow-up v6 applied (after the step-4 input-check cases)"
echo "== A-R4: refuses when not ready''')
rep('"$pkt/A-R4-record-rebaseline.sql"', f'"{v6}/A-R4-record-rebaseline.v3.sql"', 4)
rep('''echo "ok  A-R4 with an out-of-window Nov 21 stamp: refused, rolled back, nothing written"''',
    '''[ "$("${psql[@]}" -At -c 'select count(*) from public.k1_rebaseline_check_snapshot')" = 0 ]
echo "ok  A-R4 with an out-of-window Nov 21 stamp: refused, rolled back, nothing written"''')
rep('''echo "ok  A-R4 when ready, inputs clean and the fingerprint verified: one row committed for 2026-12-10"''',
    '''echo "ok  A-R4 when ready, inputs clean and the fingerprint verified: one row committed for 2026-12-10"
[ "$("${psql[@]}" -At -c "select count(*) from public.k1_rebaseline_check_snapshot where cutoff = '2026-12-10' and input_check->>'fingerprint' = '$fp' and readiness->>'status' = 'ready'")" = 1 ]
[ "$("${psql[@]}" -At -c "select public.k1_rebaseline_snapshot(20262027, '2026-11-19', '2026-12-10') is not null
  and public.read_rankings_publication_readiness(20262027, '2026-11-19', '2026-12-10') = public.k1_readiness_compute(20262027, '2026-11-19', '2026-12-10')
  and public.read_k1_rebaseline_input_check('2026-12-10') = public.k1_input_check_compute('2026-12-10')")" = t ]
echo "ok  v3 also recorded one snapshot (ready, clean, the verified fingerprint); it is valid and both public functions return exactly the compute results"
"${psql[@]}" -c "update public.wgo_skater_stats set player_id = player_id where ctid = (select ctid from public.wgo_skater_stats limit 1)" >/dev/null
[ "$("${psql[@]}" -At -c "select public.k1_rebaseline_snapshot(20262027, '2026-11-19', '2026-12-10') is null")" = t ]
echo "ok  a bare no-op UPDATE of one wgo_skater_stats row afterwards invalidates the snapshot"
"${psql[@]}" -f "''' + v6 + '''/rollback-v6.sql" >/dev/null
echo "ok  rollback-v6 before the A-R7 rollback"''')
p.write_text(s)
PY
bash "$tmp/rebaseline.sh" "$1" > "$tmp/out.txt" 2>&1 || { tail -15 "$tmp/out.txt"; exit 1; }
python3 -I - "$reb/rebaseline-pg$v.txt" "$tmp/out.txt" <<'PY'
import sys
sealed = [l for l in open(sys.argv[1]).read().splitlines() if "PostgreSQL" not in l]
got = [l for l in open(sys.argv[2]).read().splitlines() if "PostgreSQL" not in l]
i = 0
for l in got:
    if i < len(sealed) and l == sealed[i]:
        i += 1
assert i == len(sealed), f"sealed line {i} missing: {sealed[i]!r}"
PY
grep -E "^ok  (follow-up v6|v3 also|a bare no-op|rollback-v6)" "$tmp/out.txt"
echo "ok  every line of the sealed receipt rebaseline-pg$v.txt appears in order ($(grep -c '^ok' "$tmp/out.txt") ok lines in all)"
echo "A-R4 v3 test passed on PostgreSQL $v."
