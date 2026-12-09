"""E2's four calls through PostgREST 12.0.2 at production scale (K-54). Called by scale-rpc-test.sh.

Calibration (AR1-RUNTIME.md, Dec 5): production runs these reads 34-116x slower than this machine (readiness: 17.3 s
in production, 0.14 s here). Each phase scales production's limits by one factor: the API's 8 s on service_role
(12.0.2 applies the impersonated role's setting per request), b''s 60 s as a function-level SET."""
import base64, hashlib, hmac, json, os, subprocess, sys, time, urllib.error, urllib.request
from pathlib import Path
import psycopg2

DSTAR, SEASON, LAST = sys.argv[1], 20262027, "2026-11-19"
PORT, SOCK, V6 = os.environ["K1_PGRST_PORT"], os.environ["K1_SOCK"], Path(os.environ["K1_V6"])
b64 = lambda x: base64.urlsafe_b64encode(x).rstrip(b"=").decode()
h, pl = b64(b'{"alg":"HS256","typ":"JWT"}'), b64(b'{"role":"service_role"}')
TOKEN = f"{h}.{pl}." + b64(hmac.new(os.environ["K1_PGRST_SECRET"].encode(), f"{h}.{pl}".encode(), hashlib.sha256).digest())
owner = psycopg2.connect(host=SOCK, dbname="base", user="postgres"); owner.autocommit = True
proc = None


def q(sql, *a):
    with owner.cursor() as c:
        c.execute(sql, a)
        return c.fetchone()[0] if c.description else None


def restart():
    global proc
    if proc:
        proc.terminate(); proc.wait()
    env = dict(os.environ, DYLD_LIBRARY_PATH=os.environ["K1_LIBPQ"])
    proc = subprocess.Popen([os.environ["K1_PGRST"], os.environ["K1_CONF"]], env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(600):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/", timeout=5) as r:
                if r.status == 200:
                    return
        except Exception:
            pass
        time.sleep(0.2)
    raise SystemExit("PostgREST not ready")


def rpc(fn, args):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}/rpc/{fn}", data=json.dumps(args).encode(), method="POST",
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    t = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            code, body = r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        code, body = e.code, json.loads(e.read())
    return code, (time.monotonic() - t) * 1000, body


R = ("read_rankings_publication_readiness", {"p_season": SEASON, "p_last_served": LAST, "p_cutoff": DSTAR})
I = ("read_k1_rebaseline_input_check", {"p_cutoff": DSTAR})
E2 = [("C1", I), ("C2", R), ("C3", R), ("C4", I)]
SETFN = ["public.read_k1_rebaseline_input_check(date)", "public.read_rankings_publication_readiness(integer,date,date)"]


def phase(label, limit_ms, fn_set_ms=None, between=None, keep_fn=False):
    q(f"alter role service_role set statement_timeout = '{limit_ms}ms'")
    for f in ([] if keep_fn else SETFN):
        q(f"alter function {f} " + (f"set statement_timeout = '{fn_set_ms}ms'" if fn_set_ms else "reset statement_timeout"))
    restart()
    out = []
    for i, (c, (fn, args)) in enumerate(E2):
        code, ms, body = rpc(fn, args)
        out.append((c, code, ms, body))
        if between and i < 3:
            between(i)
    q("alter role service_role reset statement_timeout")
    print(f"{label}: " + "; ".join(f"{c} {'200' if code == 200 else body.get('code')} {ms:.0f} ms" for c, code, ms, body in out))
    return out


ic = q(f"select public.read_k1_rebaseline_input_check(date '{DSTAR}')")
q("insert into public.ranking_readiness_rebaseline (season_id, last_served, cutoff, approved_by, approval_ref, "
  "verified_fingerprint) values (%s, %s::date, %s::date, 'TJ', 'fixture', %s)", SEASON, LAST, DSTAR, ic["fingerprint"])
