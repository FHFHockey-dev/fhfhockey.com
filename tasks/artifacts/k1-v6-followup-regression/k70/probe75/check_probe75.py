#!/usr/bin/env python3
"""Decide the K-70 transport probe from its saved row.  python3 -I check_probe75.py <row.json>
Exit 0 TRANSPORT_OK: the 71,438-byte literal (APPLY-V6 between two LFs) arrived byte-exact, read only.
Exit 2 TRANSPORT_ALTERED: the server saw different bytes (length or md5): do not send APPLY-V6 through the
connector; use the fallback. Exit 1 MALFORMED: not one row with the expected columns.
query_bytes/query_md5 are reported, not decisive: a connector may wrap or re-frame the text it sends."""
import json, sys
from pathlib import Path
exp = json.loads((Path(__file__).resolve().parent / "expected.json").read_text())
try:
    rows = json.loads(Path(sys.argv[1]).read_text())
    row = rows[0] if isinstance(rows, list) else rows
    assert isinstance(row, dict) and (len(rows) == 1 if isinstance(rows, list) else True)
    got = {k: row[k] for k in ("ro", "apply_bytes", "apply_md5", "pad_bytes", "pad_md5", "query_bytes", "query_md5")}
except Exception as e:
    print(json.dumps({"verdict": "MALFORMED", "why": str(e)[:200]})); sys.exit(1)
same = lambda k: str(got[k]) == str(exp[k])
literal_ok = same("apply_bytes") and same("apply_md5") and same("pad_bytes") and same("pad_md5")
verdict = "TRANSPORT_OK" if literal_ok and got["ro"] == "on" else "TRANSPORT_ALTERED"
print(json.dumps({"verdict": verdict, "readOnly": got["ro"] == "on",
  "applyLiteral": "exact" if same("apply_bytes") and same("apply_md5") else f"differs: {got['apply_bytes']} B {got['apply_md5']}",
  "padding": "exact" if same("pad_bytes") and same("pad_md5") else f"differs: {got['pad_bytes']} B",
  "wholeText": "exact" if same("query_bytes") and same("query_md5") else f"re-framed by the sender: {got['query_bytes']} B (expected {exp['query_bytes']})"}, indent=1))
sys.exit(0 if verdict == "TRANSPORT_OK" else 2)
