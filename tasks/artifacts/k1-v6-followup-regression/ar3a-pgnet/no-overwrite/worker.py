"""pg_net worker stand-in for ar3a-test.sh (K-66). Local only. Takes every queued request, REFUSES any URL whose
origin is not exactly https://fhfhockey.com, rewrites that origin to the loopback mock, sends it with the queued
headers, records the answer in net._http_response with the queue id, and deletes the queue row (as pg_net does).
It never opens a socket to anything but 127.0.0.1.

  python3 -I worker.py <socket dir> <db> <port> [--timeout-all]    (one pass; --timeout-all records timed_out rows)"""
import sys
import urllib.error
import urllib.request

import psycopg2

sock, db, port = sys.argv[1:4]
timeout_all = "--timeout-all" in sys.argv
ORIGIN = "https://fhfhockey.com/"
conn = psycopg2.connect(host=sock, dbname=db, user="postgres"); conn.autocommit = True
cur = conn.cursor()
cur.execute("select id, method, url, headers, timeout_milliseconds from net.http_request_queue order by id")
for rid, method, url, headers, tmo in cur.fetchall():
    if not url.startswith(ORIGIN):
        raise SystemExit(f"worker: refusing a non-fhfhockey.com URL: {url}")
    local = f"http://127.0.0.1:{port}/" + url[len(ORIGIN):]
    assert local.startswith("http://127.0.0.1:")
    cur.execute("delete from net.http_request_queue where id = %s", (rid,))
    if timeout_all:
        cur.execute("insert into net._http_response (id, timed_out, error_msg) values (%s, true, 'Timeout of %s ms reached')",
                    (rid, tmo)); continue
    req = urllib.request.Request(local, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            code, body = r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        code, body = e.code, e.read().decode()
    cur.execute("insert into net._http_response (id, status_code, content_type, content, timed_out) values (%s, %s, 'application/json', %s, false)",
                (rid, code, body))
    print(f"worker: request {rid} {method} {url[len(ORIGIN)-1:].split('?')[0]} -> {code}")
