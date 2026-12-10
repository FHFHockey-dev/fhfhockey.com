#!/usr/bin/env python3
"""K-80: the --since readback verdict accepts either Friday scope.  python3 -I since-either-scope-test.py
Friday goes by /db (no pg_net request id), so Chef judges with `check_ar3a.py --since`. That path reads only the scope
prefix {"version":2,"runMode":"incremental","dates":["2026-11-30"], so it must pass a clean audit of the no-overwrite
scope (TJ item 25, PAGE_ZERO) and of the overwrite=yes scope (otherwise), and still fail a wrong scope. Offline: it
feeds check_ar3a.py readback rows shaped exactly as build_ar3a.py's readback returns them."""
import json, subprocess, sys, tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
Q = "32911a3493d2dbf3697d039d54f2b6c1ea123c74da5129b83fba0a9ba22b1edf"
scope = lambda ow, extra="": ('{"version":2,"runMode":"incremental","dates":["2026-11-30"],' + extra +
                              f'"overwrite":{ow},"allowHistoricalDatedRequests":false,"queue":"{Q}"}}')


def row(sc, n="20", stopped="false"):
    return [{"ro": "on", "request_id": None, "response": None, "queued": 0, "read_at": "2026-12-11T12:50:00+00:00",
             "audit": {"runTime": "2026-12-11T12:41:10+00:00", "status": "success", "rankingsSourceDate": None, "scope": sc,
                       "state": "attempts_finished_coverage_unverified", "unresolvedCount": "0", "sourceDownIsNull": True,
                       "stoppedEarly": stopped, "auditPersistence": None, "writePersistence": None,
                       "continuationBlocked": "false", "nextIndex": n, "totalUrls": "20", "plannedRequestCount": "20"}}]


def run(r):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(r, f)
    p = subprocess.run([sys.executable, "-I", str(here / "check_ar3a.py"), "--since", "2026-12-11T12:40:00Z", f.name],
                       capture_output=True, text=True)
    Path(f.name).unlink()
    return p.returncode, json.loads(p.stdout)["verdict"]


cases = [("no-overwrite scope (item 25, PAGE_ZERO path), 20 of 20", row(scope("false")), (0, "RECEIPT_OK")),
         ("overwrite=yes scope (v2 path), 20 of 20", row(scope("true")), (0, "RECEIPT_OK")),
         ("no-overwrite scope stopped at 7 of 20", row(scope("false"), "7", "true"), (4, "CONTINUATION")),
         ("overwrite=yes scope stopped at 7 of 20", row(scope("true"), "7", "true"), (4, "CONTINUATION")),
         ("a datasetType scope", row(scope("false", '"datasetType":"x",')), (2, "FAILED")),
         ("a Dec 1 scope", row(scope("false").replace("2026-11-30", "2026-12-01")), (2, "FAILED"))]
bad = 0
for name, r, want in cases:
    got = run(r)
    print(("ok  " if got == want else "FAIL") + f" {name}: {got[1]} (exit {got[0]})")
    bad |= got != want
sys.exit(1 if bad else 0)
