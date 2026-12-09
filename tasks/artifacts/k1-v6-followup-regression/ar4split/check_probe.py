"""Decide the input-check timing probe's result (K-59). Offline.

  python3 -I check_probe.py <result.json>

FITS (exit 0): ro on, run as postgres, limit 115s, input_check_ms <= 57500. STOP (exit 2): input_check_ms > 57500:
come back to Chef before PRE. MALFORMED (exit 1). A connector error or timeout (57014) never reaches this checker:
it is STOP too."""
import json, sys
from pathlib import Path

LIMIT_MS = 57500


def decide(path):
    data = json.loads(Path(path).read_text())
    rows = data["rows"] if isinstance(data, dict) and "rows" in data else (data if isinstance(data, list) else [data])
    if len(rows) != 1:
        raise ValueError(f"expected one row, got {len(rows)}")
    r = {k.lower(): v for k, v in rows[0].items()}
    if r.get("ro") != "on" or r.get("run_as") != "postgres" or r.get("stmt_timeout") != "115s":
        raise ValueError(f"frame: ro {r.get('ro')}, run_as {r.get('run_as')}, limit {r.get('stmt_timeout')}")
    ms = float(r["input_check_ms"])
    return {"verdict": "FITS" if ms <= LIMIT_MS else "STOP", "input_check_ms": ms, "limit_ms": LIMIT_MS,
            "status": r.get("status"), "fingerprint": r.get("fingerprint")}


if __name__ == "__main__":
    try:
        v = decide(sys.argv[1])
    except Exception as e:
        print(json.dumps({"verdict": "MALFORMED", "error": str(e)})); sys.exit(1)
    print(json.dumps(v)); sys.exit(0 if v["verdict"] == "FITS" else 2)
