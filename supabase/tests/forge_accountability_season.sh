#!/bin/zsh
# Proof for 20270102100000_forge_accountability_season.sql on one disposable local PostgreSQL. MADE-UP ROWS only, no network, nothing downloaded.
# Usage, from anywhere: supabase/tests/forge_accountability_season.sh [postgres major, default 15] [ledger-row-kinds.json, to run the full original rows]
# Needs python3 with psycopg2 and Homebrew's postgresql@<major>. Stops with an error if either is missing.
P=/opt/homebrew/opt/postgresql@${1:-15}/bin
[[ -x $P/initdb && -x $P/pg_ctl ]] || { print -u2 "STOP: no local PostgreSQL ${1:-15} at $P"; exit 1; }
command -v python3 > /dev/null && python3 -c 'import psycopg2' 2> /dev/null || { print -u2 "STOP: python3 with psycopg2 is missing"; exit 1; }
exec env -u GIT_DIR PG_BIN=$P python3 -B ${0:A:h}/forge_accountability_season_check.py ${2:+"$2"}
