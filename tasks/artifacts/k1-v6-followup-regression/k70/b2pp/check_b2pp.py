#!/usr/bin/env python3
"""Judge READBACK-B2PP's saved row (K-74).  python3 -I check_b2pp.py <row.json>
Exit 0 APPLIED: read only; publish_ranking_pair's body is step 2's (cc750a34), its config is exactly
  {search_path="", statement_timeout=60s}, SECURITY INVOKER, and the ledger holds 20261212140000 once with the
  migration file's sha256 (768bb790).
Exit 3 NOT_APPLIED: step 2's exact state (config {search_path=""}, ledger 0): APPLY-B2PP did not land, nothing changed.
Exit 2 DIFFERS: anything else. Stop and send K1 the row.
Exit 1 MALFORMED: not one row with the expected columns.
Owner, ACL and the definition md5 are reported, not judged (the forms never change them; b2pp-test.sh proves it)."""
import json, sys
from pathlib import Path

BODY = "cc750a340c7a23fcadc85163d7d8d4aeaf8874b31f2ff7bbc651c8b1627918d1"
MIG = "768bb790f5863f7a85f4a8c47b873c799ef0a4a49e85e3258d6785c8f66410b7"


def config(v):
    if isinstance(v, list):
        return v
    s = str(v).strip()
    if not (s.startswith("{") and s.endswith("}")):
        raise ValueError(f"config {s!r}")
    out, cur, quoted, esc = [], "", False, False
    for ch in s[1:-1]:
        if esc:
            cur += ch; esc = False
        elif ch == "\\":
            esc = True
        elif ch == '"':
            quoted = not quoted
        elif ch == "," and not quoted:
            out.append(cur); cur = ""
        else:
            cur += ch
    return out + ([cur] if cur or out else [])


try:
    rows = json.loads(Path(sys.argv[1]).read_text())
    row = rows[0] if isinstance(rows, list) else rows
    assert isinstance(row, dict) and (len(rows) == 1 if isinstance(rows, list) else True)
    got = {k: row[k] for k in ("ro", "body_sha256", "config", "secdef", "ledger_rows", "ledger_statement_sha256")}
    cfg = config(got["config"])
except Exception as e:
    print(json.dumps({"verdict": "MALFORMED", "why": str(e)[:200]})); sys.exit(1)

ro = got["ro"] == "on"
body = got["body_sha256"] == BODY
invoker = str(got["secdef"]).lower() in ("false", "f")
n = int(got["ledger_rows"])
applied = ro and body and invoker and cfg == ['search_path=""', "statement_timeout=60s"] and n == 1 \
    and got["ledger_statement_sha256"] == MIG
untouched = ro and body and invoker and cfg == ['search_path=""'] and n == 0
verdict = "APPLIED" if applied else "NOT_APPLIED" if untouched else "DIFFERS"
print(json.dumps({"verdict": verdict, "readOnly": ro, "body": "step 2's cc750a34" if body else got["body_sha256"],
                  "config": cfg, "securityInvoker": invoker, "ledgerRows": n,
                  "ledgerStatementSha256": got["ledger_statement_sha256"],
                  "reported": {k: row.get(k) for k in ("def_md5", "owner", "acl")}}, indent=1))
sys.exit(0 if applied else 3 if untouched else 2)
