#!/usr/bin/env python3
"""Cases for check_b2pp.py (K-74).  python3 -I check-b2pp-test.py"""
import json, subprocess, sys, tempfile
from pathlib import Path
C = str(Path(__file__).resolve().parent / "check_b2pp.py")
B = "cc750a340c7a23fcadc85163d7d8d4aeaf8874b31f2ff7bbc651c8b1627918d1"; M = "768bb790f5863f7a85f4a8c47b873c799ef0a4a49e85e3258d6785c8f66410b7"
base = dict(ro="on", body_sha256=B, config='{"search_path=\\"\\"",statement_timeout=60s}', secdef=False, ledger_rows=1,
            ledger_statement_sha256=M, def_md5="x", owner="postgres", acl="{}")
cases = [("applied, PostgreSQL array text", {}, 0),
         ("applied, JSON array", {"config": ['search_path=""', "statement_timeout=60s"], "secdef": "f", "ledger_rows": "1"}, 0),
         ("step 2's state (not applied)", {"config": '{"search_path=\\"\\""}', "ledger_rows": 0, "ledger_statement_sha256": None}, 3),
         ("not read only", {"ro": "off"}, 2), ("config without its ledger row", {"ledger_rows": 0, "ledger_statement_sha256": None}, 2),
         ("another body", {"body_sha256": "00"}, 2), ("timeout 30s", {"config": '{"search_path=\\"\\"",statement_timeout=30s}'}, 2),
         ("security definer", {"secdef": True}, 2), ("ledger sha differs", {"ledger_statement_sha256": "00"}, 2)]
bad = 0
with tempfile.TemporaryDirectory() as d:
    f = Path(d) / "r.json"
    for name, ch, want in cases + [("no row", None, 1)]:
        f.write_text("[]" if ch is None else json.dumps([{**base, **ch}]))
        rc = subprocess.run([sys.executable, "-I", C, str(f)], capture_output=True).returncode
        print(("ok  " if rc == want else "BAD ") + f"{name}: exit {rc}"); bad += rc != want
print("check_b2pp cases passed." if not bad else f"{bad} failed"); sys.exit(1 if bad else 0)
