"""Decide the input-check timing probe's result (K-59). Offline.

  python3 -I check_probe.py <result.json>

FITS (exit 0): ro on, run as postgres, limit 115s, input_check_ms <= 57500 (PRE, Chef's K-59 rule) AND the projected
G-R2c time, GR2C_RATIO x input_check_ms, <= 57500 (Chef's K-62 rule 7). GR2C_RATIO 1.8 is the largest G-R2c / probe
ratio measured at production size (../gr2connector/gr2c-scale-pg15.txt 1.42-1.64 and -pg17.txt 1.45-1.77 per run;
medians 1.52 and 1.53), rounded up; so FITS needs input_check_ms <= about 31,944. STOP (exit 2) otherwise: rework before Saturday (Chef). MALFORMED (exit 1). A connector error or timeout (57014) never reaches this checker:
it is STOP too."""
import json, sys
from pathlib import Path

LIMIT_MS = 57500
GR2C_RATIO = 1.8


def decide(path):
    data = json.loads(Path(path).read_text())
    rows = data["rows"] if isinstance(data, dict) and "rows" in data else (data if isinstance(data, list) else [data])
    if len(rows) != 1:
        raise ValueError(f"expected one row, got {len(rows)}")
    r = {k.lower(): v for k, v in rows[0].items()}
    if r.get("ro") != "on" or r.get("run_as") != "postgres" or r.get("stmt_timeout") != "115s":
        raise ValueError(f"frame: ro {r.get('ro')}, run_as {r.get('run_as')}, limit {r.get('stmt_timeout')}")
    ms = float(r["input_check_ms"])
    proj = round(ms * GR2C_RATIO)
    stop = [w for w, bad in (("PRE's input check over 57.5 s", ms > LIMIT_MS),
                             (f"projected G-R2c {proj} ms over 57.5 s", proj > LIMIT_MS)) if bad]
    return {"verdict": "STOP" if stop else "FITS", "why": stop, "input_check_ms": ms, "gr2c_projected_ms": proj,
            "gr2c_ratio": GR2C_RATIO, "limit_ms": LIMIT_MS,
            "status": r.get("status"), "fingerprint": r.get("fingerprint")}


if __name__ == "__main__":
    try:
        v = decide(sys.argv[1])
    except Exception as e:
        print(json.dumps({"verdict": "MALFORMED", "error": str(e)})); sys.exit(1)
    print(json.dumps(v)); sys.exit(0 if v["verdict"] == "FITS" else 2)
