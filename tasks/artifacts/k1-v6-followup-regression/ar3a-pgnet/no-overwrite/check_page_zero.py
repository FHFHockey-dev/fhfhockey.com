#!/usr/bin/env python3
"""Judge A-R3a-PAGE-ZERO-READ's saved row (K-75).  python3 -I check_page_zero.py <row.json>
Exit 0 PAGE_ZERO: read only, as postgres, the exact scope is the one build_ar3a.py pins, and no update-nst-gamelog
  audit exists, at any time, for that scope (the route's own lookup) or any other Nov 30 incremental overwrite=false
  scope. The SEND would start at URL 0.
Exit 2 NOT_PAGE_ZERO: an audit exists; the route would resume it (skip its acknowledged URLs, or fetch nothing if the
  chain finished). Do not send; Chef decides (the newest chain's state and continuation are printed).
Exit 1 MALFORMED."""
import hashlib, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import importlib.util
spec = importlib.util.spec_from_file_location("k1_build_ar3a", Path(__file__).resolve().parent / "build_ar3a.py")
b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)
try:
    rows = json.loads(Path(sys.argv[1]).read_text())
    r = rows[0] if isinstance(rows, list) else rows
    assert isinstance(r, dict) and (len(rows) == 1 if isinstance(rows, list) else True)
    ro, who, md, ne, nl = r["ro"], r["run_as"], r["exact_scope_md5"], int(r["exact_rows"]), int(r["like_rows"])
except Exception as e:
    print(json.dumps({"verdict": "MALFORMED", "why": str(e)[:200]})); sys.exit(1)
pinned = hashlib.md5(b.EXACT_SCOPE.encode()).hexdigest()
if ro != "on" or who != "postgres" or md != pinned:
    print(json.dumps({"verdict": "MALFORMED", "why": f"ro {ro}, run_as {who}, scope md5 {md} (pinned {pinned})"})); sys.exit(1)
ok = ne == 0 and nl == 0
print(json.dumps({"verdict": "PAGE_ZERO" if ok else "NOT_PAGE_ZERO", "exactScopeRows": ne, "nov30ScopeRows": nl,
                  "exactNewest": r.get("exact_newest"), "nov30Newest": r.get("like_newest"), "readAt": r.get("read_at")}, indent=1))
sys.exit(0 if ok else 2)
