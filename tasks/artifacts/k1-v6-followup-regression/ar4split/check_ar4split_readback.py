"""Decide A-R4-SPLIT-READBACK.sql's result after PRE or REC (K-59). Offline.

  python3 -I check_ar4split_readback.py pre|rec <D*> <fingerprint> <result.json>

States:
  NONE      no row, no snapshot
  PENDING   no row; snapshot for (Nov 19, D*) pending (-infinity), clean, this fingerprint, guard unchanged, not valid
  RECORDED  row (D*, fingerprint); snapshot ready, clean, this fingerprint, recorded after the row, guard unchanged, valid
  PENDING_MOVED  as PENDING but the guard moved since PRE (a write landed after PRE)
  anything else is DIFFERS.
After PRE: PENDING -> PRE_OK (exit 0; send REC next, within 2 h); NONE -> NOT_RECORDED (exit 3: PRE refused or never
ran; read its error). After REC: RECORDED (exit 0; A-R5 only after a RECORDED readback taken >= 60 s after REC
returned); PENDING -> NOT_RECORDED (exit 3: REC refused or never ran; PRE's state stands); NONE -> NOT_RECORDED
(exit 3: run PRE first); PENDING_MOVED -> RERUN_PRE (exit 4: a write landed between the calls; a new
PRE+REC pair is allowed under the Saturday cap). After PRE, PENDING_MOVED is DIFFERS. DIFFERS exit 2: stop and send K1 the list. MALFORMED exit 1."""
import json, sys
from pathlib import Path


def state(dstar, fp, row):
    j = lambda v: json.loads(v) if isinstance(v, str) else v
    r, s = j(row.get("rebaseline_row")), j(row.get("snapshot"))
    if r is None and s is None:
        return "NONE", []
    d = []
    base = {"cutoff": dstar, "last_served": "2026-11-19", "input_status": "clean", "fingerprint": fp,
            "guard_unchanged": True}
    if r is None and s is not None:
        want = dict(base, readiness_status="pending", pending=True, valid=False)
        d = [f"snapshot {k} = {s.get(k)!r}, not {v!r}" for k, v in want.items() if s.get(k) != v]
        if d == ["snapshot guard_unchanged = False, not True"]:
            return "PENDING_MOVED", ["an input changed since PRE: rerun PRE"]
        return ("PENDING" if not d else "DIFFERS"), d
    if not r or r.get("cutoff") != dstar or r.get("fingerprint") != fp:
        d.append(f"re-baseline row {r} is not ({dstar}, {fp[:8]}...)")
    if not s:
        d.append("a re-baseline row without a snapshot")
    else:
        want = dict(base, readiness_status="ready", pending=False, after_row=True, valid=True)
        d += [f"snapshot {k} = {s.get(k)!r}, not {v!r}" for k, v in want.items() if s.get(k) != v]
    return ("RECORDED" if not d else "DIFFERS"), d


def decide(kind, dstar, fp, path):
    data = json.loads(Path(path).read_text())
    rows = data["rows"] if isinstance(data, dict) and "rows" in data else (data if isinstance(data, list) else [data])
    if kind not in ("pre", "rec") or len(rows) != 1 or not isinstance(rows[0], dict):
        raise ValueError(f"usage, or expected one row (got {len(rows)})")
    row = {k.lower(): v for k, v in rows[0].items()}
    if row.get("ro") != "on":
        raise ValueError(f"not read only: {row.get('ro')!r}")
    st, d = state(dstar, fp, row)
    snap = row.get("snapshot"); snap = json.loads(snap) if isinstance(snap, str) else snap
    extra = {"state": st, "pre_ms": (snap or {}).get("pre_ms")}
    if kind == "pre":
        v = {"PENDING": "PRE_OK", "NONE": "NOT_RECORDED"}.get(st, "DIFFERS")
    else:
        v = {"RECORDED": "RECORDED", "PENDING": "NOT_RECORDED", "NONE": "NOT_RECORDED",
             "PENDING_MOVED": "RERUN_PRE"}.get(st, "DIFFERS")
    if v == "DIFFERS" and not d:
        d = [f"state {st} after {kind.upper()}"]
    return dict(verdict=v, differs=d, **extra)


if __name__ == "__main__":
    try:
        v = decide(*sys.argv[1:5])
    except Exception as e:
        print(json.dumps({"verdict": "MALFORMED", "error": str(e)})); sys.exit(1)
    print(json.dumps(v)); sys.exit({"PRE_OK": 0, "RECORDED": 0, "NOT_RECORDED": 3, "RERUN_PRE": 4}.get(v["verdict"], 2))
