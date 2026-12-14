#!/usr/bin/env bash
# A-R4 as two connector calls, PRE then REC (K-59), on the sealed re-baseline rehearsal (rebaseline/rebaseline.sh,
# its ready/clean fixture), with v6. Disposable PostgreSQL over a Unix socket only.
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash ar4split-test.sh <RK-prime export holding supabase/>
# A temporary copy of rebaseline.sh applies v6 after its input-check cases and runs every A-R4 step as PRE then REC
# (built by build_ar4split.py, each sent whole as ONE message, psql -c, as execute_sql sends it). Proves: the sealed
# refusals and the commit behave as v1/v3 (every line of the sealed receipt appears in order), with the readback
# verdict asserted after each; between the calls E2's path (as service_role) is not served the pending snapshot, even
# with a hand-inserted row; REC refuses a counter-table write and an audit write between the calls, a PRE older than
# 2 h, another D* or fingerprint, no PRE, a second REC; PRE refuses after REC; a REC lock timeout leaves PRE intact;
# both forms refuse without their 115 s limit and as service_role; inside a transport transaction (psql -1) PRE
# commits and a refused REC writes nothing; a write not yet flushed when REC reads the guard passes REC, but once
# flushed the readback says DIFFERS and both wrappers compute; and the timing probe and its checker.
set -euo pipefail
export LC_ALL=C TZ=UTC
here=$(cd "$(dirname "$0")" && pwd)
v6=$(cd "$here/../followup-v6" && pwd)
reb=$(cd "$here/../../rebaseline" && pwd)
v=$("${PGBIN:-$(pg_config --bindir)}/postgres" --version | sed -E 's/.* ([0-9]+)\..*/\1/')
tmp=$(mktemp -d /tmp/k1-ar4s.XXXXXX); trap 'rm -rf "$tmp"' EXIT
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
form() {{  # form pre|rec <cutoff> <ref> <fingerprint> -> path
  python3 -I "{here}/build_ar4split.py" --cutoff "$2" --approval-ref "$3" --fingerprint "$4" --out "{tmp}/forms" >/dev/null
  echo "{tmp}/forms/A-R4-$(echo "$1" | tr a-z A-Z)-$2.sql"
}}
pre() {{ "${{psql[@]}}" ${{4:-}} -c "$(cat "$(form pre "$1" "$2" "$3")")"; }}
rec() {{ "${{psql[@]}}" ${{4:-}} -c "$(cat "$(form rec "$1" "$2" "$3")")"; }}
ar4s() {{ pre "$@" && rec "$@"; }}
rb() {{  # rb pre|rec <cutoff> <fingerprint> -> verdict
  "${{psql[@]}}" -At -c "select row_to_json(t) from ($(sed -e '/^begin transaction/d' -e '/^set local/d' -e '/^--/d' "{here}/A-R4-SPLIT-READBACK.sql" | sed 's/;$//')) t" > "{tmp}/rb.json"
  python3 -I -c 'import json,sys; r=json.load(open(sys.argv[1])); r["ro"]="on"; json.dump([r], open(sys.argv[1],"w"))' "{tmp}/rb.json"
  python3 -I "{here}/check_ar4split_readback.py" "$1" "$2" "$3" "{tmp}/rb.json" > "{tmp}/rbv.json" || true
  python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["verdict"])' "{tmp}/rbv.json"
}}
refused() {{  # refused <expected text> <command...>: the command must fail and print the text
  local want=$1; shift
  if "$@" > "{tmp}/r.txt" 2>&1; then echo "committed, expected a refusal: $want"; exit 1; fi
  grep -q -- "$want" "{tmp}/r.txt" || {{ echo "expected '$want', got:"; cat "{tmp}/r.txt"; exit 1; }}
}}
rows() {{ "${{psql[@]}}" -At -c "select count(*) from public.ranking_readiness_rebaseline"; }}
'''
rep('''echo "== A-R4: refuses when not ready''', helpers + f'''"${{psql[@]}}" -f "{v6}/20261212090000_rankings_k1_input_check_rules.sql" >/dev/null
echo "ok  follow-up v6 applied (after the step-4 input-check cases)"
fp0=$("${{psql[@]}}" -At -c "select public.k1_input_check_compute('2026-12-10')->>'fingerprint'")
for k in pre rec; do
  grep -v "^set local statement_timeout" "$(form $k 2026-12-10 fixture "$fp0")" > "{tmp}/nolimit.sql"
  refused "k1_ar4$k""_statement_timeout: 0 (expected 115s)" "${{psql[@]}}" -c "$(cat "{tmp}/nolimit.sql")"
  refused "k1_ar4$k""_role: service_role" "${{psql[@]}}" -c "set role service_role; $(cat "$(form $k 2026-12-10 fixture "$fp0")")"
  [ "$(rb $k 2026-12-10 "$fp0")" = NOT_RECORDED ]
