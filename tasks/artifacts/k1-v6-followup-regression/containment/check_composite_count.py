#!/usr/bin/env python3
"""Judge COMPOSITE-COUNT-READ's saved answer (K-78).  python3 -I check_composite_count.py <saved.json>
<saved.json>: the connector's answer, a JSON array holding one row {result, result_md5, result_bytes} (or that row).
Exit 0 NO_UNPUBLISHED_ROWS: every date after 2026-11-19 that holds staged-shape rows has a complete composite marker.
Exit 2 UNPUBLISHED_ROWS: at least one date holds staged-shape rows with no complete marker (the dates are listed; the
  fallback reader can return them). Counts only; Chef decides.
Exit 1 MALFORMED: not one row, the md5 or byte count does not match the text, not read only, or a field is missing."""
import hashlib, json, sys
from pathlib import Path


def bad(why):
    print(json.dumps({"verdict": "MALFORMED", "why": why})); sys.exit(1)


try:
    rows = json.loads(Path(sys.argv[1]).read_text())
    row = rows[0] if isinstance(rows, list) and len(rows) == 1 else rows if isinstance(rows, dict) else None
    text = row["result"]
    assert isinstance(text, str)
except Exception as e:
    bad(f"unreadable: {str(e)[:120]}")
if hashlib.md5(text.encode("utf-8")).hexdigest() != row.get("result_md5"):
    bad("result_md5 does not match the saved result text")
if len(text.encode("utf-8")) != int(row.get("result_bytes", -1)):
    bad("result_bytes does not match the saved result text")
try:
    r = json.loads(text)
    assert r["form"] == "K1-COMPOSITE-COUNT" and r["ro"] == "on" and r["iso"] == "repeatable read" and r["after"] == "2026-11-19"
    dates = r["dates"]
    assert isinstance(dates, list) and all(d["date"] > "2026-11-19" and int(d["rows"]) >= int(d["staged_shape_rows"]) >= 0
                                           and isinstance(d["complete_marker"], bool) for d in dates)
    assert sum(int(d["rows"]) for d in dates) == int(r["total_rows_after"])
    assert [d["date"] for d in dates] == sorted({d["date"] for d in dates})
except Exception as e:
    bad(f"shape: {type(e).__name__} {str(e)[:120]}")
loose = [d["date"] for d in dates if int(d["staged_shape_rows"]) > 0 and not d["complete_marker"]]
print(json.dumps({"verdict": "UNPUBLISHED_ROWS" if loose else "NO_UNPUBLISHED_ROWS", "unpublishedDates": loose,
                  "servedCutoff": r.get("served_cutoff"), "maxSnapshotDate": r.get("max_snapshot_date"),
                  "totalRowsAfter": r["total_rows_after"], "runAs": r.get("run_as"), "checkedAt": r.get("checked_at"),
                  "dates": [[d["date"], d["rows"], d["staged_shape_rows"], d["complete_marker"]] for d in dates]}, indent=1))
sys.exit(2 if loose else 0)
