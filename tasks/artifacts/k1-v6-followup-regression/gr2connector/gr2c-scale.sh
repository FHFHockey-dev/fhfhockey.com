#!/usr/bin/env bash
# G-R2c's time relative to the input check alone, at production size (K-62). Offline; synthetic data; disposable
# PostgreSQL only.   PGBIN=/opt/homebrew/opt/postgresql@15/bin bash gr2c-scale.sh <RK-prime export>
# Loads A-R1 v5's production-sized database (sealed load e7cbe764 on the sealed premig harness a03e81bf, as
# ../followup-v6/v6-test.sh does), applies steps 2-4 and v6 by psql, records the ledger rows, analyzes, then times at
# D* = Dec 8 (the load's last day), each after a server restart, three runs each, as one message the way the connector
# sends it: (a) G-R2-CONNECTOR-2026-12-08.sql whole; (b) the timing probe INPUT-CHECK-TIMING-2026-12-08.sql (the same
# k1_input_check_compute call as G-R2c's G3 and PRE). R = median(a) / median(b) projects G-R2c from Thursday's measured
# probe: G-R2c ~ R x input_check_ms.
set -euo pipefail
export TZ=UTC PGTZ=UTC LC_ALL=C LANG=C
here=$(cd "$(dirname "$0")" && pwd)
prestage=$(cd "$here/.." && pwd)
kit="$prestage/../ebuild/g-r1-premig"
harness="$kit/gr1-premig-test.sh"
scale="$prestage/ar1v4/ar1v5-scale.sh"
[ "$(shasum -a 256 "$harness" | cut -d' ' -f1)" = a03e81bf9ec8ee4d0422ab2f038bb632374eb655a02353e48c44137a644d65b5 ] || { echo "harness not a03e81bf"; exit 1; }
[ "$(shasum -a 256 "$scale" | cut -d' ' -f1)" = e7cbe7647ba4fbda27311732267ab300fd13e0139a030b0e6f61304287642127 ] || { echo "ar1v5-scale.sh not e7cbe764"; exit 1; }
out=$(mktemp -d /tmp/k1-gr2cs.XXXXXX)
python3 -I "$here/build_gr2c.py" 2026-12-08 "$out" >/dev/null
python3 -I "$prestage/ar4split/build_probe.py" 2026-12-08 "$out" >/dev/null
base_setup=$(mktemp /tmp/k1-gr2cs-setup.XXXXXX)
awk '/^set -euo pipefail$/{f=1;next} f{print} /^echo "ok  base is R/{exit}' "$harness" | sed '1,4d' > "$base_setup"
load=$(mktemp /tmp/k1-gr2cs-load.XXXXXX)
awk '/^start=\$\(date \+%s\)$/{f=1} f{print} /^echo "ok  production-sized load/{exit}' "$scale" > "$load"
kit=$(cd "$kit" && pwd); post_kit=$(cd "$prestage/../ebuild/g-r1" && pwd); reb=$(cd "$prestage/../rebaseline" && pwd)
export_dir=$(cd "$1" && pwd)
cd "$export_dir"
source "$base_setup"; rm -f "$base_setup"
trap '"$pgbin/pg_ctl" -D "$scratch/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$scratch" "$out"' EXIT
source "$load"; rm -f "$load"
for f in 20261201150000_rankings_atomic_pair_publication 20261207100000_rolling_stamp_integrity \
         20261207090000_rankings_k1_one_time_rebaseline; do
  "${psql[@]}" -d base -v ON_ERROR_STOP=1 -f "supabase/migrations/$f.sql" -c "insert into supabase_migrations.schema_migrations (version) values ('${f%%_*}')" >/dev/null
done
"${psql[@]}" -d base -v ON_ERROR_STOP=1 -f "$prestage/followup-v6/20261212090000_rankings_k1_input_check_rules.sql" \
  -c "insert into supabase_migrations.schema_migrations (version) values ('20261212090000')" -c "analyze" >/dev/null
echo "ok  production-sized database with steps 2-4 and v6 applied by psql, ledger rows recorded, analyzed"
python3 -I - "$scratch" "$out" "$pgbin" <<'PY'
import json, statistics, subprocess, sys, time
import psycopg2
sock, out, pgbin = sys.argv[1:4]
forms = {"G-R2c": open(f"{out}/G-R2-CONNECTOR-2026-12-08.sql").read(),
         "probe": open(f"{out}/INPUT-CHECK-TIMING-2026-12-08.sql").read()}
times = {k: [] for k in forms}
for run in range(3):
    for name, sql in forms.items():
        subprocess.run([f"{pgbin}/pg_ctl", "-D", f"{sock}/data", "-m", "fast", "-w", "restart", "-l", f"{sock}/postgres.log"],
                       check=True, capture_output=True)
        c = psycopg2.connect(host=sock, dbname="base", user="postgres"); c.autocommit = True
        cur = c.cursor(); t = time.perf_counter(); cur.execute(sql); row = cur.fetchone(); dt = time.perf_counter() - t
        names = [d.name for d in cur.description]; r = dict(zip(names, row)); c.close()
        times[name].append(dt)
        if name == "G-R2c":
            assert r["stmt_timeout"] == "115s" and r["g3"]["fingerprint"]
            fp = r["g3"]["fingerprint"]
        else:
            assert r["fingerprint"] == fp, "probe and G-R2c's G3 disagree"
            print(f"run {run + 1}: G-R2c {times['G-R2c'][-1]*1000:.0f} ms, probe {dt*1000:.0f} ms (probe's own input_check_ms {r['input_check_ms']}); same fingerprint")
a, b = statistics.median(times["G-R2c"]), statistics.median(times["probe"])
print(f"median G-R2c {a*1000:.0f} ms, median probe {b*1000:.0f} ms: R = {a/b:.2f}")
json.dump({"R": round(a / b, 3), "gr2c_ms": [round(x*1000) for x in times["G-R2c"]], "probe_ms": [round(x*1000) for x in times["probe"]]},
          open(f"{out}/r.json", "w"))
print("R " + json.dumps(json.load(open(f"{out}/r.json"))))
PY
echo "G-R2c scale timing finished on $("${psql[@]}" -d postgres -At -c 'select version()' | cut -d' ' -f1-2)."
