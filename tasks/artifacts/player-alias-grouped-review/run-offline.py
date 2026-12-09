"""Run pending-review suites (optionally on the installed pilot schema), history (archive) suites or the digest in a fresh Unix-socket-only PostgreSQL fixture."""
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "web/__tests__/fixtures/playerAliasGrouped"
MIGRATIONS = ROOT / "supabase/migrations"
DIGEST = ROOT / "tasks/artifacts/player-alias-grouped-review/notification/disposable-digest.sql"
PENDING_SQL = [
    FIXTURES / "schema.sql",
    ROOT / "web/sql/ratings/009_create_lineup_player_name_alias_review.sql",
    MIGRATIONS / "20261106204707_lineup_player_name_alias_position_group.sql",
    MIGRATIONS / "20260919005608_tweet_pipeline_reports_and_review.sql",
    FIXTURES / "sourceSchema.sql",
    FIXTURES / "readerSchema.sql",
    FIXTURES / "productionDefaults.sql",
    MIGRATIONS / "20261204194448_player_alias_grouped_review.sql",
    MIGRATIONS / "20261204194623_player_alias_review_reader_editions.sql",
    MIGRATIONS / "20261204201000_player_alias_advanced_review.sql",
    MIGRATIONS / "20261204202000_player_alias_preview_pages.sql",
    MIGRATIONS / "20261205011124_player_alias_pending_dispatch.sql",
    # Installed Dec 8; without it the Lines projection index denies service_role (the regression above).
    MIGRATIONS / "20261208153500_lines_writer_alias_original_grant.sql",
]
# Production shape for the history release: the six installed alias files in order, then the archive index and
# the history-only dispatch functions. Pass --history first to use it.
HISTORY_SQL = [
    *PENDING_SQL,
    MIGRATIONS / "20261205021000_player_alias_pilot_dispatch.sql",
    MIGRATIONS / "20261206150000_player_alias_archive_discovery.sql",
    MIGRATIONS / "20261206150100_player_alias_history_dispatch.sql",
]
# Production shape after the pilot-outcomes migration: the six installed alias files, then 20261207120000.
# Pass --pilot first to run the given pending suites on it.
PILOT_SQL = [
    *PENDING_SQL,
    MIGRATIONS / "20261205021000_player_alias_pilot_dispatch.sql",
    MIGRATIONS / "20261207120000_player_alias_pilot_outcomes.sql",
]
DEFAULT_PG = Path("/opt/homebrew/opt/postgresql@17/bin")
SANDBOX = Path("/usr/bin/sandbox-exec")
ALLOWED_TEST_ENV = {
    "PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "NODE_OPTIONS",
    "FHFH_OFFLINE_DENIALS", "ALIAS_EGRESS_RECEIPT", "FHFH_ALIAS_FIXTURE_RECEIPTS",
    "FHFH_ALIAS_LOOPBACK_PORT", "FHFH_A2_BROWSER_BASE_URL", "FHFH_A2_BROWSER_EVIDENCE_DIR", "PLAYWRIGHT_BROWSERS_PATH",
}


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def pg_bin():
    configured = os.environ.get("ALIAS_FIXTURE_PG_BIN")
    if configured:
        return Path(configured).resolve()
    on_path = shutil.which("initdb")
    if on_path and (Path(on_path).resolve().parent / "postgres").exists():
        return Path(on_path).resolve().parent
    return DEFAULT_PG


def file_receipt(files):
    return [{"path": str(file.relative_to(ROOT)), "sha256": hashlib.sha256(file.read_bytes()).hexdigest()}
            for file in files]


def network_guard(fixture_path):
    browser = urlsplit(os.environ.get("FHFH_A2_BROWSER_BASE_URL", ""))
    if browser.netloc and (browser.scheme, browser.hostname) != ("http", "127.0.0.1"):
        sys.exit("The browser fixture must use a numeric localhost origin.")
    if not SANDBOX.exists():
        return []
    local_socket = json.dumps(str(fixture_path.resolve() / ".s.PGSQL.5432"))
    profile = ('(version 1)(allow default)(deny network-outbound)'
               f'(allow network-outbound (remote unix-socket (path {local_socket})))')
    if browser.netloc:
        profile += f'(allow network-outbound (remote ip "localhost:{browser.port or 80}"))'
    return [SANDBOX, "-p", profile]


