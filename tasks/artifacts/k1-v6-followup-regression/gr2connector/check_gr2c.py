"""Decide G-R2-CONNECTOR-<D*>.sql's result (K-61). Offline.

  python3 -I check_gr2c.py <D*> <pins.json> <result.json> [fingerprint]

Frame first (else MALFORMED, exit 1, which is HOLD): ro on, repeatable read, the echoed limit is exactly 115s, run as
postgres, sees_all_rows true, and the seven columns g0..g6 present. Then the row is turned into the psql kit's
`Gk|<json>` lines and judged by ../../ebuild/g-r1/check_gr1.py's gate, unchanged (loaded by path): GO exit 0, HOLD
exit 2. The verdict carries the fingerprint A-R4 PRE must be given."""
import importlib.util, json, sys
from pathlib import Path

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("check_gr1", here.parent.parent / "ebuild/g-r1/check_gr1.py")
gr1 = importlib.util.module_from_spec(spec); spec.loader.exec_module(gr1)


def lines(row):
    out = []
    for tag in gr1.TAGS:
        v = row[tag.lower()]
        v = json.loads(v) if isinstance(v, str) else v
        out.append(f"{tag}|{json.dumps(v)}")
    return "\n".join(out) + "\n"


def decide(dstar, pins_path, result, fingerprint=None):
    data = json.loads(Path(result).read_text())
    rows = data["rows"] if isinstance(data, dict) and "rows" in data else (data if isinstance(data, list) else [data])
    if len(rows) != 1:
        raise ValueError(f"expected one row, got {len(rows)}")
    r = {k.lower(): v for k, v in rows[0].items()}
    frame = {"ro": "on", "iso": "repeatable read", "stmt_timeout": "115s", "run_as": "postgres", "sees_all_rows": True}
    bad = {k: r.get(k) for k, v in frame.items() if r.get(k) != v}
    if bad:
        raise ValueError(f"frame: {bad} (expected {frame})")
    v = gr1.values(lines(r))
    return gr1.gate(v, dstar, json.loads(Path(pins_path).read_text()), fingerprint), lines(r)


if __name__ == "__main__":
    try:
        verdict, _ = decide(*sys.argv[1:5])
    except Exception as e:
        print(json.dumps({"verdict": "HOLD", "malformed": str(e)})); sys.exit(1)
    print(json.dumps(verdict, indent=1, default=str)); sys.exit(0 if verdict["verdict"] == "GO" else 2)
