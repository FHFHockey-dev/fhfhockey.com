#!/usr/bin/env bash
# Offline proof of the A-R6 readback form and checker (K-42, RULE-1209). Disposable PostgreSQL only.
#   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash ar6-test.sh
# Runs the sealed atomic-pair rehearsal (rebaseline/harness-dec04: the committed rankings_atomic_pair.sh at production
# scale, 796 skaters, through the real 20261201150000 publish and rollback) on a temporary copy with two changes:
# the Dec 5 dispatch's readback evidence carries durableCutoff as E2 writes it (the harness records '{}'), and the
# cluster stays up at the end for the A-R6 form. Then: the Dec 11/12 forms regenerate; the form, built for Dec 5
# (published, then read back) and Dec 4 (published, then rolled back), runs as sent; check_ar6.py says PASS and FAIL;
# nothing is written; and each checker rule fails on a mutated copy of the PASS result.
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd)
src=$(cd "$here/../../rebaseline/harness-dec04" && pwd)
pgbin=${PGBIN:-$(pg_config --bindir)}
tmp=$(mktemp -d /tmp/k1-ar6.XXXXXX)
for d in 2026-12-11 2026-12-12; do
  python3 -I "$here/build_ar6.py" "$d" "$tmp"; cmp -s "$tmp/A-R6-READBACK-$d.sql" "$here/A-R6-READBACK-$d.sql" \
    || { echo "FAILED: $d form does not regenerate"; exit 1; }
done
echo "ok  the Dec 11 and Dec 12 forms regenerate byte for byte"
cp -R "$src" "$tmp/h"
t="$tmp/h/supabase/tests/rankings_atomic_pair.sh"
python3 -I - "$t" "$tmp" <<'PY'
import sys
from pathlib import Path
p, tmp = Path(sys.argv[1]), sys.argv[2]
s = p.read_text()
o = "select public.record_ranking_publication_dispatch(public.fx_dispatch(), 'readback', 'complete', null, '{}');"
assert s.count(o) == 2  # line 246 (Dec 4) and the last one (Dec 5): change only the last
i = s.rindex(o)
s = s[:i] + s[i:].replace(o, o.replace("'{}'", "'{\"durableCutoff\":\"2026-12-05\",\"rankingRows\":\"54128\",\"compositeRows\":\"796\"}'"))
o = """trap '"$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT"""
assert s.count(o) == 1
s = s.replace(o, f'echo "$scratch" > {tmp}/scratch')
p.write_text(s)
PY
scratch=""
trap '[ -n "$scratch" ] && { "$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch"; }; rm -rf "$tmp"' EXIT
PGBIN="$pgbin" bash "$t" > "$tmp/harness.txt" 2>&1 || { tail -20 "$tmp/harness.txt"; exit 1; }
scratch=$(cat "$tmp/scratch")
grep -q "^Rankings atomic pair rehearsal passed" "$tmp/harness.txt"
echo "ok  the sealed atomic-pair rehearsal passed on the copy (Dec 4 published then rolled back; Dec 5 published, read back)"
psql=("$pgbin/psql" -X -q -v ON_ERROR_STOP=1 -h "$scratch" -U postgres)
snap() { "${psql[@]}" -At -c "select md5(string_agg(t, '|' order by t)) from (select (select count(*) from public.ranking_publications)::text t
  union all select (select count(*) from public.ranking_publication_dispatches)::text
  union all select md5(string_agg(id::text || status || stage, ',' order by id)) from public.ranking_publication_dispatches) x"; }
s0=$(snap)
for d in 2026-12-05 2026-12-04; do
  python3 -I "$here/build_ar6.py" "$d" "$tmp"
  "${psql[@]}" -At -F $'\t' -f "$tmp/A-R6-READBACK-$d.sql" > "$tmp/$d.txt"
  python3 -I -c 'import json,sys; f,v=open(sys.argv[1]).read().rstrip("\n").split("\t"); json.dump([{"form":f,"readback":json.loads(v)}], open(sys.argv[2],"w"))' \
    "$tmp/$d.txt" "$tmp/$d.json"
done
[ "$(snap)" = "$s0" ] || { echo "FAILED: the form changed something"; exit 1; }
echo "ok  both forms ran as sent (one row each) and wrote nothing"
set +e; p=$(python3 -I "$here/check_ar6.py" 2026-12-05 "$tmp/2026-12-05.json"); rp=$?
f=$(python3 -I "$here/check_ar6.py" 2026-12-04 "$tmp/2026-12-04.json"); rf=$?; set -e
python3 -I - "$p" "$rp" "$f" "$rf" <<'PY'
import json, sys
p, rp, f, rf = json.loads(sys.argv[1]), int(sys.argv[2]), json.loads(sys.argv[3]), int(sys.argv[4])
assert (p["verdict"], rp, p["players"]) == ("PASS", 0, 796), p
assert (f["verdict"], rf) == ("FAIL", 2) and any(x.startswith("5:") for x in f["fails"]), f
print(f"ok  Dec 5 (published, read back): PASS, 796 players, five markers, one id set")
print(f"ok  Dec 4 (published, then rolled back): FAIL: " + "; ".join(x[:70] for x in f["fails"]))
PY
python3 -I - "$here/check_ar6.py" "$tmp" <<'PY'
import copy, json, subprocess, sys
chk, tmp = sys.argv[1:3]
base = json.load(open(f"{tmp}/2026-12-05.json"))
def run(mut, rule):
    b = copy.deepcopy(base); mut(b[0]["readback"]); json.dump(b, open(f"{tmp}/m.json", "w"))
    r = subprocess.run([sys.executable, "-I", chk, "2026-12-05", f"{tmp}/m.json"], capture_output=True, text=True)
    v = json.loads(r.stdout)
    assert r.returncode == 2 and any(x.startswith(rule) for x in v["fails"]), (rule, v)
run(lambda r: r["dispatch"].append(dict(r["dispatch"][0])), "1:")
b = copy.deepcopy(base); b[0]["readback"]["dispatch"].insert(0, dict(b[0]["readback"]["dispatch"][0], status="blocked",
    stage="claim", reason="input_check_unavailable", durableCutoff=None)); json.dump(b, open(f"{tmp}/m.json", "w"))
r = subprocess.run([sys.executable, "-I", chk, "2026-12-05", f"{tmp}/m.json"], capture_output=True, text=True)
assert r.returncode == 0, r.stdout
run(lambda r: r["dispatch"][0].update(status="blocked", reason="input_check_unavailable"), "1:")
run(lambda r: r["markers"].pop(), "2:")
run(lambda r: r["markers"][0].update(status="writing"), "2:")
run(lambda r: r["markers"][1].update(writtenRows=1), "2:")
run(lambda r: r["ordering"].update(allRankingsBeforeComposite=False), "3:")
run(lambda r: r["idSets"]["last_10"].update(md5="0" * 32), "4:")
run(lambda r: r["idSets"].pop("composite"), "4:")
run(lambda r: r.update(served="2026-11-19"), "5:")
b = copy.deepcopy(base); b[0]["form"] = "G1"; json.dump(b, open(f"{tmp}/m.json", "w"))
assert subprocess.run([sys.executable, "-I", chk, "2026-12-05", f"{tmp}/m.json"], capture_output=True).returncode == 1
print("ok  an earlier blocked attempt then a complete one: PASS; each rule fails on its mutation: a second complete dispatch, a blocked one, four markers, a writing marker, short rows, "
      "late ordering, a differing id set, a missing composite set, served Nov 19; another form is MALFORMED")
PY
echo "A-R6 readback test passed on $("$pgbin/postgres" --version | cut -d' ' -f3)."
