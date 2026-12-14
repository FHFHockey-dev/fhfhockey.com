#!/usr/bin/env python3
"""Build TRANSPORT-PROBE-75K.sql (K-70 item 3): a read-only connector probe that carries APPLY-V6's exact bytes
as one dollar-quoted literal, plus padding, and echoes the server-side length and md5 of each part and of the
whole submitted text. Regenerates byte for byte:  python3 -I build_probe75.py [check]"""
import hashlib, json, sys
from pathlib import Path
here = Path(__file__).resolve().parent
apply = (here / "../../followup-v6/forms/APPLY-V6.sql").read_bytes()
assert hashlib.sha256(apply).hexdigest().startswith("e2a30bb4") and len(apply) == 71436
TAG, PTAG = "$k70probe$", "$k70pad$"
assert TAG.encode() not in apply and PTAG.encode() not in apply and max(apply) < 128
head = ("-- K-70 transport probe (~75 KB). PROPOSED; needs its own TJ yes. Read only: nothing is written, nothing runs\n"
        "-- from the carried text (it is a string literal). Run ONCE through the connector before 3.11; save the row\n"
        "-- verbatim; decide with check_probe75.py. An error, a timeout or no response: STOP, no retry; use the fallback.\n"
        "begin transaction isolation level repeatable read read only;\n"
        "set local statement_timeout = '30s';\n"
        "select current_setting('transaction_read_only') as ro, current_user as run_as,\n"
        "  octet_length(a.t) as apply_bytes, md5(a.t) as apply_md5,\n"
        "  octet_length(p.t) as pad_bytes, md5(p.t) as pad_md5,\n"
        "  octet_length(current_query()) as query_bytes, md5(current_query()) as query_md5\n"
        "from (select " + TAG + "\n").encode()
mid = ("\n" + TAG + "::text as t) as a,\n  (select " + PTAG + "\n").encode()
line = b"-- padding: 75 KB transport probe, K-70. 0123456789 abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ\n"
tail = ("\n" + PTAG + "::text as t) as p;\n").encode()
n = 0
while len(head) + len(apply) + len(mid) + len(line) * n + len(tail) < 75_000: n += 1
pad = line * n
form = head + apply + mid + pad + tail
# Expected literal values, taken from the form exactly as the server parses them (dollar quoting keeps every byte).
def literal(b, tag):
    t = tag.encode(); s = b.index(t) + len(t); e = b.index(t, s); return b[s:e]
la, lp = literal(form, TAG), literal(form, PTAG)
assert la == b"\n" + apply + b"\n" and lp == b"\n" + pad + b"\n"
expected = {"form_bytes": len(form), "form_sha256": hashlib.sha256(form).hexdigest(),
  "apply_bytes": len(la), "apply_md5": hashlib.md5(la).hexdigest(),
  "apply_note": "literal a = LF + APPLY-V6 (71,436 B, sha256 e2a30bb4) + LF; md5 of APPLY-V6 alone: " + hashlib.md5(apply).hexdigest(),
  "pad_bytes": len(lp), "pad_md5": hashlib.md5(lp).hexdigest(),
  "query_bytes": len(form), "query_md5": hashlib.md5(form).hexdigest()}
out = here / "TRANSPORT-PROBE-75K.sql"; exp = here / "expected.json"
blob = json.dumps(expected, indent=1, sort_keys=True) + "\n"
if sys.argv[1:] == ["check"]:
    ok = out.read_bytes() == form and exp.read_text() == blob
    print("regenerates byte for byte" if ok else "DIFFERS"); sys.exit(0 if ok else 1)
out.write_bytes(form); exp.write_text(blob); print(blob)