done
echo "ok  PRE and REC without their 115 s limit (echo check) and as service_role: refused, nothing written (NOT_RECORDED)"
echo "== A-R4: refuses when not ready''')
pat = re.compile(r'"\$\{psql\[@\]\}" -v cutoff=(\S+) -v approval_ref=(\S+) -v fingerprint=("[^"]*(?:\$\([^)]*\)[^"]*)?") -f "\$pkt/A-R4-record-rebaseline\.sql"')
s, n = pat.subn(lambda m: f'ar4s {m.group(1)} {m.group(2)} {m.group(3)}', s)
assert n == 4, n
rep('''echo "ok  A-R4 with an out-of-window Nov 21 stamp: refused, rolled back, nothing written"''',
    '''[ "$(rb pre 2026-12-10 "$fp")" = PRE_OK ]   # PRE committed (inputs clean); REC refused as v3 did
[ "$(rb rec 2026-12-10 "$fp")" = NOT_RECORDED ] && [ "$(rows)" = 0 ]
echo "ok  A-R4 with an out-of-window Nov 21 stamp: refused, rolled back, nothing written"''')
rep('''echo "ok  A-R4 when ready but with another fingerprint than the verified one: refused, nothing written"''',
    '''grep -q "k1_ar4pre_fingerprint" "$scratch/ar4-drift.txt"
[ "$(rb pre 2026-12-10 "$(printf 'b%.0s' $(seq 64))")" = DIFFERS ]   # the earlier PRE's snapshot stays, now invalid
echo "ok  A-R4 when ready but with another fingerprint than the verified one: refused, nothing written"''')
rep('''echo "ok  A-R4 when ready but a Nov 30 NST receipt landed after the consumed rows were built: refused (stale)"''',
    '''grep -q "k1_ar4pre_inputs" "$scratch/ar4-stale.txt"
[ "$(rb pre 2026-12-10 "$fp")" = DIFFERS ] && [ "$(rows)" = 0 ]
echo "ok  A-R4 when ready but a Nov 30 NST receipt landed after the consumed rows were built: refused (stale)"''')
k59 = (open(f"{here}/k59-cases.sh").read().replace("@TMP@", tmp).replace("@HERE@", here)
       .replace("@GR2C@", str(Path(here).parent / "gr2connector"))
       .replace("@PINS@", str(Path(here).parent / "followup-v6/forms/pins-gr2-after-v6.json")))
rep('''ar4s 2026-12-10 fixture "$fp" >/dev/null''', k59)
rep('''echo "== rollback"''', open(f"{here}/k59-after.sh").read().replace("@TMP@", tmp).replace("@HERE@", here)
    + f'''"${{psql[@]}}" -f "{v6}/rollback-v6.sql" >/dev/null
echo "ok  rollback-v6 before the A-R7 rollback"
echo "== rollback"''')
p.write_text(s)
PY
bash "$tmp/rebaseline.sh" "$1" > "$tmp/out.txt" 2>&1 || { tail -25 "$tmp/out.txt"; for f in "$tmp"/r.txt "$tmp"/rbv.json; do [ -f "$f" ] && { echo "--- $f"; cat "$f"; }; done; ls "$tmp"; exit 1; }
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
grep -E "^ok  (follow-up v6|G-R2|PRE|REC|E2|between|a write|flush|probe|A-R4|rollback-v6|wrapped|after)" "$tmp/out.txt"
echo "ok  every line of the sealed receipt rebaseline-pg$v.txt appears in order ($(grep -c '^ok' "$tmp/out.txt") ok lines in all)"
echo "A-R4 split test passed on PostgreSQL $v."
