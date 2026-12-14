"""Decide MIG-VERIFY-AR7.sql's result (K-57). Offline.

  python3 -I check_ar7_verify.py <result.json>

RETIRED (exit 0): ro on; K1 ledger exactly steps 2 and 3; readiness md5 the shipped e0784708; every re-baseline, hold,
input-check and v6 object absent; steps 2 and 3's objects present. NOT_RETIRED (exit 3): the pre-A-R7 state (ledger
steps 2-4 + v6), i.e. the form changed nothing. DIFFERS (exit 2) otherwise; MALFORMED (exit 1)."""
import json, sys
from pathlib import Path

AFTER = ["20261201150000", "20261207100000"]
BEFORE = ["20261201150000", "20261207090000", "20261207100000", "20261212090000"]


def decide(path):
    data = json.loads(Path(path).read_text())
    rows = data["rows"] if isinstance(data, dict) and "rows" in data else (data if isinstance(data, list) else [data])
    if len(rows) != 1 or not isinstance(rows[0], dict):
        raise ValueError(f"expected one row, got {len(rows)}")
    row = {k.lower(): v for k, v in rows[0].items()}
    if row.get("ro") != "on":
        raise ValueError(f"not read only: {row.get('ro')!r}")
    ledger = row.get("ledger")
    if isinstance(ledger, str):
        ledger = [v for v in ledger.strip("{}").split(",") if v]
    if ledger == BEFORE and row.get("rebaseline_objects_absent") is False:
        return {"verdict": "NOT_RETIRED", "differs": []}
    d = []
    if ledger != AFTER:
        d.append(f"ledger {ledger} is not {AFTER}")
    if row.get("readiness_md5") != "e0784708949e33c198af29d449deb215":
        d.append(f"readiness md5 {row.get('readiness_md5')} is not the shipped e0784708")
    if row.get("rebaseline_objects_absent") is not True:
        d.append("a re-baseline, hold, input-check or v6 object is still present")
    if row.get("steps_2_3_objects_present") is not True:
        d.append("a step 2 or step 3 object is missing")
    return {"verdict": "DIFFERS" if d else "RETIRED", "differs": d}


if __name__ == "__main__":
    try:
        v = decide(sys.argv[1])
    except Exception as e:
        print(json.dumps({"verdict": "MALFORMED", "error": str(e)})); sys.exit(1)
    print(json.dumps(v)); sys.exit({"RETIRED": 0, "NOT_RETIRED": 3}.get(v["verdict"], 2))
