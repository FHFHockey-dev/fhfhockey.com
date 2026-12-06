"""Pending-pilot outcomes on the release baseline in a private PostgreSQL 15 cluster (Unix socket only, TCP off, egress denied).

Usage: python3 -I run-pilot-outcomes.py --baseline <release_baseline.sql> --mode installed|outcomes --out <dir> [--v4 <READ-ONLY-QUERIES-v4.sql>]

installed: release-baseline DDL, then the six installed alias migrations as the non-superuser owner `postgres`.
outcomes:  the same, then 20261207120000_player_alias_pilot_outcomes.sql.
Runs web/__tests__/pages/api/v1/db/player-alias-pilot-outcomes.pg.test.ts and writes run.json, receipt.json, vitest.json/log.
"""
import argparse
import json
import subprocess as sp
import sys
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[3]
MIGRATIONS = ROOT / "supabase/migrations"
INSTALLED = {  # The reviewedSha256 values from the Dec. 5 production install receipt.
    "20261204194448_player_alias_grouped_review.sql": "59c468067cbb3a2b62b181e80e762c031e8c378cb79ea46b6b3873ff105ceb6a",
    "20261204194623_player_alias_review_reader_editions.sql": "10dd6109da1d63c176f1d34bb60baac7ad7eeee233387f93350712f83b79d7c4",
    "20261204201000_player_alias_advanced_review.sql": "91e9e227a040579566089952515de6da832177c4c35e2bf7cecd65c0c0ced463",
    "20261204202000_player_alias_preview_pages.sql": "3d2ccd1aa7962ecf1b0fbca7efb6824e33349eb25a31c7dd531eb194f316ec46",
    "20261205011124_player_alias_pending_dispatch.sql": "86d65721f4f1def57c536d9a27e76235cac4fac49bf0f570427d0203e80be828",
    "20261205021000_player_alias_pilot_dispatch.sql": "227842a8c185812fa5bf5cdfa6362c9393697dc8fa2ff8a14f24b060b3f24b61",
}
OUTCOMES = "20261207120000_player_alias_pilot_outcomes.sql"
BASELINE_SHA256 = "631316addfe6175b2d5d24b521c9e614f08816cca4a2130d11345b9561e1b2d0"
PG = Path("/opt/homebrew/opt/postgresql@15/bin")
NODE = "/usr/local/bin/node"
TEST = "__tests__/pages/api/v1/db/player-alias-pilot-outcomes.pg.test.ts"