want = {"C1": ic, "C4": ic, "C2": q(f"select public.read_rankings_publication_readiness({SEASON}, date '{LAST}', date '{DSTAR}')")}
want["C3"] = want["C2"]
try:
    # A. RK' as it stands (step 4 readiness, v5 input check), API limit 8 s scaled by 116 -> 69 ms.
    a = phase("A  RK' + v5, 8 s/116 = 69 ms", 69)
    assert all(code == 500 and body.get("code") == "57014" for _, code, _, body in a), a
    print("ok  A: the 8 s case through PostgREST 12.0.2: all four calls cancelled (57014)")
    # B. b' alone: the two functions SET 60 s, scaled with the API limit by the same factor.
    res = {}
    for factor in (116, 34):
        b = phase(f"B  b' at {factor}x: API {8000 // factor} ms, function SET {60000 // factor} ms", 8000 // factor, 60000 // factor)
        res[factor] = b
        for c, code, ms, body in b:
            if code == 200:
                assert body == want[c], c
    for factor, b in res.items():
        print(f"ok  B at {factor}x: " + "; ".join(
            f"{c} {'ok' if code == 200 else 'CANCELLED'} {ms:.0f} ms -> {ms * factor / 1000:.0f} s in production" for c, code, ms, _ in b)
            + f"; four calls {sum(ms for _, _, ms, _ in b) * factor / 1000:.0f} s of E2's 230 s")
    # C. v6: the snapshot (A-R4 v3's step), API limit 69 ms, E2's dispatch writes between the calls.
    q("insert into public.ranking_publication_dispatches (season_id, target_date, mode, status, stage, prior_cutoff) "
      f"values ({SEASON}, date '{DSTAR}', 'manual_pair', 'running', 'claim', date '{LAST}')")
    for f in SETFN:
        q(f"alter function {f} reset statement_timeout")
    with owner.cursor() as cur:
        cur.execute((V6 / "20261212090000_rankings_k1_input_check_rules.sql").read_text())
    c2 = psycopg2.connect(host=SOCK, dbname="base", user="postgres"); c2.autocommit = False
    k = c2.cursor()
    k.execute("select public.k1_rebaseline_guard(%s, %s::date, %s::date)", (SEASON, LAST, DSTAR)); g = k.fetchone()[0]
    k.execute(f"select public.k1_readiness_compute({SEASON}, date '{LAST}', date '{DSTAR}')"); r = k.fetchone()[0]
    k.execute(f"select public.k1_input_check_compute(date '{DSTAR}')"); i = k.fetchone()[0]
    k.execute("insert into public.k1_rebaseline_check_snapshot (season_id, last_served, cutoff, readiness, input_check, guard) "
              "values (%s, %s::date, %s::date, %s, %s, %s)", (SEASON, LAST, DSTAR, json.dumps(r), json.dumps(i), json.dumps(g)))
    c2.commit(); c2.close()
    stamp = lambda n: q(f"update public.ranking_publication_dispatches set stage = 'building', evidence = evidence || "
                        f"'{{\"step\":{n}}}' where target_date = date '{DSTAR}' and status = 'running'")
    for f in SETFN:
        cfg = q(f"select proconfig from pg_proc where oid = '{f}'::regprocedure")
        assert "statement_timeout=60s" in cfg, (f, cfg)
    print("ok  v6 applied: both wrappers carry statement_timeout=60s (b' inside v6)")
    cc = phase("C  v6 (with b' inside: wrappers SET 60s), valid snapshot, API 69 ms", 69, between=stamp, keep_fn=True)
    for c, code, ms, body in cc:
        assert code == 200 and body == want[c] and ms <= 34.5, (c, code, ms)
    print("ok  C: v6 through PostgREST 12.0.2 under 8 s/116: " + "; ".join(f"{c} {ms:.1f} ms" for c, _, ms, _ in cc)
          + f" (each <= 34.5 ms, half the limit); {sum(ms for _, _, ms, _ in cc) * 116 / 1000:.1f} s in production at 116x")
    # D. v6 with b' when the snapshot is invalid: a bare write to an input (own session, closed: its counts flush).
    w = psycopg2.connect(host=SOCK, dbname="base", user="postgres"); w.autocommit = True
    w.cursor().execute("update public.wgo_skater_stats set player_id = player_id where ctid = (select ctid from public.wgo_skater_stats limit 1)")
    w.close(); time.sleep(0.5)
    assert q(f"select public.k1_rebaseline_snapshot({SEASON}, date '{LAST}', date '{DSTAR}') is null")
    dd = {}
    for factor in (116, 34):
        d = phase(f"D  v6+b' after an input write (snapshot invalid) at {factor}x: API {8000 // factor} ms, wrappers SET {60000 // factor} ms",
                  8000 // factor, 60000 // factor)
        dd[factor] = d
        for c, code, ms, body in d:
            if code == 200:
                assert body == want[c], c
    for factor, d in dd.items():
        print(f"ok  D at {factor}x (snapshot invalid: the calls compute, each capped by b''s 60 s; CANCELLED = over the cap): " + "; ".join(
            f"{c} {'ok' if code == 200 else 'CANCELLED'} {ms * factor / 1000:.0f} s" for c, code, ms, _ in d)
            + f"; total {sum(ms for _, _, ms, _ in d) * factor / 1000:.0f} s of 230 s")
finally:
    if proc:
        proc.terminate(); proc.wait()
