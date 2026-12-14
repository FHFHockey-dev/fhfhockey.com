"""Decide PGNET-FACTS-READ.sql's result (K-66). Offline.

  python3 -I check_pgnet_facts.py <result.json> <repo>/web/vercel.json

Fact 1, pg_net is delivering: pg_net is installed, at least one response row exists from the last 6 hours (pg_net
writes one only after its worker sent a request and got an answer or a timeout) and the queue holds under 100. It
proves delivery in that window, not at A-R3a's send time, and it ties no response to a URL (net._http_response has
no URL column).

Fact 2, Vault's cron_secret equals the serving deployment's CRON_SECRET. The evidence, strongest first:
  T  URL-tied: a forge-live or forge-served-capture request recorded with its pg_net request_id, joined to the response
     pg_net still keeps (about 6 h). Those requests carry Bearer <Vault cron_secret> to fhfhockey.com, and both routes
     check it with invokedByCron (utils/adminOnlyMiddleware.ts) before anything else and have no other way in.
       - 200 or 409, or 503 with body status release_unpinned, begin_unconfirmed or finish_unconfirmed: answers only
         given after that check passes. PROVES equality at that moment.
       - 401 with body status unauthorized: PROVES a mismatch then.
       - 400, 405, other 503s, 5xx from the platform, timeouts: prove nothing.
  S  forge-served-capture success audits (a cron-only route; vercel.json has no schedule for it): withCronJobAudit
     records success only for a 2xx, which needs invokedByCron. That proves the CALLER held the deployment's
     CRON_SECRET. That the caller was pg_net with Vault's copy is inferred: the audit keeps no user agent, and anyone
     holding the secret could call it. Strong evidence, not proof.
  A  success audits of adminOnly routes that Vault-signed pg_net senders call (routes also scheduled in vercel.json
     dropped): adminOnly also admits an admin's session token, so a success is strong evidence of equality, not proof.
Does a pass on another route prove the NST route accepts the same secret? Yes for T (and for S, as far as S goes): update-nst-gamelog is
adminOnly(...) without requireUser, so a cron bearer is accepted by exactly the same invokedByCron, comparing with the
same process.env.CRON_SECRET of the same production deployment. It stops holding if Vercel's CRON_SECRET or Vault's
cron_secret changes, or production moves to a deployment with a different value, between that answer and the send;
A-R3a's own response (401 vs anything else) settles its own call.
  EQUAL         exit 0  fact 1 and T
  LIKELY_EQUAL  exit 5  fact 1 and S or A only: Chef and TJ decide whether that is enough
  MISMATCH      exit 2  a URL-tied 401 (newer than any URL-tied pass)
  INCONCLUSIVE  exit 3  otherwise (for example no pg_net response in 6 h, or no evidence either way)
  MALFORMED     exit 1"""
import json, sys
from pathlib import Path

POST_AUTH_503 = {"release_unpinned", "begin_unconfirmed", "finish_unconfirmed"}


def passes(x):
    s, b = x.get("status"), x.get("bodyStatus")
    if x.get("route") == "forge-served-capture":
        return s == 200
    return s in (200, 409) or (s == 503 and b in POST_AUTH_503)


def decide(path, vercel):
    d = json.loads(Path(path).read_text())
    rows = d["rows"] if isinstance(d, dict) and "rows" in d else (d if isinstance(d, list) else [d])
    if len(rows) != 1:
        raise ValueError(f"expected one row, got {len(rows)}")
    r = {k.lower(): (json.loads(v) if isinstance(v, str) and v[:1] in "{[" else v) for k, v in rows[0].items()}
    if r.get("ro") != "on":
        raise ValueError("not read only")
    vercel_paths = {c["path"].split("?")[0].rstrip("/") for c in json.loads(Path(vercel).read_text()).get("crons", [])}
    resp = r.get("responses_6h") or {}
    f1 = bool(r.get("pg_net_version")) and (resp.get("rows") or 0) > 0 and int(r.get("queue_depth") or 0) < 100
    tied = [x for x in (r.get("forge_live_requests") or []) + (r.get("forge_served_dispatches") or []) if x.get("kept")]
    tied.sort(key=lambda x: str(x.get("at")), reverse=True)
    t_ok = [x for x in tied if passes(x)]
    t_bad = [x for x in tied if x.get("status") == 401 and x.get("bodyStatus") == "unauthorized"]
    audits = r.get("pgnet_route_audits_48h") or {}
    s_ok = {k: v for k, v in audits.items() if k == "forge-served-capture" and (v.get("success") or 0) > 0}
    a_ok = {k: v for k, v in audits.items() if k != "forge-served-capture" and k.rstrip("/") not in vercel_paths
            and (v.get("success") or 0) > 0 and (v.get("vercelCronClaimed") or 0) == 0}
    out = {"fact1_pg_net_delivering": f1, "responses6h": resp, "queueDepth": r.get("queue_depth"),
           "T_pass": t_ok, "T_401": t_bad, "S_served_capture_success": s_ok, "A_adminonly_success": a_ok,
           "senders": r.get("vault_cron_secret_senders"), "pgnetCronJobs": r.get("pgnet_cron_jobs")}
    newest_bad = str(t_bad[0]["at"]) if t_bad else None
    newest_ok = str(t_ok[0]["at"]) if t_ok else None
    if t_bad and (newest_ok is None or newest_bad > newest_ok):
        v = "MISMATCH"
    elif f1 and t_ok:
        v = "EQUAL"
    elif f1 and (s_ok or a_ok):
        v = "LIKELY_EQUAL"
    else:
        v = "INCONCLUSIVE"
    return dict(verdict=v, **out)


if __name__ == "__main__":
    try:
        v = decide(sys.argv[1], sys.argv[2])
    except Exception as e:
        print(json.dumps({"verdict": "MALFORMED", "error": str(e)})); sys.exit(1)
    print(json.dumps(v, default=str, indent=1))
    sys.exit({"EQUAL": 0, "LIKELY_EQUAL": 5, "MISMATCH": 2, "INCONCLUSIVE": 3}[v["verdict"]])
