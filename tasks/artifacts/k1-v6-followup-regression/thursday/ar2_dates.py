"""Turn a check_ar1_v5.py result into A-R2's exact --repair-dates (K-41). Offline; no connection.

  python3 -I ar2_dates.py <check_ar1_v5 output.json> [candidate, default N+P+G+opt1]

Prints one line: the comma-separated --repair-dates for the collector (capture-rebaseline.py 70bad492). It refuses
(exit 2, nothing on stdout) unless the candidate's verdict is PLAN, its caps say capturable with nothing refused or
over budget, and every date is in the collector's window. Nov 21 is the collector's seed, always captured, and is
not a --repair-date (the collector refuses it), so it is dropped. The collector's six readiness-required dates must be
present. The cutoff, counts and estimate go to stderr."""
import json
import sys

SEED, LAST = "2026-11-21", "2026-12-31"
REQUIRED = {"2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-27", "2026-11-30"}


def dates(result, candidate="N+P+G+opt1"):
    c = (result.get("candidatesV5") or {}).get(candidate)
    if not c:
        raise SystemExit(f"refused: no candidate {candidate} in the result")
    caps = c.get("caps") or {}
    problems = []
    if c.get("verdict") != "PLAN":
        problems.append(f"verdict {c.get('verdict')} {c.get('hold')}")
    if caps.get("capturable") is not True or caps.get("refusedBeforeConnecting") or caps.get("overBudget"):
        problems.append(f"caps {caps}")
    send = [d for d in c.get("repairDates") or [] if d != SEED]
    if send != sorted(set(send)) or not all(SEED < d <= LAST for d in send):
        problems.append(f"dates not sorted, distinct and in ({SEED}, {LAST}]: {send}")
    if not REQUIRED <= set(send):
        problems.append(f"readiness-required dates missing: {sorted(REQUIRED - set(send))}")
    if problems:
        print("refused: " + "; ".join(problems), file=sys.stderr)
        sys.exit(2)
    print(f"cutoff {result.get('cutoff')}, {len(send)} repair dates (Nov 21 seed dropped), estimate "
          f"{caps.get('estimate')}, A-R3c rows {(c.get('aR3c') or {}).get('rows')}", file=sys.stderr)
    return ",".join(send)


if __name__ == "__main__":
    print(dates(json.load(open(sys.argv[1])), *sys.argv[2:3]))