def digest(data: bytes) -> str:
    return sha256(data).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--mode", choices=["installed", "outcomes"], required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--v4", help="offline validation of the v4 eligibility prefilter (outcomes mode)")
    args = parser.parse_args()
    baseline = Path(args.baseline).resolve()
    if digest(baseline.read_bytes()) != BASELINE_SHA256:
        sys.exit("The release baseline changed.")
    files = [MIGRATIONS / name for name in INSTALLED]
    for file in files:
        if digest(file.read_bytes()) != INSTALLED[file.name]:
            sys.exit("Installed migration bytes differ: " + file.name)
    if args.mode == "outcomes":
        files.append(MIGRATIONS / OUTCOMES)
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=False)
    head = sp.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
    dirty = sp.run(["git", "-C", str(ROOT), "status", "--porcelain"], capture_output=True, text=True, check=True).stdout
    info = {"candidate": head, "cleanTree": dirty == "", "mode": args.mode, "postgres": str(PG), "baselineSha256": BASELINE_SHA256,
            "migrations": [{"file": f.name, "sha256": digest(f.read_bytes())} for f in files],
            "inputs": {p.name: digest(p.read_bytes()) for p in [ROOT / "web" / TEST, Path(__file__).resolve(), *([Path(args.v4).resolve()] if args.v4 else [])]},
            "startedUtc": datetime.now(timezone.utc).isoformat()}
    with TemporaryDirectory(prefix="pilot-outcomes-", dir="/private/tmp") as folder:
        data = Path(folder) / "pgdata"
        profile = "(version 1)(allow default)(deny network-outbound)"
        profile += "(allow network-outbound (remote unix-socket (path " + json.dumps(folder + "/.s.PGSQL.5432") + ")))"
        profile += '(deny file-write* (subpath "/Users/tim/Code/fhfhockey.com"))'
        guard = ["/usr/bin/sandbox-exec", "-p", profile]
        env = {"PATH": "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", "LC_ALL": "C", "TZ": "UTC", "PGHOST": folder, "PGUSER": "review_fixture",
               "PGPORT": "5432", "PGDATABASE": "postgres", "PGPASSFILE": "/dev/null", "PSQLRC": "/dev/null", "HOME": str(out)}

        def run(cmd, **kw):
            return sp.run([*guard, *map(str, cmd)], env=env, check=True, capture_output=True, **kw).stdout

        def sql(script: str, user: str):
            return run([PG / "psql", "-XqAt", "-U", user, "-v", "ON_ERROR_STOP=1"], input=script.encode())

        run([PG / "initdb", "-D", data, "--no-locale", "-E", "UTF8", "--auth-local=trust", "--auth-host=reject", "-U", "review_fixture"])
        try:
            run([PG / "pg_ctl", "-D", data, "-l", Path(folder) / "pg.log", "-w", "-o", f"-h '' -k {folder} -p 5432 -c unix_socket_permissions=0700", "start"])
            sql("create role postgres login nosuperuser nocreatedb createrole bypassrls noreplication; alter database postgres owner to postgres;", "review_fixture")
            sql(baseline.read_text().replace("CREATE ROLE service_role BYPASSRLS;", "CREATE ROLE service_role BYPASSRLS;\nSET ROLE postgres;", 1), "review_fixture")
            for file in files:
                text = file.read_text()
                if file.name.startswith("20261204202000"):
                    text = "BEGIN;\n" + text + "\nCOMMIT;"
                sql(text, "postgres")
            probe = """select json_build_object('pg',current_setting('server_version'),'listen',current_setting('listen_addresses'),
              'permits',(select count(*) from player_alias_pending_pilot),'epoch',(select revision from player_alias_pilot_epoch),
              'claimPilot',(select json_build_object('owner',pg_get_userbyid(proowner),'acl',proacl::text,'definer',prosecdef,'config',proconfig,
                'srcSha256',encode(sha256(convert_to(prosrc,'UTF8')),'hex')) from pg_proc where proname='alias_review_claim_pilot'))"""
            info["before"] = json.loads(sql(probe, "postgres"))
            node_env = dict(env, CI="1", NEXT_TELEMETRY_DISABLED="1", NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321",
                            NEXT_PUBLIC_SUPABASE_ANON_KEY="offline-fixture", PLAYER_ALIAS_GROUPED_REVIEW_ENABLED="true",
                            PLAYER_ALIAS_GROUPED_REPLAY_POST_READY="true", PLAYER_ALIAS_PENDING_PILOT_ONLY="true",
                            TWEET_PIPELINE_INTERPRETATION_ENABLED="true", TWEET_PIPELINE_PUBLISHING_ENABLED="false", CRON_SECRET="offline-scheduler",
                            FHFH_PILOT_OUTCOMES_SOCKET=folder, FHFH_PILOT_OUTCOMES_MODE=args.mode, FHFH_PILOT_OUTCOMES_RECEIPT=str(out / "receipt.json"),
                            **({"FHFH_PILOT_OUTCOMES_V4_SQL": str(Path(args.v4).resolve())} if args.v4 else {}))
            with (out / "vitest.log").open("w") as log:
                result = sp.run([*guard, NODE, "node_modules/vitest/vitest.mjs", "run", "--configLoader", "runner", "--no-cache", "--no-file-parallelism", "--reporter=default", "--reporter=json",
                                 "--outputFile.json=" + str(out / "vitest.json"), TEST], cwd=ROOT / "web", env=node_env, stdout=log, stderr=sp.STDOUT, timeout=600)
            info["vitestExit"] = result.returncode
            info["after"] = json.loads(sql(probe, "postgres"))
        except sp.CalledProcessError as err:
            info["error"] = (err.stderr or b"").decode()[-4000:]
            print(info["error"], file=sys.stderr)
        finally:
            if (data / "postmaster.pid").exists():
                run([PG / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop"])
            info["stopped"] = not (data / "postmaster.pid").exists()
    info["clusterRemoved"] = not Path(folder).exists()
    info["finishedUtc"] = datetime.now(timezone.utc).isoformat()
    vitest = out / "vitest.json"
    if vitest.exists():
        report = json.loads(vitest.read_text())
        info.update({k: report.get(k) for k in ("numTotalTests", "numPassedTests", "numFailedTests", "numPendingTests")})
    for name in ("receipt.json", "vitest.json"):
        if (out / name).exists():
            info[name + "Sha256"] = digest((out / name).read_bytes())
    (out / "run.json").write_text(json.dumps(info, indent=2) + "\n")
    print(json.dumps({k: info.get(k) for k in ("mode", "vitestExit", "numPassedTests", "numFailedTests", "numPendingTests", "stopped", "clusterRemoved")}))
    return 0 if info.get("vitestExit") == 0 and info["stopped"] and info["clusterRemoved"] else 1


if __name__ == "__main__":
    sys.exit(main())
