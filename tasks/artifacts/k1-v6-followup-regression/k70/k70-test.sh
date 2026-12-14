#!/usr/bin/env bash
# K-70 reproductions (Lines */25 and the guard; the hold) on the A-R4 split rehearsal fixture with v6, D* = Dec 10.
# Offline. It reuses the sealed A-R4 split rehearsal
# (ar4split/ar4split-test.sh: rebaseline.sh's ready/clean fixture with v6, D* = Dec 10, where k59-cases.sh's G-R2c
# check says GO) and changes exactly this: after that GO check, it runs k70-block.sh and stops.
#   PGBIN=/opt/homebrew/opt/postgresql@17/bin bash k70-test.sh <RK-prime export>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); src="$here/../ar4split/ar4split-test.sh"
v=$(mktemp "${TMPDIR:-/tmp}/k1-k70.XXXXXX"); blk=$(mktemp "${TMPDIR:-/tmp}/k1-k70-blk.XXXXXX")
trap 'rm -f "$v" "$blk"' EXIT
python3 -I - "$here/../ar4split/k59-cases.sh" "$here/k70-block.sh" "$blk" <<'PY'
import sys
k59, block, out = sys.argv[1:4]
lines = open(k59).read().splitlines(keepends=True)
i = next(n for n, l in enumerate(lines) if l.startswith('echo "ok  G-R2 connector form at D* Dec 10'))
open(out, "w").write("".join(lines[:i + 1]) + open(block).read())
PY
python3 -I - "$src" "$v" "$blk" <<'PY'
import os, sys
src, out, blk = sys.argv[1:4]
s = open(src).read()
def rep(o, n):
    global s
    assert s.count(o) == 1, o[:60]; s = s.replace(o, n)
rep('here=$(cd "$(dirname "$0")" && pwd)\n', f'here={os.path.dirname(os.path.realpath(src))}\n')
rep('open(f"{here}/k59-cases.sh").read()', f'open("{blk}").read()')
rep('bash "$tmp/rebaseline.sh" "$1" > "$tmp/out.txt" 2>&1 ||',
    'bash "$tmp/rebaseline.sh" "$1" > "$tmp/out.txt" 2>&1 && { grep -E "^(ok  G-R2 connector|ok  K70)" "$tmp/out.txt"; '
    'grep -q "^ok  K70 reproductions done" "$tmp/out.txt" && { echo "K-70 reproductions passed on PostgreSQL $v."; exit 0; }; exit 1; } ||')
open(out, "w").write(s)
PY
bash "$v" "$1"