def main(tests):
    digest = tests == ["--digest"]
    history = bool(tests) and tests[0] == "--history"
    if history:
        tests = tests[1:] or ["__tests__/pages/api/v1/db/player-alias-archive.pg.test.ts"]
    pilot = bool(tests) and tests[0] == "--pilot"
    if pilot:
        tests = tests[1:]
    sql_files = [DIGEST] if digest else HISTORY_SQL if history else PILOT_SQL if pilot else PENDING_SQL
    inputs = [DIGEST, MIGRATIONS / "20261123134136_player_alias_daily_digest.sql"] if digest else sql_files
    if not all(path.is_file() for path in inputs):
        sys.exit("Incomplete fixture schema: " + ", ".join(path.name for path in inputs if not path.is_file()))
    if not digest and (not tests or tests[0].startswith("-")):
        tests = ["__tests__/pages/api/v1/db/player-alias-grouped.pg.test.ts", *tests]
    pg = pg_bin()
    if not all((pg / name).is_file() for name in ("initdb", "pg_ctl", "psql", "postgres")):
        sys.exit("A local PostgreSQL server and client are required.")
    receipt_path = os.environ.get("FHFH_ALIAS_LAB_RECEIPT")
    receipt = {"mode": "digest" if digest else "history" if history else "pilot" if pilot else "pending", "sqlInputs": file_receipt(inputs), "sqlLoaded": [],
               "cleanShutdown": False, "dataRemoved": False}
    fixture_path = None
    try:
        with tempfile.TemporaryDirectory(prefix="fhfh-alias-fixture-") as name:
            fixture_path = Path(name)
            data = fixture_path / "pgdata"
            guard = network_guard(fixture_path)
            receipt["osEgressGuard"] = bool(guard)
            env = {key: value for key, value in os.environ.items() if key in ALLOWED_TEST_ENV}
            env.update({
                "CI": "1", "LC_ALL": "C", "NEXT_TELEMETRY_DISABLED": "1", "PLAYER_ALIAS_GROUPED_REPLAY_POST_READY": "true",
                "NEXT_PUBLIC_SUPABASE_URL": "https://alias-fixture.invalid",
                "NEXT_PUBLIC_SUPABASE_PUBLIC_KEY": "fictional-key", "SUPABASE_SERVICE_ROLE_KEY": "fictional-key",
                "PGHOST": name, "PGDATABASE": "postgres", "PGUSER": "review_fixture", "PGPORT": "5432",
                "FHFH_ALIAS_PG_FIXTURE": name,
            })
            if history:
                env.update({"FHFH_ALIAS_HISTORY_FIXTURE": "1", "FHFH_ALIAS_ARCHIVE_PSQL": str(pg / "psql")})
            pg_opts = f"-h '' -k {shlex.quote(name)} -p 5432 -c unix_socket_permissions=0700"
            psql = (*guard, pg / "psql", "-XqAt", "-v", "ON_ERROR_STOP=1")
            run(*guard, pg / "initdb", "-D", data, "--no-locale", "-E", "UTF8", "--auth=trust", "-U", "review_fixture",
                env=env, stdout=subprocess.DEVNULL)
            try:
                log = fixture_path / "local.log"
                started = subprocess.run([*guard, pg / "pg_ctl", "-D", data, "-l", log, "-o", pg_opts, "-w", "start"],
                    env=env, stdout=subprocess.DEVNULL)
                if started.returncode:
                    if log.exists():
                        print(log.read_text(), file=sys.stderr)
                    started.check_returncode()
                server = json.loads(run(*psql, "-c", """select json_build_object(
                  'listen',current_setting('listen_addresses'),'socket',current_setting('unix_socket_directories'),
                  'socketMode',current_setting('unix_socket_permissions'),'data',current_setting('data_directory'),
                  'database',current_database(),'role',current_user,'version',current_setting('server_version'))""",
                  env=env, text=True, stdout=subprocess.PIPE).stdout)
                assert server["listen"] == "" and Path(server["socket"]).resolve() == fixture_path.resolve(), server
                assert server["socketMode"] == "0700" and Path(server["data"]).resolve() == data.resolve(), server
                assert (server["database"], server["role"]) == ("postgres", "review_fixture"), server
                receipt["server"] = server
                for file in sql_files:
                    run(*psql, "-f", file, env=env, stdout=None if digest else subprocess.DEVNULL)
                    receipt["sqlLoaded"].append(str(file.relative_to(ROOT)))
                if not digest:
                    archive = run(*psql, "-c", """select
                      (select count(*) from pg_class where relnamespace='public'::regnamespace and relname like 'player_alias_archive_%')
                      + (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname like 'alias_review_archive_%')""",
                      env=env, text=True, stdout=subprocess.PIPE).stdout.strip()
                    receipt["archiveObjects"] = int(archive)
                    if history:
                        installed = run(*psql, "-c", """select
                          (select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relname like 'player_alias_archive_%')
                          || '/' || (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname like 'alias_review_archive_%')
                          || '/' || (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in
                            ('alias_review_history_decision','alias_review_confirm_history','alias_review_retry_history','alias_review_claim_history'))""",
                          env=env, text=True, stdout=subprocess.PIPE).stdout.strip()
                        receipt["historyObjects"] = installed
                        assert installed == "5/6/4", "History fixture must install five archive tables, six archive and four history routines."
                    else:
                        assert archive == "0", "Pending fixture must omit archive DDL."
                    if pilot:
                        receipt["pilotObjects"] = run(*psql, "-c", """select (select count(*) from pg_proc where pronamespace='public'::regnamespace
                          and proname in ('alias_review_claim_pilot','alias_review_lock_pilot_epoch','alias_review_guard_pilot_job'))
                          || '/' || encode(sha256(convert_to((select prosrc from pg_proc where proname='alias_review_claim_pilot'),'UTF8')),'hex')""",
                          env=env, text=True, stdout=subprocess.PIPE).stdout.strip()
                    run(*guard, ROOT / "web/node_modules/.bin/vitest", "run", "--no-file-parallelism", *tests,
                        cwd=ROOT / "web", env=env)
            finally:
                if (data / "postmaster.pid").exists():
                    run(*guard, pg / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop", env=env, stdout=subprocess.DEVNULL)
                status = subprocess.run([*guard, pg / "pg_ctl", "-D", data, "status"], env=env, stdout=subprocess.DEVNULL)
                receipt["cleanShutdown"] = status.returncode == 3 and not (data / "postmaster.pid").exists()
                if not receipt["cleanShutdown"]:
                    raise RuntimeError("The disposable PostgreSQL fixture did not stop cleanly.")
        return 0
    finally:
        receipt["dataRemoved"] = fixture_path is not None and not fixture_path.exists()
        if receipt_path:
            Path(receipt_path).write_text(json.dumps(receipt, indent=2) + "\n")


def shutdown_on_term(_signal, _frame):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, shutdown_on_term)
    sys.exit(main(sys.argv[1:]))
