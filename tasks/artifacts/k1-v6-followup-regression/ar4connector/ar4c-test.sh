#!/usr/bin/env bash
# A-R4 v3's connector variant on the sealed re-baseline rehearsal (rebaseline/rebaseline.sh, its ready/clean fixture),
# with v6 (K-57). Disposable PostgreSQL over a Unix socket only.
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash ar4c-test.sh <RK-prime export holding supabase/>
# Runs a temporary copy of rebaseline.sh that applies v6 after its input-check cases and runs every A-R4 step as the
# connector form, built by build_ar4c.py with that step's values and sent whole as ONE message (psql -c, as
# execute_sql sends it). Proves: the three sealed refusals (not ready, unverified fingerprint, stale) and the commit
# behave exactly as v1/v3 (every line of the sealed receipt appears in order); after each refusal the readback says
# NOT_RECORDED and after the commit RECORDED; the snapshot is valid and both public functions return the compute
# results; and the form refuses, writing nothing, without its 115 s limit (the echo check), as service_role, and inside
# a transport's own transaction (psql -1).
set -euo pipefail
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd)
v6=$(cd "$here/../followup-v6" && pwd)
reb=$(cd "$here/../../rebaseline" && pwd)
v=$("${PGBIN:-$(pg_config --bindir)}/postgres" --version | sed -E 's/.* ([0-9]+)\..*/\1/')
tmp=$(mktemp -d /tmp/k1-ar4c.XXXXXX); trap 'rm -rf "$tmp"' EXIT
cp -R "$reb/." "$tmp/"
python3 -I - "$tmp/rebaseline.sh" "$v6" "$here" "$tmp" <<'PY'
import re, sys
from pathlib import Path
p, v6, here, tmp = Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
s = p.read_text()
def rep(o, n, count=1):
    global s
    assert s.count(o) == count, (o[:60], s.count(o)); s = s.replace(o, n)
helpers = f'''
ar4c() {{  # ar4c <cutoff> <ref> <fingerprint> [psql option]: build the connector form and send it as one message
  python3 -I "{here}/build_ar4c.py" --cutoff "$1" --approval-ref "$2" --fingerprint "$3" --out "{tmp}/form.sql" >/dev/null
  "${{psql[@]}}" ${{4:-}} -c "$(cat "{tmp}/form.sql")"
}}
readback() {{  # readback <cutoff> <fingerprint> -> verdict
  "${{psql[@]}}" -At -c "select row_to_json(t) from ($(sed -e '/^begin transaction/d' -e '/^set local/d' -e '/^--/d' "{here}/A-R4-CONNECTOR-READBACK.sql" | sed 's/;$//')) t" > "{tmp}/rb.json"
  python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); r["ro"]="on"; json.dump([r], open(sys.argv[1],"w"))' "{tmp}/rb.json"
  python3 -I "{here}/check_ar4c_readback.py" "$1" "$2" "{tmp}/rb.json" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["verdict"])' || true
}}
'''
rep('''echo "== A-R4: refuses when not ready''', helpers + f'''"${{psql[@]}}" -f "{v6}/20261212090000_rankings_k1_input_check_rules.sql" >/dev/null
echo "ok  follow-up v6 applied (after the step-4 input-check cases)"
fp0=$("${{psql[@]}}" -At -c "select public.k1_input_check_compute('2026-12-10')->>'fingerprint'")
python3 -I "{here}/build_ar4c.py" --cutoff 2026-12-10 --approval-ref fixture --fingerprint "$fp0" --out "{tmp}/f.sql" >/dev/null
grep -v "^set local statement_timeout" "{tmp}/f.sql" > "{tmp}/nolimit.sql"
if "${{psql[@]}}" -c "$(cat "{tmp}/nolimit.sql")" > "{tmp}/nolimit.txt" 2>&1; then echo "committed without its limit"; exit 1; fi
grep -q "k1_ar4c_statement_timeout: 0 (expected 115s)" "{tmp}/nolimit.txt"
[ "$(readback 2026-12-10 "$fp0")" = NOT_RECORDED ]
echo "ok  connector form without its 115 s limit: refused by the echo check, nothing written (NOT_RECORDED)"
if "${{psql[@]}}" -c "set role service_role; $(cat "{tmp}/f.sql")" > "{tmp}/role.txt" 2>&1; then echo "committed as service_role"; exit 1; fi
grep -q "k1_ar4c_role: service_role" "{tmp}/role.txt"
[ "$(readback 2026-12-10 "$fp0")" = NOT_RECORDED ]
echo "ok  connector form as service_role: refused, nothing written"
if ar4c 2026-12-10 fixture "$fp0" -1 > "{tmp}/wrapped.txt" 2>&1; then echo "committed while refused (wrapped)"; exit 1; fi
grep -qE "served cutoff is not 2026-11-19; nothing recorded|not ready with the re-baseline row" "{tmp}/wrapped.txt" || {{ echo "wrapped run said:"; cat "{tmp}/wrapped.txt"; exit 1; }}
[ "$(readback 2026-12-10 "$fp0")" = NOT_RECORDED ]
echo "ok  connector form inside the transport's own transaction (psql -1): v3's checks refuse (Nov 19 not yet served here), nothing written"
echo "== A-R4: refuses when not ready''')
pat = re.compile(r'"\$\{psql\[@\]\}" -v cutoff=(\S+) -v approval_ref=(\S+) -v fingerprint=("[^"]*(?:\$\([^)]*\)[^"]*)?") -f "\$pkt/A-R4-record-rebaseline\.sql"')
s, n = pat.subn(lambda m: f'ar4c {m.group(1)} {m.group(2)} {m.group(3)}', s)
assert n == 4, n
rep('''echo "ok  A-R4 when ready but a Nov 30 NST receipt landed after the consumed rows were built: refused (stale)"''',
    '''[ "$(readback 2026-12-10 "$fp")" = NOT_RECORDED ]
echo "ok  A-R4 when ready but a Nov 30 NST receipt landed after the consumed rows were built: refused (stale)"''')
rep('''echo "ok  A-R4 when ready, inputs clean and the fingerprint verified: one row committed for 2026-12-10"''',
    f'''echo "ok  A-R4 when ready, inputs clean and the fingerprint verified: one row committed for 2026-12-10"
[ "$(readback 2026-12-10 "$fp")" = RECORDED ]
[ "$("${{psql[@]}}" -At -c "select public.read_rankings_publication_readiness(20262027, '2026-11-19', '2026-12-10') = public.k1_readiness_compute(20262027, '2026-11-19', '2026-12-10')
  and public.read_k1_rebaseline_input_check('2026-12-10') = public.k1_input_check_compute('2026-12-10')")" = t ]
echo "ok  connector form committed: readback RECORDED (row, snapshot ready/clean/fingerprint, guard unchanged, valid); both public functions return the compute results"
"${{psql[@]}}" -c "update public.wgo_skater_stats set player_id = player_id where ctid = (select ctid from public.wgo_skater_stats limit 1)" >/dev/null
sleep 1
[ "$(readback 2026-12-10 "$fp")" = DIFFERS ]
echo "ok  a later bare write to wgo_skater_stats: readback DIFFERS (guard moved, snapshot invalid)"
"${{psql[@]}}" -f "{v6}/rollback-v6.sql" >/dev/null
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
grep -E "^ok  (follow-up v6|connector form|a later bare|rollback-v6)" "$tmp/out.txt"
echo "ok  every line of the sealed receipt rebaseline-pg$v.txt appears in order ($(grep -c '^ok' "$tmp/out.txt") ok lines in all)"
echo "A-R4 connector test passed on PostgreSQL $v."
