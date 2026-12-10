"""Decide MIG-VERIFY-V6.sql's result (K-55). Offline.

  python3 -I check_v6_verify.py <result.json>

<result.json>: the returned rows saved verbatim (one row). Exit 0 = VERIFIED, 2 = DIFFERS, 1 = malformed.
VERIFIED needs: ro on; the K1 ledger exactly steps 2-4 plus 20261212090000; the state document exactly pins-v6.json's
"after" (v6's seven function md5s and EXECUTE grants, the snapshot table with RLS and no privilege for the API roles)."""
import json, sys
from pathlib import Path

here = Path(__file__).resolve().parent
LEDGER = ["20261201150000", "20261207090000", "20261207100000", "20261212090000"]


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
    state = row.get("state")
    if isinstance(state, str):
        state = json.loads(state)
    want = json.loads((here / "pins-v6.json").read_text())["after"]
    differs = [] if ledger == LEDGER else [f"ledger {ledger} is not {LEDGER}"]
    for k in sorted(set(want) | set(state or {})):
        if (state or {}).get(k) != want.get(k):
            differs.append(f"{k}: {(state or {}).get(k)} is not {want.get(k)}")
    return {"verdict": "DIFFERS" if differs else "VERIFIED", "differs": differs}


if __name__ == "__main__":
    try:
        v = decide(sys.argv[1])
    except Exception as error:
        print(json.dumps({"verdict": "MALFORMED", "error": str(error)}))
        sys.exit(1)
    print(json.dumps(v))
    sys.exit(0 if v["verdict"] == "VERIFIED" else 2)
