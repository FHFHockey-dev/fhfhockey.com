"""Decide the A-R6 readback (K-42, RULE-1209). Offline; no connection.

  python3 -I check_ar6.py <D* YYYY-MM-DD> <result.json>

The result is the connector's returned rows saved verbatim (one row: form 'A-R6', readback jsonb). PASS needs all of:
  1. the latest manual_pair dispatch at D* is complete, stage readback, no reason, durable cutoff D*, or (K-71) complete
     through A-R5-RECONCILE (stage operator_reconciliation, its evidence: D* served and issued); any earlier
     one (a held attempt before A-R4', K-13) is blocked or failed, never complete, running or ambiguous;
  2. five markers at D*, all complete: the four Rankings windows (season, last_5, last_10, last_20) and the season
     composite; one expected-entity count N > 0 on all five, written = expected entities and rows;
  3. ordering: four windows, each completed no later than the composite started;
  4. id sets: the four windows and the composite each hold N players with one and the same md5;
  5. the served cutoff is D*.
Exit 0 = PASS, 2 = FAIL (each failed rule listed), 1 = malformed."""
import json
import sys
from pathlib import Path

WINDOWS = {("season", 0), ("last_5", 5), ("last_10", 10), ("last_20", 20)}


def readback_of(path):
    data = json.loads(Path(path).read_text())
    rows = data["rows"] if isinstance(data, dict) and "rows" in data else data
    if not (isinstance(rows, list) and len(rows) == 1):
        raise ValueError("expected exactly one row")
    row = rows[0]
    if isinstance(row, list):
        form, value = row
    else:
        form, value = row["form"], row["readback"]
    if form != "A-R6":
        raise ValueError(f"not the A-R6 form: {form!r}")
    return json.loads(value) if isinstance(value, str) else value


def judge(d, r):
    fails = []
    if r.get("date") != d:
        fails.append(f"form date {r.get('date')} is not {d}")
    disp = r["dispatch"]
    if not disp:
        fails.append("1: no manual_pair dispatch at D*")
    else:
        x = disp[-1]  # rows come ordered by started_at
        early = [e["status"] for e in disp[:-1] if e["status"] not in ("blocked", "failed")]
        if early:
            fails.append(f"1: an earlier manual_pair dispatch at D* is {early}, not blocked or failed")
        rec = x.get("reconciliation") or {}
        e2_done = (x["status"], x["stage"], x["reason"], x["durableCutoff"]) == ("complete", "readback", None, d)
        # K-71: a lost acknowledgement settled by A-R5-RECONCILE (operator_reconciliation, complete) counts when the
        # form recorded D* served and issued; rules 2-5 still have to hold on the markers themselves.
        reconciled = ((x["status"], x["stage"]) == ("complete", "operator_reconciliation")
                      and rec.get("k1Form") == "A-R5-RECONCILE" and rec.get("date") == d and rec.get("served") == d
                      and rec.get("issued") is True)
        if not (e2_done or reconciled):
            fails.append(f"1: dispatch {x['status']}/{x['stage']} reason {x['reason']!r} durable {x['durableCutoff']}")
    markers = r["markers"]
    ranks = {(m["window"], m["size"]) for m in markers if m["surface"] == "entity_metric_rankings"}
    comps = [m for m in markers if m["surface"] == "skater_composite_ratings" and (m["window"], m["size"]) == ("season", 0)]
    ns = {m["expectedEntities"] for m in markers}
    n = next(iter(ns)) if len(ns) == 1 else None
    if len(markers) != 5 or ranks != WINDOWS or len(comps) != 1:
        fails.append(f"2: markers {len(markers)}, windows {sorted(ranks)}, composites {len(comps)}")
    if any(m["status"] != "complete" for m in markers):
        fails.append("2: a marker is not complete: " + ", ".join(f"{m['window']}={m['status']}" for m in markers))
    if n is None or not n:
        fails.append(f"2: expected entities differ or are zero: {sorted(ns, key=str)}")
    if any(m["writtenEntities"] != m["expectedEntities"] or m["writtenRows"] != m["expectedRows"] for m in markers):
        fails.append("2: a marker wrote other than it expected")
    o = r["ordering"]
    if o["windows"] != 4 or o["allRankingsBeforeComposite"] is not True:
        fails.append(f"3: ordering {o}")
    ids = r["idSets"]
    wanted = {"season", "last_5", "last_10", "last_20", "composite"}
    if set(ids) != wanted:
        fails.append(f"4: id sets for {sorted(ids)}, expected {sorted(wanted)}")
    elif len({v["md5"] for v in ids.values()}) != 1 or any(v["players"] != n for v in ids.values()):
        fails.append("4: id sets differ: " + ", ".join(f"{k} {v['players']} {v['md5'][:8]}" for k, v in sorted(ids.items())))
    if r["served"] != d:
        fails.append(f"5: served cutoff {r['served']}, expected {d}")
    return {"verdict": "FAIL" if fails else "PASS", "date": d, "players": n, "fails": fails}


if __name__ == "__main__":
    try:
        v = judge(sys.argv[1], readback_of(sys.argv[2]))
    except Exception as error:
        print(json.dumps({"verdict": "MALFORMED", "error": str(error)}))
        sys.exit(1)
    print(json.dumps(v, indent=1))
    sys.exit(0 if v["verdict"] == "PASS" else 2)
