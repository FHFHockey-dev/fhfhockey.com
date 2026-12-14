"""Decide A-R3a's pg_net send and readback (K-66). Offline.

  python3 -I check_ar3a.py --sent <send result.json> <readback result.json>
  python3 -I check_ar3a.py --since <ISO UTC noted before SEND> <readback-since result.json>

The readback returns the audit row readiness would pick for Nov 30 (newest update-nst-gamelog with
rankingsSourceDate = 2026-11-30 OR the v2 single-date scope header, since Dec 1). It counts only if it ran at or after
the send (sent_at, or the noted time). It must then meet readiness's NST receipt rule exactly (migration
20261212090000, source_receipts), PRE-STAGE.md's rules unchanged: status success; the v2 incremental single-date
Nov 30 scope, without datasetType, datasetGroup or allowHistoricalDatedRequests:true; state
attempts_finished_coverage_unverified; unresolvedCount 0; sourceDown JSON null; stoppedEarly false; audit and write
persistence not 'not_confirmed'; continuation not blocked; nextIndex = totalUrls = plannedRequestCount (positive).
  RECEIPT_OK    exit 0  A-R3a done
  CONTINUATION  exit 4  HTTP 207 or an unfinished run: the printed resume query needs its own TJ yes
  PENDING       exit 3  nothing final yet, under 15 minutes since the send: read again in 5 minutes; never re-send
  NO_TRACE      exit 6  15 minutes or more since the send (the readback's own read_at, not a count) and still nothing:
                        it was never committed, or the route refused it before auditing (a
                        401 writes no audit). Stop. Nothing is in flight by then (past pg_net's 300 s timeout and the
                        route's 240 s deadline), so a re-send is safe but needs a new TJ yes
  FAILED        exit 2  a final answer without a qualifying audit, or an audit that misses a rule: stop
  MALFORMED     exit 1"""
import datetime, json, sys
from pathlib import Path

URL = ("https://fhfhockey.com/api/v1/db/update-nst-gamelog?runMode=incremental&startDate=2026-11-30"
       "&endDate=2026-11-30&maxRequests=30&overwrite=yes")
PREFIX = '{"version":2,"runMode":"incremental","dates":["2026-11-30"],'


def row(path):
    d = json.loads(Path(path).read_text())
    r = d["rows"] if isinstance(d, dict) and "rows" in d else (d if isinstance(d, list) else [d])
    if len(r) != 1:
        raise ValueError(f"expected one row, got {len(r)}")
    return {k.lower(): (json.loads(v) if isinstance(v, str) and v[:1] in "{[" else v) for k, v in r[0].items()}


def ts(v):
    t = datetime.datetime.fromisoformat(str(v).replace("Z", "+00:00").replace(" ", "T", 1))
    if t.tzinfo is None:
        raise ValueError(f"timestamp without zone: {v}")
    return t


def misses(a):
    m = []
    want = {"status": "success", "state": "attempts_finished_coverage_unverified", "unresolvedCount": "0",
            "sourceDownIsNull": True, "stoppedEarly": "false", "continuationBlocked": "false"}
    m += [f"{k} is {a.get(k)!r}, not {v!r}" for k, v in want.items() if a.get(k) != v]
    sc = a.get("scope") or ""
    if not sc.startswith(PREFIX):
        m.append("scope is not the v2 incremental single-date Nov 30 scope")
    m += [f"scope carries {b}" for b in ('"datasetType":', '"datasetGroup":', '"allowHistoricalDatedRequests":true') if b in sc]
    m += [f"{k} not_confirmed" for k in ("auditPersistence", "writePersistence") if a.get(k) == "not_confirmed"]
    n, t, p = a.get("nextIndex"), a.get("totalUrls"), a.get("plannedRequestCount")
    if not (isinstance(p, str) and p.isdigit() and p[0] != "0" and n == t == p):
        m.append(f"continuation nextIndex {n} / totalUrls {t} / plannedRequestCount {p} are not equal and positive")
    return m


def decide(mode, first, rb_path):
    r = row(rb_path)
    if r.get("ro") != "on":
        raise ValueError("readback is not read only")
    if mode == "--sent":
        s = row(first)
        if set(s) != {"request_id", "sent_at", "url"} or s["url"] != URL or not str(s["request_id"]).isdigit():
            raise ValueError(f"send result is not exactly request_id, sent_at and the A-R3a URL: {sorted(s)}")
        if str(r.get("request_id")) != str(s["request_id"]):
            raise ValueError("readback is for another request")
        t0 = ts(s["sent_at"])
    elif mode == "--since":
        t0 = ts(first)
        if r.get("request_id") is not None:
            raise ValueError("a --since readback carries no request id")
    else:
        raise ValueError("--sent or --since")
    elapsed = ts(r["read_at"]) - t0
    if elapsed < datetime.timedelta(minutes=5):
        raise ValueError("read less than 5 minutes after the send")
    resp, audit = r.get("response"), r.get("audit")
    code = (resp or {}).get("status")
    ours = audit if audit and ts(audit["runTime"]) >= t0 else None
    base = {"http": code, "queued": r.get("queued"), "minutesSinceSend": round(elapsed.total_seconds() / 60, 1)}
    if ours:
        m = misses(ours)
        if not m:
            return dict(base, verdict="RECEIPT_OK", auditAt=ours["runTime"])
        if code == 207 or ours.get("nextIndex") != ours.get("totalUrls") or ours.get("stoppedEarly") == "true":
            return dict(base, verdict="CONTINUATION", resumeQuery=(resp or {}).get("resumeQuery"), misses=m)
        return dict(base, verdict="FAILED", misses=m)
    if audit and not ours:
        base["olderAudit"] = audit.get("runTime")
    if resp and not resp.get("timedOut") and code is not None:
        return dict(base, verdict="FAILED", error=resp.get("error"), note="a final HTTP answer and no audit since the send")
    if elapsed >= datetime.timedelta(minutes=15) and not r.get("queued"):
        return dict(base, verdict="NO_TRACE", note="never committed, or refused before auditing; stop; a re-send needs a new TJ yes")
    return dict(base, verdict="PENDING", note="read again in 5 minutes; never re-send")


if __name__ == "__main__":
    try:
        a = sys.argv[1:]
        v = decide(a[0], a[1], a[2])
    except Exception as e:
        print(json.dumps({"verdict": "MALFORMED", "error": str(e)})); sys.exit(1)
    print(json.dumps(v, default=str))
    sys.exit({"RECEIPT_OK": 0, "PENDING": 3, "CONTINUATION": 4, "NO_TRACE": 6}.get(v["verdict"], 2))
