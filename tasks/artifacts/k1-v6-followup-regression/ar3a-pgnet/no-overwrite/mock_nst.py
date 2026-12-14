"""Test double of /api/v1/db/update-nst-gamelog for ar3a-test.sh (K-66). Local only: binds 127.0.0.1 and writes to one
disposable fixture database. adminOnly sits outside the route's audit, so a wrong bearer gets 401 and NO audit row.
With the right bearer and the exact A-R3a query it writes one cron_job_audit row shaped as readiness reads it, then
answers. The control file (JSON, re-read per request) picks the outcome: ok | continuation | unresolved.

  python3 -I mock_nst.py <socket dir> <db> <port file> <control file> <secret file>"""
import json
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg2

sock, db, port_file, control, secret_file = sys.argv[1:6]
conn = psycopg2.connect(host=sock, dbname=db, user="postgres"); conn.autocommit = True
PATH = "/api/v1/db/update-nst-gamelog"
QUERY = {"runMode": ["incremental"], "startDate": ["2026-11-30"], "endDate": ["2026-11-30"], "maxRequests": ["30"]}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body):
        b = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        if self.headers.get("Authorization") != "Bearer " + open(secret_file).read().strip():
            return self.send(401, {"message": "Unauthorized", "success": False})
        if u.path != PATH or urllib.parse.parse_qs(u.query) != QUERY:
            return self.send(400, {"success": False, "error": "unexpected"})
        mode = json.load(open(control)).get("mode", "ok")
        planned = 12
        nxt = planned if mode != "continuation" else 7
        scope = '{"version":2,"runMode":"incremental","dates":["2026-11-30"],"overwrite":false,"allowHistoricalDatedRequests":false,"queue":"32911a3493d2dbf3697d039d54f2b6c1ea123c74da5129b83fba0a9ba22b1edf"}'  # the route's exact scope for this URL (build_ar3a.EXACT_SCOPE)
        progress = {"scope": scope, "state": "attempts_finished_coverage_unverified" if mode != "continuation" else "continuation_required",
                    "sourceOutcomes": {"unresolvedCount": 1 if mode == "unresolved" else 0}, "sourceDown": None,
                    "stoppedEarly": mode == "continuation", "auditPersistence": "confirmed",
                    "continuation": {"blocked": False, "nextIndex": nxt, "totalUrls": planned}, "plannedRequestCount": planned}
        code = 207 if mode == "continuation" else 200
        status = "continued" if mode == "continuation" else "success"
        details = {"method": "GET", "url": self.path, "statusCode": code, "nstProgress": progress,
                   "rankingsSourceDate": "2026-11-30", "invocationSource": "unspecified"}
        conn.cursor().execute("insert into public.cron_job_audit (job_name, run_time, status, details) values "
                              "('update-nst-gamelog', clock_timestamp(), %s, %s)", (status, json.dumps(details)))
        body = {"success": mode == "ok", "nstProgress": progress}
        if mode == "continuation":
            body.update(operationStatus="continuation_required",
                        resume={"required": True, "query": "runMode=incremental&startDate=2026-11-30&endDate=2026-11-30&maxRequests=30&cursor=7"})
        self.send(code, body)


srv = HTTPServer(("127.0.0.1", 0), H)
open(port_file, "w").write(str(srv.server_port))
srv.serve_forever()
