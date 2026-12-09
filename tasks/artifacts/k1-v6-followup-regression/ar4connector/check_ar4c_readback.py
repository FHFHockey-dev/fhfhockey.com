"""Decide A-R4-CONNECTOR-READBACK.sql's result (K-57). Offline.

  python3 -I check_ar4c_readback.py <D*> <fingerprint> <result.json>

RECORDED (exit 0): ro on; the re-baseline row is (D*, fingerprint); the snapshot is for (Nov 19, D*), ready, clean,
the same fingerprint, recorded no earlier than the row, its guard unchanged and valid.
NOT_RECORDED (exit 3): no row and no snapshot (the form refused or never ran; safe to read its error).
DIFFERS (exit 2): anything else; send K1 the list before anything runs. MALFORMED (exit 1)."""
import json, sys
from pathlib import Path


def decide(dstar, fp, path):
    data = json.loads(Path(path).read_text())
    rows = data["rows"] if isinstance(data, dict) and "rows" in data else (data if isinstance(data, list) else [data])
    if len(rows) != 1 or not isinstance(rows[0], dict):
        raise ValueError(f"expected one row, got {len(rows)}")
    row = {k.lower(): v for k, v in rows[0].items()}
    if row.get("ro") != "on":
        raise ValueError(f"not read only: {row.get('ro')!r}")
    j = lambda v: json.loads(v) if isinstance(v, str) else v
    r, s = j(row.get("rebaseline_row")), j(row.get("snapshot"))
    if r is None and s is None:
        return {"verdict": "NOT_RECORDED", "differs": []}
    d = []
    if not r or r.get("cutoff") != dstar or r.get("fingerprint") != fp:
        d.append(f"re-baseline row {r} is not ({dstar}, {fp[:8]}...)")
    if not s:
        d.append("no snapshot")
    else:
        want = {"cutoff": dstar, "last_served": "2026-11-19", "readiness_status": "ready", "input_status": "clean",
                "fingerprint": fp, "guard_unchanged": True, "valid": True}
        d += [f"snapshot {k} = {s.get(k)!r}, not {v!r}" for k, v in want.items() if s.get(k) != v]
        if r and str(s.get("recorded_at")) < str(r.get("recorded_at")):
            d.append("snapshot recorded before the row")
    return {"verdict": "DIFFERS" if d else "RECORDED", "differs": d}


if __name__ == "__main__":
    try:
        v = decide(*sys.argv[1:4])
    except Exception as e:
        print(json.dumps({"verdict": "MALFORMED", "error": str(e)})); sys.exit(1)
    print(json.dumps(v)); sys.exit({"RECORDED": 0, "NOT_RECORDED": 3}.get(v["verdict"], 2))
