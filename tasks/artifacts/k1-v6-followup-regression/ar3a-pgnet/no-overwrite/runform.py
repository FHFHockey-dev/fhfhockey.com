"""Run one form's whole text the way the connector does (ar3a-test.sh, K-66): one simple-query call, autocommit
session, keep only the LAST statement's rows. Prints {"rows": [...]} or {"error": "..."} (exit 1).

  python3 -I runform.py <socket dir> <db> <form.sql> [<prefix statement>]"""
import datetime, json, sys
import psycopg2

sock, db, form = sys.argv[1:4]
prefix = sys.argv[4] + "\n" if len(sys.argv) > 4 else ""
conn = psycopg2.connect(host=sock, dbname=db, user="postgres"); conn.autocommit = True
conn.set_client_encoding("UTF8")
cur = conn.cursor()
try:
    cur.execute(prefix + open(form).read())
except psycopg2.Error as e:
    print(json.dumps({"error": (e.pgerror or str(e)).strip().splitlines()[0]})); sys.exit(1)
cols = [d.name for d in cur.description] if cur.description else []
rows = [dict(zip(cols, r)) for r in cur.fetchall()] if cols else []
def enc(v):
    if isinstance(v, (datetime.datetime, datetime.date)):
        return v.isoformat()
    return v
print(json.dumps({"rows": [{k: enc(v) for k, v in r.items()} for r in rows]}, default=str))
